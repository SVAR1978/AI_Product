import { z } from 'zod';

export const knowledgeKind = z.enum(['POLICY', 'PRODUCT_DOCUMENTATION', 'INCIDENT', 'PRD', 'GENERAL', 'REVIEWED_FEEDBACK']);
export const ingestKnowledge = z.strictObject({
  key: z.string().min(2).max(80).regex(/^[a-z0-9][a-z0-9_-]+$/),
  title: z.string().trim().min(4).max(150),
  kind: knowledgeKind.exclude(['REVIEWED_FEEDBACK']),
  content: z.string().trim().min(20).max(16_000),
  sourceUrl: z.url({ protocol: /^https?$/ }).max(500).nullable(),
});
export const knowledgeQuery = z.strictObject({
  query: z.string().trim().min(3).max(400),
  kind: knowledgeKind.nullable(),
  limit: z.number().int().min(1).max(8),
});
export const knowledgeHit = z.strictObject({
  chunkId: z.uuid(), documentId: z.uuid(), versionId: z.uuid(), version: z.number().int().positive(),
  title: z.string(), kind: knowledgeKind, offset: z.number().int().nonnegative(),
  excerpt: z.string().max(1200), sourceUrl: z.string().nullable(), feedbackId: z.uuid().nullable(),
  score: z.number(), mode: z.enum(['semantic', 'lexical']),
});
export const knowledgeResults = z.array(knowledgeHit).max(8);
export const ticketStatus = z.enum(['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE']);
export const updateTicket = z.strictObject({
  revision: z.number().int().positive(), status: ticketStatus,
  blocker: z.string().trim().min(5).max(600).nullable(),
  evidence: z.string().trim().min(10).max(1000).nullable(),
}).refine(value => (value.status !== 'BLOCKED' || value.blocker !== null)
  && (value.status !== 'DONE' || value.evidence !== null), 'Blockers and completion evidence are required for those states.');
