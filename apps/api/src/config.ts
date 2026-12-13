import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  WEB_ORIGIN: z.url().refine(value => {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
  }),
  API_TRUST_PROXY: z.preprocess(value => value === undefined ? '0' : value, z.enum(['0', '1'])).transform(value => value === '1'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  ORG_SLUG: z.string().trim().min(1).max(100),
  JWT_SECRET: z.string().min(32),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(28800),
}).refine(env => env.NODE_ENV !== 'production' || env.WEB_ORIGIN.startsWith('https://'), {
  path: ['WEB_ORIGIN'], message: 'Production requires HTTPS',
});

export function readConfig(env: NodeJS.ProcessEnv) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map(issue => issue.path.join('.')).join(', ');
    throw new Error(`Invalid API configuration for ${fields}.`);
  }
  return result.data;
}

export type ApiConfig = ReturnType<typeof readConfig>;
