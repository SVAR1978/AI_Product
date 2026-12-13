import { z } from 'zod';
import { knowledgeHit, ticketStatus } from './knowledge.js';

export const productKey = z.string().min(2).max(60).regex(/^[a-z][a-z0-9_]*$/);
export const productSections = z.enum(['functional_requirements', 'non_functional_requirements', 'constraints', 'success_metrics', 'scope', 'other']);
export const stakeholderInput = z.strictObject({
  topic: productKey, section: productSections, statement: z.string().trim().min(5).max(1000), revision: z.number().int().positive(),
});
export const conflictResolutionInput = z.strictObject({
  claimId: z.uuid(), reason: z.string().trim().min(5).max(600), revision: z.number().int().positive(),
});
export const prdDecisionInput = z.strictObject({
  revision: z.number().int().positive(), digest: z.string().regex(/^[0-9a-f]{64}$/),
  decision: z.enum(['approve', 'reject']), reason: z.string().trim().min(5).max(600),
});

const text = z.string().trim().min(4).max(500);
const list = z.array(text).max(8);
const sourcedValue = z.strictObject({ value: z.string().trim().min(1).max(120), sourceId: z.uuid() });
export const prdContent = z.strictObject({
  title: z.string().trim().min(4).max(150),
  executiveSummary: text, businessProblem: text, background: text,
  targetUsers: list.min(1), businessObjectives: list.min(1),
  functionalRequirements: z.array(z.strictObject({
    key: productKey, title: z.string().trim().min(4).max(120), description: text, userStory: text,
    acceptanceCriteriaKeys: z.array(productKey).min(1).max(8),
    dependencyKeys: z.array(productKey).max(6),
    priority: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  })).min(1).max(6),
  nonFunctionalRequirements: list,
  proposedSolution: text,
  alternatives: list.min(1),
  dependencies: list, constraints: list, edgeCases: list, risks: list,
  acceptanceCriteria: z.array(z.strictObject({ key: productKey, condition: text })).min(1).max(12),
  successMetrics: z.array(z.strictObject({
    name: z.string().trim().min(4).max(100), measurement: text,
    baseline: sourcedValue.nullable(), target: sourcedValue.nullable(),
  })).min(1).max(5),
  outOfScope: list, unresolvedQuestions: list, assumptions: list,
  evidenceIds: z.array(z.uuid()).min(1).max(16),
  coveredClaimIds: z.array(z.uuid()).max(40),
});

export type PrdContent = z.infer<typeof prdContent>;

export const claimView = z.object({
  id: z.uuid(), authorName: z.string(), section: productSections, topic: productKey, statement: z.string(), createdAt: z.iso.datetime(),
});

export const productView = z.object({
  requestId: z.uuid(), revision: z.number(), title: z.string(), status: z.string(),
  canReview: z.boolean(), canContribute: z.boolean(), canInvite: z.boolean(), canReadConversation: z.boolean(), canTrackTickets: z.boolean(),
  claims: z.array(claimView),
  evidence: z.array(z.object({ id: z.uuid(), content: z.string() })),
  knowledge: z.array(knowledgeHit).max(60),
  conflicts: z.array(z.object({
    id: z.uuid(), leftId: z.uuid(), rightId: z.uuid(), section: productSections, rationale: z.string(),
    resolution: z.object({ chosenClaimId: z.uuid(), reviewerName: z.string(), reason: z.string() }).nullable(),
  })),
  versions: z.array(z.object({
    id: z.uuid(), version: z.number(), revision: z.number(), digest: z.string(), content: prdContent,
    requirements: z.array(claimView),
    decision: z.object({ approved: z.boolean(), reviewerName: z.string(), reason: z.string(), createdAt: z.iso.datetime() }).nullable(),
    tickets: z.array(z.object({
      id: z.uuid(), requirementKey: productKey, title: z.string(), description: z.string(), userStory: z.string(),
      acceptanceCriteria: z.array(z.string()), dependencyKeys: z.array(z.string()), priority: z.string(),
      status: ticketStatus, revision: z.number().int(), blocker: z.string().nullable(), completionEvidence: z.string().nullable(),
    })),
  })),
});

export type ProductView = z.infer<typeof productView>;
