import {
  collectionLogs, collectionRecords, collectionSource, dateInput, emptyInput, reproduction, testReport,
  knowledgeQuery, knowledgeResults, workCategorySchema, type WorkStatus,
} from '@agent/contracts';
import { z } from 'zod';
import { DeadlineExceeded, withDeadline } from './deadline.js';

const limitInput = z.strictObject({ limit: z.number().int().min(1).max(5) });
export const callInput = z.strictObject({ localTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) });
export const relatedOutputSchema = z.strictObject({
  candidates: z.array(z.strictObject({
    id: z.uuid(), summary: z.string().min(1).max(350), category: workCategorySchema.nullable(), score: z.number().optional(),
  })).max(5),
});
export type RelatedOutput = z.infer<typeof relatedOutputSchema>;

export const relatedRequestsTool = {
  name: 'list_related_requests',
  description: 'Read recent requests visible to the current request owner for contextual duplicate comparison.',
} as const;

export const proposalToolInputs = {
  list_related_requests: limitInput,
  search_knowledge: knowledgeQuery,
  reproduce_collection: dateInput,
  read_collection_records: dateInput,
  read_collection_logs: dateInput,
  read_collection_source: emptyInput,
  inspect_calling_policy: callInput,
};
export type ProposalTool = keyof typeof proposalToolInputs;

type Scope = { requestId: string; organisationId: string; ownerId: string };
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type ToolResult = { durationMs?: number } & (
  | { status: 'ok'; output: Json }
  | { status: 'denied' | 'failed'; code: string }
);

export interface CollectionServices {
  reproduce(date: string, signal: AbortSignal): Promise<unknown>;
  records(date: string, signal: AbortSignal): Promise<unknown>;
  logs(date: string, signal: AbortSignal): Promise<unknown>;
  source(signal: AbortSignal): Promise<unknown>;
  calling(localTime: string, signal: AbortSignal): Promise<unknown>;
  runTests(signal: AbortSignal): Promise<unknown>;
}

type Capability = 'requests:read' | 'patches:execute';
type Entry = { phase: WorkStatus | readonly WorkStatus[]; permission: Capability; mode: 'read_only' | 'isolated_write'; approval: 'none' | 'exact_patch'; timeoutMs: number;
  prepare(input: unknown): ((scope: Scope, signal: AbortSignal) => Promise<ToolResult>) | undefined };

const denied = (code: string): ToolResult => ({ status: 'denied', code });

function define<I, O extends Json>(
  meta: Omit<Entry, 'prepare'>, input: z.ZodType<I>, output: z.ZodType<O>,
  run: (input: I, scope: Scope, signal: AbortSignal) => Promise<unknown>,
): Entry {
  return {
    ...meta,
    prepare(raw) {
      const parsed = input.safeParse(raw);
      if (!parsed.success) return;
      return async (scope, signal) => {
        const result = output.safeParse(await run(parsed.data, scope, signal));
        return result.success ? { status: 'ok', output: result.data } : { status: 'failed', code: 'TOOL_OUTPUT_INVALID' };
      };
    },
  };
}

export function createToolGateway(services: {
  authorize: (scope: Scope, permission: Capability, approval: Entry['approval']) => Promise<boolean>;
  listRelated: (scope: Scope, limit: number, signal: AbortSignal) => Promise<unknown>;
  searchKnowledge?: (scope: Scope, input: z.infer<typeof knowledgeQuery>, signal: AbortSignal) => Promise<unknown>;
  collection?: CollectionServices;
}) {
  const read = { phase: 'INVESTIGATING', permission: 'requests:read', mode: 'read_only', approval: 'none', timeoutMs: 4000 } as const;
  const registry = new Map<string, Entry>([[relatedRequestsTool.name, define(
    { ...read, phase: 'CLASSIFYING', timeoutMs: services.searchKnowledge ? 9000 : 2000 }, limitInput, relatedOutputSchema,
    ({ limit }, scope, signal) => services.listRelated(scope, limit, signal),
  )]]);
  if (services.searchKnowledge) {
    const search = services.searchKnowledge;
    registry.set('search_knowledge', define({
      ...read, phase: ['GATHERING_CONTEXT', 'CLASSIFYING', 'DRAFTING_PRD', 'INVESTIGATING'], timeoutMs: 8500,
    }, knowledgeQuery, knowledgeResults, (query, scope, signal) => search(scope, query, signal)));
  }
  const collection = services.collection;
  if (collection) {
    registry.set('reproduce_collection', define(read, dateInput, reproduction, ({ date }, _, signal) => collection.reproduce(date, signal)));
    registry.set('read_collection_records', define(read, dateInput, collectionRecords, ({ date }, _, signal) => collection.records(date, signal)));
    registry.set('read_collection_logs', define(read, dateInput, collectionLogs, ({ date }, _, signal) => collection.logs(date, signal)));
    registry.set('read_collection_source', define(read, emptyInput, collectionSource, (_, __, signal) => collection.source(signal)));
    registry.set('inspect_calling_policy', define(read, callInput,
      z.strictObject({ localTime: z.string(), timezone: z.string(), allowed: z.boolean(), policy: z.string() }),
      ({ localTime }, _, signal) => collection.calling(localTime, signal)));
    registry.set('run_collection_tests', define({
      phase: 'TESTING', permission: 'patches:execute', mode: 'isolated_write', approval: 'exact_patch', timeoutMs: 20_000,
    }, emptyInput, testReport, (_, __, signal) => collection.runTests(signal)));
  }

  return async (scope: Scope, phase: WorkStatus, name: string, raw: unknown): Promise<ToolResult> => {
    const entry = registry.get(name);
    if (!entry || !(typeof entry.phase === 'string' ? entry.phase === phase : entry.phase.includes(phase))) return denied('TOOL_UNAVAILABLE');
    const execute = entry.prepare(raw);
    if (!execute) return denied('TOOL_INPUT_INVALID');
    try {
      return await withDeadline(entry.timeoutMs, async signal => {
        if (!await services.authorize(scope, entry.permission, entry.approval)) return denied('TOOL_FORBIDDEN');
        signal.throwIfAborted();
        return execute(scope, signal);
      });
    } catch (error) {
      return { status: 'failed', code: error instanceof DeadlineExceeded ? 'TOOL_TIMEOUT' : 'TOOL_FAILED' };
    }
  };
}
