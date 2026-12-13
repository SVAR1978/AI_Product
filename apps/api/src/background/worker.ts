import { randomUUID } from 'node:crypto';
import type { EmbeddingProvider } from '@agent/ai';
import type { Prisma, PrismaClient } from '@agent/database';
import { prepareKnowledgeIndex, publishKnowledgeIndex } from '../knowledge/store.js';
import { deliverFollowUp } from './follow-ups.js';

const maxAttempts = 3;
type Lease = {
  id: string; organisationId: string; subjectId: string; kind: 'INDEX_KNOWLEDGE' | 'SEND_FOLLOW_UP'; leaseToken: string; attempts: number;
};

export async function claimMaintenance(db: PrismaClient) {
  const token = randomUUID();
  const [job] = await db.$queryRaw<Lease[]>`
    WITH due AS (
      SELECT id FROM "MaintenanceJob"
      WHERE (status = 'QUEUED' AND "availableAt" <= clock_timestamp())
         OR (status = 'RUNNING' AND "leaseUntil" <= clock_timestamp())
      ORDER BY "availableAt", id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE "MaintenanceJob" job SET status = 'RUNNING', "leaseToken" = ${token}::uuid,
      "leaseUntil" = clock_timestamp() + interval '40 seconds', attempts = attempts + 1
    FROM due WHERE job.id = due.id
    RETURNING job.id, job."organisationId", job."subjectId", job.kind, job."leaseToken", job.attempts
  `;
  return job;
}

async function withLease(db: PrismaClient, lease: Lease, fn: (tx: Prisma.TransactionClient) => Promise<void>) {
  await db.$transaction(async tx => {
    const [active] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "MaintenanceJob"
      WHERE id = ${lease.id}::uuid AND "leaseToken" = ${lease.leaseToken}::uuid
        AND status = 'RUNNING' AND "leaseUntil" > clock_timestamp() FOR UPDATE`;
    if (active) await fn(tx);
  }, { timeout: 10_000 });
}

const knownErrors = new Set(['EMBEDDING_AUTH_FAILED', 'EMBEDDING_OUTPUT_INVALID', 'EMBEDDING_UNAVAILABLE', 'MAINTENANCE_RETRY_LIMIT']);
export function createMaintenanceWorker(db: PrismaClient, provider?: EmbeddingProvider) {
  return {
    async tick() {
      const job = await claimMaintenance(db);
      if (!job) return false;
      try {
        if (job.attempts > maxAttempts) throw new Error('MAINTENANCE_RETRY_LIMIT');
        const prepared = job.kind === 'INDEX_KNOWLEDGE'
          ? await prepareKnowledgeIndex(db, job.organisationId, job.subjectId, provider) : null;
        await withLease(db, job, async tx => {
          if (job.kind === 'INDEX_KNOWLEDGE' && prepared) await publishKnowledgeIndex(tx, job.subjectId, prepared);
          if (job.kind === 'SEND_FOLLOW_UP') await deliverFollowUp(tx, job);
          await tx.maintenanceJob.update({ where: { id: job.id }, data: {
            status: 'DONE', lastError: null, leaseToken: null, leaseUntil: null,
          } });
        });
      } catch (error) {
        const code = error instanceof Error && knownErrors.has(error.message) ? error.message : 'MAINTENANCE_STEP_FAILED';
        const retry = job.attempts < maxAttempts && code !== 'EMBEDDING_AUTH_FAILED';
        const lexical = !retry && job.kind === 'INDEX_KNOWLEDGE' && provider
          ? await prepareKnowledgeIndex(db, job.organisationId, job.subjectId).catch(() => null) : null;
        await withLease(db, job, async tx => {
          if (lexical) await publishKnowledgeIndex(tx, job.subjectId, lexical);
          else if (!retry && job.kind === 'INDEX_KNOWLEDGE') await tx.knowledgeVersion.updateMany({
            where: { id: job.subjectId, status: { not: 'READY' }, document: { organisationId: job.organisationId } },
            data: { status: 'FAILED' },
          });
          if (!retry && job.kind === 'SEND_FOLLOW_UP') await tx.followUp.updateMany({
            where: { id: job.subjectId, status: 'SCHEDULED', request: { organisationId: job.organisationId } },
            data: { status: 'CANCELLED' },
          });
          const backoff = 2 ** Math.min(job.attempts - 1, maxAttempts);
          await tx.$executeRaw`UPDATE "MaintenanceJob" SET
            status = ${retry ? 'QUEUED' : 'FAILED'}::"MaintenanceStatus",
            "lastError" = ${code}, "leaseToken" = NULL, "leaseUntil" = NULL,
            "availableAt" = clock_timestamp() + ${backoff}::int * interval '1 second'
            WHERE id = ${job.id}::uuid`;
        });
      }
      return true;
    },
  };
}
