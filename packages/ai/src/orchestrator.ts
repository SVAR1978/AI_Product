import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { WorkStatus } from '@agent/contracts';
import { decisionEnvelope, decisionJsonSchema, type Decision, type IntakeNote } from './decisions.js';
import { classification, requirementGathering } from './modules.js';
import { ProviderFailure, type ModelProvider, type ModelResult } from './provider.js';
import { relatedRequestsTool, type RelatedOutput, type ToolResult } from './tools.js';
import { DeadlineExceeded, withDeadline } from './deadline.js';

type Classification = Extract<Decision, { type: 'classify' }>;
export interface DecisionContext {
  phase: WorkStatus;
  revision: number;
  summary: string | null;
  messages: { id: string; revision: number; speaker: 'HUMAN' | 'ASSISTANT'; content: string; questionSlot: string | null }[];
  notes: IntakeNote[];
  priorClassification: Omit<Classification, 'type'> | null;
  pendingSlot: string | null;
  askedQuestions: { questionSlot: string | null; content: string }[];
  toolEvidence: { id: string; output: RelatedOutput } | null;
  toolAttempted: boolean;
  toolFailure: string | null;
}

export type StepOutcome =
  | { kind: 'decision'; action: Exclude<Decision, { type: 'call_tool' }>; status: WorkStatus }
  | { kind: 'tool'; name: string; result: ToolResult }
  | { kind: 'failure'; code: string; retryable: boolean }
  | { kind: 'stop' };

export interface StepServices {
  reserveModelCall(): Promise<boolean>;
  recordModelAttempt(record: { model: string; durationMs: number; verdict: string; usage?: ModelResult['usage'] }): Promise<void>;
  executeTool(name: string, input: unknown): Promise<ToolResult>;
}

const routeForCategory = {
  BUG: 'INVESTIGATING',
  CONFIGURATION_OR_OPERATIONAL_ISSUE: 'INVESTIGATING',
  PENDING_INVESTIGATION: 'INVESTIGATING',
  NEW_FEATURE: 'DRAFTING_PRD',
  ENHANCEMENT: 'DRAFTING_PRD',
  DUPLICATE: 'VALIDATING',
} as const satisfies Record<Classification['category'], WorkStatus>;

const normalizeQuestion = (question: string) => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const failure = (code: string, retryable = false): StepOutcome => ({ kind: 'failure', code, retryable });

function validate(context: DecisionContext, action: Decision): string | undefined {
  const human = new Map(context.messages.filter(message => message.speaker === 'HUMAN').map(message => [message.id, message]));
  if (context.phase === 'GATHERING_CONTEXT') {
    if (action.type !== 'ask' && action.type !== 'ready') return 'ACTION_OUTSIDE_PHASE';
    if (action.notes.some(note => !human.has(note.sourceId))) return 'UNKNOWN_CONTEXT_SOURCE';
    if (action.type === 'ask') {
      const relevant = [...context.notes, ...action.notes].filter(note => note.slot === action.slot && note.kind === 'FACT');
      const referenced = relevant.filter(note => action.contradictionSourceIds.includes(note.sourceId));
      const fresh = new Set(referenced.filter(note => human.get(note.sourceId)?.revision === context.revision).map(note => note.sourceId));
      const contradiction = new Set(referenced.map(note => note.sourceId)).size === 2
        && new Set(referenced.map(note => note.value.trim().toLowerCase())).size > 1 && fresh.size > 0;
      const asked = context.askedQuestions.some(question => question.questionSlot === action.slot
        || normalizeQuestion(question.content) === normalizeQuestion(action.question));
      if ((relevant.length > 0 || asked) && !contradiction) return 'QUESTION_ALREADY_COVERED';
    }
    return;
  }
  if (action.type === 'call_tool') {
    if (context.toolAttempted) return 'TOOL_ALREADY_CALLED';
    return;
  }
  if (action.type === 'gather') {
    if (context.pendingSlot || context.notes.some(note => note.kind === 'FACT' && note.slot === action.missingSlot)
      || context.askedQuestions.some(question => question.questionSlot === action.missingSlot)) return 'NO_CONTEXT_PROGRESS';
    return;
  }
  if (action.type !== 'classify') return 'ACTION_OUTSIDE_PHASE';

  const knownSources = new Set([...human.keys(), ...context.notes.map(note => note.sourceId)]);
  if (!action.evidenceIds.some(id => knownSources.has(id))
      || action.evidenceIds.some(id => !knownSources.has(id) && id !== context.toolEvidence?.id)) {
    return 'UNKNOWN_CLASSIFICATION_EVIDENCE';
  }
  if (action.category === 'DUPLICATE') {
    if (!context.toolEvidence || !action.evidenceIds.includes(context.toolEvidence.id)
      || !context.toolEvidence.output.candidates.some(candidate => candidate.id === action.canonicalRequestId)) {
      return 'DUPLICATE_UNCORROBORATED';
    }
  } else if (action.canonicalRequestId !== null) return 'UNEXPECTED_CANONICAL_REQUEST';
}

const state = Annotation.Root({
  context: Annotation<DecisionContext>(),
  services: Annotation<StepServices>(),
  action: Annotation<Decision | null>(),
  outcome: Annotation<StepOutcome | null>(),
});

const schema = decisionJsonSchema();

export function createOrchestrator(provider?: ModelProvider) {
  async function propose({ context, services }: typeof state.State, instructions: string) {
    if (!provider) return { outcome: failure('MODEL_NOT_CONFIGURED') };
    let rejection: string | undefined;
    const payload = JSON.stringify({
      ...context,
      tool: context.phase === 'CLASSIFYING' && !context.toolAttempted
        ? { name: relatedRequestsTool.name, description: relatedRequestsTool.description, input: { limit: 'integer 1 through 5' } }
        : null,
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      if (!await services.reserveModelCall()) return { outcome: failure('MODEL_BUDGET_EXHAUSTED') };
      const started = Date.now();
      let result: ModelResult;
      try {
        result = await withDeadline(12_000, signal => provider.generate({
          instructions: rejection ? `${instructions} Repair the previous decision. Validation rejected it with code ${rejection}.` : instructions,
          context: payload, schema, signal,
        }));
      } catch (error) {
        const providerError = error instanceof DeadlineExceeded ? new ProviderFailure('MODEL_TIMEOUT', true) : error;
        if (!(providerError instanceof ProviderFailure)) throw providerError;
        await services.recordModelAttempt({ model: provider.name, durationMs: Date.now() - started, verdict: providerError.code });
        if (providerError.code === 'MODEL_OUTPUT_INVALID' && attempt === 0) {
          rejection = providerError.code;
          continue;
        }
        return { outcome: failure(providerError.code, providerError.retryable) };
      }
      const parsed = decisionEnvelope.safeParse(result.output);
      rejection = parsed.success ? validate(context, parsed.data.action) : 'DECISION_SCHEMA_INVALID';
      await services.recordModelAttempt({
        model: provider.name, durationMs: Date.now() - started,
        verdict: rejection ?? 'VALID', usage: result.usage,
      });
      if (parsed.success && !rejection) return { action: parsed.data.action };
    }
    return { outcome: failure(rejection ?? 'DECISION_SCHEMA_INVALID') };
  }

  const graph = new StateGraph(state)
    .addNode('requirements', current => propose(current, requirementGathering))
    .addNode('classification', current => propose(current, classification))
    .addNode('apply', async ({ action, services }) => {
      if (!action) return { outcome: failure('DECISION_MISSING') };
      if (action.type === 'call_tool') {
        const result = await services.executeTool(action.name, action.input);
        return { outcome: { kind: 'tool', name: action.name, result } satisfies StepOutcome };
      }
      const status = action.type === 'ready' ? 'CLASSIFYING'
        : action.type === 'ask' ? 'AWAITING_INFORMATION'
          : action.type === 'gather' ? 'GATHERING_CONTEXT' : routeForCategory[action.category];
      return { outcome: { kind: 'decision', action, status } satisfies StepOutcome };
    })
    .addConditionalEdges(START, ({ context }) => context.phase === 'GATHERING_CONTEXT' ? 'requirements'
      : context.phase === 'CLASSIFYING' ? 'classification' : END, ['requirements', 'classification', END])
    .addConditionalEdges('requirements', current => current.action ? 'apply' : END, ['apply', END])
    .addConditionalEdges('classification', current => current.action ? 'apply' : END, ['apply', END])
    .addEdge('apply', END)
    .compile();

  return async (context: DecisionContext, services: StepServices): Promise<StepOutcome> => {
    const result = await graph.invoke({ context, services, action: null, outcome: null }, { recursionLimit: 6 });
    return result.outcome ?? { kind: 'stop' };
  };
}
