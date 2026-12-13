import { Redis } from 'ioredis';
import type { RequestHandler } from 'express';
import { sendError } from './http.js';
import { principal } from './rbac.js';

export function createRedis(url: string) {
  const redis = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: 1500,
    commandTimeout: 1500,
  });
  redis.on('error', error => {
    console.error(JSON.stringify({ level: 'warn', event: 'redis.connection_error', errorType: error.name }));
  });
  return redis;
}

const countAttempt = `
  local attempts = redis.call('INCR', KEYS[1])
  if attempts == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return attempts
`;

export function loginRateLimiter(redis: Redis, namespace: string, limit = 12): RequestHandler {
  const windowSeconds = 60;
  return async (req, res, next) => {
    let attempts: number;
    try {
      attempts = Number(await redis.eval(countAttempt, 1, `${namespace}:login:${req.ip}`, windowSeconds));
    } catch {
      sendError(res, 503, 'AUTH_UNAVAILABLE', 'Sign-in is temporarily unavailable.');
      return;
    }
    if (attempts > limit) {
      res.setHeader('Retry-After', windowSeconds);
      sendError(res, 429, 'RATE_LIMITED', 'Too many sign-in attempts. Try again in a minute.');
      return;
    }
    next();
  };
}

export function workflowRateLimiter(redis: Redis, namespace: string): RequestHandler {
  return async (_req, res, next) => {
    const actor = principal(res)!;
    let attempts: number;
    try {
      attempts = Number(await redis.eval(countAttempt, 1, `${namespace}:workflow:${actor.organisation.id}:${actor.id}`, 60));
    } catch {
      sendError(res, 503, 'INTAKE_UNAVAILABLE', 'Request submission is temporarily unavailable.');
      return;
    }
    if (attempts > 20) {
      res.setHeader('Retry-After', 60);
      sendError(res, 429, 'RATE_LIMITED', 'Too many updates. Try again in a minute.');
      return;
    }
    next();
  };
}
