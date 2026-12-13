import { z } from 'zod';
import { withDeadline } from './deadline.js';

export const embeddingDimensions = 1536;

export type EmbeddingPurpose = 'document' | 'query' | 'similarity';

export interface EmbeddingProvider {
  readonly model: string;
  embed(texts: readonly string[], signal: AbortSignal, purpose?: EmbeddingPurpose): Promise<number[][]>;
}

export function openAiEmbeddings(apiKey: string, model = 'text-embedding-3-small', fetcher: typeof fetch = fetch): EmbeddingProvider {
  return {
    model: `openai:${model}:${embeddingDimensions}`,
    async embed(texts, signal) {
      const response = await fetcher('https://api.openai.com/v1/embeddings', {
        method: 'POST', signal, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: texts, dimensions: embeddingDimensions, encoding_format: 'float' }),
      });
      if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'EMBEDDING_AUTH_FAILED' : 'EMBEDDING_UNAVAILABLE');
      const result = z.object({ data: z.array(z.object({
        index: z.number().int().nonnegative(), embedding: z.array(z.number()),
      })) }).parse(await response.json());
      return result.data.sort((a, b) => a.index - b.index).map((row, index) => {
        if (row.index !== index) throw new Error('EMBEDDING_OUTPUT_INVALID');
        return row.embedding;
      });
    },
  };
}

const geminiTasks = {
  document: 'RETRIEVAL_DOCUMENT',
  query: 'RETRIEVAL_QUERY',
  similarity: 'SEMANTIC_SIMILARITY',
} satisfies Record<EmbeddingPurpose, string>;

const geminiResponse = z.object({ embeddings: z.array(z.object({ values: z.array(z.number()) })) });
const geminiError = z.object({
  error: z.object({ details: z.array(z.object({ reason: z.string().optional() })).optional() }),
});

export function geminiEmbeddings(apiKey: string, model = 'gemini-embedding-001', fetcher: typeof fetch = fetch): EmbeddingProvider {
  return {
    model: `gemini:${model}:${embeddingDimensions}`,
    async embed(texts, signal, purpose = 'similarity') {
      const response = await fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`, {
        method: 'POST', signal, redirect: 'error',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: texts.map(text => ({
          model: `models/${model}`, content: { parts: [{ text }] },
          taskType: geminiTasks[purpose], outputDimensionality: embeddingDimensions,
        })) }),
      }).catch(() => { throw new Error('EMBEDDING_UNAVAILABLE'); });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error = geminiError.safeParse(body);
        const keyError = error.success && error.data.error.details?.some(detail => detail.reason?.startsWith('API_KEY_'));
        throw new Error(response.status === 401 || response.status === 403 || keyError
          ? 'EMBEDDING_AUTH_FAILED' : 'EMBEDDING_UNAVAILABLE');
      }
      const result = geminiResponse.safeParse(body);
      if (!result.success) throw new Error('EMBEDDING_OUTPUT_INVALID');
      return result.data.embeddings.map(item => item.values);
    },
  };
}

export async function embeddingVectors(provider: EmbeddingProvider, texts: readonly string[],
  options: number | { purpose: EmbeddingPurpose; timeoutMs?: number } = 6500) {
  if (!texts.length) return [];
  if (texts.length > 50) throw new Error('EMBEDDING_BATCH_LIMIT');
  const { purpose, timeoutMs = 6500 } = typeof options === 'number'
    ? { purpose: undefined, timeoutMs: options } : options;
  const vectors = await withDeadline(timeoutMs, signal => provider.embed(texts, signal, purpose));
  if (vectors.length !== texts.length || vectors.some(vector => vector.length !== embeddingDimensions
    || vector.some(value => !Number.isFinite(value)) || !vector.some(value => value !== 0))) throw new Error('EMBEDDING_OUTPUT_INVALID');
  return vectors.map(vector => JSON.stringify(vector));
}
