import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptCode, digest, encryptCode, equal, isParticipationCode, newCode, normalizeCode, readSession, secret, signSession } from '../lib/security';

const NOW = Date.parse('2026-12-19T19:00:00+09:00');
const KEY = 'test-only-secret-32-characters-long-never-production';

beforeEach(() => vi.stubEnv('SESSION_SECRET', KEY));
afterEach(() => vi.unstubAllEnvs());

describe('session integrity, roles, and exact expiration', () => {
  it('keeps private management scopes separate and expires them exactly after fifteen minutes', () => {
    const token = signSession('operator', 'private-admin', NOW);
    expect(readSession(token, 'private-admin', NOW + 15 * 60_000 - 1)).toBe('operator');
    expect(readSession(token, 'private-admin', NOW + 15 * 60_000)).toBeNull();
    expect(readSession(token, 'admin', NOW)).toBeNull(); expect(readSession(token, 'member', NOW)).toBeNull();
    for (const role of ['admin', 'member'] as const) expect(readSession(signSession('operator', role, NOW), 'private-admin', NOW)).toBeNull();
  });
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

  it('generates five readable mixed letter/digit codes with a large sample diversity', () => {
    const values = Array.from({ length: 256 }, () => newCode());
    for (const code of values) {
      expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/);
      expect(code).toMatch(/[A-Z]/);
      expect(code).toMatch(/[2-9]/);
      expect(isParticipationCode(code)).toBe(true);
      expect(normalizeCode(code)).toBe(code);
    }
    // Issuance separately handles collisions; the generator must not be constant
    // or drawn from a tiny repeating pool. It need not promise zero collisions.
    expect(new Set(values).size).toBeGreaterThan(240);
  });

  it.each(['ABC23', 'A1BCD', '9ZXY7', 'A0B1C', 'ABCD1234EF009876', '0000000000000000'])('accepts canonical current or legacy code %s', code => {
    expect(isParticipationCode(code)).toBe(true);
  });

  it.each(['ABCDE', '23456', 'ABC2', 'ABCD23', 'abc23', 'AB-23', 'ABC_2', 'ＡＢＣ23', 'ABC2\n', 'ABCD1234EF009876\n', ''])('rejects an invalid canonical code %s', code => {
    expect(isParticipationCode(code)).toBe(false);
  });

  it('normalizes short and legacy login input before validation without changing existing hashes', () => {
    expect(normalizeCode(' a-b c2\n3 ')).toBe('ABC23');
    expect(isParticipationCode(normalizeCode(' a-b c2\n3 '))).toBe(true);
    const legacy = normalizeCode(' abcd-1234-ef00-9876 ');
    expect(isParticipationCode(legacy)).toBe(true);
    expect(digest(legacy)).toBe(createHmac('sha256', KEY).update('ABCD1234EF009876').digest('hex'));
  });

  it('uses keyed digests and compares differing inputs including unequal lengths', () => {
    expect(digest('participation-code')).toBe(createHmac('sha256', KEY).update('participation-code').digest('hex'));
    expect(equal('same', 'same')).toBe(true);
    expect(equal('same', 'different and longer')).toBe(false);
    expect(equal('', '')).toBe(true);
  });
});


describe('recoverable participation code encryption', () => {
  it.each(['ABC23', 'ABCD1234EF009876'])('round-trips %s through authenticated versioned encryption', code => {
    const encrypted = encryptCode(code);
    const [version, iv, body, tag] = encrypted.split('.');
    expect(version).toBe('v1');
    expect(Buffer.from(iv, 'base64url')).toHaveLength(12);
    expect(Buffer.from(tag, 'base64url')).toHaveLength(16);
    expect(Buffer.from(body, 'base64url')).toHaveLength(code.length);
    expect(decryptCode(encrypted)).toBe(code);
  });

  it('uses a fresh nonce when the same code is stored twice', () => {
    const first = encryptCode('ABC23');
    const second = encryptCode('ABC23');
    expect(first).not.toBe(second);
    expect(first.split('.')[1]).not.toBe(second.split('.')[1]);
    expect(decryptCode(first)).toBe('ABC23');
    expect(decryptCode(second)).toBe('ABC23');
  });

  it('rejects tampering with the nonce, ciphertext or authentication tag', () => {
    const encrypted = encryptCode('ABC23');
    for (const index of [1, 2, 3]) {
      const parts = encrypted.split('.');
      const bytes = Buffer.from(parts[index], 'base64url');
      bytes[0] ^= 1;
      parts[index] = bytes.toString('base64url');
      expect(() => decryptCode(parts.join('.'))).toThrow('Invalid encrypted participation code');
    }
  });

  it('rejects malformed formats and noncanonical base64 instead of returning corrupted plaintext', () => {
    const encrypted = encryptCode('ABC23');
    const parts = encrypted.split('.');
    const malformed = ['', 'v1', encrypted + '.', encrypted.replace(/^v1/, 'v2'),
      `v1..${parts[2]}.${parts[3]}`, `v1.${parts[1]}!.${parts[2]}.${parts[3]}`,
      `v1.${parts[1]}.${parts[2]}=.${parts[3]}`, `v1.YQ.${parts[2]}.${parts[3]}`,
      `v1.${parts[1]}.YQ.${parts[3]}`, `v1.${parts[1]}.${parts[2]}.YQ`];
    for (const value of malformed) expect(() => decryptCode(value)).toThrow('Invalid encrypted participation code');
  });

  it('fails closed when the server secret changes', () => {
    const encrypted = encryptCode('ABC23');
    vi.stubEnv('SESSION_SECRET', 'another-isolated-encryption-secret-at-least-32-characters');
    expect(() => decryptCode(encrypted)).toThrow('Invalid encrypted participation code');
  });

  it('requires a configured secret and a canonical participation code for encryption', () => {
    for (const code of ['ABCDE', '12345', 'abc23', 'ABC23\n']) expect(() => encryptCode(code)).toThrow('Invalid participation code');
    vi.stubEnv('SESSION_SECRET', '');
    expect(() => encryptCode('ABC23')).toThrow('SESSION_SECRET');
  });
});
