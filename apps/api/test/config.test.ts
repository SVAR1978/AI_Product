import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';

const env = {
  WEB_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://localhost/test',
  REDIS_URL: 'redis://localhost',
  ORG_SLUG: 'local',
  JWT_SECRET: 'test configuration string longer than 32 characters',
};

describe('API config', () => {
  it('parses and defaults validated development settings', () => {
    expect(readConfig(env)).toMatchObject({
      NODE_ENV: 'development',
      API_PORT: 4100,
      WEB_ORIGIN: env.WEB_ORIGIN,
      SESSION_TTL_SECONDS: 28_800,
    });
  });

  it('rejects an origin containing a path and a weak signing secret', () => {
    expect(() => readConfig({ ...env, WEB_ORIGIN: 'http://localhost:5173/path', JWT_SECRET: 'short' }))
      .toThrow('Invalid API configuration for WEB_ORIGIN, JWT_SECRET.');
  });

  it('requires an HTTPS web origin in production', () => {
    expect(() => readConfig({ ...env, NODE_ENV: 'production' })).toThrow(/WEB_ORIGIN/);
    expect(readConfig({ ...env, NODE_ENV: 'production', WEB_ORIGIN: 'https://agent.example.test' }))
      .toMatchObject({ NODE_ENV: 'production' });
  });
});
