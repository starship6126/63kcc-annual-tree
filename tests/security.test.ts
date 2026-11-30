import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { digest, equal, newCode, normalizeCode, readSession, secret, signSession } from '../lib/security';

const NOW = Date.parse('2026-12-19T19:00:00+09:00');
const KEY = 'test-only-secret-32-characters-long-never-production';

beforeEach(() => vi.stubEnv('SESSION_SECRET', KEY));
afterEach(() => vi.unstubAllEnvs());

describe('session integrity, roles, and exact expiration', () => {
  it.each(['member', 'admin'] as const)('round-trips a %s session and rejects cross-role reuse', role => {
    const session = signSession('account-id', role, NOW);
    expect(readSession(session, role, NOW)).toBe('account-id');
    expect(readSession(session, role === 'member' ? 'admin' : 'member', NOW)).toBeNull();
  });

  it.each([['member', 30], ['admin', 1]] as const)('expires %s sessions after exactly %i days', (role, days) => {
    const token = signSession('account', role, NOW);
    const deadline = NOW + days * 24 * 60 * 60 * 1000;
    expect(readSession(token, role, deadline - 1)).toBe('account');
    expect(readSession(token, role, deadline)).toBeNull();
    expect(readSession(token, role, deadline + 1)).toBeNull();
  });

  it('rejects modified identity, role, and signature without trusting readable payload JSON', () => {
    const token = signSession('original', 'member', NOW);
    const [payload, signature] = token.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    for (const changed of [{ ...claims, id: 'victim' }, { ...claims, role: 'admin' }, { ...claims, exp: NOW + 999999999999 }]) {
      const fake = `${Buffer.from(JSON.stringify(changed)).toString('base64url')}.${signature}`;
      expect(readSession(fake, 'admin', NOW)).toBeNull();
      expect(readSession(fake, 'member', NOW)).toBeNull();
    }
    expect(readSession(`${payload}.${'0'.repeat(64)}`, 'member', NOW)).toBeNull();
  });

  it.each([undefined, '', 'payload', '.signature', 'payload.', 'payload.short', 'a.b.c', 'a.' + '0'.repeat(64) + '.extra'])('rejects malformed token %s', value => {
    expect(readSession(value, 'member', NOW)).toBeNull();
  });

  it('rejects appended empty token segments as noncanonical input', () => {
    const token = signSession('account', 'member', NOW);
    expect(readSession(`${token}.`, 'member', NOW)).toBeNull();
    expect(readSession(`${token}..junk`, 'member', NOW)).toBeNull();
  });

  it('rejects even correctly signed payloads with invalid JSON or invalid claim types', () => {
    for (const data of ['{', JSON.stringify({ id: 10, role: 'member', exp: NOW + 1000 }), JSON.stringify({ id: 'x', role: 'member', exp: String(NOW + 1000) }), JSON.stringify({ id: 'x', role: 'unknown', exp: NOW + 1000 })]) {
      const payload = Buffer.from(data).toString('base64url');
      expect(readSession(`${payload}.${digest(payload)}`, 'member', NOW)).toBeNull();
    }
  });

  it('refuses to operate when the session secret is absent or too short', () => {
    vi.stubEnv('SESSION_SECRET', ''); expect(() => secret()).toThrow('SESSION_SECRET');
    vi.stubEnv('SESSION_SECRET', 'short'); expect(() => signSession('x', 'admin', NOW)).toThrow('SESSION_SECRET');
    vi.stubEnv('SESSION_SECRET', KEY); expect(secret()).toBe(KEY);
  });

  it('invalidates existing sessions when the signing secret rotates', () => {
    const token = signSession('member', 'member', NOW);
    vi.stubEnv('SESSION_SECRET', 'a-new-different-secret-at-least-32-characters');
    expect(readSession(token, 'member', NOW)).toBeNull();
  });
});

describe('participation code processing', () => {
  it('normalizes case, spaces and visual code separators consistently', () => {
    expect(normalizeCode(' abcd-1234\n ef00 - 9876 ')).toBe('ABCD1234EF009876');
    expect(normalizeCode(null)).toBe(''); expect(normalizeCode(1234)).toBe('');
    expect(normalizeCode({})).toBe('');
  });

  it('generates high-entropy formatted codes without repeating within a sample', () => {
    const values = Array.from({ length: 40 }, () => newCode());
    expect(values.every(code => /^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/.test(code))).toBe(true);
    expect(new Set(values).size).toBe(values.length);
    expect(values.every(code => normalizeCode(code).length === 16)).toBe(true);
  });

  it('uses keyed digests and compares differing inputs including unequal lengths', () => {
    expect(digest('participation-code')).toBe(createHmac('sha256', KEY).update('participation-code').digest('hex'));
    expect(equal('same', 'same')).toBe(true);
    expect(equal('same', 'different and longer')).toBe(false);
    expect(equal('', '')).toBe(true);
  });
});
