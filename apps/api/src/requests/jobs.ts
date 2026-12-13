import { randomUUID } from 'node:crypto';
import { createOrchestrator, createToolGateway, relatedOutputSchema } from '@agent/ai';
import type { DecisionContext, ModelProvider, StepOutcome } from '@agent/ai';
import type { Prisma, PrismaClient } from '@agent/database';
import { hasPermission } from '../rbac.js';

const maxAttempts = 3;
const maxTurnSteps = 8;
const maxSteps = 60;
const maxModelCalls = 30;
const leaseMs = 45_000;

export interface JobLease {
  id: string;
  requestId: string;
  conversationId: string;
  revision: number;
  leaseToken: string;
  attempts: number;
  turnSteps: number;
}

export async function claimJob(db: PrismaClient): Promise<JobLease | undefined> {
  const token = randomUUID();
  const [job] = await db.$queryRaw<JobLease[]>`
    WITH candidate AS (
      SELECT id FROM "AgentJob"
      WHERE (status = 'QUEUED' AND "availableAt" <= clock_timestamp())
         OR (status = 'RUNNING' AND "leaseUntil" <= clock_timestamp())
      ORDER BY "availableAt", id
      LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE "AgentJob" AS job
    SET status = 'RUNNING', "leaseToken" = ${token}::uuid,
        "leaseUntil" = clock_timestamp() + ${leaseMs}::int * interval '1 millisecond',
        attempts = attempts + 1
    FROM candidate WHERE job.id = candidate.id
    RETURNING job.id, job."requestId", job."conversationId", job.revision, job."leaseToken", job.attempts, job."turnSteps"
  `;
  return job;
}

async function withLease<T>(db: PrismaClient, lease: JobLease, operation: (tx: Prisma.TransactionClient) => Promise<T>) {
  return db.$transaction(async tx => {
    // Intake and worker transactions take the request lock before changing workflow state.
    const [request] = await tx.$queryRaw<{ revision: number }[]>`
      SELECT revision FROM "WorkRequest" WHERE id = ${lease.requestId}::uuid FOR UPDATE
    `;
    const [job] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "AgentJob" WHERE id = ${lease.id}::uuid AND "leaseToken" = ${lease.leaseToken}::uuid
        AND status = 'RUNNING' AND "leaseUntil" > clock_timestamp() FOR UPDATE
    `;
    if (!job) return;
    if (request?.revision !== lease.revision) {
      await tx.agentJob.update({ where: { id: lease.id }, data: { status: 'DONE', leaseUntil: null, leaseToken: null } });
      return;
    }
    return operation(tx);
  });
}

async function loadContext(db: PrismaClient, requestId: string, revision: number, phase: DecisionContext['phase'], summary: string | null): Promise<DecisionContext> {
  const [first, recent, notes, priorClassification, askedQuestions, tool, gather] = await Promise.all([
    db.workMessage.findFirst({ where: { requestId, speaker: 'HUMAN' }, orderBy: { revision: 'asc' } }),
    db.workMessage.findMany({ where: { requestId }, orderBy: [{ revision: 'desc' }, { speaker: 'desc' }], take: 14 }),
    db.intakeNote.findMany({ where: { requestId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 40,
      select: { sourceId: true, value: true, slot: true, kind: true } }),
    db.classificationRevision.findFirst({ where: { requestId }, orderBy: { revision: 'desc' },
      select: { category: true, rationale: true, confidence: true, evidenceIds: true, nextAction: true, unresolvedSlots: true, canonicalRequestId: true } }),
    db.workMessage.findMany({ where: { requestId, questionSlot: { not: null } }, orderBy: { revision: 'desc' }, take: 30,
      select: { questionSlot: true, content: true } }),
    db.workEvent.findFirst({ where: { requestId, revision, kind: 'TOOL' }, orderBy: { step: 'desc' } }),
    db.workEvent.findFirst({ where: { requestId, revision, kind: 'GATHER' }, orderBy: { step: 'desc' } }),
  ]);
  const messages = recent.reverse();
  if (first && !messages.some(message => message.id === first.id)) messages.unshift(first);

  const toolPayload = tool?.payload;
  const toolOutput = relatedOutputSchema.safeParse(
    toolPayload && typeof toolPayload === 'object' && 'output' in toolPayload ? toolPayload.output : null,
  );
  const toolFailure = toolPayload && typeof toolPayload === 'object' && 'code' in toolPayload ? toolPayload.code : null;
  const slot = gather?.payload && typeof gather.payload === 'object' && 'slot' in gather.payload ? gather.payload.slot : null;

  return {
    phase, revision, summary, notes, priorClassification, askedQuestions,
    messages: messages.map(({ id, revision, speaker, content, questionSlot }) => ({ id, revision, speaker, content, questionSlot })),
    pendingSlot: typeof slot === 'string' ? slot : null,
    toolEvidence: tool && toolOutput.success ? { id: tool.id, output: toolOutput.data } : null,
    toolAttempted: !!tool,
    toolFailure: typeof toolFailure === 'string' ? toolFailure : null,
  };
}

export function createWorker(db: PrismaClient, provider?: ModelProvider) {
  const run = createOrchestrator(provider);

  async function persist(lease: JobLease, outcome: StepOutcome) {
    await withLease(db, lease, async tx => {
      const request = await tx.workRequest.findUniqueOrThrow({ where: { id: lease.requestId } });
      const base = { requestId: request.id, revision: lease.revision, step: request.steps + 1 };
      const record = (kind: string, payload: Prisma.InputJsonObject) => tx.workEvent.create({ data: { ...base, kind, payload } });
      const membership = await tx.membership.findUnique({
        where: { organisationId_userId: { organisationId: request.organisationId, userId: request.ownerId } },
        select: { role: true, active: true },
      });
      const active = membership?.active && hasPermission(membership.role, 'requests:write');
      let next = request.status;
      let again = false;
      let delay = 0;
      let summary: string | undefined;
      let countStep = true;

      if (!active) {
        next = 'ESCALATED';
        await record('FAILURE', { code: 'ACTOR_INACTIVE' });
      } else if (outcome.kind === 'failure') {
        again = outcome.retryable && lease.attempts < maxAttempts;
        delay = again ? 1000 * 2 ** (lease.attempts - 1) : 0;
        countStep = !again;
        if (!again) next = 'ESCALATED';
        await record(again ? 'RETRY' : 'FAILURE', { code: outcome.code, attempt: lease.attempts });
      } else if (outcome.kind === 'tool') {
        again = true;
        await record('TOOL', { name: outcome.name, ...outcome.result });
      } else if (outcome.kind === 'decision') {
        next = outcome.status;
        again = next === 'CLASSIFYING' || next === 'GATHERING_CONTEXT';
        const { action } = outcome;
        if (action.type === 'ask' || action.type === 'ready') {
          if (action.notes.length) await tx.intakeNote.createMany({
            data: action.notes.map(note => ({ ...note, requestId: request.id })), skipDuplicates: true,
          });
          summary = action.summary ?? undefined;
          if (action.type === 'ask') {
            await tx.workMessage.create({ data: {
              requestId: request.id, conversationId: lease.conversationId, revision: lease.revision,
              speaker: 'ASSISTANT', content: action.question, questionSlot: action.slot,
            } });
          }
        }
        if (action.type === 'classify') {
          const { type: _type, ...classification } = action;
          await tx.classificationRevision.create({ data: { ...classification, requestId: request.id, revision: lease.revision } });
        }
        if (action.type === 'gather') await record('GATHER', { slot: action.missingSlot, reason: action.reason });
        await record('DECISION', { action: action.type, from: request.status, to: next });
      } else {
        countStep = false;
      }

      if (countStep || next !== request.status) await tx.workRequest.update({
        where: { id: request.id }, data: { status: next, steps: { increment: countStep ? 1 : 0 }, summary },
      });
      await tx.agentJob.update({
        where: { id: lease.id },
        data: {
          status: again ? 'QUEUED' : 'DONE', leaseToken: null, leaseUntil: null,
          attempts: countStep ? 0 : lease.attempts, availableAt: new Date(Date.now() + delay),
          turnSteps: { increment: countStep ? 1 : 0 },
        },
      });
    });
  }

  async function process(lease: JobLease) {
    const request = await db.workRequest.findUnique({ where: { id: lease.requestId }, include: { owner: true } });
    if (!request || request.revision !== lease.revision) return persist(lease, { kind: 'stop' });
    if (!request.owner.active || !hasPermission(request.owner.role, 'requests:write')) {
      return persist(lease, { kind: 'failure', code: 'ACTOR_INACTIVE', retryable: false });
    }
    if (lease.attempts > maxAttempts || lease.turnSteps >= maxTurnSteps || request.steps >= maxSteps || request.modelCalls >= maxModelCalls) {
      return persist(lease, { kind: 'failure', code: 'WORKFLOW_BUDGET_EXHAUSTED', retryable: false });
    }
    const context = await loadContext(db, request.id, lease.revision, request.status, request.summary);
    const scope = { requestId: request.id, organisationId: request.organisationId, ownerId: request.ownerId };
    const gateway = createToolGateway({
      authorize: async (checked, permission) => !!await withLease(db, lease, async tx => {
        const member = await tx.membership.findUnique({
          where: { organisationId_userId: { organisationId: checked.organisationId, userId: checked.ownerId } },
        });
        return checked.requestId === lease.requestId && !!member?.active && hasPermission(member.role, permission);
      }),
      listRelated: async (checked, limit, signal) => {
        const candidates = await db.workRequest.findMany({
          where: { organisationId: checked.organisationId, ownerId: checked.ownerId, id: { not: checked.requestId }, owner: { active: true } },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: limit,
          select: { id: true, title: true, summary: true, classifications: { orderBy: { revision: 'desc' }, take: 1, select: { category: true } } },
        });
        signal.throwIfAborted();
        return { candidates: candidates.map(row => ({
          id: row.id, summary: (row.summary ?? row.title).slice(0, 350), category: row.classifications[0]?.category ?? null,
        })) };
      },
    });
    const outcome = await run(context, {
      reserveModelCall: async () => !!await withLease(db, lease, async tx => {
        const member = await tx.membership.findUnique({
          where: { organisationId_userId: { organisationId: scope.organisationId, userId: scope.ownerId } },
          select: { active: true, role: true },
        });
        if (!member?.active || !hasPermission(member.role, 'requests:write')) return false;
        const update = await tx.workRequest.updateMany({
          where: { id: request.id, modelCalls: { lt: maxModelCalls } }, data: { modelCalls: { increment: 1 } },
        });
        return update.count === 1;
      }),
      recordModelAttempt: async record => {
        await withLease(db, lease, tx => tx.workEvent.create({ data: {
          requestId: request.id, revision: lease.revision, step: request.steps + 1,
          kind: 'MODEL', payload: {
            model: record.model, verdict: record.verdict, durationMs: record.durationMs, usage: record.usage ?? null,
          },
        } }));
      },
      executeTool: async (name, input) => {
        const intent = await withLease(db, lease, async tx => {
          const existing = await tx.workEvent.findFirst({
            where: { requestId: request.id, revision: lease.revision, step: request.steps + 1, kind: 'TOOL_INTENT' },
          });
          return existing ?? tx.workEvent.create({ data: {
            requestId: request.id, revision: lease.revision, step: request.steps + 1, kind: 'TOOL_INTENT', payload: { name },
          } });
        });
        if (!intent) return { status: 'denied', code: 'STALE_LEASE' };
        return gateway(scope, request.status, name, input);
      },
    });
    await persist(lease, outcome);
  }

  return {
    async tick() {
      const lease = await claimJob(db);
      if (!lease) return false;
      try {
        await process(lease);
      } catch (error) {
        console.error(JSON.stringify({ event: 'workflow.step_failed', requestId: lease.requestId, revision: lease.revision,
          jobId: lease.id, errorType: error instanceof Error ? error.name : 'UnknownError' }));
        await persist(lease, { kind: 'failure', code: 'WORKER_STEP_FAILED', retryable: true });
      }
      return true;
    },
  };
}
