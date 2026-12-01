import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const PREFIX = 'v1$scrypt$16384$8$1$';
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const MAX_PASSWORD_LENGTH = 1024;
const ENCODED_LENGTH = PREFIX.length + 22 + 1 + 43;

function validPassword(password: unknown): password is string {
  return typeof password === 'string' && password.length > 0 && password.length <= MAX_PASSWORD_LENGTH;
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Version 1 hashes exact JavaScript UTF-16 code units, including lone
    // surrogates, so no input can alias a replacement character through UTF-8.
    scrypt(Buffer.from(password, 'utf16le'), salt, KEY_BYTES, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (!validPassword(password)) throw new Error('Password must contain between 1 and 1024 characters');
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt);
  return `${PREFIX}${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  if (!validPassword(password) || typeof encoded !== 'string' || encoded.length !== ENCODED_LENGTH || !encoded.startsWith(PREFIX)) return false;
  const [saltText, keyText] = encoded.slice(PREFIX.length).split('$');
  if (!/^[A-Za-z0-9_-]{22}$/.test(saltText) || !/^[A-Za-z0-9_-]{43}$/.test(keyText)) return false;
  const salt = Buffer.from(saltText, 'base64url');
  const expected = Buffer.from(keyText, 'base64url');
  if (salt.length !== SALT_BYTES || expected.length !== KEY_BYTES || salt.toString('base64url') !== saltText || expected.toString('base64url') !== keyText) return false;
  return timingSafeEqual(await derive(password, salt), expected);
}
