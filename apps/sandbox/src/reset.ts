import pg from 'pg';
import { initializeCollection } from './collection.js';

const url = new URL(process.env.SANDBOX_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (url.pathname !== '/collection_sandbox' || !['localhost', '127.0.0.1'].includes(url.hostname)) {
  throw new Error('Reset targets only the local collection_sandbox database.');
}
const db = new pg.Pool({ connectionString: url.href });
try {
  await initializeCollection(db, true);
  console.info('Synthetic payments and application logs reset.');
} finally {
  await db.end();
}
