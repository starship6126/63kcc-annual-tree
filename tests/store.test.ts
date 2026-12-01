import { describe, expect, it, vi } from 'vitest';
import { CLOSE, OPEN, fixture, write } from './fixtures';
import { RETENTION_MS, drawWinners, eraseEvent, finishDraw, initialState, register, reveal, type State } from '../lib/domain';

const mocked = vi.hoisted(() => ({
  get: vi.fn(), put: vi.fn(),
  Conflict: class BlobPreconditionFailedError extends Error {},
}));
vi.mock('@vercel/blob', () => ({ get: mocked.get, put: mocked.put, BlobPreconditionFailedError: mocked.Conflict }));

import { blobAdapter, conflict, readState, transact, type Adapter } from '../lib/store';

function memoryAdapter(seed: State = initialState()) {
  let stored = structuredClone(seed);
  let version = 0;
  let writes = 0;
  const adapter: Adapter = {
    async read() { return { state: structuredClone(stored), etag: `${version}` }; },
    async write(next, etag) {
      writes++;
      if (etag !== `${version}`) throw new mocked.Conflict('CAS mismatch');
      stored = structuredClone(next); version++;
    },
  };
  return { adapter, get state() { return structuredClone(stored); }, get writes() { return writes; } };
}

describe('storage compare-and-swap acceptance', () => {
  it('commits a successful result with incremented revision', async () => {
    const memory = memoryAdapter();
    const result = await transact(state => { state.codes.push({ hash: 'fresh', claimedBy: null }); return 'saved'; }, memory.adapter, OPEN);
    expect(result).toBe('saved');
    expect(memory.state.revision).toBe(1);
    expect(memory.state.codes).toEqual([{ hash: 'fresh', claimedBy: null }]);
  });

  it('prevents two concurrent accounts from claiming the same normalized nickname', async () => {
    const state = initialState(); state.codes = [{ hash: 'a', claimedBy: null }, { hash: 'b', claimedBy: null }];
    const memory = memoryAdapter(state);
    const results = await Promise.allSettled([
      transact(s => register(s, 'a', { realName: '김이름', nickname: 'Shared Name' }, OPEN), memory.adapter, OPEN),
      transact(s => register(s, 'b', { realName: '이이름', nickname: 'ＳＨＡＲＥＤ  name' }, OPEN), memory.adapter, OPEN),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ status: 409 });
    expect(memory.state.participants).toHaveLength(1);
    expect(memory.state.codes.filter(c => c.claimedBy)).toHaveLength(1);
    expect(memory.writes).toBeGreaterThanOrEqual(2);
  });

  it('returns the same account for concurrent claims against one participation code', async () => {
    const state = initialState(); state.codes = [{ hash: 'only-code', claimedBy: null }];
    const memory = memoryAdapter(state);
    const results = await Promise.all([
      transact(s => register(s, 'only-code', { realName: '첫이름', nickname: '첫별명' }, OPEN), memory.adapter, OPEN),
      transact(s => register(s, 'only-code', { realName: '다른이름', nickname: '다른별명' }, OPEN), memory.adapter, OPEN),
    ]);
    expect(results[0]?.id).toBe(results[1]?.id);
    expect(memory.state.participants).toHaveLength(1);
    expect(memory.state.codes[0].claimedBy).toBe(results[0]?.id);
  });

  it('preserves all independent concurrent successful updates without lost writes', async () => {
    const memory = memoryAdapter();
    await Promise.all(Array.from({ length: 5 }, (_, index) => transact(state => {
      state.codes.push({ hash: `hash-${index}`, claimedBy: null });
    }, memory.adapter, OPEN)));
    expect(memory.state.codes.map(c => c.hash).sort()).toEqual(['hash-0', 'hash-1', 'hash-2', 'hash-3', 'hash-4']);
    expect(memory.state.revision).toBe(5);
  });

  it('persists one draw result under concurrent requests and returns it on retry', async () => {
    const state = fixture(8); for (let i = 0; i < 8; i++) { write(state, i); write(state, i, (i + 1) % 8); }
    reveal(state, CLOSE);
    const memory = memoryAdapter(state);
    const results = await Promise.all(Array.from({ length: 4 }, () => transact(s => drawWinners(s, CLOSE), memory.adapter, CLOSE)));
    expect(results.every(draw => JSON.stringify(draw) === JSON.stringify(results[0]))).toBe(true);
    expect(results[0].entrants).toHaveLength(8);
    expect(new Set(results[0].entrants.map(p => p.id)).size).toBe(8);
    expect(results[0].winners).toEqual([]);
    expect(results[0].status).toBe('running');
    expect(await transact(s => drawWinners(s, CLOSE + 1000), memory.adapter, CLOSE + 1000)).toEqual(results[0]);
    const finishes = await Promise.all(Array.from({ length: 4 }, () => transact(s => finishDraw(s, CLOSE + 30_000), memory.adapter, CLOSE + 30_000)));
    expect(finishes.every(draw => JSON.stringify(draw) === JSON.stringify(finishes[0]))).toBe(true);
    expect(finishes[0].status).toBe('complete');
    expect(new Set(finishes[0].winners.map(p => p.id)).size).toBe(3);
    expect(finishes[0].seed).toBe(results[0].seed);
    expect(memory.state.draw).toEqual(finishes[0]);
  });

  it('does not persist a transaction whose authorization or validation fails', async () => {
    const memory = memoryAdapter();
    await expect(transact(state => { state.codes.push({ hash: 'must-not-save', claimedBy: null }); throw new Error('rejected'); }, memory.adapter, OPEN)).rejects.toThrow('rejected');
    expect(memory.writes).toBe(0); expect(memory.state.codes).toEqual([]); expect(memory.state.revision).toBe(0);
  });

  it('does not retry non-conflict storage failures', async () => {
    const adapter: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: null })), write: vi.fn(async () => { throw new Error('network unavailable'); }) };
    await expect(transact(() => 'result', adapter, OPEN)).rejects.toThrow('network unavailable');
    expect(adapter.write).toHaveBeenCalledTimes(1); expect(adapter.read).toHaveBeenCalledTimes(1);
  });

  it('surfaces read failures without mutating or writing state', async () => {
    const adapter: Adapter = { read: vi.fn(async () => { throw new Error('read failed'); }), write: vi.fn() };
    await expect(transact(() => 'result', adapter, OPEN)).rejects.toThrow('read failed');
    expect(adapter.write).not.toHaveBeenCalled();
  });

  it('bounds CAS retries and propagates the eighth conflict', async () => {
    vi.useFakeTimers();
    try {
      const failure = new mocked.Conflict('persistent conflict');
      const adapter: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: 'etag' })), write: vi.fn(async () => { throw failure; }) };
      const result = expect(transact(() => 'result', adapter, OPEN)).rejects.toBe(failure);
      await vi.runAllTimersAsync(); await result;
      expect(adapter.write).toHaveBeenCalledTimes(8); expect(adapter.read).toHaveBeenCalledTimes(8);
    } finally { vi.useRealTimers(); }
  });

  it('recognizes provider conflicts and creation races without retrying arbitrary errors', () => {
    expect(conflict(new mocked.Conflict('conflict'))).toBe(true);
    expect(conflict(new Error('Blob already exists'))).toBe(true);
    expect(conflict(new Error('Precondition failed'))).toBe(true);
    expect(conflict(new Error('network'))).toBe(false);
    expect(conflict('already exists')).toBe(false);
    expect(conflict(null)).toBe(false);
  });
});

describe('manual retention and provider adapter', () => {
  it('reads a live snapshot without writing', async () => {
    const memory = memoryAdapter(fixture());
    expect((await readState(memory.adapter, OPEN)).participants).toHaveLength(4);
    expect(memory.writes).toBe(0);
  });

  it('preserves a revealed snapshot without writes when the former expiration boundary passes', async () => {
    const state = fixture(); write(state, 0, 1); reveal(state, CLOSE);
    const memory = memoryAdapter(state);
    const result = await readState(memory.adapter, CLOSE + RETENTION_MS);
    expect(result).toEqual(state);
    expect(result.expired).toBe(false); expect(result.participants).toHaveLength(4); expect(result.codes).toHaveLength(4); expect(result.letters).toHaveLength(1);
    expect(memory.state).toEqual(result); expect(memory.writes).toBe(0);
  });

  it('does not erase personal state before a transaction merely because time has passed', async () => {
    const state = fixture(); write(state); reveal(state, CLOSE);
    const memory = memoryAdapter(state);
    expect(await transact(s => ({ count: s.participants.length, expired: s.expired }), memory.adapter, CLOSE + RETENTION_MS)).toEqual({ count: 4, expired: false });
    expect(memory.state.letters).toHaveLength(1);
  });

  it('durably clears event data through an explicit erase transaction and keeps reads side-effect free', async () => {
    const state = fixture(); for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, CLOSE); drawWinners(state, CLOSE);
    const memory = memoryAdapter(state);
    await transact(eraseEvent, memory.adapter, OPEN);
    expect(memory.writes).toBe(1);
    expect(await readState(memory.adapter, CLOSE + RETENTION_MS)).toMatchObject({ expired: true, writingOpen: false, readingOpen: false, participants: [], codes: [], letters: [], draw: null, attempts: [] });
    expect(memory.writes).toBe(1);
  });

  it('initializes empty storage and disables the provider read cache', async () => {
    mocked.get.mockResolvedValueOnce(null);
    expect(await blobAdapter.read()).toEqual({ state: initialState(), etag: null });
    expect(mocked.get).toHaveBeenLastCalledWith('event/kcc-63-state.json', { access: 'private', useCache: false, headers: { 'Accept-Encoding': 'identity' } });
  });

  it('loads a JSON snapshot with its etag and rejects unexpected provider responses', async () => {
    const state = fixture();
    mocked.get.mockResolvedValueOnce({ statusCode: 200, stream: new Response(JSON.stringify(state)).body, blob: { etag: 'version-1' } });
    expect(await blobAdapter.read()).toEqual({ state, etag: 'version-1' });
    mocked.get.mockResolvedValueOnce({ statusCode: 503 });
    await expect(blobAdapter.read()).rejects.toThrow('Unexpected blob response');
    mocked.get.mockResolvedValueOnce({ statusCode: 200, stream: new Response('invalid json').body, blob: { etag: 'broken' } });
    await expect(blobAdapter.read()).rejects.toThrow();
  });

  it('writes privately with create-only or matching-etag overwrite protection', async () => {
    mocked.put.mockResolvedValue(undefined);
    const state = initialState();
    await blobAdapter.write(state, null);
    expect(mocked.put).toHaveBeenLastCalledWith('event/kcc-63-state.json', JSON.stringify(state), {
      access: 'private', addRandomSuffix: false, contentType: 'application/json', cacheControlMaxAge: 60, allowOverwrite: false,
    });
    await blobAdapter.write(state, 'version-1');
    expect(mocked.put).toHaveBeenLastCalledWith('event/kcc-63-state.json', JSON.stringify(state), {
      access: 'private', addRandomSuffix: false, contentType: 'application/json', cacheControlMaxAge: 60, allowOverwrite: true, ifMatch: 'version-1',
    });
  });
});
