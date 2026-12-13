import { z } from 'zod';
import { ProviderFailure, type ModelProvider } from './provider.js';

const tokens = z.number().int().nonnegative();
const responseSchema = z.object({
  candidates: z.array(z.object({
    finishReason: z.string().optional(),
    content: z.object({
      parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })),
    }).optional(),
  })).optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  usageMetadata: z.object({ promptTokenCount: tokens.optional(), candidatesTokenCount: tokens.optional() }).optional(),
});

const authErrorSchema = z.object({
  error: z.object({ details: z.array(z.object({ reason: z.string().optional() })).optional() }),
});
const blocked = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'MODEL_ARMOR'];

function retryAfterMs(response: Response) {
  if (response.status !== 429 && response.status !== 503) return undefined;
  const fallback = response.status === 429 ? 30_000 : 8_000;
  const retryAfter = response.headers.get('Retry-After');
  if (!retryAfter) return fallback;
  const milliseconds = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  return Number.isFinite(milliseconds) ? Math.max(1000, Math.min(milliseconds, 120_000)) : fallback;
}

export function geminiProvider(apiKey: string, model: string, fetcher: typeof fetch = fetch): ModelProvider {
  return {
    name: `gemini:${model}`,
    async generate({ instructions, context, schema, signal, maxOutputTokens = 1800 }) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      let response: Response;
      try {
        response = await fetcher(url, {
          method: 'POST', headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
          redirect: 'error', signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: instructions }] },
            contents: [{ role: 'user', parts: [{ text: context }] }],
            generationConfig: {
              candidateCount: 1, maxOutputTokens, responseMimeType: 'application/json', responseJsonSchema: schema,
              ...(model === 'gemini-3.5-flash-lite' ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {}),
            },
          }),
        });
      } catch {
        throw new ProviderFailure(signal.aborted ? 'MODEL_TIMEOUT' : 'MODEL_UNAVAILABLE', true);
      }
      const body: unknown = await response.json().catch(() => null);
      if (signal.aborted) throw new ProviderFailure('MODEL_TIMEOUT', true);
      if (!response.ok) {
        const parsedError = authErrorSchema.safeParse(body);
        const invalidKey = parsedError.success && parsedError.data.error.details?.some(detail => detail.reason?.startsWith('API_KEY_'));
        if (response.status === 401 || response.status === 403 || invalidKey) throw new ProviderFailure('MODEL_AUTH_FAILED', false);
        const transient = [408, 429].includes(response.status) || response.status >= 500;
        throw new ProviderFailure(transient ? 'MODEL_UNAVAILABLE' : 'MODEL_REJECTED', transient, retryAfterMs(response));
      }
      const payload = responseSchema.safeParse(body);
      if (!payload.success) throw new ProviderFailure('MODEL_OUTPUT_INVALID', false);
      const candidate = payload.data.candidates?.[0];
      if (payload.data.promptFeedback?.blockReason || blocked.includes(candidate?.finishReason ?? '')) {
        throw new ProviderFailure('MODEL_REJECTED', false);
      }
      if (candidate?.finishReason !== 'STOP') throw new ProviderFailure('MODEL_OUTPUT_INVALID', false);
      const text = candidate.content?.parts.filter(part => !part.thought).map(part => part.text ?? '').join('') ?? '';
      let output: unknown;
      try {
        output = JSON.parse(text);
      } catch {
        throw new ProviderFailure('MODEL_OUTPUT_INVALID', false);
      }
      const { promptTokenCount, candidatesTokenCount } = payload.data.usageMetadata ?? {};
      return {
        output,
        usage: promptTokenCount !== undefined && candidatesTokenCount !== undefined
          ? { inputTokens: promptTokenCount, outputTokens: candidatesTokenCount } : undefined,
      };
    },
  };
}
