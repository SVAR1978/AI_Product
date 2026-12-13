import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { DecisionContext, ModelInput, ModelProvider } from '@agent/ai';
import { productView, ticketsResponse, type PrdContent, type Role } from '@agent/contracts';
import { createDatabase } from '@agent/database';
import { hashPassword } from '@agent/database/passwords';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { createRedis } from '../src/redis.js';
import { createWorker } from '../src/requests/jobs.js';

const testUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (testUrl.pathname !== '/agent_test') throw new Error('Use the dedicated agent_test database.');
const slug = `product-${randomUUID()}`;
const origin = 'http://localhost:5173';
const password = 'synthetic Phase 4 test password';
const emails = Object.fromEntries(['owner', 'stakeholder', 'reviewer', 'outsider'].map(key => [key, `${key}-${slug}@example.test`]));
const config = readConfig({
  NODE_ENV: 'test', DATABASE_URL: testUrl.href, REDIS_URL: process.env.REDIS_URL,
  ORG_SLUG: slug, WEB_ORIGIN: origin, JWT_SECRET: randomUUID(),
});
const db = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const app = createApp(config, { db, redis }, { namespace: slug, maxAttempts: 50 });
const cookies: Record<string, string> = {};
let organisationId: string;

beforeAll(async () => {
  if (redis.status !== 'ready') await once(redis, 'ready');
  const passwordHash = await hashPassword(password);
  const organisation = await db.organisation.create({ data: { slug, name: 'Synthetic product team', memberships: { create:
    Object.entries(emails).map(([name, email]) => ({
      role: (name === 'reviewer' ? 'PRODUCT_MANAGER' : 'REQUESTER') as Role,
      user: { create: { email, name, passwordHash } },
    })),
  } } });
  organisationId = organisation.id;
  for (const [name, email] of Object.entries(emails)) {
    const response = await request(app).post('/api/v1/auth/login').set('Origin', origin).send({ email, password }).expect(200);
    cookies[name] = response.header['set-cookie']?.[0]?.split(';')[0] ?? '';
  }
});

afterAll(async () => {
  try {
    await db.organisation.deleteMany({ where: { slug } });
    await db.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});

const ready = () => ({ type: 'ready', notes: [], summary: null });
const classify = (ctx: DecisionContext) => ({
  type: 'classify', category: 'NEW_FEATURE', confidence: 0.9,
  rationale: 'The requester wants a capability for a current manual workflow.',
  evidenceIds: [ctx.messages[0]!.id], unresolvedSlots: [], nextAction: 'Understand the report workflow.', canonicalRequestId: null,
});

function draft(ctx: DecisionContext, description: string): PrdContent {
  const baseline = ctx.messages.find(message => message.content.includes('20 minutes'));
  return {
    title: 'Monthly report exports', executiveSummary: 'Help the finance team prepare the monthly workbook.',
    businessProblem: 'Preparing the workbook requires repetitive manual steps.', background: 'The team currently assembles reports by hand.',
    targetUsers: ['Finance operators and managers'], businessObjectives: ['Reduce manual report preparation'],
    functionalRequirements: [{
      key: 'export_report', title: 'Export monthly report', description,
      userStory: 'As an authorized user I can export the monthly report for reconciliation.',
      acceptanceCriteriaKeys: ['authorized_export', 'denied_export'], dependencyKeys: [], priority: 'HIGH',
    }],
    nonFunctionalRequirements: ['Preserve permission checks and record export attempts.'],
    proposedSolution: 'Add a CSV export with authorization checked against the selected stakeholder policy.',
    alternatives: ['Offer a reusable workbook template with a manual reconciliation step.'],
    dependencies: ['Availability of monthly report data'], constraints: ['Exports contain only the requested month.'],
    edgeCases: ['Show an empty result when the selected month has no records.'],
    risks: ['Broad access may expose reports to extra users.'],
    acceptanceCriteria: [
      { key: 'authorized_export', condition: 'An eligible user receives a CSV scoped to the selected month.' },
      { key: 'denied_export', condition: 'An ineligible user receives no report data.' },
    ],
    successMetrics: [{
      name: 'Report preparation time', measurement: 'Measure elapsed report preparation time per monthly close.',
      baseline: baseline ? { value: '20 minutes', sourceId: baseline.id } : null, target: null,
    }],
    outOfScope: ['Automatic submission of the reconciliation workbook'],
    unresolvedQuestions: ['The expected report retention period is unknown.'], assumptions: [],
    evidenceIds: [ctx.messages[0]!.id],
    coveredClaimIds: ctx.product!.claims.map(claim => claim.id),
  };
}

function workerWith(...script: ((ctx: DecisionContext, input: ModelInput) => unknown)[]) {
  const generate = vi.fn(async (input: ModelInput) => {
    const step = script.shift();
    if (!step) throw new Error('Unexpected product model invocation');
    return { output: { action: step(JSON.parse(input.context), input) } };
  });
  const provider: ModelProvider = { name: 'scripted-product-decisions', generate };
  return { worker: createWorker(db, provider, undefined, { product: true, organisationId }), generate };
}

async function drain(worker: ReturnType<typeof workerWith>['worker']) {
  for (let step = 0; step < 8; step++) {
    const queued = await db.agentJob.count({ where: { status: { not: 'DONE' }, request: { organisationId } } });
    if (!queued) return;
    await expect.poll(() => worker.tick(), { timeout: 2500 }).toBe(true);
  }
  throw new Error('Product worker did not pause.');
}

function submit(content: string) {
  return request(app).post('/api/v1/requests').set('Origin', origin).set('Cookie', cookies.owner!)
    .set('Idempotency-Key', randomUUID()).send({ content });
}

const productPath = (id: string) => `/api/v1/product/requests/${id}`;

function mutation(id: string, endpoint: string, body: object, actor: string) {
  return request(app).post(productPath(id) + endpoint).set('Origin', origin).set('Cookie', cookies[actor]!)
    .set('Idempotency-Key', randomUUID()).send(body);
}

async function detail(id: string, actor = 'owner') {
  const result = await request(app).get(productPath(id)).set('Cookie', cookies[actor]!).expect(200);
  return productView.parse(result.body.data);
}

function addClaim(id: string, topic: string, statement: string, revision: number, actor: string) {
  return mutation(id, '/claims', { topic, statement, revision, section: 'functional_requirements' }, actor);
}

function approve(id: string, version: { id: string; revision: number; digest: string }, actor = 'reviewer') {
  return mutation(id, `/versions/${version.id}/decision`, {
    revision: version.revision, digest: version.digest, decision: 'approve', reason: 'Confirmed against the signed stakeholder scope.',
  }, actor);
}

describe('versioned product requirements in PostgreSQL', () => {
  it('asks a product-specific question, approves a PRD once and preserves its decision through a later conflict', async () => {
    const created = (await submit('We need AI to improve agents’ work on the monthly report.').expect(202)).body.data;
    const id: string = created.id;
    const intake = workerWith(ready, classify, (ctx, input) => {
      expect(ctx.phase).toBe('DRAFTING_PRD');
      expect(input.instructions).toContain('underlying business problem');
      return {
        type: 'ask', slot: 'report_workflow', question: 'Who prepares the monthly report, and which step currently takes the most time?',
        notes: [], summary: null, contradictionSourceIds: [],
      };
    });
    await drain(intake.worker);
    expect(intake.generate).toHaveBeenCalledTimes(3);
    const waiting = (await request(app).get(`/api/v1/requests/${id}`).set('Cookie', cookies.owner!).expect(200)).body.data;
    expect(waiting.status).toBe('AWAITING_INFORMATION');
    expect(waiting.messages[1].content).toContain('which step');
    await request(app).post(`/api/v1/conversations/${created.conversationId}/messages`).set('Cookie', cookies.owner!)
      .set('Origin', origin).set('Idempotency-Key', randomUUID()).send({
        revision: 1, content: 'Finance operators assemble the workbook manually and it takes 20 minutes per monthly close.',
      }).expect(202);
    const originalRule = 'Only managers may download the monthly customer report.';
    const original = await addClaim(id, 'report_access', originalRule, 2, 'owner').expect(202);
    await mutation(id, '/stakeholders', { email: emails.stakeholder }, 'owner').expect(200);
    await request(app).get(productPath(id)).set('Cookie', cookies.outsider!).expect(404);
    await addClaim(id, 'report_access', 'Unrelated requester input.', 3, 'outsider').expect(404);

    await drain(workerWith(ctx => {
      expect(ctx.product!.claims.map(claim => claim.id)).toEqual([original.body.data.claimId]);
      expect(ctx.messages.some(message => message.content.includes('20 minutes'))).toBe(true);
      return { type: 'draft_product_prd', content: draft(ctx, originalRule) };
    }).worker);
    const pending = await detail(id);
    const first = pending.versions[0]!;
    expect(first.content.successMetrics[0]).toMatchObject({ baseline: { value: '20 minutes' }, target: null });
    expect(pending.evidence.some(message => message.content.includes('20 minutes'))).toBe(true);
    expect(first.tickets).toHaveLength(0);
    const approvalQueue = await request(app).get('/api/v1/product/requests?review=pending').set('Cookie', cookies.reviewer!).expect(200);
    expect(approvalQueue.body.data).toEqual([expect.objectContaining({ id, status: 'AWAITING_PRD_APPROVAL' })]);
    await request(app).get('/api/v1/product/requests?review=pending').set('Cookie', cookies.owner!).expect(403);
    await approve(id, first, 'owner').expect(403);
    await approve(id, { ...first, digest: '0'.repeat(64) }).expect(409);
    const approvals = await Promise.all([approve(id, first).expect(200), approve(id, first).expect(200)]);
    expect(approvals.map(item => item.body.data.ticketCount)).toEqual([1, 1]);
    const approved = await detail(id);
    const historical = approved.versions[0]!;
    expect(approved.status).toBe('TRACKING_DELIVERY');
    expect(historical.decision?.approved).toBe(true);
    expect(historical.tickets).toHaveLength(1);

    const replacement = 'All agents may download the monthly customer report.';
    const incoming = await addClaim(id, 'report_access', replacement, approved.revision, 'stakeholder').expect(202);
    const disputed = await detail(id, 'reviewer');
    expect(disputed.status).toBe('CONFLICT_DETECTED');
    expect(disputed.claims.map(item => item.authorName)).toEqual(['owner', 'stakeholder']);
    expect(disputed.versions).toEqual([historical]);
    expect(disputed.conflicts).toHaveLength(1);
    const denial = await approve(id, first).expect(409);
    expect(denial.body.error.code).toBe('PRODUCT_CONFLICT_OPEN');
    const decision = { claimId: incoming.body.data.claimId, revision: disputed.revision, reason: 'The product owner explicitly accepted the new access policy.' };
    const endpoint = `/conflicts/${disputed.conflicts[0]!.id}/decision`;
    await mutation(id, endpoint, decision, 'stakeholder').expect(403);
    await mutation(id, endpoint, decision, 'reviewer').expect(202);

    await drain(workerWith(ctx => {
      expect(ctx.product?.approved?.version).toBe(1);
      expect(ctx.product?.approved?.requirements[0]?.statement).toBe(originalRule);
      expect(ctx.product?.claims.map(item => item.statement)).toEqual([replacement]);
      expect(ctx.product?.decisions[0]?.chosenClaimId).toBe(incoming.body.data.claimId);
      return { type: 'draft_product_prd', content: draft(ctx, replacement) };
    }).worker);
    const revised = await detail(id);
    const second = revised.versions[0]!;
    expect(second.version).toBe(2);
    expect(second.tickets).toHaveLength(0);
    expect(revised.versions[1]).toEqual(historical);
    expect(second.requirements[0]?.statement).toBe(replacement);
    await approve(id, first).expect(409);
    await approve(id, second).expect(200);
    const final = await detail(id);
    expect(final.versions[1]).toEqual(historical);
    expect(final.versions[0]?.tickets[0]?.description).toBe(replacement);
    expect(final.conflicts[0]?.resolution?.chosenClaimId).toBe(incoming.body.data.claimId);
    const tickets = await request(app).get('/api/v1/tickets?status=TODO').set('Cookie', cookies.stakeholder!).expect(200);
    expect(ticketsResponse.parse(tickets.body).data.map(ticket => [ticket.prdVersion, ticket.historical]).sort())
      .toEqual([[1, true], [2, false]]);
    expect((await request(app).get('/api/v1/tickets').set('Cookie', cookies.outsider!).expect(200)).body.data).toEqual([]);
    expect((await request(app).get('/api/v1/tickets?status=DONE').set('Cookie', cookies.reviewer!).expect(200)).body.data).toEqual([]);
    console.info('Product audit run', JSON.stringify({
      status: final.status, versions: final.versions.map(item => ({
        version: item.version, approved: item.decision?.approved, tickets: item.tickets.length,
        requirements: item.requirements.map(claim => ({ author: claim.authorName, statement: claim.statement })),
      })), conflictingApprovalHttpStatus: denial.status, previousVersionPreserved: true,
    }));
  }, 30_000);

  it('blocks unassessed updates immediately and detects conflicts across different topic labels', async () => {
    const created = (await submit('Add a way for the finance team to export the report.').expect(202)).body.data;
    const id: string = created.id;
    await drain(workerWith(ready, classify, ctx => ({
      type: 'draft_product_prd', content: draft(ctx, 'Finance must be able to download the monthly report.'),
    })).worker);
    const initial = await detail(id);
    await mutation(id, '/stakeholders', { email: emails.stakeholder }, 'owner').expect(200);
    const left = await addClaim(id, 'download_role', 'Only managers can access CSV downloads.', initial.revision, 'owner').expect(202);
    const right = await addClaim(id, 'agent_permissions', 'Every agent can download the CSV.', left.body.data.revision, 'stakeholder').expect(202);
    const stale = await approve(id, initial.versions[0]!).expect(409);
    expect(stale.body.error.code).toBe('STALE_PRODUCT_REVISION');
    const before = await detail(id);
    expect(before.status).toBe('DRAFTING_PRD');
    expect(before.versions[0]?.tickets).toHaveLength(0);

    await drain(workerWith(ctx => {
      expect(ctx.product?.claims).toHaveLength(2);
      return { type: 'flag_product_conflict', leftId: left.body.data.claimId, rightId: right.body.data.claimId,
        section: 'functional_requirements', rationale: 'The statements grant mutually exclusive roles for the same CSV download.' };
    }).worker);
    const blocked = await detail(id);
    expect(blocked.revision).toBe(right.body.data.revision);
    expect(blocked.status).toBe('CONFLICT_DETECTED');
    expect(blocked.conflicts).toHaveLength(1);
    expect(blocked.versions[0]?.decision).toBeNull();
    expect(blocked.versions[0]?.tickets).toHaveLength(0);
    await approve(id, initial.versions[0]!).expect(409);
  });

  it('repairs an invented metric and creates no engineering tickets for a rejected draft', async () => {
    const created = (await submit('The existing manual report takes 20 minutes. Add a report export.').expect(202)).body.data;
    const id: string = created.id;
    const gathering = workerWith(ready, classify, ctx => {
      const content = draft(ctx, 'Authorized finance staff can export the report.');
      content.successMetrics[0]!.baseline = { value: '2', sourceId: ctx.messages[0]!.id };
      return { type: 'draft_product_prd', content };
    }, (ctx, input) => {
      expect(input.instructions).toContain('UNSUPPORTED_METRIC_VALUE');
      return { type: 'draft_product_prd', content: draft(ctx, 'Authorized finance staff can export the report.') };
    });
    await drain(gathering.worker);
    expect(gathering.generate).toHaveBeenCalledTimes(4);
    const current = (await detail(id)).versions[0]!;
    expect(current.content.successMetrics[0]?.baseline?.value).toBe('20 minutes');
    await mutation(id, `/versions/${current.id}/decision`, {
      revision: current.revision, digest: current.digest, decision: 'reject', reason: 'The retention policy needs clarification.',
    }, 'reviewer').expect(200);
    const rejected = await detail(id);
    expect(rejected.status).toBe('PRODUCT_CHANGES_REQUESTED');
    expect(rejected.versions[0]?.decision?.approved).toBe(false);
    expect(rejected.versions[0]?.tickets).toHaveLength(0);
    await approve(id, current).expect(409);
  });
});
