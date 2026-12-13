import express from 'express';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { collectionRepository } from './collection.js';

export function createSandbox(checkDatabase: () => Promise<unknown>, collection?: ReturnType<typeof collectionRepository>) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/v1/health/live', (_req, res) => {
    res.json({ data: { status: 'ok', service: 'Collection Management System' } });
  });
  app.get('/api/v1/health/ready', async (_req, res) => {
    try {
      await checkDatabase();
      res.json({ data: { status: 'ready' } });
    } catch {
      res.status(503).json({ error: { code: 'NOT_READY', message: 'Sandbox database is unavailable.' } });
    }
  });

  if (collection) {
    app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), { dotfiles: 'deny' }));
    const dated = (path: string, read: (date: string) => Promise<unknown>) => {
      app.get(`/api/v1/${path}`, async (req, res) => {
        const date = z.iso.date().safeParse(req.query.date);
        if (!date.success) {
          res.status(400).json({ error: { code: 'INVALID_DATE' } });
          return;
        }
        res.json({ data: await read(date.data) });
      });
    };
    dated('collections', collection.dashboard);
    dated('payments', collection.payments);
    dated('logs', collection.logs);
    app.get('/api/v1/totals', async (_req, res) => { res.json({ data: await collection.totals() }); });
    app.get('/api/v1/directory', async (_req, res) => { res.json({ data: await collection.directory() }); });
    app.get('/api/v1/policy', (_req, res) => { res.json({ data: collection.assets.policy }); });
    app.get('/api/v1/source', (_req, res) => {
      res.json({ data: { file: 'aggregation.mjs', content: collection.assets.source, sourceDigest: collection.assets.sourceDigest } });
    });
    app.get('/api/v1/calling', (req, res) => {
      const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).safeParse(req.query.localTime);
      if (!time.success) {
        res.status(400).json({ error: { code: 'INVALID_LOCAL_TIME' } });
        return;
      }
      res.json({ data: { localTime: time.data, timezone: 'Asia/Kolkata', allowed: time.data >= '09:00' && time.data < '19:00',
        policy: collection.assets.policy.calling } });
    });
  }
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'This endpoint does not exist.' } });
  });
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(JSON.stringify({ event: 'sandbox.request_failed', errorType: error instanceof Error ? error.name : 'UnknownError' }));
    res.status(503).json({ error: { code: 'SANDBOX_UNAVAILABLE' } });
  });
  return app;
}
