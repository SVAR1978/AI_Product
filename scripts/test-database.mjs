import { spawnSync } from 'node:child_process';

const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgresql://localhost/invalid');
if (url.pathname !== '/agent_test') {
  throw new Error('TEST_DATABASE_URL must point to the dedicated agent_test database.');
}

const result = spawnSync(process.execPath, [
  'node_modules/prisma/build/index.js', 'migrate', 'deploy',
  '--schema', 'packages/database/prisma/schema.prisma',
], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url.href },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
