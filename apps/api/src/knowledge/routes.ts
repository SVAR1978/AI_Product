import { ingestKnowledge, knowledgeQuery } from '@agent/contracts';
import type { EmbeddingProvider } from '@agent/ai';
import type { PrismaClient } from '@agent/database';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { sendError } from '../http.js';
import { principal, requirePermission } from '../rbac.js';
import { ingestVersion, searchKnowledge } from './store.js';

export function knowledgeRoutes(db: PrismaClient, auth: RequestHandler, embeddings?: EmbeddingProvider) {
  const router = Router();
  const read = [auth, requirePermission('requests:read')];
  const write = [auth, requirePermission('knowledge:manage')];
  router.use('/knowledge', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.post('/knowledge/documents', ...write, async (req, res) => {
    const input = ingestKnowledge.safeParse(req.body);
    if (!input.success) return sendError(res, 400, 'INVALID_DOCUMENT', 'Provide a document key, title, kind, text and an optional HTTP source link.');
    const actor = principal(res)!;
    const result = await db.$transaction(tx => ingestVersion(tx, actor.organisation.id, actor.id, input.data));
    res.status(result.duplicate ? 200 : 202).json({ data: result });
  });

  router.get('/knowledge/documents', ...read, async (_req, res) => {
    const documents = await db.knowledgeDocument.findMany({
      where: { organisationId: principal(res)!.organisation.id },
      take: 75, orderBy: { key: 'asc' }, select: { id: true, key: true, versions: {
        take: 15, orderBy: { version: 'desc' },
        select: { id: true, version: true, title: true, kind: true, current: true, status: true, createdAt: true },
      } },
    });
    res.json({ data: documents });
  });

  router.get('/knowledge/versions/:id', ...read, async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) return sendError(res, 404, 'NOT_FOUND', 'This knowledge source is unavailable.');
    const version = await db.knowledgeVersion.findFirst({
      where: { id: id.data, document: { organisationId: principal(res)!.organisation.id } },
      select: { id: true, version: true, title: true, kind: true, content: true, current: true, sourceUrl: true, sourceFeedbackId: true },
    });
    if (!version) return sendError(res, 404, 'NOT_FOUND', 'This knowledge source is unavailable.');
    res.json({ data: version });
  });

  router.get('/knowledge/search', ...read, async (req, res) => {
    const params = z.strictObject({ query: z.string(), kind: z.string().optional(), limit: z.coerce.number().optional() }).safeParse(req.query);
    const query = params.success ? knowledgeQuery.safeParse({ ...params.data, kind: params.data.kind ?? null, limit: params.data.limit ?? 5 }) : null;
    if (!query?.success) return sendError(res, 400, 'INVALID_SEARCH', 'Provide a search query and an optional knowledge kind.');
    res.json({ data: await searchKnowledge(db, principal(res)!.organisation.id, query.data, embeddings) });
  });

  router.post('/knowledge/versions/:id/reindex', ...write, async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) return sendError(res, 404, 'NOT_FOUND', 'This knowledge source is unavailable.');
    const organisationId = principal(res)!.organisation.id;
    const result = await db.$transaction(async tx => {
      const version = await tx.knowledgeVersion.findFirst({ where: { id: id.data, document: { organisationId } } });
      if (!version) return null;
      const reset = await tx.$executeRaw`UPDATE "MaintenanceJob" SET status = 'QUEUED',
        "availableAt" = clock_timestamp(), attempts = 0, "lastError" = NULL, "leaseToken" = NULL, "leaseUntil" = NULL
        WHERE "subjectId" = ${id.data}::uuid AND "organisationId" = ${organisationId}::uuid AND kind = 'INDEX_KNOWLEDGE'
        AND status IN ('DONE', 'FAILED')`;
      if (reset && version.status === 'FAILED') await tx.knowledgeVersion.update({
        where: { id: version.id }, data: { status: 'PENDING' },
      });
      return { queued: !!reset };
    });
    if (!result) return sendError(res, 404, 'NOT_FOUND', 'This knowledge source is unavailable.');
    res.status(result.queued ? 202 : 200).json({ data: result });
  });
  return router;
}
