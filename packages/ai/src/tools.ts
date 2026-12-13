import { workCategorySchema, type WorkStatus } from '@agent/contracts';
import { z } from 'zod';
import { DeadlineExceeded, withDeadline } from './deadline.js';

const inputSchema = z.strictObject({ limit: z.number().int().min(1).max(5) });
export const relatedOutputSchema = z.strictObject({
  candidates: z.array(z.strictObject({
    id: z.uuid(), summary: z.string().min(1).max(350), category: workCategorySchema.nullable(),
  })).max(5),
});
export type RelatedOutput = z.infer<typeof relatedOutputSchema>;

export const relatedRequestsTool = {
  name: 'list_related_requests',
  description: 'Read recent requests visible to the current request owner for contextual duplicate comparison.',
  permission: 'requests:read',
  mode: 'read_only',
  approval: 'none',
  timeoutMs: 2000,
  input: inputSchema,
  output: relatedOutputSchema,
} as const;

type Scope = { requestId: string; organisationId: string; ownerId: string };
export type ToolResult =
  | { status: 'ok'; output: RelatedOutput }
  | { status: 'denied' | 'failed'; code: string };

export function createToolGateway(services: {
  authorize: (scope: Scope, permission: typeof relatedRequestsTool.permission) => Promise<boolean>;
  listRelated: (scope: Scope, limit: number, signal: AbortSignal) => Promise<unknown>;
}) {
  const registry = new Map<string, {
    definition: typeof relatedRequestsTool;
    phases: readonly WorkStatus[];
    execute: typeof services.listRelated;
  }>([[relatedRequestsTool.name, {
    definition: relatedRequestsTool,
    phases: ['CLASSIFYING'],
    execute: services.listRelated,
  }]]);

  return async (scope: Scope, phase: WorkStatus, name: string, raw: unknown): Promise<ToolResult> => {
    const entry = registry.get(name);
    if (!entry?.phases.includes(phase)) return { status: 'denied', code: 'TOOL_UNAVAILABLE' };
    const tool = entry.definition;
    const parsed = tool.input.safeParse(raw);
    if (!parsed.success) return { status: 'denied', code: 'TOOL_INPUT_INVALID' };
    try {
      return await withDeadline(tool.timeoutMs, async (signal): Promise<ToolResult> => {
        if (!await services.authorize(scope, tool.permission)) return { status: 'denied', code: 'TOOL_FORBIDDEN' };
        signal.throwIfAborted();
        const output = tool.output.safeParse(await entry.execute(scope, parsed.data.limit, signal));
        return output.success ? { status: 'ok', output: output.data } : { status: 'failed', code: 'TOOL_OUTPUT_INVALID' };
      });
    } catch (error) {
      return { status: 'failed', code: error instanceof DeadlineExceeded ? 'TOOL_TIMEOUT' : 'TOOL_FAILED' };
    }
  };
}
