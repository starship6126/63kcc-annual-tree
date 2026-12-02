import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseEvent, type State } from '../lib/domain';
import { digest, signSession } from '../lib/security';
import { fixture, OPEN, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, reads: 0, writes: 0 }));
vi.mock('../lib/store', () => ({
  readState: vi.fn(async () => { memory.reads++; return memory.state!; }),
  transact: vi.fn(async (fn: (state: State) => unknown) => { memory.writes++; return fn(memory.state!); }),
}));
import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const operator = () => `kcc_admin=${signSession('operator', 'admin')}`;
async function request(path: string, method = 'GET', cookie?: string, input: unknown = {}, origin: string | null = HOST) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (method !== 'GET' && origin !== null) headers.origin = origin;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers,
    ...(method !== 'GET' ? { body: JSON.stringify(input) } : {}),
  });
  const res = await GET(req, { params: Promise.resolve({ path: path.split('/') }) });
  return { res, data: await res.json() };
}
beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'testing-only-32-character-session-secret');
  vi.stubEnv('ADMIN_KEY', 'operator-test-key');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(); memory.reads = 0; memory.writes = 0;
  memory.state.codes.push({ id: 'legacy-code-id', hash: digest('AB2CD'), claimedBy: memory.state.participants[0].id, encryptedCode: 'legacy-encrypted-code' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('retired participation-code administration', () => {
  const endpoints = [
    ['GET', 'admin/codes'], ['POST', 'admin/codes'], ['DELETE', 'admin/codes/legacy-code-id'],
    ['GET', 'admin/codes/export.csv'],
  ];
  it.each(endpoints)('requires a strict operator session before disclosing retirement: %s %s', async (method, path) => {
    for (const cookie of [undefined, `kcc_admin=${signSession('operator', 'member')}`, `kcc_admin=${signSession('not-operator', 'admin')}`]) {
      const result = await request(path, method, cookie, { count: 2, confirm: 'legacy-code-id' });
      expect(result.res.status).toBe(401); expect(result.data).not.toHaveProperty('codes');
    }
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
  });

  it.each(endpoints)('returns 410 without accessing or mutating stored legacy codes: %s %s', async (method, path) => {
    const before = structuredClone(memory.state);
    const result = await request(path, method, operator(), { count: 50, confirm: 'legacy-code-id' });
    expect(result.res.status).toBe(410); expect(result.data).toEqual({ error: expect.any(String) });
    expect(result.res.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(result.res.headers.get('vary')).toBe('Cookie');
    expect(result.res.headers.get('set-cookie')).toBeNull();
    expect(memory.state).toEqual(before); expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
    for (const secret of ['AB2CD', 'legacy-code-id', 'legacy-encrypted-code', digest('AB2CD')]) expect(JSON.stringify(result.data)).not.toContain(secret);
  });

  it('still rejects cross-site code writes before they can reach retirement handling', async () => {
    for (const origin of [null, 'https://attacker.example']) {
      expect((await request('admin/codes', 'POST', operator(), { count: 50 }, origin)).res.status).toBe(403);
      expect((await request('admin/codes/legacy-code-id', 'DELETE', operator(), { confirm: 'legacy-code-id' }, origin)).res.status).toBe(403);
    }
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
  });

  it('omits every inventory field from the live operator DTO and exposes only safe participant fields', async () => {
    const letter = write(memory.state!, 0, null, '운영진공개본문');
    const result = await request('admin', 'GET', operator());
    expect(result.res.status).toBe(200); expect(result.data.letters[0]).toMatchObject({ id: letter.id, body: '운영진공개본문' });
    expect(result.data.participants).toEqual(memory.state!.participants.map(p => ({ id: p.ticketId, realName: p.realName, nickname: p.nickname, attendsParty: true, passwordSet: false })));
    for (const key of ['codes', 'codeStats', 'participationCodes']) expect(result.data).not.toHaveProperty(key);
    const text = JSON.stringify(result.data);
    for (const secret of ['legacy-code-id', 'legacy-encrypted-code', digest('AB2CD'), 'claimedBy', 'codeHash', 'passwordHash', 'sessionToken']) expect(text).not.toContain(secret);
    expect(memory.writes).toBe(0);
  });

  it('keeps retired APIs retired after erasure and returns an empty operator DTO without inventory', async () => {
    eraseEvent(memory.state!);
    expect((await request('admin/codes', 'POST', operator(), { count: 1 })).res.status).toBe(410);
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
    const result = await request('admin', 'GET', operator());
    expect(result.data).toMatchObject({ event: { phase: 'expired' }, letters: [], participants: [] });
    for (const key of ['codes', 'codeStats', 'participationCodes']) expect(result.data).not.toHaveProperty(key);
  });
});
