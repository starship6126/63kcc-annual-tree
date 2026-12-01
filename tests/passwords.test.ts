import { scrypt, timingSafeEqual } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:crypto', async importOriginal => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return { ...crypto, scrypt: vi.fn(crypto.scrypt), timingSafeEqual: vi.fn(crypto.timingSafeEqual) };
});
import { hashPassword, verifyPassword } from '../lib/passwords';

beforeEach(() => { vi.clearAllMocks(); });

describe('literal password hashing and verification', () => {
  it('creates independently salted versioned real scrypt hashes that verify the original password', async () => {
    const first = await hashPassword('독립 테스트 비밀번호');
    const second = await hashPassword('독립 테스트 비밀번호');
    expect(first).toMatch(/^v1\$scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
    expect(first.split('$')[5]).not.toBe(second.split('$')[5]);
    expect(await verifyPassword('독립 테스트 비밀번호', first)).toBe(true);
    expect(await verifyPassword('독립 테스트 비밀번호', second)).toBe(true);
  });

  it.each([
    ['one character', 'x', 'y'], ['one digit', '1', '2'], ['Korean', '한글', '다른한글'],
    ['leading and trailing spaces', ' 겨울 ', '겨울'], ['tabs and newlines', '\t겨울\n', '겨울'],
    ['only whitespace', ' ', ''], ['fullwidth digits', '１２３', '123'],
    ['decomposed Unicode', '\u1100\u1161', '가'], ['embedded NUL', 'a\u0000b', 'ab'],
  ])('preserves exact literal input for %s', async (_label, password, different) => {
    const encoded = await hashPassword(password);
    expect(await verifyPassword(password, encoded)).toBe(true);
    expect(await verifyPassword(different, encoded)).toBe(false);
  });

  it('keeps different lone surrogates and the Unicode replacement character distinct', async () => {
    const encoded = await hashPassword('\uD800');
    expect(await verifyPassword('\uD800', encoded)).toBe(true);
    expect(await verifyPassword('\uD801', encoded)).toBe(false);
    expect(await verifyPassword('\uFFFD', encoded)).toBe(false);
  });

  it('uses the fixed memory-bounded asynchronous scrypt configuration and a timing-safe comparison', async () => {
    const encoded = await hashPassword('timing-test');
    vi.mocked(scrypt).mockClear(); vi.mocked(timingSafeEqual).mockClear();
    expect(await verifyPassword('wrong-value', encoded)).toBe(false);
    expect(scrypt).toHaveBeenCalledTimes(1);
    expect(vi.mocked(scrypt).mock.calls[0][3]).toEqual({ N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
    expect(Buffer.isBuffer(vi.mocked(scrypt).mock.calls[0][0])).toBe(true);
    expect(timingSafeEqual).toHaveBeenCalledTimes(1);
    expect(vi.mocked(timingSafeEqual).mock.calls[0].map(value => value.byteLength)).toEqual([32, 32]);
  });

  it('rejects changed salt and changed keys even when they remain canonical encodings', async () => {
    const encoded = await hashPassword('tamper-test');
    for (const index of [5, 6]) {
      const parts = encoded.split('$'); const bytes = Buffer.from(parts[index], 'base64url'); bytes[0] ^= 1;
      parts[index] = bytes.toString('base64url');
      expect(await verifyPassword('tamper-test', parts.join('$'))).toBe(false);
    }
  });

  it('rejects noncanonical base64 padding bits without doing any scrypt work', async () => {
    const encoded = await hashPassword('canonical-test');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    vi.mocked(scrypt).mockClear(); vi.mocked(timingSafeEqual).mockClear();
    for (const index of [5, 6]) {
      const parts = encoded.split('$'); const original = parts[index];
      parts[index] = original.slice(0, -1) + alphabet[alphabet.indexOf(original.at(-1)!) + 1];
      expect(Buffer.from(parts[index], 'base64url').equals(Buffer.from(original, 'base64url'))).toBe(true);
      expect(await verifyPassword('canonical-test', parts.join('$'))).toBe(false);
    }
    expect(scrypt).not.toHaveBeenCalled(); expect(timingSafeEqual).not.toHaveBeenCalled();
  });

  it.each([
    '', 'plain-text-value', 'v2$scrypt$16384$8$1$', 'v1$other$16384$8$1$',
    'v1$scrypt$999999999$8$1$', 'v1$scrypt$16384$999999999$1$', 'v1$scrypt$16384$8$999999999$',
    'v1$scrypt$016384$8$1$', 'v1$scrypt$16384$08$1$', 'v1$scrypt$16384$8$01$',
  ])('rejects unsupported or malformed stored formats without cryptographic work: %s', async prefix => {
    const suffix = `${Buffer.alloc(16).toString('base64url')}$${Buffer.alloc(32).toString('base64url')}`;
    expect(await verifyPassword('malformed-test', prefix + suffix)).toBe(false);
    expect(scrypt).not.toHaveBeenCalled(); expect(timingSafeEqual).not.toHaveBeenCalled();
  });

  it.each([
    'v1$scrypt$16384$8$1$' + 'A'.repeat(21) + '$' + 'A'.repeat(43),
    'v1$scrypt$16384$8$1$' + 'A'.repeat(22) + '$' + 'A'.repeat(42),
    'v1$scrypt$16384$8$1$' + '/'.repeat(22) + '$' + 'A'.repeat(43),
    'v1$scrypt$16384$8$1$' + 'A'.repeat(22) + '$' + '='.repeat(43),
    'v1$scrypt$16384$8$1$' + 'A'.repeat(22) + '$' + 'A'.repeat(43) + '$extra',
  ])('rejects truncated, extra or invalid-alphabet storage without work', async encoded => {
    expect(await verifyPassword('malformed-test', encoded)).toBe(false);
    expect(scrypt).not.toHaveBeenCalled(); expect(timingSafeEqual).not.toHaveBeenCalled();
  });

  it.each(['', 'x'.repeat(1025), null, undefined, 12, {}])('rejects empty, oversized and non-string passwords before hashing', async value => {
    await expect(hashPassword(value as string)).rejects.toThrow('Password must contain between 1 and 1024 characters');
    expect(await verifyPassword(value as string, 'not-a-valid-hash')).toBe(false);
    expect(scrypt).not.toHaveBeenCalled(); expect(timingSafeEqual).not.toHaveBeenCalled();
  });

  it('accepts the maximum password length without truncation', async () => {
    const password = '가'.repeat(1024); const encoded = await hashPassword(password);
    expect(await verifyPassword(password, encoded)).toBe(true);
    expect(await verifyPassword(password.slice(0, -1), encoded)).toBe(false);
  });

  it('rejects oversized or non-string encoded inputs without cryptographic work', async () => {
    for (const encoded of ['x'.repeat(100_000), null, undefined, 12, {}]) expect(await verifyPassword('input-test', encoded as string)).toBe(false);
    expect(scrypt).not.toHaveBeenCalled(); expect(timingSafeEqual).not.toHaveBeenCalled();
  });

  it('propagates unavailable key derivation without returning a password or accepting a login', async () => {
    const encoded = await hashPassword('failure-test');
    for (const action of [() => hashPassword('failure-test'), () => verifyPassword('failure-test', encoded)]) {
      vi.mocked(scrypt).mockImplementationOnce((_password, _salt, _keyLength, _options, callback) => callback(new Error('Key derivation unavailable'), Buffer.alloc(0)));
      await expect(action()).rejects.toThrow('Key derivation unavailable');
    }
  });
});
