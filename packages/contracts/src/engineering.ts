import { z } from 'zod';

export const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const collectionDate = z.iso.date();
export const dateInput = z.strictObject({ date: collectionDate });
export const emptyInput = z.strictObject({});
export const collectionRule = z.strictObject({
  includePending: z.boolean(),
  identity: z.enum(['row', 'amount', 'transfer']),
});
export const totals = z.strictObject({ transactions: z.number().int().nonnegative(), paidMinor: z.number().int().nonnegative() });
export const payment = z.strictObject({
  id: z.string(), date: collectionDate, customer: z.string(), agent: z.string(), reference: z.string(),
  status: z.enum(['POSTED', 'PENDING', 'FAILED']), amountMinor: z.number().int().nonnegative(),
});
export const collectionPolicy = z.strictObject({ version: z.string(), currency: z.string(), payments: z.string(), calling: z.string() });
export const dashboard = totals.extend({
  date: collectionDate, currency: z.string(), sourceDigest: digestSchema, fixtureDigest: digestSchema, fixtureMatches: z.boolean(),
});
export const reproduction = dashboard.extend({ expected: totals, policy: collectionPolicy, reproduced: z.boolean() });
export const collectionRecords = z.array(payment).max(20);
export const collectionLogs = z.array(z.strictObject({
  id: z.string(), date: collectionDate, event: z.string(), createdAt: z.iso.datetime(),
  details: totals.extend({ entries: z.number().int().nonnegative(), sourceDigest: digestSchema }),
})).max(10);
export const collectionSource = z.strictObject({ file: z.literal('aggregation.mjs'), content: z.string().max(3000), sourceDigest: digestSchema });
const assertion = z.strictObject({ name: z.string(), passed: z.boolean(), expected: totals, actual: totals });
export const testReport = z.strictObject({
  sourceDigest: digestSchema, fixtureDigest: digestSchema, candidateDigest: digestSchema, baselineAfterDigest: digestSchema,
  diff: z.string().max(2500), baseline: z.array(assertion).min(1).max(10), tests: z.array(assertion).min(1).max(10),
  exitCode: z.number().int().min(0).max(1),
});
export const patchDecision = z.strictObject({
  digest: digestSchema, revision: z.number().int().positive(), decision: z.enum(['approve', 'reject']),
});
