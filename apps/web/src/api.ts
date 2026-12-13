import { z } from 'zod';
import { directorySchema, identitySchema } from '@agent/contracts';

const errorSchema = z.object({ error: z.object({ message: z.string() }), requestId: z.uuid().optional() });
const sessionResponse = z.object({ data: identitySchema });

export class ApiError extends Error {
  constructor(public readonly status: number, message: string, public readonly requestId?: string) {
    super(message);
  }
}

export async function request<T>(path: string, response: z.ZodType<T>, options?: RequestInit): Promise<T> {
  const result = await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin' });
  const body: unknown = await result.json().catch(() => null);
  if (!result.ok) {
    const parsed = errorSchema.safeParse(body);
    throw new ApiError(result.status, parsed.success ? parsed.data.error.message : 'The service is unavailable.',
      parsed.success ? parsed.data.requestId : undefined);
  }
  const parsed = response.safeParse(body);
  if (!parsed.success) throw new Error('The service returned an unexpected response.');
  return parsed.data;
}

export const sessionKey = ['session'] as const;

export async function getSession() {
  try {
    return (await request('/auth/me', sessionResponse)).data;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export async function signIn(input: { email: string; password: string }) {
  return (await request('/auth/login', sessionResponse, {
    method: 'POST',
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
  })).data;
}

export async function signOut() {
  await request('/auth/logout', z.object({ data: z.null() }), { method: 'POST' });
}

export function getDirectory(cursor: string | null) {
  const path = cursor ? `/users?cursor=${encodeURIComponent(cursor)}` : '/users';
  return request(path, z.object({
    data: directorySchema,
    meta: z.object({ nextCursor: z.uuid().nullable() }),
  }));
}
