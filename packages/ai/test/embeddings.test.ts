import { expect, it, vi } from 'vitest';
import { embeddingDimensions, embeddingVectors, openAiEmbeddings } from '../src/embeddings.js';

it('requests float embeddings at the stored dimension and maps response indices back to inputs', async () => {
  const first = [1, ...Array(embeddingDimensions - 1).fill(0)];
  const second = [0, 1, ...Array(embeddingDimensions - 2).fill(0)];
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    data: [{ index: 1, embedding: second }, { index: 0, embedding: first }],
  }));
  const result = await embeddingVectors(openAiEmbeddings('fixture-key', undefined, fetcher), ['one', 'two']);
  expect(result).toEqual([JSON.stringify(first), JSON.stringify(second)]);
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/embeddings');
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
    dimensions: embeddingDimensions, encoding_format: 'float', input: ['one', 'two'],
  });
});

it('rejects a vector with the wrong dimensions or zero magnitude', async () => {
  for (const vector of [[1], Array(embeddingDimensions).fill(0)]) {
    await expect(embeddingVectors({ model: 'fixture', async embed() { return [vector]; } }, ['query']))
      .rejects.toThrow('EMBEDDING_OUTPUT_INVALID');
  }
});
