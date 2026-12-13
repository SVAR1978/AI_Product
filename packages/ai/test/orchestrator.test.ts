import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createOrchestrator, type DecisionContext, type ModelProvider } from '../src/index.js';

const sourceId = randomUUID();
const context: DecisionContext = {
  phase: 'GATHERING_CONTEXT', revision: 2, summary: null,
  messages: [{ id: sourceId, revision: 1, speaker: 'HUMAN', content: 'North and south reports differ.', questionSlot: null }],
  notes: [{ kind: 'FACT', sourceId, value: 'North region', slot: 'region' }],
  askedQuestions: [{ questionSlot: 'region', content: 'Which region is affected?' }],
  priorClassification: null, pendingSlot: null, toolEvidence: null, toolAttempted: false, toolFailure: null,
};

function services() {
  return { reserveModelCall: vi.fn(async () => true), recordModelAttempt: vi.fn(async () => {}),
    executeTool: vi.fn(async () => ({ status: 'denied' as const, code: 'TOOL_UNAVAILABLE' })) };
}

describe('bounded graph routing', () => {
  it('rejects a repeated question and repairs to context readiness', async () => {
    const engine: ModelProvider = {
      name: 'test',
      generate: vi.fn()
        .mockResolvedValueOnce({ output: { action: {
          type: 'ask', slot: 'region', question: 'Which territory is affected?', contradictionSourceIds: [], notes: [], summary: null,
        } } })
        .mockResolvedValueOnce({ output: { action: { type: 'ready', notes: [], summary: null } } }),
    };
    const handlers = services();
    await expect(createOrchestrator(engine)(context, handlers)).resolves.toMatchObject({ status: 'CLASSIFYING' });
    expect(handlers.reserveModelCall).toHaveBeenCalledTimes(2);
    expect(handlers.recordModelAttempt).toHaveBeenNthCalledWith(1, expect.objectContaining({ verdict: 'QUESTION_ALREADY_COVERED' }));
  });

  it('allows targeted clarification when current and previous reports conflict', async () => {
    const fresh = randomUUID();
    const engine: ModelProvider = { name: 'test', async generate() {
      return { output: { action: {
        type: 'ask', slot: 'region', question: 'Which of the two regions is affected?',
        notes: [{ slot: 'region', kind: 'FACT', sourceId: fresh, value: 'South region' }],
        contradictionSourceIds: [sourceId, fresh], summary: null,
      } } };
    } };
    await expect(createOrchestrator(engine)({
      ...context, messages: [...context.messages, { id: fresh, revision: 2, speaker: 'HUMAN', content: 'South region only.', questionSlot: null }],
    }, services())).resolves.toMatchObject({ status: 'AWAITING_INFORMATION' });
  });

  it('rejects an invented evidence ID and stops after one repair', async () => {
    const engine = { name: 'test', generate: vi.fn(async () => ({
      output: { action: { type: 'classify', category: 'BUG', confidence: 0.8,
        rationale: 'Reported counts differ.', evidenceIds: [randomUUID()], canonicalRequestId: null,
        unresolvedSlots: [], nextAction: 'Investigate the discrepancy.' } },
    })) };
    await expect(createOrchestrator(engine)({ ...context, phase: 'CLASSIFYING' }, services()))
      .resolves.toEqual({ kind: 'failure', code: 'UNKNOWN_CLASSIFICATION_EVIDENCE', retryable: false });
    expect(engine.generate).toHaveBeenCalledTimes(2);
  });

  it('gives the provider field-level diagnostics for malformed structured output', async () => {
    const generate = vi.fn<ModelProvider['generate']>()
      .mockResolvedValueOnce({ output: { action: { type: 'ready', notes: ['not a structured note'], summary: null } } })
      .mockResolvedValueOnce({ output: { action: { type: 'ready', notes: [], summary: null } } });
    const handlers = services();
    await expect(createOrchestrator({ name: 'test', generate })(context, handlers))
      .resolves.toMatchObject({ status: 'CLASSIFYING' });
    expect(generate.mock.calls[1]?.[0].instructions).toContain('action.notes.0 (invalid_type)');
    expect(handlers.recordModelAttempt).toHaveBeenCalledWith(expect.objectContaining({
      verdict: 'DECISION_SCHEMA_INVALID', validationDetails: 'action.notes.0 (invalid_type)',
    }));
  });

  it('keeps repeated and unrelated tools out of the current decision schema', async () => {
    const generate = vi.fn<ModelProvider['generate']>().mockResolvedValue({
      output: { action: { type: 'classify', category: 'CONFIGURATION_OR_OPERATIONAL_ISSUE', confidence: 0.8,
        rationale: 'The reported restriction may be configured.', evidenceIds: [sourceId], unresolvedSlots: [],
        nextAction: 'Inspect the operating policy.', canonicalRequestId: null } },
    });
    await expect(createOrchestrator({ name: 'test', generate })({
      ...context, phase: 'CLASSIFYING', toolAttempted: true, knowledge: { attempted: true, hits: [] },
    }, services())).resolves.toMatchObject({ status: 'INVESTIGATING' });
    const request = generate.mock.calls[0]?.[0];
    const schema = JSON.stringify(request?.schema);
    expect(schema).toContain('classify');
    expect(schema).not.toContain('call_tool');
    expect(schema).not.toContain('draft_product_prd');
    expect(request?.instructions).toContain('No tools remain available');
    generate.mockResolvedValue({ output: { action: {
      type: 'ask', slot: 'workflow_owner', question: 'Who currently prepares the report?',
      contradictionSourceIds: [], notes: [], summary: null,
    } } });
    await expect(createOrchestrator({ name: 'test', generate })({
      ...context, phase: 'DRAFTING_PRD', product: { claims: [], approved: null, decisions: [] },
    }, services())).resolves.toMatchObject({ status: 'AWAITING_INFORMATION' });
    const productSchema = JSON.stringify(generate.mock.calls[1]?.[0].schema);
    expect(productSchema).toContain('draft_product_prd');
    expect(productSchema).not.toContain('flag_product_conflict');
    const parsedProductSchema = JSON.parse(productSchema);
    const draft = parsedProductSchema.properties.action.anyOf.find((action: { properties: { type: { enum: string[] } } }) =>
      action.properties.type.enum.includes('draft_product_prd'));
    expect(draft.properties.content.properties.evidenceIds.items.enum).toEqual([sourceId]);
    expect(draft.properties.content.properties.successMetrics.items.properties.baseline.anyOf[0].properties.sourceId.enum)
      .toEqual([sourceId]);
  });

  it('offers the missing inspections before offering a collection patch', async () => {
    const generate = vi.fn<ModelProvider['generate']>().mockResolvedValue({
      output: { action: { type: 'call_tool', name: 'read_collection_logs', input: { date: '2026-03-31' } } },
    });
    const handlers = services();
    await expect(createOrchestrator({ name: 'test', generate })({
      ...context, phase: 'INVESTIGATING',
      engineering: { attemptedTools: ['reproduce_collection'], toolFailures: [], tests: [],
        evidence: [{ id: sourceId, name: 'reproduce_collection', output: {} }] },
    }, handlers)).resolves.toMatchObject({ kind: 'tool', name: 'read_collection_logs' });
    const schema = JSON.stringify(generate.mock.calls[0]?.[0].schema);
    expect(schema).toContain('read_collection_logs');
    expect(schema).not.toContain('reproduce_collection');
    expect(schema).not.toContain('propose_collection_patch');
  });

  it('does not call the provider when waiting or when its budget is exhausted', async () => {
    const provider = { name: 'test', generate: vi.fn() };
    const run = createOrchestrator(provider);
    await expect(run({ ...context, phase: 'AWAITING_INFORMATION' }, services())).resolves.toEqual({ kind: 'stop' });
    await expect(run(context, { ...services(), reserveModelCall: async () => false }))
      .resolves.toMatchObject({ kind: 'failure', code: 'MODEL_BUDGET_EXHAUSTED' });
    expect(provider.generate).not.toHaveBeenCalled();
  });

  it('requires a real scoped candidate and tool evidence for duplicate classification', async () => {
    const candidate = randomUUID();
    const evidence = randomUUID();
    const engine = { name: 'test', generate: vi.fn(async () => ({
      output: { action: {
        type: 'classify', category: 'DUPLICATE', confidence: 0.9, rationale: 'Same report and region are affected.',
        evidenceIds: [sourceId, evidence], canonicalRequestId: candidate, unresolvedSlots: [], nextAction: 'Confirm the related request.',
      } },
    })) };
    const decisionContext = { ...context, phase: 'CLASSIFYING' as const, toolAttempted: true, toolEvidence: { id: evidence, output: { candidates: [] } } };
    await expect(createOrchestrator(engine)(decisionContext, services())).resolves.toMatchObject({ code: 'DUPLICATE_UNCORROBORATED' });
    await expect(createOrchestrator(engine)({
      ...decisionContext, toolEvidence: { id: evidence, output: { candidates: [{ id: candidate, summary: 'Same report', category: 'BUG' }] } },
    }, services())).resolves.toMatchObject({ status: 'VALIDATING' });
  });
});
