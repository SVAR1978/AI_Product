import { setTimeout as sleep } from 'node:timers/promises';
import { openAiProvider } from '@agent/ai';
import { createDatabase } from '@agent/database';
import { readConfig } from './config.js';
import { createWorker } from './requests/jobs.js';
import { collectionServices } from './engineering/sandbox.js';
import { configuredEmbeddings } from './knowledge/config.js';
import { createMaintenanceWorker } from './background/worker.js';

const config = readConfig(process.env);
const db = createDatabase(config.DATABASE_URL);
const apiKey = process.env.OPENAI_API_KEY?.trim();
const model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
const sandboxOrigin = process.env.SANDBOX_ORIGIN || `http://127.0.0.1:${process.env.SANDBOX_PORT || '4101'}`;
const embeddings = configuredEmbeddings(process.env);
const worker = createWorker(db, apiKey ? openAiProvider(apiKey, model) : undefined, collectionServices(sandboxOrigin), {
  product: true, lifecycle: true, embeddings,
});
const maintenance = createMaintenanceWorker(db, embeddings);
const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => controller.abort());

console.info(JSON.stringify({ event: 'workflow.worker_started', model: apiKey ? model : null }));
try {
  while (!controller.signal.aborted) {
    try {
      const agentRan = await worker.tick();
      const maintenanceRan = await maintenance.tick();
      if (agentRan || maintenanceRan) continue;
    } catch (error) {
      console.error(JSON.stringify({ event: 'workflow.poll_failed', errorType: error instanceof Error ? error.name : 'UnknownError' }));
    }
    await sleep(750, undefined, { signal: controller.signal }).catch(() => {});
  }
} finally {
  await db.$disconnect();
}
