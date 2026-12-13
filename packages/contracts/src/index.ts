import { z } from 'zod';

export const roleSchema = z.enum(['REQUESTER', 'PRODUCT_MANAGER', 'ENGINEER', 'ADMIN']);
export type Role = z.infer<typeof roleSchema>;

export const roleLabels: Record<Role, string> = {
  REQUESTER: 'Requester',
  PRODUCT_MANAGER: 'Product manager',
  ENGINEER: 'Engineer',
  ADMIN: 'Admin',
};

export const emailSchema = z.string().trim().max(254).pipe(z.email()).transform(value => value.toLowerCase());
export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(256),
});

export const identitySchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  organisation: z.object({ id: z.uuid(), name: z.string() }),
  role: roleSchema,
});
export type Identity = z.infer<typeof identitySchema>;

export const directoryEntrySchema = identitySchema.omit({ organisation: true }).extend({
  active: z.boolean(),
});
export const directorySchema = z.array(directoryEntrySchema);

export * from './requests.js';
export * from './engineering.js';
export * from './product.js';
export * from './knowledge.js';
export * from './workspace.js';
