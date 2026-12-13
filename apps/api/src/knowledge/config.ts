import { geminiEmbeddings, openAiEmbeddings } from '@agent/ai';

export function configuredEmbeddings(env: NodeJS.ProcessEnv) {
  if (env.KNOWLEDGE_EMBEDDINGS === 'gemini') {
    const key = env.GEMINI_API_KEY?.trim();
    return key ? geminiEmbeddings(key, env.GEMINI_EMBEDDING_MODEL?.trim() || undefined) : undefined;
  }
  const key = env.OPENAI_API_KEY?.trim();
  return env.KNOWLEDGE_EMBEDDINGS === 'openai' && key ? openAiEmbeddings(key, env.OPENAI_EMBEDDING_MODEL?.trim() || undefined) : undefined;
}
