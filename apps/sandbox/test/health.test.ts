import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createSandbox } from '../src/app.js';

it('reports liveness independently of the sandbox database', async () => {
  const check = vi.fn().mockRejectedValue(new Error('connection lost'));
  await request(createSandbox(check)).get('/api/v1/health/live').expect(200);
  expect(check).not.toHaveBeenCalled();
});

it('reports real check success and sanitizes failed readiness', async () => {
  const check = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('private connection details'));
  const app = createSandbox(check);
  await request(app).get('/api/v1/health/ready').expect(200);
  const result = await request(app).get('/api/v1/health/ready').expect(503);
  expect(result.body.error.code).toBe('NOT_READY');
  expect(result.text).not.toContain('private connection details');
  expect(check).toHaveBeenCalledTimes(2);
});
