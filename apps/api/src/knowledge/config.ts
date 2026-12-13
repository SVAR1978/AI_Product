import { openAiEmbeddings } from '@agent/ai';

export function configuredEmbeddings(env: NodeJS.ProcessEnv) {
  const key = env.OPENAI_API_KEY?.trim();
  return env.KNOWLEDGE_EMBEDDINGS === 'openai' && key ? openAiEmbeddings(key, env.OPENAI_EMBEDDING_MODEL?.trim() || undefined) : undefined;
}
