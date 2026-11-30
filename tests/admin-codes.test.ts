import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialState, RETENTION_MS, reveal, type State } from '../lib/domain';
import * as security from '../lib/security';
import { CLOSE, OPEN } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, version: 0, writes: 0, conflicts: 0 }));
vi.mock('../lib/store', async importOriginal => {
  const store = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() { return { state: structuredClone(memory.state!), etag: String(memory.version) }; },
    async write(state: State, etag: string | null) {
      memory.writes++;
      if (memory.conflicts > 0) { memory.conflicts--; memory.version++; throw new Error('Precondition failed'); }
      if (etag !== String(memory.version)) throw new Error('Precondition failed');
      memory.state = structuredClone(state); memory.version++;
    },
  };
  return { readState: () => store.readState(adapter), transact: (fn: (state: State) => unknown) => store.transact(fn, adapter) };
});
vi.mock('workflow/api', () => ({ start: vi.fn() }));
vi.mock('../workflows/retire-event', () => ({ retireEvent: vi.fn() }));

import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const operator = () => `kcc_admin=${security.signSession('operator', 'admin')}`;
async function request(path: string, options: { cookie?: string; input?: unknown; method?: 'GET' | 'POST' } = {}) {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method === 'POST') headers.origin = HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers,
    ...(method === 'POST' ? { body: JSON.stringify(options.input ?? {}) } : {}),
  });
  const res = await GET(req, { params: Promise.resolve({ path: path.split('/') }) });
  return { res, data: await res.json() };
}
async function generate(count: unknown = 50) {
  return request('admin/codes', { method: 'POST', cookie: operator(), input: { count } });
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'testing-only-32-character-session-secret');
  vi.stubEnv('ADMIN_KEY', 'operator-test-key');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN - 24 * 60 * 60 * 1000);
  memory.state = initialState(); memory.version = 0; memory.writes = 0; memory.conflicts = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('organizer participation-code preregistration', () => {
  it('keeps code generation and inventory operator-only', async () => {
    const memberSession = `kcc_admin=${security.signSession('someone', 'member')}`;
    for (const cookie of [undefined, memberSession]) {
      expect((await request('admin/codes', { method: 'POST', cookie, input: { count: 50 } })).res.status).toBe(401);
      const inventory = await request('admin', { cookie });
      expect(inventory.res.status).toBe(401); expect(inventory.data).not.toHaveProperty('codeStats');
    }
    expect(memory.state!.codes).toEqual([]); expect(memory.writes).toBe(0);
  });

  it('preregisters 50 usable, distinct codes before the party and persists only their hashes', async () => {
    const generated = await generate();
    expect(generated.res.status).toBe(200); expect(generated.data.codes).toHaveLength(50);
    expect(new Set(generated.data.codes).size).toBe(50);
    const stored = memory.state!;
    expect(stored.codes).toHaveLength(50); expect(stored.participants).toEqual([]);
    expect(stored.codes.every(code => code.claimedBy === null)).toBe(true);
    const serialized = JSON.stringify(stored);
    for (const code of generated.data.codes as string[]) {
      expect(stored.codes.some(record => record.hash === security.digest(security.normalizeCode(code)))).toBe(true);
      expect(serialized).not.toContain(code); expect(serialized).not.toContain(security.normalizeCode(code));
    }
    const inventory = await request('admin', { cookie: operator() });
    expect(inventory.data.codeStats).toEqual({ total: 50, claimed: 0, available: 50 });
    expect(inventory.data.event.phase).toBe('upcoming');
    expect(Object.keys(inventory.data)).not.toContain('codes');
  });

  it('counts actual code claims once and preserves inventory when the same person returns', async () => {
    const generated = await generate(3); const code = generated.data.codes[0];
    expect((await request('auth', { method: 'POST', input: { code } })).data).toEqual({ needsRegistration: true });
    expect((await request('admin', { cookie: operator() })).data.codeStats).toEqual({ total: 3, claimed: 0, available: 3 });
    const joined = await request('auth', { method: 'POST', input: { code, realName: '김참여', nickname: '겨울별' } });
    expect(joined.res.status).toBe(200); expect(joined.data.me.nickname).toBe('겨울별');
    const afterJoin = await request('admin', { cookie: operator() });
    expect(afterJoin.data.codeStats).toEqual({ total: 3, claimed: 1, available: 2 });
    const returned = await request('auth', { method: 'POST', input: { code } });
    expect(returned.data.me.id).toBe(joined.data.me.id);
    expect((await request('admin', { cookie: operator() })).data.codeStats).toEqual(afterJoin.data.codeStats);
    expect(memory.state!.participants).toHaveLength(1);
    const adminText = JSON.stringify(afterJoin.data);
    for (const secret of [code, security.digest(security.normalizeCode(code)), '김참여', joined.data.me.id, 'claimedBy', 'codeHash']) expect(adminText).not.toContain(secret);
  });

  it('never adds code inventory or credentials to public event responses', async () => {
    const generated = await generate(2);
    const event = await request('event');
    expect(event.res.status).toBe(200);
    for (const key of ['codeStats', 'codes', 'claimedBy', 'codeHash']) expect(event.data).not.toHaveProperty(key);
    const serialized = JSON.stringify(event.data);
    for (const code of generated.data.codes as string[]) {
      expect(serialized).not.toContain(code); expect(serialized).not.toContain(security.digest(security.normalizeCode(code)));
    }
  });

  it.each([0, -1, 101, 1.5, '2', 'invalid', true, false, null, {}, []])('rejects invalid count %j without changing stored data', async count => {
    await generate(2); const before = structuredClone(memory.state); const writes = memory.writes;
    const result = await generate(count);
    expect(result.res.status).toBe(400); expect(memory.state).toEqual(before); expect(memory.writes).toBe(writes);
  });

  it('skips collisions against both existing codes and codes being generated in the same batch', async () => {
    const old = '0000-0000-0000-0001'; const first = '0000-0000-0000-0002'; const second = '0000-0000-0000-0003';
    memory.state!.codes.push({ hash: security.digest(security.normalizeCode(old)), claimedBy: null });
    vi.spyOn(security, 'newCode').mockReturnValueOnce(old).mockReturnValueOnce(first).mockReturnValueOnce(first).mockReturnValueOnce(second);
    const generated = await generate(2);
    expect(generated.res.status).toBe(200); expect(generated.data.codes).toEqual([first, second]);
    expect(new Set(memory.state!.codes.map(code => code.hash)).size).toBe(3);
  });

  it('does not commit a partial batch if cryptographic code generation repeatedly collides', async () => {
    const old = '0000-0000-0000-0001'; const fresh = '0000-0000-0000-0002';
    memory.state!.codes.push({ hash: security.digest(security.normalizeCode(old)), claimedBy: null });
    const before = structuredClone(memory.state);
    const generator = vi.spyOn(security, 'newCode').mockReturnValue(old).mockReturnValueOnce(fresh);
    const generated = await generate(2);
    expect(generated.res.status).toBe(503); expect(generated.data).not.toHaveProperty('codes');
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    expect(generator.mock.calls.length).toBeGreaterThan(1); expect(generator.mock.calls.length).toBeLessThanOrEqual(64);
  });

  it('returns only the batch that was committed after a concurrent storage conflict', async () => {
    const rejected = '0000-0000-0000-0001'; const committed = '0000-0000-0000-0002';
    vi.spyOn(security, 'newCode').mockReturnValueOnce(rejected).mockReturnValueOnce(committed);
    memory.conflicts = 1;
    const generated = await generate(1);
    expect(generated.res.status).toBe(200); expect(generated.data.codes).toEqual([committed]);
    expect(memory.writes).toBe(2);
    expect(memory.state!.codes).toEqual([{ hash: security.digest(security.normalizeCode(committed)), claimedBy: null }]);
  });

  it('reports zero inventory and refuses to generate more codes at the retention deadline', async () => {
    await generate(3); reveal(memory.state!, CLOSE);
    vi.setSystemTime(CLOSE + RETENTION_MS);
    const inventory = await request('admin', { cookie: operator() });
    expect(inventory.res.status).toBe(200); expect(inventory.data.event.phase).toBe('expired');
    expect(inventory.data.codeStats).toEqual({ total: 0, claimed: 0, available: 0 });
    expect(memory.state!.codes).toEqual([]);
    const generated = await generate(1);
    expect(generated.res.status).toBe(410); expect(generated.data).not.toHaveProperty('codes');
    expect(memory.state!.codes).toEqual([]);
  });
});
