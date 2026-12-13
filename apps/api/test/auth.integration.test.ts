import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createDatabase } from '@agent/database';
import { hashPassword } from '@agent/database/passwords';
import type { Role } from '@agent/contracts';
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
