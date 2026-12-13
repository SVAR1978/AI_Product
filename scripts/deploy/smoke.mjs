import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const url = process.env.SMOKE_URL ?? 'http://127.0.0.1:8080';
const origin = process.env.CONTAINER_WEB_ORIGIN ?? 'http://localhost:8080';
const password = process.env.DEMO_PASSWORD;
assert.ok(password, 'Set the disposable DEMO_PASSWORD for the isolated Compose stack.');

const get = (path, options) => fetch(new URL(path, url), { signal: AbortSignal.timeout(5000), ...options });
assert.equal((await get('/requests')).status, 200, 'SPA fallback');
assert.equal((await get('/api/v1/health/ready')).status, 200, 'API readiness through the frontend proxy');
assert.equal((await get('/api/v1/auth/me')).status, 401, 'Anonymous session');

async function post(path, body, headers = {}) {
  return get(path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body) });
}

const rejected = await post('/api/v1/auth/login', {}, { Origin: 'https://outside.invalid' });
assert.equal(rejected.status, 403, 'Mutation origin enforcement through the proxy');
const login = await post('/api/v1/auth/login', { email: 'requester@example.test', password });
assert.equal(login.status, 200, 'Seeded requester sign-in');
const setCookie = login.headers.get('set-cookie');
assert.ok(setCookie && /HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie));
if (origin.startsWith('https://')) {
  assert.match(setCookie, /^__Host-agent_session=/);
  assert.match(setCookie, /; Secure/i);
}
const Cookie = setCookie.split(';')[0];
const headers = { Cookie };
assert.equal((await get('/api/v1/users', { headers })).status, 403, 'Requester RBAC through proxy');
const submit = await post('/api/v1/requests', { content: 'Disposable Compose worker readiness check.' }, {
  Cookie, 'Idempotency-Key': randomUUID(),
});
assert.equal(submit.status, 202);
const { data } = await submit.json();
let observed;
for (let attempt = 0; attempt < 40; attempt++) {
  const response = await get('/api/v1/requests/' + data.id, { headers });
  assert.equal(response.status, 200);
  const { data: request } = await response.json();
  if (request.status === 'ESCALATED') {
    observed = request.lastFailure;
    break;
  }
  await sleep(500);
}
assert.equal(observed, 'MODEL_NOT_CONFIGURED', 'Credential-free smoke request was handled by the durable worker');
assert.equal((await post('/api/v1/auth/logout', {}, headers)).status, 200);
assert.equal((await get('/api/v1/auth/me', { headers })).status, 401, 'Session revoked');
console.log(JSON.stringify({ appStack: 'passed', productionCookie: origin.startsWith('https://'), worker: observed }));
