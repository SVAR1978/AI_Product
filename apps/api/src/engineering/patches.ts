import { createHash } from 'node:crypto';
import type { StepOutcome } from '@agent/ai';
import { collectionRule, reproduction, testReport, type WorkStatus } from '@agent/contracts';
import type { Prisma } from '@agent/database';

type ProposalAction = Extract<Extract<StepOutcome, { kind: 'decision' }>['action'], { type: 'propose_collection_patch' }>;
type ToolOutcome = Extract<StepOutcome, { kind: 'tool' }>;
type EventBase = { requestId: string; revision: number; step: number };
export const maxCandidates = 2;
const evidence = (kind: string, base: EventBase, payload: Prisma.InputJsonObject) => ({ ...base, kind, payload });

export async function proposePatch(tx: Prisma.TransactionClient, base: EventBase, action: ProposalAction): Promise<WorkStatus> {
  const { requestId, revision } = base;
  const event = await tx.workEvent.findFirst({ where: { id: action.reproductionId, requestId, revision, kind: 'TOOL' } });
  const payload = event?.payload as Prisma.JsonObject | undefined;
  const observed = reproduction.safeParse(payload?.output);
  if (payload?.name !== 'reproduce_collection' || !observed.success || !observed.data.reproduced || !observed.data.fixtureMatches) {
    await tx.workEvent.create({ data: evidence('FAILURE', base, { code: 'REPRODUCTION_MISSING' }) });
    return 'ESCALATED';
  }
  const candidates = await tx.patchProposal.findMany({ where: { requestId }, orderBy: { ordinal: 'desc' } });
  const digest = createHash('sha256').update(JSON.stringify([
    requestId, revision, observed.data.sourceDigest, observed.data.fixtureDigest, observed.data.date,
    action.rule.includePending, action.rule.identity, action.hypothesis, [...action.evidenceIds].sort(),
  ])).digest('hex');
  if (candidates.length >= maxCandidates || candidates.some(item => {
    const rule = collectionRule.safeParse(item.rule);
    return rule.success && rule.data.identity === action.rule.identity && rule.data.includePending === action.rule.includePending;
  })) {
    await tx.workEvent.create({ data: evidence('FAILURE', base, {
      code: 'PATCH_RECOVERY_EXHAUSTED', reason: 'Candidate limit reached or the proposed correction repeats an earlier rule.',
    }) });
    return 'ESCALATED';
  }
  const patch = await tx.patchProposal.create({ data: {
    requestId, revision, ordinal: (candidates[0]?.ordinal ?? 0) + 1, digest, date: observed.data.date,
    rule: action.rule, observation: observed.data, hypothesis: action.hypothesis, evidenceIds: action.evidenceIds,
  } });
  await tx.workEvent.create({ data: evidence('PROPOSAL', base, { patchId: patch.id, digest }) });
  return 'AWAITING_PATCH_APPROVAL';
}

export async function finishTests(tx: Prisma.TransactionClient, base: EventBase, outcome: ToolOutcome): Promise<WorkStatus> {
  const patch = await tx.patchProposal.findFirst({ where: { requestId: base.requestId, revision: base.revision, status: 'APPROVED' } });
  const timing = outcome.result.durationMs === undefined ? {} : { durationMs: outcome.result.durationMs };
  const report = testReport.safeParse(outcome.result.status === 'ok' ? outcome.result.output : null);
  const observation = reproduction.safeParse(patch?.observation);
  if (!patch || !report.success || !observation.success) {
    if (patch) await tx.patchProposal.update({ where: { id: patch.id }, data: { status: 'TEST_FAILED' } });
    await tx.workEvent.create({ data: evidence('FAILURE', base, {
      code: outcome.result.status === 'ok' ? 'TEST_REPORT_INVALID' : outcome.result.code,
      reason: 'The runner did not return a usable protected test report.', ...timing,
    }) });
    return 'ESCALATED';
  }
  const data = report.data;
  const initial = data.baseline.find(test => test.name === 'requested_reproduction');
  const retest = data.tests.find(test => test.name === 'requested_reproduction');
  const equalTotals = (a: { transactions: number; paidMinor: number }, b: { transactions: number; paidMinor: number }) =>
    a.transactions === b.transactions && a.paidMinor === b.paidMinor;
  const integrity = data.baselineAfterDigest === observation.data.sourceDigest && data.sourceDigest === observation.data.sourceDigest
    && data.fixtureDigest === observation.data.fixtureDigest && !!initial && !!retest && !initial.passed
    && equalTotals(initial.actual, observation.data) && equalTotals(initial.expected, observation.data.expected)
    && equalTotals(retest.expected, observation.data.expected);
  const testsPassed = integrity && data.exitCode === 0 && data.tests.every(item => item.passed);
  await tx.patchProposal.update({ where: { id: patch.id }, data: { status: testsPassed ? 'VERIFIED' : 'TEST_FAILED', report: data } });
  await tx.workEvent.create({ data: evidence('TEST', base, { patchId: patch.id, integrity, passed: testsPassed, report: data, ...timing }) });
  if (testsPassed) {
    await tx.workEvent.create({ data: evidence('REVIEW', base, {
      adapter: 'LOCAL', patchId: patch.id, approvalDigest: patch.digest, candidateDigest: data.candidateDigest,
    }) });
    return 'AWAITING_REVIEW';
  }
  if (!integrity || patch.ordinal >= maxCandidates) {
    await tx.workEvent.create({ data: evidence('FAILURE', base, {
      code: integrity ? 'PATCH_RECOVERY_EXHAUSTED' : 'TEST_REPORT_INTEGRITY_FAILED',
      reason: integrity ? 'The protected suite failed after two isolated candidates.' : 'The test report did not match the approved reproduction.',
      patchId: patch.id,
    }) });
    return 'ESCALATED';
  }
  return 'INVESTIGATING';
}

export async function getEngineeringContext(tx: Prisma.TransactionClient, requestId: string, revision: number) {
  const [tools, tests] = await Promise.all([
    tx.workEvent.findMany({ where: { requestId, revision, kind: 'TOOL' }, orderBy: { step: 'asc' }, take: 14 }),
    tx.workEvent.findMany({ where: { requestId, kind: 'TEST' }, orderBy: { createdAt: 'desc' }, take: maxCandidates }),
  ]);
  const entries = tools.map(row => ({ id: row.id, payload: row.payload as Prisma.JsonObject }));
  return {
    attemptedTools: entries.flatMap(row => typeof row.payload?.name === 'string' ? [row.payload.name] : []),
    evidence: entries.flatMap(row => row.payload?.status === 'ok' && typeof row.payload.name === 'string'
      ? [{ id: row.id, name: row.payload.name, output: row.payload.output }] : []),
    toolFailures: entries.flatMap(row => (row.payload?.status === 'failed' || row.payload?.status === 'denied') &&
      typeof row.payload.name === 'string' && typeof row.payload.code === 'string'
      ? [{ name: row.payload.name, status: row.payload.status, code: row.payload.code }] : []),
    tests: tests.map(row => ({ id: row.id, report: (row.payload as Prisma.JsonObject).report })),
  };
}
