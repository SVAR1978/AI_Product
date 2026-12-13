import { emailSchema, updateTicket, type Identity } from '@agent/contracts';
import type { Prisma, PrismaClient } from '@agent/database';
import { Router, type RequestHandler, type Response } from 'express';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { scheduleFollowUp, scheduleWaitingFollowUp } from '../background/follow-ups.js';
import { sendError } from '../http.js';
import { ingestVersion } from '../knowledge/store.js';
import { hasPermission, principal, requirePermission } from '../rbac.js';
import { workflowRateLimiter } from '../redis.js';
import { resolutionDigest, resolutionEvidence } from './proof.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const revision = z.strictObject({ revision: z.number().int().positive() });
const reason = z.string().trim().min(5).max(1000);
const feedbackReview = z.strictObject({ decision: z.enum(['approve', 'reject']), reason });
const errors = {
  NOT_FOUND: [404, 'This workflow resource is unavailable.'],
  FORBIDDEN: [403, 'You do not have permission for this workflow action.'],
  STALE: [409, 'The workflow changed. Refresh before retrying.'],
  NOT_VALIDATED: [409, 'This request does not have current evidence that supports resolution.'],
  DEPENDENCY_PENDING: [409, 'Complete prerequisite tickets first, or reopen dependent tickets before changing this one.'],
  INVALID_STATE: [409, 'This action is unavailable in the current workflow state.'],
  LIMIT: [409, 'This workflow reached its input limit.'],
} as const;
type ErrorCode = keyof typeof errors;
function respond(res: Response, result: ErrorCode | object, status = 200) {
  if (typeof result === 'string') {
    const [code, message] = errors[result];
    return sendError(res, code, result, message);
  }
  return res.status(status).json({ data: result });
}

function visible(id: string, actor: Identity): Prisma.WorkRequestWhereInput {
  return {
    id, organisationId: actor.organisation.id,
    ...(actor.role === 'ADMIN' ? {} : { OR: [
      { ownerId: actor.id }, { assigneeId: actor.id },
      ...(hasPermission(actor.role, 'patches:review') ? [{ patches: { some: {} } }] : []),
      ...(hasPermission(actor.role, 'product:review') ? [{ product: { isNot: null } }] : []),
    ] }),
  };
}

async function lock(tx: Prisma.TransactionClient, id: string, actor: Identity) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "WorkRequest" WHERE id = ${id}::uuid AND "organisationId" = ${actor.organisation.id}::uuid FOR UPDATE`;
  return row ? tx.workRequest.findFirst({ where: visible(id, actor) }) : null;
}

export function lifecycleRoutes(db: PrismaClient, redis: Redis, auth: RequestHandler, namespace: string) {
  const router = Router();
  const read = [auth, requirePermission('requests:read')];
  const mutate = [auth, requirePermission('requests:write'), workflowRateLimiter(redis, namespace)];
  const review = [auth, requirePermission('feedback:review'), workflowRateLimiter(redis, namespace)];
  router.use(['/workflow', '/notifications'], (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/workflow/requests/:id', ...read, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return respond(res, 'NOT_FOUND');
    const actor = principal(res)!;
    const row = await db.workRequest.findFirst({
      where: visible(id.data, actor), select: {
        id: true, revision: true, status: true, ownerId: true, assigneeId: true,
        followUps: { take: 60, orderBy: { dueAt: 'desc' }, select: { id: true, reason: true, dueAt: true, status: true } },
        resolutions: { take: 20, orderBy: { createdAt: 'desc' } },
        feedback: { take: 40, orderBy: { createdAt: 'desc' }, select: { id: true, message: true, status: true, reviewReason: true } },
        events: { where: { kind: { in: ['ASSIGNED', 'TICKET_STATUS', 'VALIDATED', 'RESOLUTION', 'REOPEN'] } },
          take: 50, orderBy: { createdAt: 'desc' }, select: { id: true, kind: true, revision: true, payload: true, createdAt: true } },
      },
    });
    if (!row) return respond(res, 'NOT_FOUND');
    const member = row.assigneeId ? await db.membership.findUnique({
      where: { organisationId_userId: { organisationId: actor.organisation.id, userId: row.assigneeId } },
      select: { user: { select: { name: true, email: true } } },
    }) : null;
    return respond(res, { ...row, assignee: member?.user ?? null, isOwner: row.ownerId === actor.id,
      canValidate: row.status === 'AWAITING_REVIEW' ? row.ownerId !== actor.id && hasPermission(actor.role, 'patches:review')
        : row.ownerId === actor.id || row.assigneeId === actor.id || actor.role === 'ADMIN',
      canAssign: row.ownerId === actor.id || actor.role === 'ADMIN',
      canManage: row.ownerId === actor.id || row.assigneeId === actor.id || actor.role === 'ADMIN',
    });
  });

  router.post('/workflow/requests/:id/assignment', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = revision.extend({ email: emailSchema.nullable() }).safeParse(req.body);
    if (!id.success || !input.success) return sendError(res, 400, 'INVALID_ASSIGNMENT', 'Provide the current revision and an organisation email or null.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const row = await lock(tx, id.data, actor);
      if (!row) return 'NOT_FOUND';
      if (row.ownerId !== actor.id && actor.role !== 'ADMIN') return 'FORBIDDEN';
      if (row.revision !== input.data.revision) return 'STALE';
      const member = input.data.email ? await tx.membership.findFirst({
        where: { organisationId: row.organisationId, active: true, user: { email: input.data.email } },
        select: { userId: true },
      }) : null;
      if (input.data.email && !member) return 'NOT_FOUND';
      const assigneeId = member?.userId ?? null;
      if (row.assigneeId !== assigneeId) {
        await tx.workRequest.update({ where: { id: row.id }, data: { assigneeId } });
        await tx.workEvent.create({ data: { requestId: row.id, revision: row.revision, step: row.steps, kind: 'ASSIGNED',
          payload: { actorId: actor.id, assigneeId, previousAssigneeId: row.assigneeId } } });
      }
      return { assigneeId };
    });
    return respond(res, result);
  });

  router.post('/workflow/requests/:id/follow-ups', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = revision.extend({ reason, dueAt: z.iso.datetime({ offset: true }) }).safeParse(req.body);
    const key = uuid.safeParse(req.get('Idempotency-Key'));
    if (!id.success || !input.success || !key.success) return sendError(res, 400, 'INVALID_FOLLOW_UP', 'Provide a revision, reason, due date and UUID Idempotency-Key.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const row = await lock(tx, id.data, actor);
      if (!row) return 'NOT_FOUND';
      if (![row.ownerId, row.assigneeId].includes(actor.id) && actor.role !== 'ADMIN') return 'FORBIDDEN';
      if (row.revision !== input.data.revision) return 'STALE';
      if (row.status === 'RESOLVED') return 'INVALID_STATE';
      const dueAt = new Date(input.data.dueAt);
      const existing = await tx.followUp.findUnique({
        where: { requestId_revision_key: { requestId: row.id, revision: row.revision, key: `manual:${key.data}` } },
      });
      if (existing && (existing.reason !== input.data.reason || existing.dueAt.getTime() !== dueAt.getTime())) return 'STALE';
      if (existing) return { id: existing.id, status: existing.status };
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      if (dueAt.getTime() < clock!.now.getTime() - 5000 || dueAt.getTime() > clock!.now.getTime() + 30 * 86_400_000) return 'INVALID_STATE';
      const followUp = await scheduleFollowUp(tx, row, { key: `manual:${key.data}`, actorId: actor.id, reason: input.data.reason, dueAt });
      return { id: followUp.id, status: followUp.status };
    });
    return respond(res, result, 202);
  });

  router.get('/notifications', ...read, async (_req, res) => {
    const actor = principal(res)!;
    const rows = await db.notification.findMany({
      where: { organisationId: actor.organisation.id, recipientId: actor.id }, take: 60, orderBy: { createdAt: 'desc' },
      select: { id: true, requestId: true, message: true, createdAt: true, readAt: true },
    });
    return respond(res, rows);
  });
  router.post('/notifications/:id/read', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return respond(res, 'NOT_FOUND');
    const actor = principal(res)!;
    const where = { id: id.data, organisationId: actor.organisation.id, recipientId: actor.id };
    const notification = await db.notification.findFirst({ where });
    if (!notification) return respond(res, 'NOT_FOUND');
    await db.notification.updateMany({ where: { ...where, readAt: null }, data: { readAt: new Date() } });
    return respond(res, { read: true });
  });

  router.post('/workflow/requests/:id/tickets/:ticketId', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const ticketId = uuid.safeParse(req.params.ticketId);
    const input = updateTicket.safeParse(req.body);
    if (!id.success || !ticketId.success || !input.success) return sendError(res, 400, 'INVALID_TICKET', 'Provide the ticket revision, status and required blocker or evidence.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const row = await lock(tx, id.data, actor);
      if (!row) return 'NOT_FOUND';
      if (!hasPermission(actor.role, 'tickets:track') || !(row.assigneeId === actor.id || row.ownerId === actor.id || hasPermission(actor.role, 'product:review'))) return 'FORBIDDEN';
      if (!['TRACKING_DELIVERY', 'VALIDATING'].includes(row.status)) return 'INVALID_STATE';
      const ticket = await tx.engineeringTicket.findFirst({
        where: { id: ticketId.data, version: { revision: row.revision, document: { requestId: row.id }, decision: { approved: true } } },
      });
      if (!ticket) return 'STALE';
      const update = input.data;
      if (ticket.revision !== update.revision) return 'STALE';
      const all = await tx.engineeringTicket.findMany({
        where: { versionId: ticket.versionId }, select: { id: true, requirementKey: true, status: true, dependencyKeys: true },
      });
      if (update.status === 'DONE' && ticket.dependencyKeys.some(key => !all.some(item => item.requirementKey === key && item.status === 'DONE'))) {
        return 'DEPENDENCY_PENDING';
      }
      if (ticket.status === 'DONE' && update.status !== 'DONE' &&
        all.some(item => item.status === 'DONE' && item.dependencyKeys.includes(ticket.requirementKey))) return 'DEPENDENCY_PENDING';
      await tx.engineeringTicket.update({ where: { id: ticket.id }, data: {
        status: update.status, revision: { increment: 1 }, blocker: update.status === 'BLOCKED' ? update.blocker : null,
        completionEvidence: update.status === 'DONE' ? update.evidence : null,
      } });
      const validated = update.status === 'DONE' && all.every(item => item.id === ticket.id || item.status === 'DONE');
      const status = validated ? 'VALIDATING' : 'TRACKING_DELIVERY';
      await tx.workRequest.update({ where: { id: row.id }, data: { status } });
      await tx.workEvent.create({ data: { requestId: row.id, revision: row.revision, step: row.steps, kind: 'TICKET_STATUS',
        payload: { actorId: actor.id, ticketId: ticket.id, from: ticket.status, to: update.status, blocker: update.blocker, evidence: update.evidence } } });
      await scheduleWaitingFollowUp(tx, row, status);
      return { status, ticketRevision: ticket.revision + 1 };
    });
    return respond(res, result);
  });

  router.post('/workflow/requests/:id/validate', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = revision.safeParse(req.body);
    if (!id.success || !input.success) return sendError(res, 400, 'INVALID_VALIDATION', 'Provide the current request revision.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const row = await lock(tx, id.data, actor);
      if (!row) return 'NOT_FOUND';
      if (row.revision !== input.data.revision) return 'STALE';
      if (row.status === 'AWAITING_REVIEW') {
        if (actor.id === row.ownerId || !hasPermission(actor.role, 'patches:review')) return 'FORBIDDEN';
      } else if (![row.ownerId, row.assigneeId].includes(actor.id) && actor.role !== 'ADMIN') return 'FORBIDDEN';
      const evidence = await resolutionEvidence(tx, row);
      if (!evidence) return 'NOT_VALIDATED';
      const digest = resolutionDigest(row, evidence);
      const record = await tx.resolutionRecord.upsert({
        where: { requestId_revision_digest: { requestId: row.id, revision: row.revision, digest } },
        create: { requestId: row.id, revision: row.revision, digest, kind: evidence.kind, evidence, validatedBy: actor.id }, update: {},
      });
      await tx.workRequest.update({ where: { id: row.id }, data: { status: 'VALIDATING' } });
      await tx.workEvent.create({ data: { requestId: row.id, revision: row.revision, step: row.steps, kind: 'VALIDATED',
        payload: { actorId: actor.id, resolutionId: record.id, digest } } });
      await scheduleWaitingFollowUp(tx, row, 'VALIDATING');
      return { id: record.id, digest, kind: record.kind };
    });
    return respond(res, result);
  });

  router.post('/workflow/requests/:id/resolve', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = revision.extend({ resolutionId: uuid, digest: z.string().regex(/^[0-9a-f]{64}$/), reason }).safeParse(req.body);
    if (!id.success || !input.success) return sendError(res, 400, 'INVALID_RESOLUTION', 'Provide the reviewed resolution ID, digest, revision and reason.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const row = await lock(tx, id.data, actor);
      if (!row) return 'NOT_FOUND';
      if (row.ownerId !== actor.id) return 'FORBIDDEN';
      if (row.revision !== input.data.revision) return 'STALE';
      const record = await tx.resolutionRecord.findFirst({
        where: { id: input.data.resolutionId, requestId: row.id, revision: row.revision, digest: input.data.digest },
      });
      if (!record) return 'NOT_VALIDATED';
      if (row.status === 'RESOLVED' && record.confirmedBy === actor.id && record.reason === input.data.reason) return { status: row.status };
      if (row.status !== 'VALIDATING' || record.confirmedAt) return 'INVALID_STATE';
      const proof = await resolutionEvidence(tx, row);
      if (!proof || resolutionDigest(row, proof) !== record.digest) return 'NOT_VALIDATED';
      await tx.resolutionRecord.update({ where: { id: record.id }, data: { confirmedBy: actor.id, confirmedAt: new Date(), reason: input.data.reason } });
      await tx.workRequest.update({ where: { id: row.id }, data: { status: 'RESOLVED' } });
      await tx.workEvent.create({ data: { requestId: row.id, revision: row.revision, step: row.steps, kind: 'RESOLUTION',
        payload: { actorId: actor.id, resolutionId: record.id, reason: input.data.reason } } });
      return { status: 'RESOLVED' };
    });
    return respond(res, result);
  });

  router.post('/workflow/requests/:id/reopen', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = revision.extend({ reason }).safeParse(req.body);
    if (!id.success || !input.success) return sendError(res, 400, 'INVALID_REOPEN', 'Provide the current revision and a reopening reason.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const row = await lock(tx, id.data, actor);
      if (!row) return 'NOT_FOUND';
      if (row.ownerId !== actor.id && actor.role !== 'ADMIN') return 'FORBIDDEN';
      if (row.revision !== input.data.revision) return 'STALE';
      if (!['RESOLVED', 'ESCALATED'].includes(row.status)) return 'INVALID_STATE';
      if (row.revision >= 100) return 'LIMIT';
      const conversation = await tx.conversation.create({ data: { requestId: row.id } });
      const next = row.revision + 1;
      const product = await tx.productDocument.findUnique({ where: { requestId: row.id }, select: {
        conflicts: { where: { resolution: null }, take: 1, select: { id: true } },
      } });
      const status = product ? (product.conflicts.length ? 'CONFLICT_DETECTED' : 'DRAFTING_PRD') : 'GATHERING_CONTEXT';
      await tx.workRequest.update({ where: { id: row.id }, data: { status, revision: next, steps: 0, modelCalls: 0 } });
      await tx.workMessage.create({ data: {
        requestId: row.id, revision: next, conversationId: conversation.id, speaker: 'HUMAN', content: input.data.reason,
      } });
      await tx.workEvent.create({ data: { requestId: row.id, revision: next, step: 0, kind: 'REOPEN',
        payload: { actorId: actor.id, previousRevision: row.revision, reason: input.data.reason } } });
      if (status === 'CONFLICT_DETECTED') await scheduleWaitingFollowUp(tx, { ...row, revision: next }, status);
      else await tx.agentJob.create({ data: { requestId: row.id, revision: next, conversationId: conversation.id } });
      return { status, revision: next };
    });
    return respond(res, result, 202);
  });

  router.post('/workflow/requests/:id/feedback', ...mutate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = revision.extend({ message: z.string().trim().min(20).max(1200) }).safeParse(req.body);
    if (!id.success || !input.success) return sendError(res, 400, 'INVALID_FEEDBACK', 'Provide the current revision and specific feedback.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const row = await lock(tx, id.data, actor);
      if (!row) return 'NOT_FOUND';
      if (![row.ownerId, row.assigneeId].includes(actor.id)) return 'FORBIDDEN';
      if (row.revision !== input.data.revision) return 'STALE';
      if (await tx.requestFeedback.count({ where: { requestId: row.id } }) >= 40) return 'LIMIT';
      const confirmation = await tx.resolutionRecord.findFirst({ where: {
        requestId: row.id, revision: row.revision, confirmedAt: { not: null },
      }, select: { id: true } });
      const feedback = await tx.requestFeedback.create({ data: {
        requestId: row.id, revision: row.revision, authorId: actor.id, resolutionId: confirmation?.id, message: input.data.message,
      } });
      return { id: feedback.id, status: feedback.status };
    });
    return respond(res, result, 202);
  });

  router.get('/workflow/feedback', auth, requirePermission('feedback:review'), async (_req, res) => {
    const actor = principal(res)!;
    const rows = await db.requestFeedback.findMany({
      where: { status: 'PENDING', authorId: { not: actor.id }, request: { organisationId: actor.organisation.id } },
      take: 60, orderBy: { createdAt: 'asc' }, select: {
        id: true, requestId: true, revision: true, message: true, resolutionId: true, request: { select: { title: true } },
      },
    });
    return respond(res, rows);
  });

  router.post('/workflow/feedback/:id/review', ...review, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = feedbackReview.safeParse(req.body);
    if (!id.success || !input.success) return sendError(res, 400, 'INVALID_FEEDBACK_REVIEW', 'Provide an approval or rejection with a reason.');
    const actor = principal(res)!;
    const result = await db.$transaction(async tx => {
      const feedback = await tx.requestFeedback.findFirst({
        where: { id: id.data, request: { organisationId: actor.organisation.id } },
        select: { id: true, requestId: true, authorId: true, revision: true, message: true, request: { select: { title: true } } },
      });
      if (!feedback) return 'NOT_FOUND';
      if (feedback.authorId === actor.id) return 'FORBIDDEN';
      const status = input.data.decision === 'approve' ? 'APPROVED' : 'REJECTED';
      const update = await tx.requestFeedback.updateMany({ where: { id: feedback.id, status: 'PENDING' }, data: {
        status, reviewerId: actor.id, reviewReason: input.data.reason, reviewedAt: new Date(),
      } });
      if (!update.count) return 'STALE';
      if (status === 'APPROVED') await ingestVersion(tx, actor.organisation.id, actor.id, {
        key: `feedback-${feedback.id}`, kind: 'REVIEWED_FEEDBACK', title: `Reviewed feedback · ${feedback.request.title}`.slice(0, 150),
        content: `Stakeholder feedback\n${feedback.message}\n\nReview reason\n${input.data.reason}`, sourceUrl: null, sourceFeedbackId: feedback.id,
      });
      return { status };
    });
    return respond(res, result);
  });
  return router;
}
