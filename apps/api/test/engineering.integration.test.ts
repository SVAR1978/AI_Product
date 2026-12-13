import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { testReport, workDetailSchema } from '@agent/contracts';
import type { DecisionContext, ModelProvider } from '@agent/ai';
import { createDatabase } from '@agent/database';
import { hashPassword } from '@agent/database/passwords';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createSandbox } from '../../sandbox/src/app.js';
import { collectionRepository, initializeCollection, sandboxAssets, sha } from '../../sandbox/src/collection.js';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { collectionServices } from '../src/engineering/sandbox.js';
import { createRedis } from '../src/redis.js';
import { createWorker } from '../src/requests/jobs.js';

const testUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (testUrl.pathname !== '/agent_test') throw new Error('Use the dedicated agent_test database.');
const sandboxUrl = new URL(process.env.SANDBOX_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (sandboxUrl.pathname !== '/collection_sandbox' || !['localhost', '127.0.0.1'].includes(sandboxUrl.hostname)) {
  throw new Error('Use the dedicated loopback collection_sandbox database.');
}

const slug = `engineering-${randomUUID()}`;
const owner = `owner-${slug}@example.test`;
const engineer = `reviewer-${slug}@example.test`;
const password = 'synthetic engineering test password';
const origin = 'http://localhost:5173';
const config = readConfig({
  NODE_ENV: 'test', DATABASE_URL: testUrl.href, REDIS_URL: process.env.REDIS_URL, ORG_SLUG: slug,
  WEB_ORIGIN: origin, JWT_SECRET: randomUUID(),
});
const db = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const pool = new pg.Pool({ connectionString: sandboxUrl.href });
const platform = createApp(config, { db, redis }, { namespace: slug, maxAttempts: 30 });
let server: Server;
let address: string;
let organisationId: string;
let ownerCookie: string;
let engineerCookie: string;

async function login(email: string) {
  const response = await request(platform).post('/api/v1/auth/login').set('Origin', origin).send({ email, password }).expect(200);
  return response.header['set-cookie']?.[0]?.split(';')[0] ?? '';
}

beforeAll(async () => {
  if (redis.status !== 'ready') await once(redis, 'ready');
  const passwordHash = await hashPassword(password);
  const organisation = await db.organisation.create({ data: { slug, name: 'Synthetic investigation test', memberships: { create: [
    { role: 'REQUESTER', user: { create: { email: owner, name: 'Requester', passwordHash } } },
    { role: 'ENGINEER', user: { create: { email: engineer, name: 'Engineer', passwordHash } } },
  ] } } });
  organisationId = organisation.id;
  await initializeCollection(pool);
  const sandbox = createSandbox(() => pool.query('SELECT 1'), collectionRepository(pool, await sandboxAssets()));
  server = sandbox.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const listener = server.address();
  if (!listener || typeof listener === 'string') throw new Error('Sandbox did not bind locally.');
  address = `http://127.0.0.1:${listener.port}`;
  [ownerCookie, engineerCookie] = await Promise.all([login(owner), login(engineer)]);
});

afterAll(async () => {
  try {
    await db.organisation.deleteMany({ where: { slug } });
    await db.user.deleteMany({ where: { email: { in: [owner, engineer] } } });
  } finally {
    server?.close();
    redis.disconnect();
    await db.$disconnect();
    await pool.end();
  }
});

type Rule = { includePending: boolean; identity: 'row' | 'amount' | 'transfer' };
function operator(date: string, candidates: Rule[]) {
  const provider: ModelProvider = {
    name: 'scripted-engineering-decisions',
    async generate({ context }) {
      const input = JSON.parse(context) as DecisionContext;
      if (input.phase === 'GATHERING_CONTEXT') return { output: { action: { type: 'ready', notes: [], summary: null } } };
      if (input.phase === 'CLASSIFYING') return { output: { action: {
        type: 'classify', category: 'BUG', confidence: 0.9, rationale: 'The reported collection total exceeds the stated expectation.',
        evidenceIds: [input.messages[0]!.id], canonicalRequestId: null, unresolvedSlots: [], nextAction: 'Reproduce the synthetic totals.',
      } } };
      const engineering = input.engineering!;
      const inspections = [
        ['reproduce_collection', { date }],
        ['read_collection_records', { date }],
        ['read_collection_logs', { date }],
        ['read_collection_source', {}],
      ] as const;
      const next = inspections.find(([name]) => !engineering.attemptedTools.includes(name));
      if (next) return { output: { action: { type: 'call_tool', name: next[0], input: next[1] } } };
      const repro = engineering.evidence.find(point => point.name === 'reproduce_collection')!;
      const latest = engineering.tests[0];
      if (latest) expect(testReport.parse(latest.report).tests.some(check => !check.passed)).toBe(true);
      return { output: { action: {
        type: 'propose_collection_patch',
        rule: candidates.shift(),
        reproductionId: repro.id,
        hypothesis: latest
          ? 'The preceding correction left repeated posted transfers. Test a revised grouping rule against both seeded dates.'
          : 'Pending rows and repeated posted transfer imports inflate the dashboard because it counts individual payment rows.',
        evidenceIds: [...engineering.evidence.map(point => point.id), ...(latest ? [latest.id] : [])],
      } } };
    },
  };
  return createWorker(db, provider, collectionServices(address), { organisationId });
}

async function start(date: string, observed: number, expected: number) {
  const response = await request(platform).post('/api/v1/requests').set('Origin', origin).set('Cookie', ownerCookie)
    .set('Idempotency-Key', randomUUID()).send({ content: `Collection dashboard on ${date} shows ${observed}. Expected ${expected} minor units.` }).expect(202);
  return String(response.body.data.id);
}

async function detail(id: string, cookie = ownerCookie) {
  const response = await request(platform).get(`/api/v1/requests/${id}`).set('Cookie', cookie).expect(200);
  return workDetailSchema.parse(response.body.data);
}

function decide(id: string, patch: { id: string; digest: string; revision: number }, cookie = engineerCookie) {
  return request(platform).post(`/api/v1/requests/${id}/patches/${patch.id}/decision`)
    .set('Origin', origin).set('Cookie', cookie).send({ digest: patch.digest, revision: patch.revision, decision: 'approve' });
}

async function drain(worker: ReturnType<typeof operator>) {
  for (let step = 0; step < 14; step++) {
    const queued = await db.agentJob.count({ where: { status: { not: 'DONE' }, request: { organisationId } } });
    if (!queued) return;
    await expect.poll(() => worker.tick(), { timeout: 2500 }).toBe(true);
  }
  throw new Error('Workflow did not reach a durable pause.');
}

it('investigates through the real sandbox, enforces exact approval and verifies an isolated fix', async () => {
  const worker = operator('2026-03-31', [{ includePending: false, identity: 'transfer' }]);
  const id = await start('2026-03-31', 3800, 2200);
  await drain(worker);
  const proposed = await detail(id);
  expect(proposed.status).toBe('AWAITING_PATCH_APPROVAL');
  const patch = proposed.patches[0]!;
  expect(patch.observation).toMatchObject({ transactions: 4, paidMinor: 3800, expected: { transactions: 2, paidMinor: 2200 } });
  expect(proposed.engineering).toHaveLength(4);
  expect(patch.report).toBeNull();
  await decide(id, patch, ownerCookie).expect(403);
  await decide(id, { ...patch, digest: '0'.repeat(64) }).expect(409);
  await decide(id, patch).expect(202);
  await drain(worker);
  const verified = await detail(id, engineerCookie);
  const result = verified.patches[0]!.report!;
  expect(verified.status).toBe('AWAITING_REVIEW');
  expect(result.exitCode).toBe(0);
  expect(result.baseline[0]).toMatchObject({ passed: false, actual: { paidMinor: 3800 }, expected: { paidMinor: 2200 } });
  expect(result.tests[0]).toMatchObject({ passed: true, actual: { paidMinor: 2200 } });
  expect(result.tests.every(check => check.passed)).toBe(true);
  expect(result.baselineAfterDigest).toBe(result.sourceDigest);
  expect(verified.engineering.some(item => item.kind === 'REVIEW')).toBe(true);
  const live = await (await fetch(`${address}/api/v1/collections?date=2026-03-31`)).json();
  expect(live.data.paidMinor).toBe(3800);
  const history = await request(platform).get(`/api/v1/requests/${id}/tool-history`).set('Cookie', engineerCookie).expect(200);
  expect(history.body.data).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'TOOL', details: { name: 'reproduce_collection', status: 'ok', durationMs: expect.any(Number) } }),
    expect.objectContaining({ kind: 'TEST', details: { integrity: true, passed: true, exitCode: 0, durationMs: expect.any(Number) } }),
  ]));
  console.info('Verified collection run', JSON.stringify({ before: result.baseline[0]?.actual, candidate: result.tests[0]?.actual,
    assertionsPassed: result.tests.filter(test => test.passed).length, exit: result.exitCode, finalStatus: verified.status }));
}, 45_000);

it('records real assertion failures, revises once and escalates with the baseline untouched', async () => {
  const worker = operator('2026-04-01', [
    { includePending: false, identity: 'row' },
    { includePending: false, identity: 'amount' },
  ]);
  const id = await start('2026-04-01', 6000, 4000);
  const baselinePath = new URL('../../sandbox/engine/aggregation.mjs', import.meta.url);
  const before = sha(await readFile(baselinePath, 'utf8'));
  await drain(worker);
  const first = (await detail(id)).patches[0]!;
  await decide(id, first).expect(202);
  await drain(worker);
  const recovery = await detail(id);
  expect(recovery.status).toBe('AWAITING_PATCH_APPROVAL');
  expect(recovery.patches[0]).toMatchObject({ status: 'TEST_FAILED', report: { exitCode: 1 } });
  const failedEvent = await db.workEvent.findFirstOrThrow({ where: { requestId: id, kind: 'TEST' } });
  expect(recovery.patches[1]!.evidenceIds).toContain(failedEvent.id);
  await decide(id, recovery.patches[1]!).expect(202);
  await drain(worker);
  const escalated = await detail(id);
  expect(escalated).toMatchObject({ status: 'ESCALATED', lastFailure: 'PATCH_RECOVERY_EXHAUSTED' });
  expect(escalated.patches).toHaveLength(2);
  expect(escalated.patches.map(patch => patch.report?.exitCode)).toEqual([1, 1]);
  expect(escalated.patches.map(patch => patch.report?.tests[0]?.actual.paidMinor)).toEqual([6000, 2000]);
  expect(escalated.patches.every(patch => patch.report?.baselineAfterDigest === before)).toBe(true);
  expect(sha(await readFile(baselinePath, 'utf8'))).toBe(before);
  expect(escalated.engineering.some(item => item.kind === 'REVIEW')).toBe(false);
  console.info('Failed collection recovery', JSON.stringify({
    failures: escalated.patches.map(patch => ({ exit: patch.report?.exitCode, requested: patch.report?.tests[0] })),
    baselinePreserved: true, finalStatus: escalated.status,
  }));
}, 55_000);

it('serves actual synthetic policy and productivity records', async () => {
  const policy = await (await fetch(`${address}/api/v1/calling?localTime=19%3A00`)).json();
  expect(policy.data).toMatchObject({ localTime: '19:00', allowed: false, timezone: 'Asia/Kolkata' });
  const data = await (await fetch(`${address}/api/v1/directory`)).json();
  expect(data.data.agents).toHaveLength(2);
  expect(data.data.customers).toHaveLength(3);
});

function operationalProvider(failTransport: boolean): ModelProvider {
  return {
    name: 'scripted-policy-fault',
    async generate({ context }) {
      const input = JSON.parse(context) as DecisionContext;
      if (input.phase === 'GATHERING_CONTEXT') return { output: { action: { type: 'ready', notes: [], summary: null } } };
      if (input.phase === 'CLASSIFYING') return { output: { action: {
        type: 'classify', category: 'BUG', confidence: 0.6,
        rationale: 'The initial report appears to describe a call blocked unexpectedly.',
        evidenceIds: [input.messages[0]!.id], canonicalRequestId: null, unresolvedSlots: [],
        nextAction: 'Verify the calling policy and effective local time in the sandbox.',
      } } };
      const investigation = input.engineering!;
      if (!investigation.attemptedTools.length) {
        return { output: { action: { type: 'call_tool', name: 'inspect_calling_policy', input: { localTime: '19:00' } } } };
      }
      if (failTransport) {
        expect(investigation.evidence).toEqual([]);
        expect(investigation.toolFailures).toEqual([{ name: 'inspect_calling_policy', status: 'failed', code: 'TOOL_FAILED' }]);
        return { output: { action: {
          type: 'investigation_escalate', reason: 'The calling-policy endpoint returned TOOL_FAILED. Review the effective restriction when the sandbox is reachable.',
        } } };
      }
      return { output: { action: {
        type: 'confirm_operational_policy', evidenceId: investigation.evidence[0]?.id,
        rationale: 'The synthetic sandbox applies the approved 19:00 Asia/Kolkata restriction.',
      } } };
    },
  };
}

it('reclassifies an intentionally wrong bug assessment using real calling policy evidence', async () => {
  const response = await request(platform).post('/api/v1/requests').set('Origin', origin).set('Cookie', ownerCookie)
    .set('Idempotency-Key', randomUUID()).send({ content: 'A collections agent could not call at 19:00 Asia/Kolkata.' }).expect(202);
  const id: string = response.body.data.id;
  await drain(createWorker(db, operationalProvider(false), collectionServices(address), { organisationId }));
  const result = await detail(id);
  expect(result.status).toBe('VALIDATING');
  expect(result.classifications.map(item => item.category)).toEqual(['CONFIGURATION_OR_OPERATIONAL_ISSUE', 'BUG']);
  expect(result.patches).toEqual([]);
  expect(result.engineering[0]).toMatchObject({ payload: {
    name: 'inspect_calling_policy', status: 'ok', output: { allowed: false, timezone: 'Asia/Kolkata' },
  } });
});

it('gives a failed sandbox HTTP exchange to the next model step and escalates without fake evidence', async () => {
  const response = await request(platform).post('/api/v1/requests').set('Origin', origin).set('Cookie', ownerCookie)
    .set('Idempotency-Key', randomUUID()).send({ content: 'An agent reports an unexpected calling restriction.' }).expect(202);
  const id: string = response.body.data.id;
  const collection = collectionServices(address);
  await drain(createWorker(db, operationalProvider(true), {
    ...collection,
    // A real sandbox request to an unavailable endpoint produces a failed tool result.
    calling: collectionServices('http://127.0.0.1:0').calling,
  }, { organisationId }));
  const result = await detail(id);
  expect(result).toMatchObject({ status: 'ESCALATED', lastFailure: 'INVESTIGATION_ESCALATED', patches: [] });
  expect(result.failureReason).toContain('TOOL_FAILED');
  expect(result.engineering).toHaveLength(1);
  expect(result.engineering[0]).toMatchObject({ payload: {
    name: 'inspect_calling_policy', status: 'failed', code: 'TOOL_FAILED',
  } });
});
