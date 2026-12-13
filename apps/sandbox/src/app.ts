import express from 'express';

export function createSandbox(checkDatabase: () => Promise<unknown>) {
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
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'This endpoint does not exist.' } });
  });
  return app;
}
