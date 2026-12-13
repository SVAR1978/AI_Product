import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const hashLength = 64;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, hashLength, options, (error, hash) => {
      if (error) reject(error);
      else resolve(hash);
    });
  });
}

// A missing account spends the same KDF work before returning a generic failure.
const dummyHash = `scrypt:${'00'.repeat(16)}:${'00'.repeat(hashLength)}`;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash?: string): Promise<boolean> {
  const match = /^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/.exec(storedHash ?? dummyHash);
  const salt = match?.[1];
  const expected = match?.[2];
  if (!salt || !expected) return false;

  const hash = await derive(password, Buffer.from(salt, 'hex'));
  return timingSafeEqual(hash, Buffer.from(expected, 'hex')) && storedHash !== undefined;
}
