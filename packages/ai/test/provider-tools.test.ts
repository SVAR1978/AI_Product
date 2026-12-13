import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createToolGateway, geminiProvider, openAiProvider } from '../src/index.js';
import { decisionJsonSchema } from '../src/decisions.js';

it('sends strict structured output configuration and parses usage through the OpenAI adapter', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    status: 'completed',
    output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: '{"action":{"type":"ready"}}' }] }],
    usage: { input_tokens: 12, output_tokens: 7 },
  }));
  const signal = new AbortController().signal;
  const schema = decisionJsonSchema();
  const result = await openAiProvider('test-key', 'test-model', fetcher).generate({ instructions: 'test', context: '{}', schema, signal });
  expect(result).toEqual({ output: { action: { type: 'ready' } }, usage: { inputTokens: 12, outputTokens: 7 } });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://api.openai.com/v1/responses');
  expect(init?.signal).toBe(signal);
  expect(JSON.parse(String(init?.body))).toMatchObject({ store: false, text: { format: { strict: true, schema } } });
});

it('does not dispatch unknown, out-of-phase, invalid or unauthorized tools', async () => {
  const listRelated = vi.fn();
  const authorize = vi.fn(async () => false);
  const gateway = createToolGateway({ authorize, listRelated });
  const scope = { requestId: randomUUID(), ownerId: randomUUID(), organisationId: randomUUID() };
  await expect(gateway(scope, 'CLASSIFYING', 'unknown', { limit: 2 })).resolves.toMatchObject({ code: 'TOOL_UNAVAILABLE' });
  await expect(gateway(scope, 'GATHERING_CONTEXT', 'list_related_requests', { limit: 2 })).resolves.toMatchObject({ code: 'TOOL_UNAVAILABLE' });
  await expect(gateway(scope, 'CLASSIFYING', 'list_related_requests', { limit: 9 })).resolves.toMatchObject({ code: 'TOOL_INPUT_INVALID' });
  await expect(gateway(scope, 'CLASSIFYING', 'list_related_requests', { limit: 2 })).resolves.toMatchObject({ code: 'TOOL_FORBIDDEN' });
  expect(authorize).toHaveBeenCalledOnce();
  expect(listRelated).not.toHaveBeenCalled();
});

it('rejects malformed output from an authorized tool adapter', async () => {
  const gateway = createToolGateway({
    authorize: async () => true,
    listRelated: async () => ({ candidates: [{ id: 'untrusted', summary: 'Invalid candidate', category: null }] }),
  });
  await expect(gateway({ requestId: randomUUID(), ownerId: randomUUID(), organisationId: randomUUID() },
    'CLASSIFYING', 'list_related_requests', { limit: 2 })).resolves.toMatchObject({ code: 'TOOL_OUTPUT_INVALID' });
});

it('times out tool authorization before dispatch', async () => {
  vi.useFakeTimers();
  try {
    const listRelated = vi.fn();
    const gateway = createToolGateway({ authorize: () => new Promise(() => {}), listRelated });
    const result = gateway({ requestId: randomUUID(), ownerId: randomUUID(), organisationId: randomUUID() },
      'CLASSIFYING', 'list_related_requests', { limit: 2 });
    await vi.advanceTimersByTimeAsync(2000);
    await expect(result).resolves.toMatchObject({ code: 'TOOL_TIMEOUT' });
    expect(listRelated).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('treats a rejected provider credential as a non-retryable authentication failure', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 }));
  await expect(openAiProvider('test-key', 'test-model', fetcher).generate({
    instructions: 'test', context: '{}', schema: decisionJsonSchema(), signal: new AbortController().signal,
  })).rejects.toMatchObject({ code: 'MODEL_AUTH_FAILED', retryable: false });
});

it('sends structured decisions to Gemini and excludes thought text from the result', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    candidates: [{ finishReason: 'STOP', content: { parts: [
      { thought: true, text: 'internal reasoning' },
      { text: '{"action":{"type":"ready","notes":[],"summary":null}}' },
    ] } }],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 10 },
  }));
  const schema = decisionJsonSchema();
  const signal = new AbortController().signal;
  const result = await geminiProvider('test-key', 'gemini-3.5-flash-lite', fetcher).generate({
    instructions: 'test', context: '{}', schema, signal,
  });
  expect(result).toMatchObject({ output: { action: { type: 'ready' } }, usage: { inputTokens: 12, outputTokens: 10 } });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  expect(init).toMatchObject({ signal, headers: { 'x-goog-api-key': 'test-key' } });
  expect(JSON.parse(String(init?.body))).toMatchObject({
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
  });
});

it('classifies Gemini API-key failures without retrying and retries rate limits', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: { details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ error: {} }, { status: 429, headers: { 'Retry-After': '45' } }));
  const provider = geminiProvider('test-key', 'test-model', fetcher);
  const input = { instructions: 'test', context: '{}', schema: decisionJsonSchema(), signal: new AbortController().signal };
  await expect(provider.generate(input)).rejects.toMatchObject({ code: 'MODEL_AUTH_FAILED', retryable: false });
  await expect(provider.generate(input)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE', retryable: true, retryAfterMs: 45_000 });
});
