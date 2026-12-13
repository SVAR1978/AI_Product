import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createToolGateway, openAiProvider } from '../src/index.js';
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
