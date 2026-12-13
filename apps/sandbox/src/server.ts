import pg from 'pg';
import { z } from 'zod';
import { createSandbox } from './app.js';
import { collectionRepository, initializeCollection, sandboxAssets } from './collection.js';

const result = z.object({
  SANDBOX_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  SANDBOX_HOST: z.string().default('127.0.0.1'),
  SANDBOX_PORT: z.coerce.number().int().min(1).max(65535).default(4101),
}).safeParse(process.env);
if (!result.success) {
  const fields = result.error.issues.map(issue => issue.path.join('.')).join(', ');
  throw new Error(`Invalid sandbox configuration for ${fields}.`);
}

const config = result.data;
const db = new pg.Pool({
  connectionString: config.SANDBOX_DATABASE_URL,
  connectionTimeoutMillis: 1500,
  query_timeout: 1500,
});
db.on('error', error => {
  console.error(JSON.stringify({ level: 'warn', event: 'sandbox.database_error', errorType: error.name }));
});
await initializeCollection(db);
const collection = collectionRepository(db, await sandboxAssets());
const server = createSandbox(() => db.query('SELECT 1 FROM collection_payment LIMIT 1'), collection).listen(config.SANDBOX_PORT, config.SANDBOX_HOST, () => {
  console.info(JSON.stringify({ event: 'sandbox.listening', host: config.SANDBOX_HOST, port: config.SANDBOX_PORT }));
});

function shutdown() {
  server.close(() => void db.end());
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
