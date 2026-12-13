import { z } from 'zod';

export const workCategorySchema = z.enum([
  'BUG', 'NEW_FEATURE', 'ENHANCEMENT', 'CONFIGURATION_OR_OPERATIONAL_ISSUE', 'DUPLICATE', 'PENDING_INVESTIGATION',
]);

export const workStatusSchema = z.enum([
  'GATHERING_CONTEXT', 'CLASSIFYING', 'AWAITING_INFORMATION', 'INVESTIGATING', 'DRAFTING_PRD', 'VALIDATING', 'ESCALATED',
]);
export type WorkStatus = z.infer<typeof workStatusSchema>;

export const createWorkSchema = z.strictObject({ content: z.string().trim().min(1).max(3000) });
export const replySchema = createWorkSchema.extend({ revision: z.number().int().positive() });
export const classificationSchema = z.object({
  category: workCategorySchema,
  confidence: z.number().min(0).max(1),
  rationale: z.string(),
  evidenceIds: z.array(z.uuid()),
  unresolvedSlots: z.array(z.string()),
  nextAction: z.string(),
  canonicalRequestId: z.uuid().nullable(),
});

export const workListItemSchema = z.object({
  id: z.uuid(), title: z.string(), status: workStatusSchema, revision: z.number(), updatedAt: z.iso.datetime(),
});

export const workDetailSchema = workListItemSchema.extend({
  conversations: z.array(z.object({ id: z.uuid(), createdAt: z.iso.datetime() })),
  messages: z.array(z.object({
    id: z.uuid(), conversationId: z.uuid(), revision: z.number(),
    speaker: z.enum(['HUMAN', 'ASSISTANT']), content: z.string(), createdAt: z.iso.datetime(),
  })),
  notes: z.array(z.object({
    id: z.uuid(), sourceId: z.uuid(), kind: z.enum(['FACT', 'ASSUMPTION']), slot: z.string(), value: z.string(),
  })),
  classifications: z.array(classificationSchema.extend({ id: z.uuid(), revision: z.number() })),
  lastFailure: z.string().nullable(),
});
