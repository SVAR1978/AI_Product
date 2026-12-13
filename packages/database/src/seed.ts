import type { Role } from '@agent/contracts';
import { z } from 'zod';
import { createDatabase } from './index.js';
import { hashPassword } from './passwords.js';

const accounts: { email: string; name: string; role: Role }[] = [
  { email: 'requester@example.test', name: 'Asha Rao', role: 'REQUESTER' },
  { email: 'product@example.test', name: 'Neha Shah', role: 'PRODUCT_MANAGER' },
  { email: 'engineer@example.test', name: 'Rohan Das', role: 'ENGINEER' },
  { email: 'admin@example.test', name: 'Maya Singh', role: 'ADMIN' },
];

async function seed() {
  const env = z.object({
    NODE_ENV: z.literal('development'),
    DATABASE_URL: z.url(),
    ORG_SLUG: z.string().min(1),
    DEMO_PASSWORD: z.string().min(15).max(256),
  }).parse(process.env);

  const db = createDatabase(env.DATABASE_URL);
  try {
    const organisation = await db.organisation.upsert({
      where: { slug: env.ORG_SLUG },
      create: { slug: env.ORG_SLUG, name: 'Demo Collections' },
      update: {},
    });

    for (const { email, name, role } of accounts) {
      const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
      const user = existing ?? await db.user.upsert({
        where: { email },
        create: { email, name, passwordHash: await hashPassword(env.DEMO_PASSWORD) },
        update: {},
        select: { id: true },
      });

      await db.membership.upsert({
        where: { organisationId_userId: { organisationId: organisation.id, userId: user.id } },
        create: { organisationId: organisation.id, userId: user.id, role },
        update: {},
      });
    }

    console.info(`Demo organisation and ${accounts.length} role accounts are available.`);
  } finally {
    await db.$disconnect();
  }
}

seed().catch(error => {
  if (error instanceof z.ZodError) {
    console.error('Provide valid local seed settings for', error.issues.map(issue => issue.path.join('.')).join(', '));
  } else {
    console.error('Demo seed failed.', error instanceof Error ? error.name : 'UnknownError');
  }
  process.exitCode = 1;
});
