import { expect, it, vi } from 'vitest';
import { embeddingDimensions, embeddingVectors, geminiEmbeddings, openAiEmbeddings } from '../src/embeddings.js';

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

it('uses Gemini retrieval tasks and the stored vector dimension for each input', async () => {
  const first = [1, ...Array(embeddingDimensions - 1).fill(0)];
  const second = [0, 1, ...Array(embeddingDimensions - 2).fill(0)];
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ embeddings: [{ values: first }, { values: second }] }))
    .mockResolvedValueOnce(Response.json({ embeddings: [{ values: second }] }))
    .mockResolvedValueOnce(Response.json({ embeddings: [{ values: first }] }));
  const provider = geminiEmbeddings('fixture-key', undefined, fetcher);
  expect(provider.model).toBe('gemini:gemini-embedding-001:1536');
  await expect(embeddingVectors(provider, ['one', 'two'], { purpose: 'document' })).resolves
    .toEqual([JSON.stringify(first), JSON.stringify(second)]);
  await expect(embeddingVectors(provider, ['search'], { purpose: 'query' })).resolves.toEqual([JSON.stringify(second)]);
  await expect(embeddingVectors(provider, ['duplicate candidate'])).resolves.toEqual([JSON.stringify(first)]);
  const [url, request] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents');
  expect(request?.headers).toMatchObject({ 'x-goog-api-key': 'fixture-key' });
  expect(JSON.parse(String(request?.body)).requests).toEqual(['one', 'two'].map(text => ({
    model: 'models/gemini-embedding-001', content: { parts: [{ text }] },
    taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: embeddingDimensions,
  })));
  expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body)).requests[0].taskType).toBe('RETRIEVAL_QUERY');
  expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body)).requests[0].taskType).toBe('SEMANTIC_SIMILARITY');
});

it('reports Gemini API key failures to the background worker', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    error: { details: [{ reason: 'API_KEY_INVALID' }] },
  }, { status: 400 }));
  await expect(embeddingVectors(geminiEmbeddings('fixture-key', undefined, fetcher), ['query'], { purpose: 'query' }))
    .rejects.toThrow('EMBEDDING_AUTH_FAILED');
});
