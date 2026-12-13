import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createDatabase } from '@agent/database';
import { hashPassword } from '@agent/database/passwords';
import { historyResponse, overviewResponse, type Role } from '@agent/contracts';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { createRedis } from '../src/redis.js';

const testUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (testUrl.pathname !== '/agent_test') throw new Error('Use the dedicated agent_test database.');

const runId = randomUUID();
const slug = `integration-${runId}`;
const origin = 'http://localhost:5173';
const password = 'a disposable integration-test password';
const accounts = {
  REQUESTER: `requester-${runId}@example.test`,
  PRODUCT_MANAGER: `product-${runId}@example.test`,
  ENGINEER: `engineer-${runId}@example.test`,
  ADMIN: `admin-${runId}@example.test`,
} satisfies Record<Role, string>;
const outsideEmail = `outside-${runId}@example.test`;
const config = readConfig({
  NODE_ENV: 'test',
  WEB_ORIGIN: origin,
  DATABASE_URL: testUrl.href,
  REDIS_URL: process.env.REDIS_URL,
  ORG_SLUG: slug,
  JWT_SECRET: randomUUID(),
});
const db = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const app = createApp(config, { db, redis }, { namespace: slug, maxAttempts: 50 });

function login(role: Role) {
  return request(app).post('/api/v1/auth/login').set('Origin', origin)
    .send({ email: accounts[role], password });
}

function sessionCookie(response: Response) {
  const cookie = response.header['set-cookie'];
  if (!Array.isArray(cookie) || typeof cookie[0] !== 'string') {
    throw new Error('Login did not set a session cookie.');
  }
  return cookie[0].split(';')[0]!;
}

beforeAll(async () => {
  if (redis.status !== 'ready') await once(redis, 'ready');
  const passwordHash = await hashPassword(password);
  await db.organisation.create({
    data: {
      slug,
      name: 'Test collections',
      memberships: {
        create: Object.entries(accounts).map(([role, email]) => ({
          role: role as Role,
          user: { create: { email, name: role, passwordHash } },
        })),
      },
    },
  });
  await db.organisation.create({
    data: {
      slug: `${slug}-other`,
      name: 'Other organisation',
      memberships: { create: { role: 'ADMIN', user: { create: { email: outsideEmail, name: 'Other admin', passwordHash } } } },
    },
  });
});

afterAll(async () => {
  try {
    await db.organisation.deleteMany({ where: { slug: { in: [slug, `${slug}-other`] } } });
    await db.user.deleteMany({ where: { email: { in: [...Object.values(accounts), outsideEmail] } } });
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});

describe('Phase 1 API with PostgreSQL and Redis', () => {
  it('reports liveness and readiness without exposing connection details', async () => {
    await request(app).get('/api/v1/health/live').expect(200, { data: { status: 'ok' } });
    await request(app).get('/api/v1/health/ready').expect(200, { data: { status: 'ready' } });
  });

  it('rejects anonymous requests and includes a correlation ID', async () => {
    const result = await request(app).get('/api/v1/auth/me').expect(401);
    expect(result.body.requestId).toBe(result.header['x-request-id']);
    await request(app).get('/api/v1/users').expect(401);
  });

  it('rejects missing and off-origin authentication mutations', async () => {
    await request(app).post('/api/v1/auth/login').send({ email: accounts.ADMIN, password }).expect(403);
    const result = await request(app).post('/api/v1/auth/logout').set('Origin', 'https://other.example.test').expect(403);
    expect(result.body.error.code).toBe('ORIGIN_DENIED');
  });

  it('validates login inputs and returns the same failure for outside and wrong credentials', async () => {
    await request(app).post('/api/v1/auth/login').set('Origin', origin).send({ email: 'invalid' }).expect(400);
    const wrong = await request(app).post('/api/v1/auth/login').set('Origin', origin)
      .send({ email: accounts.ADMIN, password: 'wrong password' }).expect(401);
    const outside = await request(app).post('/api/v1/auth/login').set('Origin', origin)
      .send({ email: outsideEmail, password }).expect(401);
    expect(wrong.body.error).toEqual(outside.body.error);
  });

  it.each(['REQUESTER', 'PRODUCT_MANAGER', 'ENGINEER'] as const)(
    'authenticates %s and denies administrator directory access', async role => {
      const session = await login(role).expect(200);
      const cookie = sessionCookie(session);
      const profile = await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
      expect(profile.body.data).toMatchObject({ role, email: accounts[role] });
      await request(app).get('/api/v1/users').set('Cookie', cookie).expect(403);
    },
  );

  it('returns only scoped directory members and sets a private session cookie', async () => {
    const session = await login('ADMIN').expect(200);
    expect(session.header['set-cookie']?.[0]).toMatch(/HttpOnly.*SameSite=Lax/i);
    expect(session.body.data).toMatchObject({ role: 'ADMIN', email: accounts.ADMIN });
    expect(session.text).not.toContain('passwordHash');

    const cookie = sessionCookie(session);
    const directory = await request(app).get('/api/v1/users').set('Cookie', cookie).expect(200);
    // The scoped route must never include the fixture in the second organisation.
    expect(directory.body.data.map((user: { email: string }) => user.email).sort())
      .toEqual(Object.values(accounts).sort());
    expect(directory.text).not.toContain('passwordHash');
    expect(directory.header['cache-control']).toBe('no-store');
    await request(app).get('/api/v1/users?cursor=invalid').set('Cookie', cookie).expect(400);
  });

  it('scopes overview, tool history and paged audit data, and omits raw event payloads', async () => {
    const admin = sessionCookie(await login('ADMIN').expect(200));
    const requester = sessionCookie(await login('REQUESTER').expect(200));
    const members = await db.membership.findMany({
      where: { user: { email: { in: [accounts.REQUESTER, outsideEmail] } } }, include: { user: true },
    });
    const own = members.find(member => member.user.email === accounts.REQUESTER)!;
    const outside = members.find(member => member.user.email === outsideEmail)!;
    const createRequest = (member: typeof own) => db.workRequest.create({
      data: { organisationId: member.organisationId, ownerId: member.userId, title: 'Synthetic history',
        intakeKey: randomUUID(), intakeHash: 'fixture' },
    });
    const [visible, hidden] = await Promise.all([createRequest(own), createRequest(outside)]);
    const timestamp = new Date('2026-12-01T00:00:00.000Z');
    const tool = { kind: 'TOOL', payload: { name: 'read_policy', status: 'ok', output: 'Private fixture payload' }, createdAt: timestamp };
    await db.workEvent.createMany({ data: [
      ...Array.from({ length: 31 }, (_, step) => ({ ...tool, requestId: visible.id, revision: 1, step })),
      { ...tool, requestId: hidden.id, revision: 1, step: 1 },
      { requestId: visible.id, revision: 1, step: 32, kind: 'INTAKE', payload: {} },
      { requestId: visible.id, revision: 1, step: 33, kind: 'MODEL',
        payload: { model: 'test-model', durationMs: 5, verdict: 'VALID', usage: { inputTokens: 12, outputTokens: 4 } } },
    ] });

    const overview = await request(app).get('/api/v1/workspace/overview').set('Cookie', requester).expect(200);
    expect(overviewResponse.parse(overview.body).data).toMatchObject({
      counts: [{ status: 'GATHERING_CONTEXT', count: 1 }], requests: [{ id: visible.id }], activity: [{ kind: 'INTAKE' }],
    });
    await request(app).get('/api/v1/audit').expect(401);
    await request(app).get('/api/v1/audit').set('Cookie', requester).expect(403);
    await request(app).get('/api/v1/audit?group=invalid').set('Cookie', admin).expect(400);
    const model = await request(app).get('/api/v1/audit?group=model').set('Cookie', admin).expect(200);
    expect(historyResponse.parse(model.body).data[0]?.details)
      .toEqual({ model: 'test-model', durationMs: 5, verdict: 'VALID', inputTokens: 12, outputTokens: 4 });
    const audit = (await request(app).get('/api/v1/audit?group=tools').set('Cookie', admin).expect(200)).body;
    const first = historyResponse.parse(audit);
    expect(first.data).toHaveLength(30);
    expect(first.data.every(event => event.request.id === visible.id && event.kind === 'TOOL')).toBe(true);
    expect(first.data[0]?.details).toEqual({ name: 'read_policy', status: 'ok' });
    expect(JSON.stringify(audit)).not.toContain('Private fixture payload');
    const second = historyResponse.parse((await request(app).get(`/api/v1/audit?group=tools&cursor=${first.meta.nextCursor}`)
      .set('Cookie', admin).expect(200)).body);
    expect(second.data).toHaveLength(1);
    expect(first.data.some(event => event.id === second.data[0]?.id)).toBe(false);
    expect(second.meta.nextCursor).toBeNull();

    const history = (await request(app).get(`/api/v1/requests/${visible.id}/tool-history`).set('Cookie', requester).expect(200)).body;
    expect(historyResponse.parse(history)).toEqual(first);
    await request(app).get(`/api/v1/requests/${visible.id}/tool-history`).set('Cookie', admin).expect(404);
    await request(app).get(`/api/v1/requests/${hidden.id}/tool-history`).set('Cookie', requester).expect(404);
    await request(app).get(`/api/v1/audit?group=failures&cursor=${first.meta.nextCursor}`).set('Cookie', admin).expect(404);
  });

  it('applies role changes to already issued sessions and denies an inactive membership', async () => {
    const session = await login('ADMIN').expect(200);
    const cookie = sessionCookie(session);
    const membership = await db.membership.findFirstOrThrow({ where: { user: { email: accounts.ADMIN } } });
    try {
      await db.membership.update({ where: { id: membership.id }, data: { role: 'ENGINEER' } });
      await request(app).get('/api/v1/users').set('Cookie', cookie).expect(403);
      await db.membership.update({ where: { id: membership.id }, data: { active: false } });
      await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
    } finally {
      await db.membership.update({ where: { id: membership.id }, data: { active: true, role: 'ADMIN' } });
    }
  });

  it('revokes a persisted session at logout and rejects a changed token', async () => {
    const session = await login('REQUESTER').expect(200);
    const cookie = sessionCookie(session);
    await request(app).get('/api/v1/auth/me').set('Cookie', `${cookie}x`).expect(401);
    await request(app).post('/api/v1/auth/logout').set('Cookie', cookie).set('Origin', origin).expect(200);
    await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
  });

  it('enforces its Redis sign-in limit', async () => {
    const limited = createApp(config, { db, redis }, { namespace: `${slug}:limited`, maxAttempts: 1 });
    await request(limited).post('/api/v1/auth/login').set('Origin', origin).send({}).expect(400);
    const result = await request(limited).post('/api/v1/auth/login').set('Origin', origin).send({}).expect(429);
    expect(result.header['retry-after']).toBe('60');
  });

  it('fails closed for new logins when Redis is disconnected', async () => {
    const unavailable = redis.duplicate({ lazyConnect: true });
    unavailable.disconnect();
    const appWithoutRedis = createApp(config, { db, redis: unavailable });
    try {
      await request(appWithoutRedis).get('/api/v1/health/live').expect(200);
      await request(appWithoutRedis).get('/api/v1/health/ready').expect(503);
      await request(appWithoutRedis).post('/api/v1/auth/login').set('Origin', origin)
        .send({ email: accounts.ADMIN, password }).expect(503);
    } finally {
      unavailable.disconnect();
    }
  });
});
