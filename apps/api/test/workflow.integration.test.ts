import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { DecisionContext, ModelInput, ModelProvider } from '@agent/ai';
import { ProviderFailure } from '@agent/ai';
import { createDatabase } from '@agent/database';
import { hashPassword } from '@agent/database/passwords';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { createRedis } from '../src/redis.js';
import { claimJob, createWorker } from '../src/requests/jobs.js';

const testUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (testUrl.pathname !== '/agent_test') throw new Error('Use the dedicated agent_test database.');

const slug = `workflow-${randomUUID()}`;
const primaryEmail = `${slug}@example.test`;
const otherEmail = `other-${slug}@example.test`;
const password = 'a disposable workflow-test password';
const origin = 'http://localhost:5173';
const cfg = readConfig({
  NODE_ENV: 'test', DATABASE_URL: testUrl.href, REDIS_URL: process.env.REDIS_URL, ORG_SLUG: slug, WEB_ORIGIN: origin,
  JWT_SECRET: randomUUID(),
});
const db = createDatabase(cfg.DATABASE_URL);
const redis = createRedis(cfg.REDIS_URL);
let organisationId: string;
const scopedWorker = (provider?: ModelProvider) => createWorker(db, provider, undefined, { organisationId });
const app = createApp(cfg, { db, redis }, { namespace: slug, maxAttempts: 30 });
let cookie: string;
let otherCookie: string;

async function signIn(email: string) {
  const response = await request(app).post('/api/v1/auth/login').set('Origin', origin).send({ email, password }).expect(200);
  return response.header['set-cookie']?.[0]?.split(';')[0] ?? '';
}

beforeAll(async () => {
  if (redis.status !== 'ready') await once(redis, 'ready');
  const passwordHash = await hashPassword(password);
  const organisation = await db.organisation.create({ data: {
    slug, name: 'Synthetic workflow testing', memberships: { create: [primaryEmail, otherEmail].map(email => ({
      role: 'REQUESTER', user: { create: { email, passwordHash, name: email } },
    })) },
  } });
  organisationId = organisation.id;
  [cookie, otherCookie] = await Promise.all([signIn(primaryEmail), signIn(otherEmail)]);
});

afterAll(async () => {
  try {
    await db.organisation.deleteMany({ where: { slug } });
    await db.user.deleteMany({ where: { email: { in: [primaryEmail, otherEmail] } } });
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});

function submit(content: string, key = randomUUID(), session = cookie) {
  return request(app).post('/api/v1/requests').set('Origin', origin).set('Cookie', session).set('Idempotency-Key', key).send({ content });
}

function reply(path: string, content: string, revision: number, key = randomUUID(), session = cookie) {
  return request(app).post(path).set('Origin', origin).set('Cookie', session).set('Idempotency-Key', key).send({ content, revision });
}

function details(id: string, session = cookie) {
  return request(app).get(`/api/v1/requests/${id}`).set('Cookie', session);
}

function scripted(...steps: ((context: DecisionContext, input: ModelInput) => unknown)[]) {
  const generate = vi.fn(async (input: ModelInput) => {
    const step = steps.shift();
    if (!step) throw new Error('Unexpected model call');
    return { output: { action: step(JSON.parse(input.context), input) }, usage: { inputTokens: 11, outputTokens: 8 } };
  });
  const provider: ModelProvider = { name: 'scripted-model', generate };
  return { provider, generate };
}

const ready = () => ({ type: 'ready', notes: [], summary: null });
const classify = (ctx: DecisionContext, category: string) => ({
  type: 'classify', category, confidence: 0.84, rationale: 'Classification follows the latest observed behavior.',
  evidenceIds: [ctx.messages.filter(message => message.speaker === 'HUMAN').at(-1)!.id], unresolvedSlots: [],
  canonicalRequestId: null, nextAction: 'Review the recorded evidence.',
});

describe('persistent request workflows', () => {
  it('asks contextual questions, resumes across worker instances and conversations, and revises classifications', async () => {
    const submitted = await submit('Yesterday’s membership totals changed unexpectedly.').expect(202);
    const id: string = submitted.body.data.id;
    const discovery = scripted(ctx => ({
      type: 'ask', slot: 'effective_date', question: 'Which report date and reporting period did you compare?',
      contradictionSourceIds: [], notes: [{
        kind: 'FACT', slot: 'affected_report', value: 'Membership totals', sourceId: ctx.messages[0]!.id,
      }], summary: 'The requester reported changed membership totals.',
    }));
    const worker = scopedWorker(discovery.provider);
    await expect.poll(() => worker.tick(), { timeout: 2000 }).toBe(true);
    expect(await worker.tick()).toBe(false);
    expect(discovery.generate).toHaveBeenCalledOnce();
    const waiting = (await details(id).expect(200)).body.data;
    expect(waiting.status).toBe('AWAITING_INFORMATION');
    expect(waiting.messages[1].content).toContain('reporting period');

    const appended = await reply(`/api/v1/requests/${id}/conversations`, 'March 31 for the same time range. I expected 24 but saw 30.', 1).expect(202);
    const investigation = scripted(ctx => {
      expect(ctx.messages.map(message => message.content)).toEqual([
        'Yesterday’s membership totals changed unexpectedly.',
        'Which report date and reporting period did you compare?',
        'March 31 for the same time range. I expected 24 but saw 30.',
      ]);
      expect(ctx.notes).toEqual(expect.arrayContaining([expect.objectContaining({ value: 'Membership totals' })]));
      return {
        type: 'ready', summary: null, notes: [{
          kind: 'FACT', slot: 'effective_date', value: 'March 31', sourceId: ctx.messages.at(-1)!.id,
        }],
      };
    }, ctx => classify(ctx, 'BUG'));
    const resumed = scopedWorker(investigation.provider);
    await expect.poll(() => resumed.tick(), { timeout: 2000 }).toBe(true);
    await expect.poll(() => resumed.tick(), { timeout: 2000 }).toBe(true);
    const classified = (await details(id).expect(200)).body.data;
    expect(classified).toMatchObject({ revision: 2, status: 'INVESTIGATING' });
    expect(classified.conversations).toHaveLength(2);
    expect(classified.classifications[0].category).toBe('BUG');

    await reply(`/api/v1/conversations/${appended.body.data.conversationId}/messages`,
      'Operations confirmed a scheduled policy change included the six provisional members.', 2).expect(202);
    const reclassification = scripted(ready, ctx => {
      expect(ctx.priorClassification?.category).toBe('BUG');
      expect(ctx.notes.some(note => note.value === 'March 31')).toBe(true);
      return classify(ctx, 'CONFIGURATION_OR_OPERATIONAL_ISSUE');
    });
    const reviser = scopedWorker(reclassification.provider);
    await expect.poll(() => reviser.tick(), { timeout: 2000 }).toBe(true);
    await expect.poll(() => reviser.tick(), { timeout: 2000 }).toBe(true);
    const revised = (await details(id).expect(200)).body.data;
    expect(revised.classifications.map((item: { category: string }) => item.category))
      .toEqual(['CONFIGURATION_OR_OPERATIONAL_ISSUE', 'BUG']);
    expect(revised.messages.filter((message: { speaker: string }) => message.speaker === 'ASSISTANT')).toHaveLength(1);
  });

  it('authorizes related-request evidence, hides other owners, and lets the model select a product handoff', async () => {
    const other = (await submit('A different owner’s private request.', randomUUID(), otherCookie).expect(202)).body.data;
    const unavailable = scopedWorker();
    await unavailable.tick();
    await details(other.id).expect(404);
    await reply(`/api/v1/conversations/${other.conversationId}/messages`, 'An unauthorized reply', 1).expect(404);

    const product = (await submit('Reviewers need a way to save draft roster changes.').expect(202)).body.data;
    const decisions = scripted(ready, () => ({ type: 'call_tool', name: 'list_related_requests', input: { limit: 5 } }), ctx => {
      const candidates = ctx.toolEvidence?.output.candidates ?? [];
      expect(candidates.length).toBeGreaterThan(0);
      expect(candidates.some(candidate => candidate.id === other.id || candidate.id === product.id)).toBe(false);
      return classify(ctx, 'NEW_FEATURE');
    });
    const worker = scopedWorker(decisions.provider);
    for (let i = 0; i < 3; i++) await expect.poll(() => worker.tick(), { timeout: 2000 }).toBe(true);
    const result = (await details(product.id).expect(200)).body.data;
    expect(result).toMatchObject({ status: 'DRAFTING_PRD', classifications: [{ category: 'NEW_FEATURE' }] });
    expect(await db.workEvent.count({ where: { requestId: product.id, kind: 'TOOL' } })).toBe(1);
  });

  it('deduplicates intake and replies and rejects a stale revision', async () => {
    const key = randomUUID();
    const input = 'An unexpected report column disappeared.';
    const first = (await submit(input, key).expect(202)).body.data;
    const replay = (await submit(input, key).expect(200)).body.data;
    expect(replay).toEqual(first);
    await submit('Different input', key).expect(409);
    const path = `/api/v1/conversations/${first.conversationId}/messages`;
    const replyKey = randomUUID();
    const body = 'The column is visible to the manager.';
    await reply(path, body, 1, replyKey).expect(202);
    await reply(path, body, 1, replyKey).expect(200);
    await reply(path, 'Another stale reply', 1).expect(409);
    const detail = (await details(first.id).expect(200)).body.data;
    expect(detail.messages).toHaveLength(2);
    expect(await db.agentJob.count({ where: { requestId: first.id, status: 'QUEUED' } })).toBe(1);
    await scopedWorker().tick();
  });

  it('feeds a denied tool verdict back into the next decision without exposing tool evidence', async () => {
    const submitted = (await submit('A recurring difference in a results export.').expect(202)).body.data;
    const decisions = scripted(ready, () => ({ type: 'call_tool', name: 'unregistered_read', input: { limit: 2 } }), ctx => {
      expect(ctx).toMatchObject({ toolAttempted: true, toolFailure: 'TOOL_UNAVAILABLE', toolEvidence: null });
      return classify(ctx, 'PENDING_INVESTIGATION');
    });
    const worker = scopedWorker(decisions.provider);
    for (let i = 0; i < 3; i++) await expect.poll(() => worker.tick(), { timeout: 2000 }).toBe(true);
    const result = (await details(submitted.id).expect(200)).body.data;
    expect(result).toMatchObject({ status: 'INVESTIGATING', classifications: [{ category: 'PENDING_INVESTIGATION' }] });
  });

  it('reclaims an expired job and escalates an unconfigured provider without writing a fake answer', async () => {
    const data = (await submit('This request will exercise lease recovery only.').expect(202)).body.data;
    let old: Awaited<ReturnType<typeof claimJob>>;
    await expect.poll(async () => {
      old ??= await claimJob(db, organisationId);
      return old?.requestId;
    }, { timeout: 2000 }).toBe(data.id);
    await db.agentJob.update({ where: { id: old!.id }, data: { leaseUntil: new Date(0) } });
    await scopedWorker().tick();
    const result = (await details(data.id).expect(200)).body.data;
    expect(result).toMatchObject({ status: 'ESCALATED', lastFailure: 'MODEL_NOT_CONFIGURED' });
    expect(result.messages).toHaveLength(1);
    expect(await db.workEvent.count({ where: { requestId: data.id, kind: 'MODEL' } })).toBe(0);
  });

  it('discards a model result for a superseded revision', async () => {
    const data = (await submit('Initial symptom before the requester adds context.').expect(202)).body.data;
    let signalStarted!: () => void;
    let releaseProvider!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const released = new Promise<void>(resolve => { releaseProvider = resolve; });
    const worker = scopedWorker({ name: 'delayed-test', async generate() {
      signalStarted();
      await released;
      return { output: { action: ready() } };
    } });
    const pending = worker.tick();
    await started;
    try {
      await reply(`/api/v1/conversations/${data.conversationId}/messages`, 'New information changes the scope.', 1).expect(202);
    } finally {
      releaseProvider();
      await pending;
    }
    const fresh = (await details(data.id).expect(200)).body.data;
    expect(fresh).toMatchObject({ revision: 2, status: 'GATHERING_CONTEXT', classifications: [] });
    expect(await db.workEvent.count({ where: { requestId: data.id, revision: 1, kind: 'DECISION' } })).toBe(0);
    await scopedWorker().tick();
  });

  it('persists provider retry backoff and can resume in a fresh worker', async () => {
    const data = (await submit('The exports page stopped loading while the worker was rate limited.').expect(202)).body.data;
    const transient = scopedWorker({ name: 'rate-limit-test', async generate() {
      throw new ProviderFailure('MODEL_UNAVAILABLE', true, 45_000);
    } });
    const before = Date.now();
    expect(await transient.tick()).toBe(true);
    const job = await db.agentJob.findFirstOrThrow({ where: { requestId: data.id, status: 'QUEUED' } });
    expect(job.availableAt.getTime()).toBeGreaterThanOrEqual(before + 44_000);
    const restarted = scopedWorker(scripted(ready).provider);
    expect(await restarted.tick()).toBe(false);
    await db.agentJob.update({ where: { id: job.id }, data: { availableAt: new Date(0) } });
    expect(await restarted.tick()).toBe(true);
    expect((await details(data.id).expect(200)).body.data.status).toBe('CLASSIFYING');
    await scopedWorker().tick();
  });

  it('bounds transient provider retries and records the failure', async () => {
    const data = (await submit('A report from a worker that may lose its provider connection.').expect(202)).body.data;
    const generate = vi.fn(async () => { throw new ProviderFailure('MODEL_UNAVAILABLE', true); });
    const worker = scopedWorker({ name: 'outage-test', generate });
    for (let i = 0; i < 3; i++) {
      await expect.poll(() => worker.tick(), { timeout: 2000 }).toBe(true);
      await db.agentJob.updateMany({ where: { requestId: data.id, status: 'QUEUED' }, data: { availableAt: new Date(0) } });
    }
    expect(await worker.tick()).toBe(false);
    expect(generate).toHaveBeenCalledTimes(3);
    const result = (await details(data.id).expect(200)).body.data;
    expect(result).toMatchObject({ status: 'ESCALATED', lastFailure: 'MODEL_UNAVAILABLE' });
    expect(await db.workEvent.count({ where: { requestId: data.id, kind: 'RETRY' } })).toBe(2);
  });
});
