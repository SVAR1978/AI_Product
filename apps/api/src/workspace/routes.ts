import { auditGroup, auditGroups, ticketStatus } from '@agent/contracts';
import type { Prisma, PrismaClient } from '@agent/database';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { sendError } from '../http.js';
import { hasPermission, principal, requirePermission } from '../rbac.js';
import { ownedOrAssigned, productVisibility, requestVisibility } from './scopes.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const pageSize = 30;
const eventSelect = {
  id: true, kind: true, revision: true, step: true, createdAt: true, payload: true,
  request: { select: { id: true, title: true } },
} satisfies Prisma.WorkEventSelect;
const eventOrder = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.WorkEventOrderByWithRelationInput[];
const requestSelect = { id: true, title: true, status: true, revision: true, updatedAt: true } satisfies Prisma.WorkRequestSelect;
const activityKinds = [...auditGroups.workflow, ...auditGroups.product, 'PROPOSAL', 'PATCH_APPROVED', 'REVIEW', 'FAILURE'];
const toolKinds = ['TOOL_INTENT', 'TOOL', 'TEST', 'REVIEW'];
const detailFields = [
  'name', 'code', 'status', 'from', 'to', 'action', 'decision', 'outcome', 'approved', 'passed',
  'attempt', 'exitCode', 'version', 'durationMs', 'adapter', 'integrity', 'model', 'verdict',
];

function eventView({ payload, ...event }: Prisma.WorkEventGetPayload<{ select: typeof eventSelect }>) {
  const details: Record<string, string | number | boolean> = {};
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    for (const key of detailFields) {
      const value = payload[key];
      if (typeof value === 'number' || typeof value === 'boolean' ||
        (typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value))) details[key] = value;
    }
    if (event.kind === 'MODEL' && payload.usage && typeof payload.usage === 'object' && !Array.isArray(payload.usage)) {
      for (const key of ['inputTokens', 'outputTokens']) {
        const count = payload.usage[key];
        if (typeof count === 'number') details[key] = count;
      }
    }
    if (event.kind === 'TEST' && payload.report && typeof payload.report === 'object' && !Array.isArray(payload.report)) {
      const { exitCode } = payload.report;
      if (typeof exitCode === 'number') details.exitCode = exitCode;
    }
  }
  return { ...event, details };
}

function page<T extends { id: string }>(rows: T[]) {
  const data = rows.slice(0, pageSize);
  return { data, meta: { nextCursor: rows.length > pageSize ? data.at(-1)!.id : null } };
}

function before(cursor: { id: string }, field: 'updatedAt' | 'createdAt', time: Date): Prisma.WorkEventWhereInput & Prisma.EngineeringTicketWhereInput {
  return { OR: [{ [field]: { lt: time } }, { [field]: time, id: { lt: cursor.id } }] };
}

export function workspaceRoutes(db: PrismaClient, auth: RequestHandler) {
  const router = Router();
  const read = [auth, requirePermission('requests:read')];
  const noStore: RequestHandler = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

  router.get('/workspace/overview', noStore, ...read, async (_req, res) => {
    const actor = principal(res)!;
    const scope = ownedOrAssigned(actor);
    const [counts, requests, activity, unread, patchReviews, productReviews] = await Promise.all([
      db.workRequest.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
      db.workRequest.findMany({ where: scope, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 6, select: requestSelect }),
      db.workEvent.findMany({ where: { request: scope, kind: { in: activityKinds } }, select: eventSelect, orderBy: eventOrder, take: 7 }),
      db.notification.count({ where: { organisationId: actor.organisation.id, recipientId: actor.id, readAt: null } }),
      hasPermission(actor.role, 'patches:review') ? db.patchProposal.count({ where: {
        status: 'PENDING', request: { organisationId: actor.organisation.id, status: 'AWAITING_PATCH_APPROVAL', ownerId: { not: actor.id } },
      } }) : 0,
      hasPermission(actor.role, 'product:review') ? db.productDocument.count({ where: {
        request: { organisationId: actor.organisation.id, status: { in: ['AWAITING_PRD_APPROVAL', 'CONFLICT_DETECTED'] } },
      } }) : 0,
    ]);
    res.json({ data: {
      counts: counts.map(row => ({ status: row.status, count: row._count._all })),
      requests, activity: activity.map(eventView), unread, patchReviews, productReviews,
    } });
  });

  async function history(where: Prisma.WorkEventWhereInput, cursorId?: string) {
    const cursor = cursorId ? await db.workEvent.findFirst({
      where: { ...where, id: cursorId }, select: { id: true, createdAt: true },
    }) : null;
    if (cursorId && !cursor) return null;
    const rows = await db.workEvent.findMany({
      where: { AND: [where, ...(cursor ? [before(cursor, 'createdAt', cursor.createdAt)] : [])] },
      select: eventSelect, orderBy: eventOrder, take: pageSize + 1,
    });
    return page(rows.map(eventView));
  }

  router.get('/requests/:id/tool-history', noStore, ...read, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const input = z.strictObject({ cursor: uuid.optional() }).safeParse(req.query);
    if (!input.success) return sendError(res, 400, 'INVALID_CURSOR', 'Use the cursor returned by the previous page.');
    if (!id.success) return sendError(res, 404, 'NOT_FOUND', 'This request is unavailable.');
    const request = { ...requestVisibility(principal(res)!), id: id.data };
    if (!await db.workRequest.findFirst({ where: request, select: { id: true } })) {
      return sendError(res, 404, 'NOT_FOUND', 'This request is unavailable.');
    }
    const response = await history({ request, kind: { in: toolKinds } }, input.data.cursor);
    if (!response) return sendError(res, 404, 'NOT_FOUND', 'This cursor is unavailable.');
    res.json(response);
  });

  router.get('/audit', noStore, auth, requirePermission('audit:read'), async (req, res) => {
    const input = z.strictObject({ cursor: uuid.optional(), group: auditGroup.optional() }).safeParse(req.query);
    if (!input.success) return sendError(res, 400, 'INVALID_FILTER', 'Choose a supported audit event group and cursor.');
    const response = await history({
      request: { organisationId: principal(res)!.organisation.id },
      ...(input.data.group && { kind: { in: [...auditGroups[input.data.group]] } }),
    }, input.data.cursor);
    if (!response) return sendError(res, 404, 'NOT_FOUND', 'This cursor is unavailable.');
    res.json(response);
  });

  router.get('/tickets', noStore, ...read, async (req, res) => {
    const input = z.strictObject({ cursor: uuid.optional(), status: ticketStatus.optional() }).safeParse(req.query);
    if (!input.success) return sendError(res, 400, 'INVALID_FILTER', 'Choose a supported ticket status and cursor.');
    const scope: Prisma.EngineeringTicketWhereInput = {
      version: { document: productVisibility(principal(res)!), decision: { approved: true } },
      status: input.data.status,
    };
    const cursor = input.data.cursor ? await db.engineeringTicket.findFirst({
      where: { ...scope, id: input.data.cursor }, select: { id: true, updatedAt: true },
    }) : null;
    if (input.data.cursor && !cursor) return sendError(res, 404, 'NOT_FOUND', 'This cursor is unavailable.');
    const rows = await db.engineeringTicket.findMany({
      where: { AND: [scope, ...(cursor ? [before(cursor, 'updatedAt', cursor.updatedAt)] : [])] },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: pageSize + 1,
      select: {
        id: true, title: true, priority: true, status: true, updatedAt: true,
        version: { select: { version: true, revision: true, document: { select: { request: { select: {
          id: true, title: true, revision: true,
        } } } } } },
      },
    });
    res.json(page(rows.map(({ version, ...ticket }) => {
      const { revision, ...request } = version.document.request;
      return { ...ticket, request, prdVersion: version.version, historical: version.revision !== revision };
    })));
  });

  return router;
}
