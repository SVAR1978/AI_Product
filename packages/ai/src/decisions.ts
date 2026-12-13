import { classificationSchema, collectionRule, dateInput, emptyInput, knowledgeQuery, prdContent, productSections } from '@agent/contracts';
import { z } from 'zod';
import { callInput, proposalToolInputs, type ProposalTool } from './tools.js';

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
export function decisionJsonSchema(allowed?: readonly Decision['type'][], tools?: readonly ProposalTool[], prdSources: readonly string[] = []) {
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
  if (!allowed) return portable(z.toJSONSchema(decisionEnvelope));
  const authoredSource = prdSources.length > 0 && prdSources.length <= 20 ? z.enum(prdSources) : undefined;
  const choices: z.ZodType[] = decisionEnvelope.shape.action.options.filter(choice => allowed.includes(choice.shape.type.value)
    && (choice.shape.type.value !== 'call_tool' || !tools)
    && (choice.shape.type.value !== 'draft_product_prd' || !authoredSource));
  if (authoredSource && allowed.includes('draft_product_prd')) {
    const metric = prdContent.shape.successMetrics.element;
    const citedValue = metric.shape.baseline.unwrap().extend({ sourceId: authoredSource }).nullable();
    choices.push(z.strictObject({ type: z.literal('draft_product_prd'), content: prdContent.extend({
      evidenceIds: z.array(authoredSource),
      successMetrics: z.array(metric.extend({ baseline: citedValue, target: citedValue })),
    }) }));
  }
  for (const name of tools ?? []) {
    choices.push(z.strictObject({ type: z.literal('call_tool'), name: z.literal(name), input: proposalToolInputs[name] }));
  }
  return portable(z.toJSONSchema(z.strictObject({ action: choices.length === 1 ? choices[0]! : z.union(choices) })));
}

export function decisionValidationDetails(output: unknown) {
  const action = z.object({ action: z.object({ type: z.string() }) }).safeParse(output);
  if (!action.success) return 'The response must contain an action object with a supported type.';
  const choice = decisionEnvelope.shape.action.options.find(option => option.shape.type.value === action.data.action.type);
  if (!choice) return 'The action type must be one of the types allowed in this workflow phase.';
  const parsed = z.strictObject({ action: choice }).safeParse(output);
  return parsed.success ? '' : parsed.error.issues.slice(0, 5).map(issue =>
    `${issue.path.join('.') || 'response'} (${issue.code})`).join(', ');
}
