import { z } from 'zod';

export interface ModelInput {
  instructions: string;
  context: string;
  schema: unknown;
  signal: AbortSignal;
  maxOutputTokens?: number;
}

export interface ModelResult {
  output: unknown;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface ModelProvider {
  readonly name: string;
  generate(input: ModelInput): Promise<ModelResult>;
}

export class ProviderFailure extends Error {
  constructor(public readonly code: 'MODEL_UNAVAILABLE' | 'MODEL_REJECTED' | 'MODEL_AUTH_FAILED' | 'MODEL_TIMEOUT' | 'MODEL_OUTPUT_INVALID',
    public readonly retryable: boolean, public readonly retryAfterMs?: number) {
    super(code);
  }
}

const responseSchema = z.object({
  status: z.literal('completed'),
  output: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  })),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() }).nullish(),
});

export function openAiProvider(apiKey: string, model: string, fetcher: typeof fetch = fetch): ModelProvider {
  return {
    name: `openai:${model}`,
    async generate({ instructions, context, schema, signal, maxOutputTokens = 1800 }) {
      let response: Awaited<ReturnType<typeof fetch>>;
      try {
        response = await fetcher('https://api.openai.com/v1/responses', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model, instructions, input: context, store: false, max_output_tokens: maxOutputTokens,
            text: { format: { type: 'json_schema', name: 'workflow_decision', strict: true, schema } },
          }),
          signal,
        });
      } catch {
        throw new ProviderFailure(signal.aborted ? 'MODEL_TIMEOUT' : 'MODEL_UNAVAILABLE', true);
      }
      if (!response.ok) {
        if (response.status === 401) throw new ProviderFailure('MODEL_AUTH_FAILED', false);
        const transient = response.status === 408 || response.status === 429 || response.status >= 500;
        throw new ProviderFailure(transient ? 'MODEL_UNAVAILABLE' : 'MODEL_REJECTED', transient);
      }
      const payload = responseSchema.safeParse(await response.json().catch(() => null));
      if (signal.aborted) throw new ProviderFailure('MODEL_TIMEOUT', true);
      if (!payload.success) throw new ProviderFailure('MODEL_OUTPUT_INVALID', false);
      const content = payload.data.output.filter(item => item.type === 'message').flatMap(item => item.content ?? []);
      if (content.some(item => item.type === 'refusal')) throw new ProviderFailure('MODEL_REJECTED', false);
      const outputText = content.filter(item => item.type === 'output_text').map(item => item.text ?? '').join('');
      let output: unknown;
      try {
        output = JSON.parse(outputText);
      } catch {
        throw new ProviderFailure('MODEL_OUTPUT_INVALID', false);
      }
      return {
        output,
        usage: payload.data.usage ? {
          inputTokens: payload.data.usage.input_tokens, outputTokens: payload.data.usage.output_tokens,
        } : undefined,
      };
    },
  };
}
