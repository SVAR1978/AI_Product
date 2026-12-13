import { z } from 'zod';
import { ticketStatus } from './knowledge.js';
import { workListItemSchema, workStatusSchema } from './requests.js';

export const historyEvent = z.object({
  id: z.uuid(), kind: z.string(), revision: z.number().int(), step: z.number().int(),
  createdAt: z.iso.datetime(), request: z.object({ id: z.uuid(), title: z.string() }),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export const historyResponse = z.object({
  data: z.array(historyEvent), meta: z.object({ nextCursor: z.uuid().nullable() }),
});
export const auditGroups = {
  workflow: ['INTAKE', 'REPLY', 'DECISION', 'ASSIGNED', 'TICKET_STATUS', 'VALIDATED', 'RESOLUTION', 'REOPEN'],
  tools: ['TOOL_INTENT', 'TOOL', 'TEST', 'REVIEW', 'PROPOSAL', 'PATCH_APPROVED'],
  product: ['PRD_DRAFTED', 'PRD_DECISION', 'PRODUCT_CLAIM', 'PRODUCT_CONFLICT_DETECTED', 'PRODUCT_CONFLICT_DECISION'],
  failures: ['RETRY', 'FAILURE'],
  model: ['MODEL'],
} as const;
export const auditGroup = z.enum(['workflow', 'tools', 'product', 'failures', 'model']);

export const overviewResponse = z.object({
  data: z.object({
    counts: z.array(z.object({ status: workStatusSchema, count: z.number().int().nonnegative() })),
    unread: z.number().int().nonnegative(),
    patchReviews: z.number().int().nonnegative(),
    productReviews: z.number().int().nonnegative(),
    requests: z.array(workListItemSchema), activity: z.array(historyEvent),
  }),
});

export const ticketsResponse = z.object({
  data: z.array(z.object({
    id: z.uuid(), title: z.string(), priority: z.string(), status: ticketStatus, updatedAt: z.iso.datetime(),
    prdVersion: z.number().int(), historical: z.boolean(),
    request: z.object({ id: z.uuid(), title: z.string() }),
  })),
  meta: z.object({ nextCursor: z.uuid().nullable() }),
});
