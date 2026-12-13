import { createDatabase } from '@agent/database';
import { hashPassword } from '@agent/database/passwords';
import { emailSchema } from '@agent/contracts';
import { z } from 'zod';

const input = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  ORG_SLUG: z.string().trim().min(1).max(100),
  ADMIN_ORGANISATION: z.string().trim().min(1).max(150),
  ADMIN_EMAIL: emailSchema,
  ADMIN_NAME: z.string().trim().min(1).max(150),
  ADMIN_PASSWORD: z.string().min(20).max(256),
}).safeParse(process.env);
if (!input.success) {
  console.error('Invalid administrator settings:', input.error.issues.map(issue => issue.path.join('.')).join(', '));
  process.exit(1);
}

const env = input.data;
const db = createDatabase(env.DATABASE_URL);
try {
  await db.$transaction(async tx => {
    const organisation = await tx.organisation.upsert({
      where: { slug: env.ORG_SLUG }, create: { slug: env.ORG_SLUG, name: env.ADMIN_ORGANISATION }, update: {},
    });
    // Create-only provisioning prevents this command from changing existing passwords or elevating accounts.
    const user = await tx.user.create({
      data: { email: env.ADMIN_EMAIL, name: env.ADMIN_NAME, passwordHash: await hashPassword(env.ADMIN_PASSWORD) },
    });
    await tx.membership.create({ data: { organisationId: organisation.id, userId: user.id, role: 'ADMIN' } });
  });
  console.log('Administrator provisioned.');
} catch (error) {
  console.error('Administrator provisioning failed.', error instanceof Error ? error.name : 'UnknownError');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
