import { patchDecision } from '@agent/contracts';
import type { PrismaClient } from '@agent/database';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { sendError } from '../http.js';
import { hasPermission, principal, requirePermission } from '../rbac.js';

const uuid = z.uuid().transform(value => value.toLowerCase());

export function engineeringRoutes(db: PrismaClient, auth: RequestHandler) {
  const router = Router();
  const guard = [auth, requirePermission('patches:review')];
  router.get('/engineering/approvals', ...guard, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const actor = principal(res)!;
    const rows = await db.patchProposal.findMany({
      where: { status: 'PENDING', request: { organisationId: actor.organisation.id, status: 'AWAITING_PATCH_APPROVAL' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 50,
      select: { id: true, requestId: true, ordinal: true, request: { select: { title: true, ownerId: true } } },
    });
    res.json({ data: rows.map(row => ({
      id: row.id, requestId: row.requestId, ordinal: row.ordinal, title: row.request.title, canDecide: row.request.ownerId !== actor.id,
    })) });
  });

  router.post('/requests/:id/patches/:patchId/decision', ...guard, async (req, res) => {
    const requestId = uuid.safeParse(req.params.id);
    const patchId = uuid.safeParse(req.params.patchId);
    const body = patchDecision.safeParse(req.body);
    if (!requestId.success || !patchId.success || !body.success) return sendError(res, 400, 'INVALID_APPROVAL', 'Provide a patch ID, revision, digest and decision.');
    const actor = principal(res)!;
    const { revision, digest, decision } = body.data;
    const result = await db.$transaction(async tx => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "WorkRequest" WHERE id = ${requestId.data}::uuid AND "organisationId" = ${actor.organisation.id}::uuid FOR UPDATE
      `;
      if (!locked) return 'NOT_FOUND';
      const request = await tx.workRequest.findUniqueOrThrow({ where: { id: locked.id } });
      const patch = await tx.patchProposal.findFirst({ where: { requestId: locked.id, id: patchId.data } });
      const membership = await tx.membership.findUnique({
        where: { organisationId_userId: { organisationId: actor.organisation.id, userId: actor.id } },
      });
      if (!patch) return 'NOT_FOUND';
      if (request.ownerId === actor.id || !membership?.active || !hasPermission(membership.role, 'patches:review')) return 'FORBIDDEN';
      if (request.revision !== revision || patch.revision !== revision || patch.digest !== digest
        || patch.status !== 'PENDING' || request.status !== 'AWAITING_PATCH_APPROVAL') return 'STALE_APPROVAL';
      const approved = decision === 'approve';
      await tx.patchProposal.update({ where: { id: patch.id }, data: {
        status: approved ? 'APPROVED' : 'REJECTED', decidedBy: actor.id, decidedAt: new Date(),
      } });
      await tx.workRequest.update({ where: { id: request.id }, data: { status: approved ? 'TESTING' : 'ESCALATED' } });
      if (approved) {
        const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
        await tx.agentJob.update({ where: { requestId_revision: { requestId: request.id, revision } }, data: {
          status: 'QUEUED', availableAt: clock!.now, attempts: 0, turnSteps: 0, leaseToken: null, leaseUntil: null,
        } });
      }
      await tx.workEvent.create({ data: {
        requestId: request.id, revision, step: request.steps, kind: approved ? 'PATCH_APPROVED' : 'FAILURE',
        payload: { patchId: patch.id, digest, actorId: actor.id, ...(approved ? {} : { code: 'PATCH_REJECTED', reason: 'An engineer rejected the candidate.' }) },
      } });
      return approved ? 'TESTING' : 'ESCALATED';
    });
    if (result === 'NOT_FOUND') return sendError(res, 404, result, 'This patch is unavailable.');
    if (result === 'FORBIDDEN') return sendError(res, 403, result, 'An independent engineer must decide on this candidate.');
    if (result === 'STALE_APPROVAL') return sendError(res, 409, result, 'Refresh the request before deciding on the current candidate.');
    res.status(202).json({ data: { status: result } });
  });
  return router;
}
