import { describe, expect, it, vi } from 'vitest';
import { CLOSE, OPEN, fixture, write } from './fixtures';
import { RETENTION_MS, drawWinners, eraseEvent, finishDraw, initialState, register, reveal, type State } from '../lib/domain';

const mocked = vi.hoisted(() => ({
  get: vi.fn(), put: vi.fn(),
  Conflict: class BlobPreconditionFailedError extends Error {},
  RateLimited: class BlobServiceRateLimited extends Error {
    constructor(public readonly retryAfter = 0) { super('rate limited'); }
  },
}));
vi.mock('@vercel/blob', () => ({ get: mocked.get, put: mocked.put, BlobPreconditionFailedError: mocked.Conflict, BlobServiceRateLimited: mocked.RateLimited }));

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
  it('coalesces fifty simultaneous writes while preserving all fifty revisions', async () => {
    const memory = memoryAdapter();
    await Promise.all(Array.from({ length: 50 }, (_, index) => transact(state => {
      state.codes.push({ hash: `burst-${index}`, claimedBy: null }); return index;
    }, memory.adapter)));
    expect(memory.state.codes.map(code => code.hash)).toEqual(Array.from({ length: 50 }, (_, index) => `burst-${index}`));
    expect(memory.state.revision).toBe(50);
    expect(memory.writes).toBe(1);
  });

  it('bounds burst batches and drains requests arriving behind an active batch', async () => {
    const memory = memoryAdapter();
    await Promise.all(Array.from({ length: 130 }, (_, index) => transact(state => {
      state.codes.push({ hash: `bounded-${index}`, claimedBy: null });
    }, memory.adapter)));
    expect(memory.state.codes.map(code => code.hash)).toEqual(Array.from({ length: 130 }, (_, index) => `bounded-${index}`));
    expect(memory.state.revision).toBe(130); expect(memory.writes).toBe(3);
  });

  it('does not write when every callback fails and still accepts a later batch', async () => {
    const memory = memoryAdapter();
    const failed = await Promise.allSettled([0, 1].map(index => transact(state => {
      state.codes.push({ hash: `invalid-${index}`, claimedBy: null }); throw new Error('invalid');
    }, memory.adapter)));
    expect(failed.every(result => result.status === 'rejected')).toBe(true);
    expect(memory.writes).toBe(0); expect(memory.state.revision).toBe(0);
    await transact(state => state.codes.push({ hash: 'later', claimedBy: null }), memory.adapter);
    expect(memory.state.codes.map(code => code.hash)).toEqual(['later']); expect(memory.writes).toBe(1);
  });

  it('rolls back only a failed callback and snapshots each accepted result before later callbacks', async () => {
    const memory = memoryAdapter();
    const results = await Promise.allSettled([
      transact(state => { state.codes.push({ hash: 'first', claimedBy: null }); return state.codes; }, memory.adapter),
      transact(state => { state.codes.push({ hash: 'rolled-back', claimedBy: null }); throw new Error('not allowed'); }, memory.adapter),
      transact(state => { state.codes[0].hash = 'later'; state.codes.push({ hash: 'last', claimedBy: null }); return state.codes; }, memory.adapter),
    ]);
    expect(results).toEqual([
      { status: 'fulfilled', value: [{ hash: 'first', claimedBy: null }] },
      { status: 'rejected', reason: expect.objectContaining({ message: 'not allowed' }) },
      { status: 'fulfilled', value: [{ hash: 'later', claimedBy: null }, { hash: 'last', claimedBy: null }] },
    ]);
    expect(memory.state.codes.map(code => code.hash)).toEqual(['later', 'last']);
    expect(memory.state.revision).toBe(2); expect(memory.writes).toBe(1);
    if (results[2].status === 'fulfilled') results[2].value[0].hash = 'response mutation';
    expect(memory.state.codes[0].hash).toBe('later');
  });

  it('returns a detached result even when an adapter retains the committed object', async () => {
    let stored = initialState();
    const adapter: Adapter = { read: async () => ({ state: stored, etag: null }), write: async next => { stored = next; } };
    const result = await transact(state => { state.codes.push({ hash: 'durable', claimedBy: null }); return state.codes; }, adapter);
    result[0].hash = 'response-only';
    expect(stored.codes[0].hash).toBe('durable'); expect(stored.revision).toBe(1);
  });

  it('acknowledges no successful callback until its shared durable write completes', async () => {
    let release!: () => void;
    let writing!: () => void;
    const started = new Promise<void>(resolve => { writing = resolve; });
    const adapter: Adapter = { read: async () => ({ state: initialState(), etag: null }), write: vi.fn(async () => {
      writing(); await new Promise<void>(resolve => { release = resolve; });
    }) };
    const acknowledged: string[] = [];
    const first = transact(() => 'one', adapter).then(value => { acknowledged.push(value); });
    const second = transact(() => 'two', adapter).then(value => { acknowledged.push(value); });
    await started; expect(acknowledged).toEqual([]); expect(adapter.write).toHaveBeenCalledTimes(1);
    release(); await Promise.all([first, second]); expect(acknowledged).toEqual(['one', 'two']);
  });

  it('reexecutes callbacks on a fresh CAS snapshot and rechecks failed authorization', async () => {
    let stored = initialState(); let version = 0; let writes = 0;
    const adapter: Adapter = { read: async () => ({ state: structuredClone(stored), etag: String(version) }), write: async (next, etag) => {
      writes++;
      if (writes === 1) { stored.writingOpen = false; stored.revision++; version++; throw new mocked.Conflict('other instance closed writing'); }
      expect(etag).toBe(String(version)); stored = structuredClone(next); version++;
    } };
    const seen = vi.fn((state: State) => { if (!state.writingOpen) throw new Error('closed'); state.codes.push({ hash: 'must-not-save', claimedBy: null }); return true; });
    await expect(transact(seen, adapter)).rejects.toThrow('closed');
    expect(seen).toHaveBeenCalledTimes(2); expect(writes).toBe(1);
    expect(stored.codes).toEqual([]); expect(stored.revision).toBe(1);
  });

  it('surfaces an ambiguous write failure to every accepted callback without retry or double commit', async () => {
    const failure = new Error('connection lost after provider may have committed');
    const adapter: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: null })), write: vi.fn(async () => { throw failure; }) };
    const results = await Promise.allSettled([transact(() => 'one', adapter), transact(() => 'two', adapter)]);
    expect(results).toEqual([{ status: 'rejected', reason: failure }, { status: 'rejected', reason: failure }]);
    expect(adapter.read).toHaveBeenCalledTimes(1); expect(adapter.write).toHaveBeenCalledTimes(1);
  });

  it('retries a provider rate-limit rejection with its retry-after delay', async () => {
    vi.useFakeTimers();
    try {
      const adapter: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: null })), write: vi.fn()
        .mockRejectedValueOnce(new mocked.RateLimited(1)).mockResolvedValue(undefined) };
      const done = transact(() => 'saved', adapter);
      void done.catch(() => {}); // The rejection is asserted below, never left unhandled while advancing timers.
      await vi.advanceTimersByTimeAsync(999);
      expect(adapter.write).toHaveBeenCalledTimes(1);
      await vi.runAllTimersAsync(); expect(await done).toBe('saved');
      expect(adapter.read).toHaveBeenCalledTimes(2); expect(adapter.write).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('retries an explicit rate-limited read but not a generic error merely carrying status429', async () => {
    const adapter: Adapter = { read: vi.fn().mockRejectedValueOnce(new mocked.RateLimited())
      .mockResolvedValue({ state: initialState(), etag: null }), write: vi.fn() };
    expect(await transact(() => 'saved', adapter)).toBe('saved');
    expect(adapter.read).toHaveBeenCalledTimes(2); expect(adapter.write).toHaveBeenCalledTimes(1);
    const unknown = Object.assign(new Error('network failure with unknown commit status'), { status: 429 });
    const unsafe: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: null })), write: vi.fn(async () => { throw unknown; }) };
    await expect(transact(() => true, unsafe)).rejects.toBe(unknown);
    expect(unsafe.write).toHaveBeenCalledTimes(1);
  });

  it('does not begin another attempt after a delayed retry timer passes the elapsed budget', async () => {
    vi.useFakeTimers();
    try {
      const failure = new mocked.Conflict('busy');
      const adapter: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: null })), write: vi.fn(async () => { throw failure; }) };
      const result = expect(transact(() => true, adapter)).rejects.toBe(failure);
      await vi.advanceTimersByTimeAsync(20);
      expect(adapter.write).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 30_000);
      await vi.runAllTimersAsync(); await result;
      expect(adapter.write).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('does not exceed the elapsed retry budget or sleep past a provider retry-after deadline', async () => {
    vi.useFakeTimers();
    try {
      const failure = new mocked.RateLimited(31);
      const adapter: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: null })), write: vi.fn(async () => { throw failure; }) };
      const result = expect(transact(() => true, adapter)).rejects.toBe(failure);
      await vi.runAllTimersAsync(); await result;
      expect(adapter.write).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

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
    expect(memory.writes).toBe(1);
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

  it('bounds attempts at forty independently of the separately enforced elapsed deadline', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      const failure = new mocked.Conflict('persistent conflict');
      const adapter: Adapter = { read: vi.fn(async () => ({ state: initialState(), etag: 'etag' })), write: vi.fn(async () => { throw failure; }) };
      const result = expect(transact(() => 'result', adapter, OPEN)).rejects.toBe(failure);
      await vi.runAllTimersAsync(); await result;
      expect(adapter.write).toHaveBeenCalledTimes(40); expect(adapter.read).toHaveBeenCalledTimes(40);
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
  it('never opens the archived Blob in production when the SQL settings are missing', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const key of ['TURSO_DATABASE_URL', 'TURSO_DATABASE_AUTH_TOKEN', 'TURSO_AUTH_TOKEN', 'KCC_EVENT_STORAGE']) vi.stubEnv(key, undefined);
    try {
      mocked.get.mockClear();
      await expect(readState()).rejects.toThrow('Production requires a Turso database');
      expect(mocked.get).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it('disables SDK retries and does not reapply an ambiguously committed provider write', async () => {
    const failure = new Error('response lost after commit');
    let providerCommits = 0;
    mocked.get.mockReset().mockResolvedValue({ statusCode: 200, stream: new Response(JSON.stringify(initialState())).body, blob: { etag: 'v1' } });
    mocked.put.mockReset().mockImplementation(async () => {
      expect(process.env.VERCEL_BLOB_RETRIES).toBe('0'); providerCommits++; throw failure;
    });
    const callback = vi.fn((state: State) => state.codes.push({ hash: 'one-commit', claimedBy: null }));
    await expect(transact(callback)).rejects.toBe(failure);
    expect(callback).toHaveBeenCalledTimes(1); expect(mocked.put).toHaveBeenCalledTimes(1); expect(providerCommits).toBe(1);
  });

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
