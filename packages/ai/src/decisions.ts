import { classificationSchema, collectionRule, dateInput, emptyInput, knowledgeQuery, prdContent, productSections } from '@agent/contracts';
import { z } from 'zod';
import { callInput } from './tools.js';

const slot = z.string().min(2).max(55).regex(/^[a-z][a-z0-9_]*$/);
const note = z.strictObject({
  slot, kind: z.enum(['FACT', 'ASSUMPTION']), value: z.string().min(1).max(300), sourceId: z.uuid(),
});
const contextUpdate = {
  notes: z.array(note).max(8),
  summary: z.string().min(1).max(1200).nullable(),
};

export const decisionEnvelope = z.strictObject({
  action: z.union([
    z.strictObject({ type: z.literal('ready'), ...contextUpdate }),
    z.strictObject({
      type: z.literal('ask'), ...contextUpdate, slot, question: z.string().trim().min(5).max(400),
      contradictionSourceIds: z.array(z.uuid()).max(2),
    }),
    z.strictObject({ type: z.literal('classify'), ...classificationSchema.shape,
      rationale: z.string().min(8).max(700),
      evidenceIds: z.array(z.uuid()).min(1).max(8),
      unresolvedSlots: z.array(slot).max(8),
      nextAction: z.string().min(5).max(240),
    }),
    z.strictObject({
      type: z.literal('gather'), reason: z.string().min(5).max(250), missingSlot: slot,
    }),
    z.strictObject({
      type: z.literal('call_tool'), name: z.string().min(1).max(60),
      input: z.union([z.strictObject({ limit: z.number().int().min(1).max(5) }), dateInput, callInput, knowledgeQuery, emptyInput]),
    }),
    z.strictObject({ type: z.literal('draft_product_prd'), content: prdContent }),
    z.strictObject({ type: z.literal('flag_product_conflict'), leftId: z.uuid(), rightId: z.uuid(),
      section: productSections, rationale: z.string().trim().min(10).max(500),
    }),
    z.strictObject({ type: z.literal('propose_collection_patch'), rule: collectionRule,
      reproductionId: z.uuid(), hypothesis: z.string().trim().min(20).max(1200),
      evidenceIds: z.array(z.uuid()).min(4).max(10),
    }),
    z.strictObject({ type: z.literal('investigation_escalate'), reason: z.string().trim().min(10).max(700) }),
    z.strictObject({ type: z.literal('confirm_operational_policy'), evidenceId: z.uuid(),
      rationale: z.string().trim().min(10).max(700),
    }),
  ]),
});

export type Decision = z.infer<typeof decisionEnvelope>['action'];
export type IntakeNote = z.infer<typeof note>;

// Provider schemas use a portable subset. Local validation retains length, format and range rules.
export function decisionJsonSchema() {
  const constraintKeys = new Set(['$schema', 'format', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'pattern']);
  function portable(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(portable);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
      if (constraintKeys.has(key)) return [];
      if (key === 'const') return [['enum', [child]]];
      return [[key === 'oneOf' ? 'anyOf' : key, portable(child)]];
    }));
  }
  return portable(z.toJSONSchema(decisionEnvelope));
}
