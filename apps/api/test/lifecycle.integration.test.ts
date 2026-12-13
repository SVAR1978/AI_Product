import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { DecisionContext, EmbeddingProvider, ModelProvider } from '@agent/ai';
import { knowledgeResults, type Role } from '@agent/contracts';
import { createDatabase } from '@agent/database';
import { hashPassword } from '@agent/database/passwords';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { claimMaintenance, createMaintenanceWorker } from '../src/background/worker.js';
import { readConfig } from '../src/config.js';
import { createRedis } from '../src/redis.js';
import { createWorker } from '../src/requests/jobs.js';

const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (dbUrl.pathname !== '/agent_test') throw new Error('Use the dedicated agent_test database.');
const run = randomUUID();
const slug = `lifecycle-${run}`;
const otherSlug = `other-${slug}`;
const origin = 'http://localhost:5173';
const password = 'synthetic phase five password';
const roles = { owner: 'REQUESTER', engineer: 'ENGINEER', reviewer: 'PRODUCT_MANAGER', admin: 'ADMIN', outsider: 'ADMIN' } satisfies Record<string, Role>;
type Actor = keyof typeof roles;
const email = (actor: Actor) => `${actor}-${run}@example.test`;
const cfg = readConfig({
  NODE_ENV: 'test', DATABASE_URL: dbUrl.href, REDIS_URL: process.env.REDIS_URL, ORG_SLUG: slug, WEB_ORIGIN: origin,
  JWT_SECRET: randomUUID(),
});
const db = createDatabase(cfg.DATABASE_URL);
const redis = createRedis(cfg.REDIS_URL);
const semantic: EmbeddingProvider = {
  model: 'fixture-embeddings-v1',
  async embed(texts) {
    return texts.map(text => {
      const direction = /dashboard|panel|totals|figures/i.test(text) ? 1
        : /oversight|gatekeepers|approval|authorisation|manager/i.test(text) ? 0 : 2;
      return Array.from({ length: 1536 }, (_, index) => index === direction ? 1 : 0);
    });
  },
};
const app = createApp(cfg, { db, redis, embeddings: semantic }, { namespace: slug, maxAttempts: 60 });
const otherApp = createApp({ ...cfg, ORG_SLUG: otherSlug }, { db, redis, embeddings: semantic }, { namespace: otherSlug, maxAttempts: 60 });
const cookies = {} as Record<Actor, string>;
let organisationId: string;
let ownerId: string;

beforeAll(async () => {
  if (redis.status !== 'ready') await once(redis, 'ready');
  const passwordHash = await hashPassword(password);
  for (const [name, actors] of [[slug, ['owner', 'engineer', 'reviewer', 'admin']], [otherSlug, ['outsider']]] as [string, Actor[]][]) {
    const organisation = await db.organisation.create({
      data: { slug: name, name, memberships: { create: actors.map(actor => ({
        role: roles[actor], user: { create: { email: email(actor), name: actor, passwordHash } },
      })) } }, include: { memberships: { include: { user: { select: { email: true } } } } },
    });
    if (name === slug) {
      organisationId = organisation.id;
      ownerId = organisation.memberships.find(row => row.user.email === email('owner'))!.userId;
    }
    for (const actor of actors) {
      const login = await request(actor === 'outsider' ? otherApp : app).post('/api/v1/auth/login').set('Origin', origin)
        .send({ email: email(actor), password }).expect(200);
      cookies[actor] = login.header['set-cookie']?.[0]?.split(';')[0] ?? '';
    }
  }
});

afterAll(async () => {
  try {
    await db.organisation.deleteMany({ where: { slug: { in: [slug, otherSlug] } } });
    await db.user.deleteMany({ where: { email: { in: (Object.keys(roles) as Actor[]).map(email) } } });
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});

function write(path: string, body: object, actor: Actor = 'owner', key = randomUUID()) {
  return request(actor === 'outsider' ? otherApp : app).post('/api/v1' + path)
    .set('Origin', origin).set('Cookie', cookies[actor]).set('Idempotency-Key', key).send(body);
}
function read(path: string, actor: Actor = 'owner') {
  return request(actor === 'outsider' ? otherApp : app).get('/api/v1' + path).set('Cookie', cookies[actor]);
}
const path = (id: string) => `/workflow/requests/${id}`;
const payload = (key: string, content: string, kind = 'POLICY') => ({
  key, title: `Policy ${key}`, kind, content, sourceUrl: 'https://example.test/internal/policy',
});
const find = (query: string, actor: Actor = 'owner') => read('/knowledge/search?' + new URLSearchParams({ query }), actor);

async function maintenanceTick(worker = createMaintenanceWorker(db, semantic)) {
  await expect.poll(() => worker.tick(), { timeout: 2200 }).toBe(true);
}

describe('Phase 5 with PostgreSQL, pgvector and Redis', () => {
  it('indexes semantic vectors, versions documents, and attributes scoped current and historical sources', async () => {
    const text = 'A regional manager authorises reconciled exports. Maintain a written decision record.';
    await write('/knowledge/documents', payload('report-review', text)).expect(403);
    const first = (await write('/knowledge/documents', payload('report-review', text), 'admin').expect(202)).body.data;
    const replay = (await write('/knowledge/documents', payload('report-review', text), 'admin').expect(200)).body.data;
    expect(replay.versionId).toBe(first.versionId);
    await write('/knowledge/documents', payload('other-tenant', 'A delegated manager signs a private external reconciliation.', 'POLICY'), 'outsider').expect(202);
    await write('/knowledge/documents', payload('garden', 'Seasonal horticulture notes and seed storage instructions.', 'GENERAL'), 'admin').expect(202);
    for (let i = 0; i < 3; i++) await maintenanceTick();
    const ranked = knowledgeResults.parse((await find('Who are the gatekeepers?').expect(200)).body.data);
    expect(ranked[0]).toMatchObject({
      versionId: first.versionId, documentId: first.documentId, mode: 'semantic', score: 1, excerpt: text, offset: 0,
      sourceUrl: 'https://example.test/internal/policy',
    });
    expect(ranked.some(hit => hit.excerpt.includes('private external'))).toBe(false);
    await read(`/knowledge/versions/${first.versionId}`, 'outsider').expect(404);
    const second = (await write('/knowledge/documents', payload('report-review',
      'A central approver and regional manager authorise reconciled exports.'), 'admin').expect(202)).body.data;
    expect(second.version).toBe(2);
    await maintenanceTick();
    const current = knowledgeResults.parse((await read('/knowledge/search?query=oversight&kind=POLICY').expect(200)).body.data);
    expect(current.map(hit => hit.versionId)).toEqual([second.versionId]);
    expect((await read(`/knowledge/versions/${first.versionId}`).expect(200)).body.data).toMatchObject({ current: false, content: text });
  });

  it('resumes an expired index lease, retries transient errors and publishes lexical results on terminal credential failure', async () => {
    const input = (await write('/knowledge/documents', payload('retry-index', 'Incident recovery handbook contains reconciliation guidance.'), 'admin').expect(202)).body.data;
    const embed = vi.fn<EmbeddingProvider['embed']>()
      .mockRejectedValueOnce(new Error('EMBEDDING_UNAVAILABLE')).mockImplementation(semantic.embed);
    const first = createMaintenanceWorker(db, { model: 'fixture-retry', embed });
    await maintenanceTick(first);
    let job = await db.maintenanceJob.findFirstOrThrow({ where: { subjectId: input.versionId, kind: 'INDEX_KNOWLEDGE' } });
    expect(job).toMatchObject({ status: 'QUEUED', attempts: 1, lastError: 'EMBEDDING_UNAVAILABLE' });
    await db.maintenanceJob.update({ where: { id: job.id }, data: { availableAt: new Date(0) } });
    const interrupted = await claimMaintenance(db);
    expect(interrupted).toMatchObject({ id: job.id, attempts: 2 });
    await db.maintenanceJob.update({ where: { id: job.id }, data: { leaseUntil: new Date(0) } });
    await maintenanceTick(createMaintenanceWorker(db, { model: 'fixture-retry', embed }));
    job = await db.maintenanceJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(job).toMatchObject({ status: 'DONE', attempts: 3, leaseToken: null });
    expect(await db.knowledgeChunk.count({ where: { versionId: input.versionId } })).toBe(1);
    expect(embed).toHaveBeenCalledTimes(2);

    const fallback = (await write('/knowledge/documents', payload('no-credential', 'Emergency outage procedure explains notification rotation.'), 'admin').expect(202)).body.data;
    await maintenanceTick(createMaintenanceWorker(db, { model: 'invalid-provider', async embed() { throw new Error('EMBEDDING_AUTH_FAILED'); } }));
    expect(await db.maintenanceJob.findFirst({ where: { subjectId: fallback.versionId } })).toMatchObject({
      status: 'FAILED', lastError: 'EMBEDDING_AUTH_FAILED', attempts: 1,
    });
    const lexicalApi = createApp(cfg, { db, redis }, { namespace: slug, maxAttempts: 60 });
    const hits = await request(lexicalApi).get('/api/v1/knowledge/search?query=rotation').set('Cookie', cookies.owner).expect(200);
    expect(hits.body.data[0]).toMatchObject({ mode: 'lexical', versionId: fallback.versionId });
    const mixed = knowledgeResults.parse((await find('rotation').expect(200)).body.data);
    expect(mixed).toEqual(expect.arrayContaining([expect.objectContaining({ mode: 'lexical', versionId: fallback.versionId })]));
  });

  it('grounds a duplicate candidate through real semantic tools and requester validation', async () => {
    const canonical = await db.workRequest.create({ data: {
      organisationId, ownerId, title: 'Collection dashboard totals are wrong', intakeKey: randomUUID(),
      intakeHash: 'canonical fixture', status: 'ESCALATED',
    } });
    const unrelated = await db.workRequest.create({ data: {
      organisationId, ownerId, title: 'Unrelated horticulture question', intakeKey: randomUUID(),
      intakeHash: 'unrelated fixture', status: 'ESCALATED',
    } });
    const submitted = (await write('/requests', { content: 'The collections panel shows incorrect figures for the same report.' }).expect(202)).body.data;
    const model: ModelProvider = {
      name: 'scripted-phase-five-decisions',
      async generate({ context }) {
        const state = JSON.parse(context) as DecisionContext;
        if (state.phase === 'GATHERING_CONTEXT') return { output: { action: { type: 'ready', notes: [], summary: null } } };
        if (!state.knowledge?.attempted) return { output: { action: {
          type: 'call_tool', name: 'search_knowledge', input: { query: 'manager approval', kind: 'POLICY', limit: 3 },
        } } };
        if (!state.toolAttempted) return { output: { action: { type: 'call_tool', name: 'list_related_requests', input: { limit: 5 } } } };
        expect(state.knowledge.hits[0]).toMatchObject({ mode: 'semantic' });
        expect(state.toolEvidence?.output.candidates[0]).toMatchObject({ id: canonical.id, score: 1 });
        return { output: { action: {
          type: 'classify', category: 'DUPLICATE', confidence: 0.8, rationale: 'Both reports describe incorrect totals in the same collection dashboard.',
          evidenceIds: [state.messages[0]!.id, state.toolEvidence!.id, state.knowledge.hits[0]!.chunkId],
          unresolvedSlots: [], nextAction: 'Confirm the canonical request.', canonicalRequestId: canonical.id,
        } } };
      },
    };
    const worker = createWorker(db, model, undefined, { lifecycle: true, embeddings: semantic, organisationId });
    for (let i = 0; i < 4; i++) await expect.poll(() => worker.tick(), { timeout: 2200 }).toBe(true);
    const review = (await read(`/requests/${submitted.id}`).expect(200)).body.data;
    expect(review).toMatchObject({ status: 'VALIDATING', classifications: [{ canonicalRequestId: canonical.id }] });
    expect(review.knowledge[0].versionId).toBeDefined();
    const proof = (await write(path(submitted.id) + '/validate', { revision: 1 }).expect(200)).body.data;
    expect(proof.kind).toBe('DUPLICATE');
    await write(path(submitted.id) + '/resolve', { revision: 1, resolutionId: proof.id, digest: proof.digest,
      reason: 'I confirmed the canonical request covers the same reported behavior.' }).expect(200);
    expect(await db.workRequest.findUnique({ where: { id: unrelated.id }, select: { status: true } })).toEqual({ status: 'ESCALATED' });
  });

  it('tracks ownership, ticket dependencies, evidence revisions, reviewed feedback, reminders and reopening', async () => {
    const row = await db.workRequest.create({ data: {
      organisationId, ownerId, title: 'Report delivery tracking', intakeKey: randomUUID(), intakeHash: 'delivery fixture', status: 'TRACKING_DELIVERY',
    } });
    const conversation = await db.conversation.create({ data: { requestId: row.id } });
    const doc = await db.productDocument.create({ data: { requestId: row.id } });
    const version = await db.prdVersion.create({ data: {
      documentId: doc.id, version: 1, revision: 1, digest: 'a'.repeat(64), content: {}, requirements: [],
      decision: { create: { approved: true, decidedBy: ownerId, reviewerName: 'Synthetic Reviewer', reason: 'Seed an approved delivery fixture.' } },
    } });
    const ticketData = { versionId: version.id, title: 'Delivery work', description: 'Deliver the reviewed capability.',
      userStory: 'As an operator I can use the workflow.', acceptanceCriteria: ['Verify the approved result.'], priority: 'HIGH' };
    const prerequisite = await db.engineeringTicket.create({ data: { ...ticketData, requirementKey: 'backend', dependencyKeys: [] } });
    const dependent = await db.engineeringTicket.create({ data: { ...ticketData, requirementKey: 'client', dependencyKeys: ['backend'] } });
    await read(path(row.id), 'engineer').expect(404);
    await write(path(row.id) + '/assignment', { revision: 1, email: email('engineer') }).expect(200);
    expect((await read(path(row.id), 'engineer').expect(200)).body.data.assignee.email).toBe(email('engineer'));
    await read(path(row.id), 'outsider').expect(404);

    function ticket(id: string, revision: number, status: string, evidence: string | null = null, blocker: string | null = null, actor: Actor = 'engineer') {
      return write(path(row.id) + `/tickets/${id}`, { revision, status, evidence, blocker }, actor);
    }
    await write(path(row.id) + '/validate', { revision: 1 }).expect(409);
    await ticket(prerequisite.id, 1, 'DONE', null).expect(400);
    await ticket(dependent.id, 1, 'DONE', 'Client walkthrough matched acceptance.', null).expect(409);
    await ticket(prerequisite.id, 1, 'BLOCKED', null, 'Waiting for account access.').expect(200);
    await ticket(prerequisite.id, 2, 'DONE', 'Backend checks confirmed accepted data.').expect(200);
    await ticket(dependent.id, 1, 'DONE', 'Browser walkthrough met the reviewed acceptance.').expect(200);
    const proof = (await write(path(row.id) + '/validate', { revision: 1 }).expect(200)).body.data;
    await ticket(dependent.id, 2, 'DONE', 'Updated verification includes an empty dataset.').expect(200);
    await write(path(row.id) + '/resolve', { revision: 1, resolutionId: proof.id, digest: proof.digest,
      reason: 'I confirmed the delivered outcome.' }).expect(409);
    const fresh = (await write(path(row.id) + '/validate', { revision: 1 }).expect(200)).body.data;
    const manual = (await write(path(row.id) + '/follow-ups', { revision: 1,
      dueAt: new Date(Date.now() + 1200).toISOString(), reason: 'Check the delivered report with the requester.' }).expect(202)).body.data;
    const job = await db.maintenanceJob.findFirstOrThrow({ where: { subjectId: manual.id, kind: 'SEND_FOLLOW_UP' } });
    await db.maintenanceJob.update({ where: { id: job.id }, data: { availableAt: new Date(0) } });
    const interrupted = await claimMaintenance(db);
    expect(interrupted?.id).toBe(job.id);
    await db.maintenanceJob.update({ where: { id: job.id }, data: { leaseUntil: new Date(0) } });
    await maintenanceTick(createMaintenanceWorker(db, semantic));
    const notifications = (await read('/notifications').expect(200)).body.data;
    expect(notifications).toHaveLength(1);
    await write(`/notifications/${notifications[0].id}/read`, {}).expect(200);
    expect((await read('/notifications', 'engineer').expect(200)).body.data).toEqual([]);
    await db.maintenanceJob.update({ where: { id: job.id }, data: { status: 'QUEUED', availableAt: new Date(0) } });
    await maintenanceTick();
    expect(await db.notification.count({ where: { jobId: job.id } })).toBe(1);

    await write(path(row.id) + '/resolve', { revision: 1, resolutionId: fresh.id, digest: fresh.digest, reason: 'I confirmed the updated report result.' }).expect(200);
    await write(`/conversations/${conversation.id}/messages`, { revision: 1, content: 'This requires explicit reopening.' }).expect(409);
    const feedback = (await write(path(row.id) + '/feedback', { revision: 1,
      message: 'Please preserve this clarification about reconciliation visibility.' }).expect(202)).body.data;
    const unreviewed = await db.knowledgeVersion.count({ where: { sourceFeedbackId: feedback.id } });
    expect(unreviewed).toBe(0);
    await write(`/workflow/feedback/${feedback.id}/review`, { decision: 'approve', reason: 'Verified.' }).expect(403);
    await write(`/workflow/feedback/${feedback.id}/review`, { decision: 'approve', reason: 'Verified the correction against the delivered report.' }, 'reviewer').expect(200);
    await maintenanceTick();
    const sourced = knowledgeResults.parse((await read('/knowledge/search?query=visibility&kind=REVIEWED_FEEDBACK').expect(200)).body.data);
    expect(sourced[0]).toMatchObject({ kind: 'REVIEWED_FEEDBACK', feedbackId: feedback.id });
    const opened = (await write(path(row.id) + '/reopen', { revision: 1, reason: 'The subsequent month surfaced a missing category.' }).expect(202)).body.data;
    expect(opened).toEqual({ status: 'DRAFTING_PRD', revision: 2 });
    expect(await db.agentJob.count({ where: { requestId: row.id, revision: 2, status: 'QUEUED' } })).toBe(1);
    expect(await db.resolutionRecord.findUnique({ where: { id: fresh.id } })).toMatchObject({ revision: 1, confirmedBy: ownerId });
    expect(await db.requestFeedback.findUnique({ where: { id: feedback.id } })).toMatchObject({ resolutionId: fresh.id, status: 'APPROVED' });
    await ticket(dependent.id, 3, 'DONE', 'Historical ticket stays historical.').expect(409);
    // Disarm only this intentionally paused fixture, without changing its durable workflow state.
    await db.agentJob.updateMany({ where: { requestId: row.id, revision: 2 }, data: { status: 'DONE' } });
    console.info('Phase 5 workflow audit', JSON.stringify({
      completedTickets: 2, staleValidationRejected: true, notificationCount: 1, confirmedResolutionPreserved: true,
      reviewedFeedbackCited: true, reopenedRevision: opened.revision,
    }));
  }, 30_000);
});
