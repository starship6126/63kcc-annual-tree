import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_AAD = Buffer.from('kcc-participation-code:v1', 'utf8');
export const PRIVATE_ADMIN_SESSION_MS = 15 * 60 * 1000;
type SessionRole = 'member' | 'admin' | 'private-admin';

export function secret(): string {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 32) throw new Error('SESSION_SECRET is not configured');
  return value;
}
export function digest(value: string): string { return createHmac('sha256', secret()).update(value).digest('hex'); }
export function normalizeCode(value: unknown): string { return typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : ''; }

/** Accept both new short codes and previously issued canonical 16-hex codes. */
export function isParticipationCode(value: string): boolean {
  return (value.length === 5 && /^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]{5}$/.test(value)) || (value.length === 16 && /^[A-F0-9]{16}$/.test(value));
}

/** Rejection sampling keeps every mixed letter/digit code equally likely. */
export function newCode(): string {
  while (true) {
    const code = Array.from({ length: 5 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    if (/[A-Z]/.test(code) && /[0-9]/.test(code)) return code;
  }
}

function codeEncryptionKey(): Buffer {
  return Buffer.from(hkdfSync('sha256', secret(), 'kcc-security:v1', 'participation-code-at-rest', 32));
}

export function encryptCode(code: string): string {
  if (!isParticipationCode(code)) throw new Error('Invalid participation code');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', codeEncryptionKey(), iv);
  cipher.setAAD(CODE_AAD);
  const encrypted = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), encrypted.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

export function decryptCode(value: string): string {
  try {
    const parts = value.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error();
    const encoded = parts.slice(1);
    if (!encoded.every(part => /^[A-Za-z0-9_-]+$/.test(part))) throw new Error();
    const [iv, encrypted, tag] = encoded.map(part => Buffer.from(part, 'base64url'));
    if (iv.length !== 12 || tag.length !== 16 || ![5, 16].includes(encrypted.length) || encoded.some((part, index) => [iv, encrypted, tag][index].toString('base64url') !== part)) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', codeEncryptionKey(), iv);
    decipher.setAAD(CODE_AAD);
    decipher.setAuthTag(tag);
    const code = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    if (!isParticipationCode(code)) throw new Error();
    return code;
  } catch {
    throw new Error('Invalid encrypted participation code');
  }
}

export function equal(a: string, b: string): boolean { return timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b))); }
export function signSession(id: string, role: SessionRole, now = Date.now()): string {
  const duration = role === 'private-admin' ? PRIVATE_ADMIN_SESSION_MS : (role === 'admin' ? 24 : 24 * 30) * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ id, role, exp: now + duration })).toString('base64url');
  return `${payload}.${digest(payload)}`;
}
export function readSession(value: string | undefined, role: SessionRole, now = Date.now()): string | null {
  if (!value) return null;
  const parts = value.split('.');
  const [payload, signature] = parts;
  if (parts.length !== 2 || !payload || !signature || signature.length !== 64 || !equal(signature, digest(payload))) return null;
  try { const data = JSON.parse(Buffer.from(payload, 'base64url').toString()); return data.role === role && typeof data.id === 'string' && typeof data.exp === 'number' && data.exp > now ? data.id : null; } catch { return null; }
}
