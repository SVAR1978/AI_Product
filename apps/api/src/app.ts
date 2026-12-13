import type { PrismaClient } from '@agent/database';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { createAuth } from './auth.js';
import type { ApiConfig } from './config.js';
import { errorHandler, requestContext, sendError } from './http.js';
import { principal, requirePermission } from './rbac.js';
import { loginRateLimiter } from './redis.js';
import { requestRoutes } from './requests/routes.js';
import { engineeringRoutes } from './engineering/routes.js';
import { productRoutes } from './product/routes.js';
import { knowledgeRoutes } from './knowledge/routes.js';
import { workspaceRoutes } from './workspace/routes.js';
import { lifecycleRoutes } from './lifecycle/routes.js';
import type { EmbeddingProvider } from '@agent/ai';

export function createApp(
  config: ApiConfig,
  { db, redis, embeddings }: { db: PrismaClient; redis: Redis; embeddings?: EmbeddingProvider },
  rateLimit = { namespace: 'agent', maxAttempts: 12 },
) {
  const app = express();
  const api = express.Router();
  const auth = createAuth(db, config, loginRateLimiter(redis, rateLimit.namespace, rateLimit.maxAttempts));
  app.disable('x-powered-by');
  if (config.API_TRUST_PROXY) app.set('trust proxy', 1);
  app.use(requestContext, helmet(), cors({ origin: config.WEB_ORIGIN, credentials: true }));
  app.use('/api/v1', api);

  api.use((req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Origin') !== config.WEB_ORIGIN) {
      sendError(res, 403, 'ORIGIN_DENIED', 'The request origin is not allowed.');
      return;
    }
    next();
  });
  api.use('/knowledge/documents', express.json({ limit: '64kb' }));
  api.use(express.json({ limit: '8kb' }), cookieParser());

  api.get('/health/live', (_req, res) => {
    res.json({ data: { status: 'ok' } });
  });
  api.get('/health/ready', async (_req, res) => {
    const results = await Promise.allSettled([
      db.$queryRaw`SELECT 1 FROM "AgentJob" LIMIT 1`,
      redis.ping(),
    ]);
    if (results.some(result => result.status === 'rejected')) {
      sendError(res, 503, 'NOT_READY', 'The API is waiting for its data services.');
      return;
    }
    res.json({ data: { status: 'ready' } });
  });

  api.use('/auth', auth.router);
  api.use(requestRoutes(db, redis, auth.authenticate, rateLimit.namespace));
  api.use(engineeringRoutes(db, auth.authenticate));
  api.use(productRoutes(db, redis, auth.authenticate, rateLimit.namespace));
  api.use(knowledgeRoutes(db, auth.authenticate, embeddings));
  api.use(workspaceRoutes(db, auth.authenticate));
  api.use(lifecycleRoutes(db, redis, auth.authenticate, rateLimit.namespace));
  api.get('/users', auth.authenticate, requirePermission('users:read'), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const input = z.strictObject({ cursor: z.uuid().optional() }).safeParse(req.query);
    if (!input.success) {
      sendError(res, 400, 'INVALID_CURSOR', 'Use the cursor returned by the previous page.');
      return;
    }

    const limit = 50;
    const memberships = await db.membership.findMany({
      where: {
        organisationId: principal(res)!.organisation.id,
        userId: input.data.cursor ? { gt: input.data.cursor } : undefined,
      },
      orderBy: { userId: 'asc' },
      take: limit + 1,
      select: { role: true, active: true, user: { select: { id: true, name: true, email: true } } },
    });
    const data = memberships.slice(0, limit).map(({ role, active, user }) => ({ ...user, role, active }));
    res.json({ data, meta: { nextCursor: memberships.length > limit ? data.at(-1)?.id : null } });
  });

  app.use((_req, res) => sendError(res, 404, 'NOT_FOUND', 'This endpoint does not exist.'));
  app.use(errorHandler);
  return app;
}
