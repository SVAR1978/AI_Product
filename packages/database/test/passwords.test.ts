import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/passwords.js';

describe('password hashing', () => {
  it('produces distinct salted hashes and verifies only the matching password', async () => {
    const password = 'test-only password phrase';
    const [first, second] = await Promise.all([hashPassword(password), hashPassword(password)]);
    expect(first).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(second).not.toBe(first);
    await expect(verifyPassword(password, first)).resolves.toBe(true);
    await expect(verifyPassword('incorrect password', first)).resolves.toBe(false);
  });

  it('rejects missing and invalid digests', async () => {
    await expect(verifyPassword('test password')).resolves.toBe(false);
    await expect(verifyPassword('test password', 'invalid')).resolves.toBe(false);
  });
});
