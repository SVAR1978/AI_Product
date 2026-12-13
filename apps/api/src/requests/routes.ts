import { createHash, randomUUID } from 'node:crypto';
import { createWorkSchema, replySchema } from '@agent/contracts';
import type { Prisma, PrismaClient } from '@agent/database';
import { Router, type RequestHandler, type Response } from 'express';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { sendError } from '../http.js';
import { hasPermission, principal, requirePermission } from '../rbac.js';
import { workflowRateLimiter } from '../redis.js';
import { knowledgeForRevision } from '../knowledge/store.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const scope = (res: Response) => {
  const identity = principal(res)!;
  return { ownerId: identity.id, organisationId: identity.organisation.id };
};

function sendOutcome(res: Response, result: { id: string; conversationId: string; revision: number; replay?: boolean }
  | 'NOT_FOUND' | 'VERSION_CONFLICT' | 'KEY_CONFLICT' | 'INTAKE_LIMIT' | 'REOPEN_REQUIRED') {
  if (result === 'NOT_FOUND') return sendError(res, 404, result, 'This request or conversation is unavailable.');
  if (result === 'VERSION_CONFLICT') return sendError(res, 409, result, 'The conversation changed. Refresh it before replying.');
  if (result === 'KEY_CONFLICT') return sendError(res, 409, result, 'This idempotency key belongs to a different submission.');
  if (result === 'INTAKE_LIMIT') return sendError(res, 409, result, 'This request reached its intake limit.');
  if (result === 'REOPEN_REQUIRED') return sendError(res, 409, result, 'Reopen the resolved workflow before adding information.');
  const { replay, ...data } = result;
  return res.status(replay ? 200 : 202).json({ data });
}

export function requestRoutes(db: PrismaClient, redis: Redis, auth: RequestHandler, namespace: string) {
  const router = Router();
  const read = [auth, requirePermission('requests:read')];
  const write = [auth, requirePermission('requests:write'), workflowRateLimiter(redis, namespace)];
  router.use(['/requests', '/conversations'], (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/requests', ...read, async (req, res) => {
    const query = z.strictObject({ cursor: uuid.optional() }).safeParse(req.query);
    if (!query.success) return sendError(res, 400, 'INVALID_CURSOR', 'Use the cursor returned by the previous page.');
    const { ownerId, organisationId } = scope(res);
    const owned = { organisationId, OR: [{ ownerId }, { assigneeId: ownerId }] };
    const previous = query.data.cursor ? await db.workRequest.findFirst({
      where: { ...owned, id: query.data.cursor }, select: { updatedAt: true, id: true },
    }) : null;
    if (query.data.cursor && !previous) return sendError(res, 404, 'NOT_FOUND', 'This cursor is unavailable.');
    const rows = await db.workRequest.findMany({
      where: { ...owned, ...(previous && { AND: [{ OR: [
        { updatedAt: { lt: previous.updatedAt } },
        { updatedAt: previous.updatedAt, id: { lt: previous.id } },
      ] }] }) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 51,
      select: { title: true, id: true, status: true, revision: true, updatedAt: true },
    });
    const data = rows.slice(0, 50);
    res.json({ data, meta: { nextCursor: rows.length > 50 ? data.at(-1)?.id : null } });
  });

  router.post('/requests', ...write, async (req, res) => {
    const body = createWorkSchema.safeParse(req.body);
    const key = uuid.safeParse(req.get('Idempotency-Key'));
    if (!body.success || !key.success) return sendError(res, 400, 'INVALID_REQUEST', 'Send content and a UUID Idempotency-Key.');
    const owned = scope(res);
    const content = body.data.content;
    const digest = createHash('sha256').update(content).digest('hex');
    const requestId = randomUUID();
    const conversationId = randomUUID();

    const result = await db.$transaction(async tx => {
      const inserted = await tx.workRequest.createMany({ data: {
        ...owned, id: requestId, intakeKey: key.data, intakeHash: digest, title: content.replace(/\s+/g, ' ').slice(0, 120),
      }, skipDuplicates: true });
      if (!inserted.count) {
        const existing = await tx.workRequest.findUniqueOrThrow({
          where: { organisationId_ownerId_intakeKey: { ...owned, intakeKey: key.data } },
          select: { id: true, intakeHash: true, conversations: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1, select: { id: true } } },
        });
        if (existing.intakeHash !== digest) return 'KEY_CONFLICT' as const;
        return { id: existing.id, conversationId: existing.conversations[0]!.id, revision: 1, replay: true };
      }
      await tx.conversation.create({ data: { id: conversationId, requestId } });
      await tx.workMessage.create({ data: { requestId, conversationId, revision: 1, speaker: 'HUMAN', content, clientKey: key.data } });
      await tx.agentJob.create({ data: { requestId, conversationId, revision: 1 } });
      await tx.workEvent.create({ data: { requestId, revision: 1, step: 0, kind: 'INTAKE', payload: { conversationId } } });
      return { id: requestId, conversationId, revision: 1 };
    });
    return sendOutcome(res, result);
  });

  router.get('/requests/:id', ...read, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return sendError(res, 404, 'NOT_FOUND', 'This request is unavailable.');
    const actor = principal(res)!;
    const request = await db.workRequest.findFirst({
      where: { id: id.data, organisationId: actor.organisation.id, OR: [
        { ownerId: actor.id },
        { assigneeId: actor.id },
        ...(hasPermission(actor.role, 'patches:review') ? [{ patches: { some: {} } }] : []),
      ] },
      select: {
        id: true, ownerId: true, title: true, status: true, revision: true, updatedAt: true,
        product: { select: { id: true } },
        conversations: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, createdAt: true } },
        messages: { orderBy: [{ revision: 'asc' }, { speaker: 'asc' }, { createdAt: 'asc' }],
          select: { id: true, conversationId: true, revision: true, speaker: true, content: true, createdAt: true } },
        notes: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, sourceId: true, slot: true, kind: true, value: true } },
        classifications: { orderBy: [{ revision: 'desc' }, { createdAt: 'desc' }] },
        patches: { orderBy: { ordinal: 'asc' }, select: {
          id: true, revision: true, ordinal: true, digest: true, date: true, hypothesis: true, evidenceIds: true,
          rule: true, observation: true, status: true, report: true,
        } },
        events: { where: { kind: 'FAILURE' }, orderBy: [{ revision: 'desc' }, { step: 'desc' }], take: 1,
          select: { payload: true, revision: true } },
      },
    });
    if (!request) return sendError(res, 404, 'NOT_FOUND', 'This request is unavailable.');
    const { events, ownerId, product, ...data } = request;
    const last = events[0];
    const code = last?.revision === request.revision && last.payload && typeof last.payload === 'object' && 'code' in last.payload
      ? last.payload.code : null;
    const reason = last?.revision === request.revision && last.payload && typeof last.payload === 'object' && 'reason' in last.payload
      ? last.payload.reason : null;
    const engineering = await db.workEvent.findMany({
      where: { requestId: request.id, OR: [
        { kind: 'REVIEW' },
        { kind: 'TOOL', NOT: [
          { payload: { path: ['name'], equals: 'list_related_requests' } },
          { payload: { path: ['name'], equals: 'search_knowledge' } },
        ] },
      ] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 80,
      select: { id: true, revision: true, kind: true, payload: true },
    });
    const knowledge = await knowledgeForRevision(db, request.id, request.revision);
    res.json({ data: { ...data, engineering, knowledge: knowledge.hits, hasProduct: !!product, isOwner: ownerId === actor.id,
      canReview: ownerId !== actor.id && hasPermission(actor.role, 'patches:review'),
      lastFailure: typeof code === 'string' ? code : null, failureReason: typeof reason === 'string' ? reason : null } });
  });

  function append(mode: 'new' | 'existing'): RequestHandler {
    return async (req, res) => {
      const id = uuid.safeParse(req.params.id);
      const body = replySchema.safeParse(req.body);
      const key = uuid.safeParse(req.get('Idempotency-Key'));
      if (!id.success) return sendError(res, 404, 'NOT_FOUND', 'This request or conversation is unavailable.');
      if (!body.success || !key.success) return sendError(res, 400, 'INVALID_REPLY', 'Send content, revision and a UUID Idempotency-Key.');
      const { ownerId, organisationId } = scope(res);
      const { content, revision } = body.data;
      const result = await db.$transaction(async tx => {
        const [request] = mode === 'new'
          ? await tx.$queryRaw<{ id: string; revision: number; status: string }[]>`
            SELECT id, revision, status::text AS status FROM "WorkRequest"
            WHERE id = ${id.data}::uuid AND "ownerId" = ${ownerId}::uuid AND "organisationId" = ${organisationId}::uuid FOR UPDATE`
          : await tx.$queryRaw<{ id: string; revision: number; status: string }[]>`
            SELECT r.id, r.revision, r.status::text AS status FROM "WorkRequest" r JOIN "Conversation" c ON r.id = c."requestId"
            WHERE c.id = ${id.data}::uuid AND r."ownerId" = ${ownerId}::uuid AND r."organisationId" = ${organisationId}::uuid FOR UPDATE OF r`;
        if (!request) return 'NOT_FOUND' as const;
        const replay = await tx.workMessage.findUnique({
          where: { requestId_clientKey: { requestId: request.id, clientKey: key.data } },
        });
        if (replay) {
          const intake = await tx.workEvent.findFirst({
            where: { requestId: request.id, revision: replay.revision, kind: 'REPLY' }, select: { payload: true },
          });
          const payload = intake?.payload as Prisma.JsonObject | undefined;
          if (replay.content !== content || replay.revision !== revision + 1 || payload?.mode !== mode
            || mode === 'existing' && replay.conversationId !== id.data) return 'KEY_CONFLICT' as const;
          return { id: request.id, conversationId: replay.conversationId, revision: replay.revision, replay: true };
        }
        if (request.revision !== revision) return 'VERSION_CONFLICT' as const;
        if (request.status === 'RESOLVED') return 'REOPEN_REQUIRED' as const;
        if (request.revision >= 100) return 'INTAKE_LIMIT' as const;
        const conversationId = mode === 'new'
          ? (await tx.conversation.create({ data: { requestId: request.id }, select: { id: true } })).id : id.data;
        const next = revision + 1;
        const product = await tx.productDocument.findUnique({
          where: { requestId: request.id },
          select: { conflicts: { where: { resolution: null }, take: 1, select: { id: true } } },
        });
        const status = product ? (product.conflicts.length ? 'CONFLICT_DETECTED' : 'DRAFTING_PRD') : 'GATHERING_CONTEXT';
        await tx.workRequest.update({ where: { id: request.id }, data: { revision: next, status } });
        await tx.workMessage.create({ data: {
          requestId: request.id, conversationId, revision: next, speaker: 'HUMAN', content, clientKey: key.data,
        } });
        await tx.agentJob.updateMany({ where: { requestId: request.id, status: { not: 'DONE' } },
          data: { status: 'DONE', leaseToken: null, leaseUntil: null } });
        await tx.patchProposal.updateMany({
          where: { requestId: request.id, status: { in: ['PENDING', 'APPROVED'] } }, data: { status: 'CANCELLED' },
        });
        if (status !== 'CONFLICT_DETECTED') await tx.agentJob.create({ data: { requestId: request.id, conversationId, revision: next } });
        await tx.workEvent.create({ data: {
          requestId: request.id, revision: next, step: 0, kind: 'REPLY', payload: { conversationId, mode },
        } });
        return { id: request.id, conversationId, revision: next };
      });
      return sendOutcome(res, result);
    };
  }

  router.post('/requests/:id/conversations', ...write, append('new'));
  router.post('/conversations/:id/messages', ...write, append('existing'));
  return router;
}
