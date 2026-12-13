import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Pool } from 'pg';

export interface Payment {
  id: string; date: string; customer: string; agent: string; reference: string;
  status: 'POSTED' | 'PENDING' | 'FAILED'; amountMinor: number;
}

const engine = (name: string) => new URL(`../engine/${name}`, import.meta.url);
const require = createRequire(import.meta.url);
const live = require('../engine/aggregation.mjs') as {
  summarize(rows: Payment[]): { transactions: number; paidMinor: number };
};
export const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

export async function sandboxAssets() {
  const [source, fixtures, policy] = await Promise.all(['aggregation.mjs', 'fixtures.json', 'policy.json']
    .map(name => readFile(engine(name), 'utf8')));
  return { source: source!, sourceDigest: sha(source!), fixtures: JSON.parse(fixtures!) as Payment[],
    fixtureDigest: sha(fixtures!), policy: JSON.parse(policy!) as { version: string; currency: string; payments: string; calling: string } };
}

export async function initializeCollection(db: Pool, reset = false) {
  const assets = await sandboxAssets();
  const sql = await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(358103)');
    await client.query(sql);
    if (reset) await client.query('TRUNCATE collection_log, collection_payment');
    await client.query(`INSERT INTO collection_customer VALUES ('c1','Synthetic Customer One'),('c2','Synthetic Customer Two'),('c3','Synthetic Customer Three') ON CONFLICT DO NOTHING`);
    await client.query(`INSERT INTO collection_agent VALUES ('a1','Synthetic Agent One'),('a2','Synthetic Agent Two') ON CONFLICT DO NOTHING`);
    for (const row of assets.fixtures) {
      await client.query(`INSERT INTO collection_payment VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [row.id, row.date, row.customer, row.agent, row.reference, row.status, row.amountMinor]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function collectionRepository(db: Pool, assets: Awaited<ReturnType<typeof sandboxAssets>>) {
  const fingerprint = (rows: Payment[]) => sha(JSON.stringify(rows.map(row => [
    row.id, row.date, row.customer, row.agent, row.reference, row.status, row.amountMinor,
  ])));
  async function payments(date: string) {
    const result = await db.query<Payment>(`SELECT id, date::text AS date, customer, agent, reference, status,
      amount_minor AS "amountMinor" FROM collection_payment WHERE date = $1::date ORDER BY id LIMIT 20`, [date]);
    return result.rows;
  }
  return {
    assets,
    payments,
    async dashboard(date: string) {
      const rows = await payments(date);
      const totals = live.summarize(rows);
      await db.query('INSERT INTO collection_log(date,event,details) VALUES($1, $2, $3)', [date, 'collection.calculated',
        { entries: rows.length, ...totals, sourceDigest: assets.sourceDigest }]);
      const fixture = assets.fixtures.filter(row => row.date === date);
      return { date, currency: assets.policy.currency, ...totals, sourceDigest: assets.sourceDigest, fixtureDigest: assets.fixtureDigest,
        fixtureMatches: fixture.length > 0 && fingerprint(rows) === fingerprint(fixture) };
    },
    async logs(date: string) {
      const result = await db.query(`SELECT id::text, date::text, event, details, created_at AS "createdAt" FROM collection_log
        WHERE date=$1::date ORDER BY id DESC LIMIT 10`, [date]);
      return result.rows;
    },
    async totals() {
      const result = await db.query<Payment>(`SELECT id, date::text AS date, customer, agent, reference, status,
        amount_minor AS "amountMinor" FROM collection_payment ORDER BY id`);
      return { currency: assets.policy.currency, ...live.summarize(result.rows) };
    },
    async directory() {
      const [customers, agents] = await Promise.all([
        db.query('SELECT id, name FROM collection_customer ORDER BY id'),
        db.query(`SELECT a.id, a.name, count(DISTINCT p.reference)::int AS "postedTransfers" FROM collection_agent a
          LEFT JOIN collection_payment p ON p.agent=a.id AND p.status='POSTED' GROUP BY a.id ORDER BY a.id`),
      ]);
      return { customers: customers.rows, agents: agents.rows };
    },
  };
}
