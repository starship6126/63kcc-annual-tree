import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
export function secret(): string {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 32) throw new Error('SESSION_SECRET is not configured');
  return value;
}
export function digest(value: string): string { return createHmac('sha256', secret()).update(value).digest('hex'); }
export function normalizeCode(value: unknown): string { return typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : ''; }
export function newCode(): string { return randomBytes(8).toString('hex').toUpperCase().match(/.{4}/g)!.join('-'); }
export function equal(a: string, b: string): boolean { return timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b))); }
export function signSession(id: string, role: 'member' | 'admin', now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ id, role, exp: now + (role === 'admin' ? 24 : 24 * 30) * 60 * 60 * 1000 })).toString('base64url');
  return `${payload}.${digest(payload)}`;
}
export function readSession(value: string | undefined, role: 'member' | 'admin', now = Date.now()): string | null {
  if (!value) return null;
  const parts = value.split('.');
  const [payload, signature] = parts;
  if (parts.length !== 2 || !payload || !signature || signature.length !== 64 || !equal(signature, digest(payload))) return null;
  try { const data = JSON.parse(Buffer.from(payload, 'base64url').toString()); return data.role === role && typeof data.id === 'string' && typeof data.exp === 'number' && data.exp > now ? data.id : null; } catch { return null; }
}
