import { z } from 'zod';
import { withDeadline } from './deadline.js';

export const embeddingDimensions = 1536;

export interface EmbeddingProvider {
  readonly model: string;
  embed(texts: readonly string[], signal: AbortSignal): Promise<number[][]>;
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

export async function embeddingVectors(provider: EmbeddingProvider, texts: readonly string[], ms = 6500) {
  if (!texts.length) return [];
  if (texts.length > 50) throw new Error('EMBEDDING_BATCH_LIMIT');
  const vectors = await withDeadline(ms, signal => provider.embed(texts, signal));
  if (vectors.length !== texts.length || vectors.some(vector => vector.length !== embeddingDimensions
    || vector.some(value => !Number.isFinite(value)) || !vector.some(value => value !== 0))) throw new Error('EMBEDDING_OUTPUT_INVALID');
  return vectors.map(vector => JSON.stringify(vector));
}
