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
