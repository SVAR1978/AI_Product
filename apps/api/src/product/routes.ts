import { conflictResolutionInput, emailSchema, knowledgeResults, prdContent, prdDecisionInput, stakeholderInput } from '@agent/contracts';
import type { Identity, WorkStatus } from '@agent/contracts';
import type { Prisma, PrismaClient } from '@agent/database';
import { Router, type RequestHandler, type Response } from 'express';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { sendError } from '../http.js';
import { productVisibility as scope } from '../workspace/scopes.js';
import { hasPermission, principal, requirePermission } from '../rbac.js';
import { workflowRateLimiter } from '../redis.js';
import { claimSnapshots, productState, recordConflict, ticketRows } from './documents.js';
import { scheduleWaitingFollowUp } from '../background/follow-ups.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const inviteInput = z.strictObject({ email: emailSchema });
const normalize = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const topicConflict = 'Stakeholders recorded different statements for the same requirement topic. A product reviewer must select the intended requirement.';
async function lockedDocument(tx: Prisma.TransactionClient, requestId: string, actor: Identity) {
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "WorkRequest" WHERE id = ${requestId}::uuid AND "organisationId" = ${actor.organisation.id}::uuid FOR UPDATE
  `;
  if (!locked) return null;
  return tx.productDocument.findFirst({
    where: { ...scope(actor), requestId },
    select: { id: true, request: { select: { id: true, organisationId: true, ownerId: true, revision: true, status: true, steps: true } } },
  });
}

type Locked = NonNullable<Awaited<ReturnType<typeof lockedDocument>>>;

async function advance(tx: Prisma.TransactionClient, document: Locked, status: WorkStatus,
  kind: string, details: Prisma.InputJsonObject) {
  const { request } = document;
  const revision = request.revision + 1;
  await tx.workRequest.update({ where: { id: request.id }, data: { revision, status } });
  await tx.agentJob.updateMany({ where: { requestId: request.id, status: { not: 'DONE' } },
    data: { status: 'DONE', leaseToken: null, leaseUntil: null } });
  if (status === 'DRAFTING_PRD') {
    const conversation = await tx.conversation.findFirstOrThrow({
      where: { requestId: request.id }, orderBy: { createdAt: 'desc' }, select: { id: true },
    });
    await tx.agentJob.create({ data: { requestId: request.id, conversationId: conversation.id, revision } });
  }
  await tx.workEvent.create({ data: { requestId: request.id, revision, step: request.steps, kind, payload: details } });
  await scheduleWaitingFollowUp(tx, { ...request, revision }, status);
  return revision;
}

const errors = {
  NOT_FOUND: [404, 'This product request or artifact is unavailable.'],
  FORBIDDEN: [403, 'You do not have permission to change this product request.'],
  STALE_PRODUCT_REVISION: [409, 'The product request changed. Refresh before submitting a decision.'],
  PRODUCT_CONFLICT_OPEN: [409, 'Resolve the stakeholder conflicts before approving a PRD.'],
  PRODUCT_NOT_READY: [409, 'This PRD has no current approval request.'],
  KEY_CONFLICT: [409, 'This idempotency key belongs to a different stakeholder submission.'],
  PRODUCT_LIMIT: [409, 'This product request reached its input limit.'],
  BAD_CONFLICT_CHOICE: [400, 'Choose one of the two recorded stakeholder statements.'],
} as const;

type ErrorCode = keyof typeof errors;
function outcome(res: Response, result: ErrorCode | object, status = 200) {
  if (typeof result === 'string') {
    const [code, message] = errors[result];
    return sendError(res, code, result, message);
  }
  return res.status(status).json({ data: result });
}

export function productRoutes(db: PrismaClient, redis: Redis, auth: RequestHandler, namespace: string) {
  const router = Router();
  const read = [auth, requirePermission('requests:read')];
  const write = [auth, requirePermission('requests:write'), workflowRateLimiter(redis, namespace)];
  const decide = [auth, requirePermission('product:review'), workflowRateLimiter(redis, namespace)];

  router.use('/product', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/product/requests', ...read, async (req, res) => {
    const input = z.strictObject({ review: z.literal('pending').optional() }).safeParse(req.query);
    if (!input.success) return sendError(res, 400, 'INVALID_FILTER', 'Choose a supported product review filter.');
    const actor = principal(res)!;
    if (input.data.review && !hasPermission(actor.role, 'product:review')) {
      return sendError(res, 403, 'FORBIDDEN', 'Only product reviewers can use this queue.');
    }
    const where = scope(actor);
    const entries = await db.productDocument.findMany({
      where: { AND: [where, ...(input.data.review ? [{ request: { status: {
        in: ['AWAITING_PRD_APPROVAL', 'CONFLICT_DETECTED'] as WorkStatus[],
      } } }] : [])] }, take: 75, orderBy: [{ request: { updatedAt: 'desc' } }, { id: 'desc' }],
      select: { request: { select: { id: true, title: true, status: true, revision: true } } },
    });
    res.json({ data: entries.map(entry => entry.request) });
  });

  router.get('/product/requests/:id', ...read, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return outcome(res, 'NOT_FOUND');
    const actor = principal(res)!;
    const document = await db.productDocument.findFirst({
      where: { ...scope(actor), requestId: id.data },
      include: {
        request: { select: { id: true, title: true, status: true, revision: true, ownerId: true, assigneeId: true } },
        claims: { orderBy: [{ revision: 'asc' }, { id: 'asc' }] },
        conflicts: { include: { resolution: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        versions: { orderBy: { version: 'desc' }, include: { decision: true, tickets: { orderBy: { requirementKey: 'asc' } } } },
      },
    });
    if (!document) return outcome(res, 'NOT_FOUND');
    const { request } = document;
    const canReview = hasPermission(actor.role, 'product:review');
    const sourceIds = new Set(document.versions.flatMap(version => {
      const content = prdContent.parse(version.content);
      return [...content.evidenceIds, ...content.successMetrics.flatMap(metric =>
        [metric.baseline?.sourceId, metric.target?.sourceId].filter(id => id !== undefined))];
    }));
    const evidence = await db.workMessage.findMany({
      where: { requestId: request.id, id: { in: [...sourceIds] }, speaker: 'HUMAN' },
      select: { id: true, content: true }, orderBy: { revision: 'asc' },
    });
    const calls = await db.workEvent.findMany({
      where: { requestId: request.id, kind: 'TOOL', payload: { path: ['name'], equals: 'search_knowledge' } },
      select: { payload: true }, orderBy: { revision: 'desc' }, take: 60,
    });
    const knowledge = new Map<string, z.infer<typeof knowledgeResults>[number]>();
    for (const call of calls) {
      const parsed = knowledgeResults.safeParse((call.payload as Prisma.JsonObject).output);
      if (!parsed.success) continue;
      for (const hit of parsed.data) if (sourceIds.has(hit.chunkId)) knowledge.set(hit.chunkId, hit);
    }
    return outcome(res, {
      requestId: request.id, title: request.title, status: request.status, revision: request.revision,
      canReview, canContribute: true, canInvite: canReview || request.ownerId === actor.id,
      canReadConversation: request.ownerId === actor.id,
      canTrackTickets: hasPermission(actor.role, 'tickets:track') && (canReview || [request.ownerId, request.assigneeId].includes(actor.id)),
      claims: claimSnapshots(document.claims), conflicts: document.conflicts, versions: document.versions, evidence,
      knowledge: [...knowledge.values()].slice(0, 60),
    });
  });

  router.post('/product/requests/:id/stakeholders', ...write, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = inviteInput.safeParse(req.body);
    if (!id.success || !input.success) return sendError(res, 400, 'INVALID_STAKEHOLDER', 'Enter the email of a member of this organisation.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const document = await lockedDocument(tx, id.data, actor);
      if (!document) return 'NOT_FOUND';
      if (document.request.ownerId !== actor.id && !hasPermission(actor.role, 'product:review')) return 'FORBIDDEN';
      const member = await tx.membership.findFirst({
        where: { organisationId: actor.organisation.id, active: true, user: { email: input.data.email } },
        select: { userId: true },
      });
      if (!member) return 'NOT_FOUND';
      await tx.productParticipant.upsert({
        where: { documentId_userId: { documentId: document.id, userId: member.userId } },
        create: { documentId: document.id, userId: member.userId }, update: {},
      });
      return { added: true };
    });
    return outcome(res, result);
  });

  router.post('/product/requests/:id/claims', ...write, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const key = uuid.safeParse(req.get('Idempotency-Key'));
    const input = stakeholderInput.safeParse(req.body);
    if (!id.success || !key.success || !input.success) return sendError(res, 400, 'INVALID_CLAIM', 'Provide a topic, section, statement, revision and UUID Idempotency-Key.');
    const actor = principal(res)!;
    const { revision, statement, section, topic } = input.data;
    const result = await db.$transaction(async tx => {
      const document = await lockedDocument(tx, id.data, actor);
      if (!document) return 'NOT_FOUND';
      const previous = await tx.productClaim.findUnique({
        where: { documentId_authorId_clientKey: { documentId: document.id, authorId: actor.id, clientKey: key.data } },
      });
      if (previous) {
        if (previous.revision !== revision + 1 || previous.topic !== topic || previous.section !== section || previous.statement !== statement) return 'KEY_CONFLICT';
        return { claimId: previous.id, revision: previous.revision, replay: true };
      }
      if (document.request.revision !== revision) return 'STALE_PRODUCT_REVISION';
      if (document.request.status === 'RESOLVED') return 'PRODUCT_NOT_READY';
      const state = await productState(tx, document.id);
      if (state.claims.length >= 40 || revision >= 100) return 'PRODUCT_LIMIT';
      const claim = await tx.productClaim.create({ data: {
        documentId: document.id, authorId: actor.id, authorName: actor.name, clientKey: key.data,
        revision: revision + 1, topic, section, statement,
      } });
      const competing = state.active.filter(item => item.topic === topic && normalize(item.statement) !== normalize(statement));
      for (const prior of competing) await recordConflict(tx, document.id, prior.id, claim.id, section, topicConflict);
      const status = competing.length || state.blocked ? 'CONFLICT_DETECTED' : 'DRAFTING_PRD';
      const next = await advance(tx, document, status, 'PRODUCT_CLAIM', { claimId: claim.id, actorId: actor.id, topic });
      return { claimId: claim.id, revision: next, status };
    });
    return outcome(res, result, typeof result === 'object' && !('replay' in result) ? 202 : 200);
  });

  router.post('/product/requests/:id/conflicts/:conflictId/decision', ...decide, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const conflictId = uuid.safeParse(req.params.conflictId);
    const input = conflictResolutionInput.safeParse(req.body);
    if (!id.success || !conflictId.success || !input.success) return sendError(res, 400, 'INVALID_CONFLICT_DECISION', 'Choose a claim, provide a reason and include the current revision.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const document = await lockedDocument(tx, id.data, actor);
      if (!document) return 'NOT_FOUND';
      const conflict = await tx.productConflict.findFirst({
        where: { id: conflictId.data, documentId: document.id }, include: { resolution: true },
      });
      if (!conflict) return 'NOT_FOUND';
      const { claimId, reason, revision } = input.data;
      if (document.request.revision !== revision || conflict.resolution) return 'STALE_PRODUCT_REVISION';
      if (claimId !== conflict.leftId && claimId !== conflict.rightId) return 'BAD_CONFLICT_CHOICE';
      await tx.conflictResolution.create({ data: {
        conflictId: conflict.id, chosenClaimId: claimId, decidedBy: actor.id, reviewerName: actor.name, reason, revision: revision + 1,
      } });
      const reconciled = await productState(tx, document.id);
      for (const [index, left] of reconciled.active.entries()) {
        for (const right of reconciled.active.slice(index + 1)) {
          if (left.topic === right.topic && normalize(left.statement) !== normalize(right.statement)) {
            await recordConflict(tx, document.id, left.id, right.id, right.section, topicConflict);
          }
        }
      }
      const remaining = await tx.productConflict.count({ where: { documentId: document.id, resolution: null } });
      const status = remaining ? 'CONFLICT_DETECTED' : 'DRAFTING_PRD';
      return { revision: await advance(tx, document, status, 'PRODUCT_CONFLICT_DECISION', { conflictId: conflict.id, claimId, actorId: actor.id }), status };
    });
    return outcome(res, result, 202);
  });

  router.post('/product/requests/:id/versions/:versionId/decision', ...decide, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const versionId = uuid.safeParse(req.params.versionId);
    const input = prdDecisionInput.safeParse(req.body);
    if (!id.success || !versionId.success || !input.success) return sendError(res, 400, 'INVALID_PRD_DECISION', 'Provide a revision, digest, decision and reason.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const document = await lockedDocument(tx, id.data, actor);
      if (!document) return 'NOT_FOUND';
      const state = await productState(tx, document.id);
      if (state.blocked) return 'PRODUCT_CONFLICT_OPEN';
      const current = await tx.prdVersion.findFirst({
        where: { documentId: document.id }, orderBy: { version: 'desc' }, include: { decision: true },
      });
      if (!current) return 'PRODUCT_NOT_READY';
      const { revision, digest, decision, reason } = input.data;
      if (current.id !== versionId.data || current.revision !== revision || document.request.revision !== revision || current.digest !== digest) {
        return 'STALE_PRODUCT_REVISION';
      }
      const approved = decision === 'approve';
      if (current.decision) {
        if (current.decision.approved !== approved || current.decision.decidedBy !== actor.id || current.decision.reason !== reason) {
          return 'STALE_PRODUCT_REVISION';
        }
        return { status: document.request.status, ticketCount: await tx.engineeringTicket.count({ where: { versionId: current.id } }) };
      }
      if (document.request.status !== 'AWAITING_PRD_APPROVAL') return 'PRODUCT_NOT_READY';
      const body = prdContent.parse(current.content);
      const activeIds = state.active.map(claim => claim.id);
      if (new Set(body.coveredClaimIds).size !== activeIds.length || activeIds.some(id => !body.coveredClaimIds.includes(id))) {
        return 'STALE_PRODUCT_REVISION';
      }
      await tx.prdDecision.create({ data: { versionId: current.id, approved, decidedBy: actor.id, reviewerName: actor.name, reason } });
      const tickets = approved ? ticketRows(body, current.id) : [];
      if (tickets.length) await tx.engineeringTicket.createMany({ data: tickets });
      const status = approved ? 'TRACKING_DELIVERY' : 'PRODUCT_CHANGES_REQUESTED';
      await tx.workRequest.update({ where: { id: document.request.id }, data: { status } });
      await scheduleWaitingFollowUp(tx, document.request, status);
      await tx.workEvent.create({ data: {
        requestId: document.request.id, revision, step: document.request.steps,
        kind: 'PRD_DECISION', payload: { versionId: current.id, digest, approved, actorId: actor.id, ticketCount: tickets.length },
      } });
      return { status, ticketCount: tickets.length };
    });
    return outcome(res, result);
  });
  return router;
}
