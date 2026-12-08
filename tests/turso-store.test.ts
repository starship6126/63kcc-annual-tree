import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client, type InStatement } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialState, LetterAlreadySubmitted, removeParticipant, submitLetter } from '../lib/domain';
import { transact } from '../lib/store';
import { EventVersionConflict, initializeEventDatabase, tursoAdapter, tursoConfig } from '../lib/turso-store';
import { fixture, write } from './fixtures';

let folder: string;
const clients: Client[] = [];
function connect() {
  const client = createClient({ url: `file:${join(folder, 'tree.db')}` });
  clients.push(client);
  return client;
}
function noLegacy(): never { throw new Error('Unexpected legacy storage access'); }
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'kcc-turso-')); });
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  vi.useRealTimers();
  await rm(folder, { recursive: true, force: true });
});

describe('event database', () => {
  it('keeps a production database closed until an operator imports it and then reads the imported snapshot', async () => {
    const db = connect();
    await expect(tursoAdapter(db).read()).rejects.toThrow('operator restore');
    const original = fixture();
    await initializeEventDatabase(db, original);
    expect((await tursoAdapter(db).read()).state).toEqual(original);
  });

  it('imports the original private snapshot once, keeping sessions, private letters, and older accounts', async () => {
    const original = fixture();
    original.participants[0].passwordHash = 'stored-hash';
    original.participants[0].sessionToken = 'existing-session';
    delete original.participants[1].attendsParty;
    write(original, 0, 1); original.revision = 42;
    const legacy = vi.fn(async () => ({ state: original, etag: 'source' }));
    const first = tursoAdapter(connect(), legacy);
    const second = tursoAdapter(connect(), legacy);
    const [a, b] = await Promise.all([first.read(), second.read()]);
    expect(a.state).toEqual(original); expect(a.etag).toEqual(b.etag);
    await transact(state => write(state, 1), first);
    expect(await initializeEventDatabase(connect(), original)).toBe(false);
    const restarted = await tursoAdapter(connect(), noLegacy).read();
    expect(restarted.state).toMatchObject({ revision: 43, participants: original.participants });
    expect(restarted.state.letters).toHaveLength(2);
    expect(restarted.state.letters[0]).toEqual(original.letters[0]);
  });

  it('keeps a missing or suspended source closed and backs off when many people retry', async () => {
    vi.useFakeTimers();
    const db = connect();
    const legacy = vi.fn().mockRejectedValueOnce(new Error('storage suspended'))
      .mockResolvedValueOnce({ state: initialState(), etag: null })
      .mockResolvedValue({ state: fixture(), etag: 'recovered' });
    const adapter = tursoAdapter(db, legacy);
    const burst = await Promise.allSettled(Array.from({ length: 50 }, () => adapter.read()));
    expect(burst.every(r => r.status === 'rejected')).toBe(true);
    expect(legacy).toHaveBeenCalledTimes(1);
    expect((await db.execute("SELECT name FROM sqlite_master WHERE name = 'kcc_event'")).rows).toHaveLength(0);
    await expect(adapter.read()).rejects.toThrow('temporarily unavailable');
    await vi.advanceTimersByTimeAsync(5000);
    await expect(adapter.read()).rejects.toThrow('original event');
    expect(legacy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9_999);
    await expect(adapter.read()).rejects.toThrow('temporarily unavailable');
    expect(legacy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect((await adapter.read()).state.participants).toHaveLength(4);
  });

  it('rejects public projections, truncated backups and invalid records before initializing', async () => {
    const db = connect();
    for (const value of [null, [], { revision: 2, ornaments: [] }, { ...fixture(), letters: [null] }, { ...fixture(), attempts: undefined }])
      await expect(initializeEventDatabase(db, value)).rejects.toThrow('complete private event');
    expect((await db.execute("SELECT name FROM sqlite_master WHERE name = 'kcc_event'")).rows).toHaveLength(0);
  });

  it('refuses broken references and duplicate identifiers before writing, then accepts a valid legacy backup', async () => {
    const db = connect();
    const original = fixture();
    original.participants[1].realName = original.participants[0].realName;
    delete original.participants[0].attendsParty;
    write(original, 0, 1);
    const [first, second] = original.participants;
    const [letter] = original.letters;
    const requestId = '4e8263d0-c692-4d09-a6f0-41231fb04c6b';
    const damaged = [
      { ...original, participants: [first, first, ...original.participants.slice(1)] },
      { ...original, participants: [first, { ...second, ticketId: first.ticketId }, ...original.participants.slice(2)] },
      { ...original, letters: [letter, letter] },
      { ...original, letters: [{ ...letter, authorId: 'missing' }] },
      { ...original, letters: [{ ...letter, recipientId: 'missing' }] },
      { ...original, codes: [{ ...original.codes[0], claimedBy: 'missing' }, ...original.codes.slice(1)] },
      ...[[], null, { [requestId]: { letterId: letter.id, digest: 'broken' } },
        { [requestId]: { letterId: letter.id, digest: 'a'.repeat(64) } }].map(letterReceipts => ({
          ...original, participants: [first, { ...second, letterReceipts }, ...original.participants.slice(2)],
        })),
    ];
    for (const snapshot of damaged) {
      await expect(initializeEventDatabase(db, snapshot)).rejects.toThrow();
      expect((await db.execute("SELECT name FROM sqlite_master WHERE name = 'kcc_event'")).rows).toHaveLength(0);
    }
    expect(await initializeEventDatabase(db, original)).toBe(true);
    expect((await tursoAdapter(db).read()).state).toEqual(original);
  });

  it('requires dedicated preview credentials and rejects a shared database host', () => {
    const production = { TURSO_DATABASE_URL: 'libsql://live.example', TURSO_AUTH_TOKEN: 'live' };
    const preview = { TURSO_PREVIEW_DATABASE_URL: 'libsql://preview.example', TURSO_PREVIEW_AUTH_TOKEN: 'preview' };
    expect(() => tursoConfig({ ...production, VERCEL_ENV: 'preview' })).toThrow();
    expect(() => tursoConfig({ ...production, VERCEL_ENV: 'preview', TURSO_PREVIEW_DATABASE_URL: preview.TURSO_PREVIEW_DATABASE_URL })).toThrow();
    expect(() => tursoConfig({ ...production, ...preview, VERCEL_ENV: 'preview', TURSO_PREVIEW_DATABASE_URL: 'https://LIVE.example/' })).toThrow();
    expect(tursoConfig({ ...production, ...preview, VERCEL_ENV: 'preview' })).toEqual({ url: preview.TURSO_PREVIEW_DATABASE_URL, authToken: 'preview' });
    expect(tursoConfig({ VERCEL_ENV: 'preview', TURSO_PREVIEW_DATABASE_URL: preview.TURSO_PREVIEW_DATABASE_URL,
      TURSO_PREVIEW_DATABASE_AUTH_TOKEN: 'preview' })).toEqual({ url: preview.TURSO_PREVIEW_DATABASE_URL, authToken: 'preview' });
    expect(tursoConfig({ ...production, ...preview, VERCEL_ENV: 'production' })).toEqual({ url: production.TURSO_DATABASE_URL, authToken: 'live' });
  });

  it('seeds preview independently and keeps its writes across instances without changing the live event', async () => {
    const db = connect(), original = fixture();
    write(original, 0, 1, '운영 편지');
    await initializeEventDatabase(db, original);
    const preview = tursoAdapter(connect(), async () => ({ state: initialState(), etag: 'empty-preview' }), 'preview');
    expect((await preview.read()).state).toEqual(initialState());
    await transact(state => { state.writingOpen = false; }, preview);
    expect((await tursoAdapter(connect(), noLegacy, 'preview').read()).state.writingOpen).toBe(false);
    expect((await tursoAdapter(connect(), noLegacy).read()).state).toEqual(original);
  });

  it('deduplicates the same submission across concurrent instances and after a restart without another write', async () => {
    const db = connect(), original = fixture();
    await initializeEventDatabase(db, original);
    const post = async (adapter: ReturnType<typeof tursoAdapter>) => {
      try {
        return await transact(state => submitLetter(state, state.participants[0], {
          requestId: 'bd6c8f1e-1d97-4d35-9c56-b067f968e8be', body: '한 통', ornament: 'star',
        }), adapter);
      } catch (error) {
        if (error instanceof LetterAlreadySubmitted) return error.letterId;
        throw error;
      }
    };
    const a = tursoAdapter(db), b = tursoAdapter(connect());
    const results = await Promise.all([post(a), post(b), post(a)]);
    expect(new Set(results).size).toBe(1);
    const fresh = tursoAdapter(connect()), saved = await fresh.read();
    expect(saved.state.letters).toHaveLength(1);
    expect(saved.state.revision).toBe(original.revision + 1);
    expect(await post(fresh)).toBe(results[0]);
    expect((await fresh.read()).etag).toBe(saved.etag);
  });

  it('restores receipts for saved and deleted letters and acknowledges both original submissions', async () => {
    const state = fixture();
    const original = { requestId: '950d0581-ccfa-41f3-8fd7-ecc387150869', body: '첫 편지', ornament: 'star' };
    const removed = { ...original, requestId: 'd42693b8-e360-4d40-96ef-fa5918b9c20e', recipientId: state.participants[1].id };
    const firstId = submitLetter(state, state.participants[0], original);
    const secondId = submitLetter(state, state.participants[0], removed);
    removeParticipant(state, state.participants[1].ticketId);
    const db = connect();
    await initializeEventDatabase(db, JSON.parse(JSON.stringify(state)));
    const restored = (await tursoAdapter(db).read()).state;
    for (const [input, id] of [[original, firstId], [removed, secondId]] as const) {
      expect(() => submitLetter(restored, restored.participants[0], input)).toThrow(expect.objectContaining({ letterId: id }));
    }
    expect(restored.letters.map(l => l.id)).toEqual([firstId]);
  });

  it('shares an indexed read across 50 callers and transfers only the version when unchanged', async () => {
    const db = connect();
    await initializeEventDatabase(db, fixture());
    const execute = vi.spyOn(db, 'execute');
    const adapter = tursoAdapter(db, noLegacy);
    const burst = await Promise.all(Array.from({ length: 50 }, () => adapter.read()));
    expect(execute).toHaveBeenCalledTimes(1);
    burst[0].state.participants.length = 0;
    expect(burst[1].state.participants).toHaveLength(4);
    await adapter.read();
    const versionCheck = await execute.mock.results[1].value;
    expect(versionCheck.rows[0].payload).toBeNull();
    await transact(state => { state.participants[0].nickname = '바뀐별'; }, tursoAdapter(connect(), noLegacy));
    expect((await adapter.read()).state.participants[0].nickname).toBe('바뀐별');
    const plan = await db.execute('EXPLAIN QUERY PLAN SELECT etag FROM kcc_event WHERE id = 1');
    expect(plan.rows[0].detail).toMatch(/INTEGER PRIMARY KEY/i);
  });

  it('combines 50 simultaneous changes in one conditional update and rejects an obsolete revision', async () => {
    const db = connect();
    await initializeEventDatabase(db, initialState());
    const execute = vi.spyOn(db, 'execute');
    const a = tursoAdapter(db, noLegacy), b = tursoAdapter(connect(), noLegacy);
    const stale = await b.read();
    await Promise.all(Array.from({ length: 50 }, (_, i) => transact(state => state.codes.push({ hash: String(i), claimedBy: null }), a)));
    expect(execute).toHaveBeenCalledTimes(2);
    await expect(b.write(stale.state, stale.etag)).rejects.toBeInstanceOf(EventVersionConflict);
    const final = await b.read();
    expect(final.state.codes).toHaveLength(50);
    expect(final.state.revision).toBe(50);
  });

  it('keeps separate writers consistent and never retries a lost write acknowledgement', async () => {
    const db = connect();
    await initializeEventDatabase(db, fixture());
    const stores = [tursoAdapter(db, noLegacy), tursoAdapter(connect(), noLegacy)];
    await Promise.all(stores.map((adapter, i) => transact(state => write(state, i), adapter)));
    const healthy = await stores[0].read();
    expect(healthy.state.letters).toHaveLength(2);
    const execute = vi.fn(async (stmt: InStatement) => {
      const result = await db.execute(stmt);
      if (typeof stmt === 'object' && stmt.sql.startsWith('UPDATE')) throw new Error('precondition could not be checked after commit');
      return result;
    });
    const lossyStore = tursoAdapter({ execute }, noLegacy);
    await expect(transact(state => write(state, 2), lossyStore)).rejects.toThrow('database write failed');
    await expect(transact(state => write(state, 3), lossyStore)).rejects.toThrow('temporarily unavailable');
    expect(execute.mock.calls.filter(([stmt]) => typeof stmt === 'object' && stmt.sql.startsWith('UPDATE'))).toHaveLength(1);
    expect((await stores[1].read()).state.letters).toHaveLength(3);
  });

  it('propagates DB connection errors without reading the old store', async () => {
    const db = connect(), legacy = vi.fn(noLegacy);
    vi.spyOn(db, 'execute').mockRejectedValue(new Error('invalid authorization'));
    const store = tursoAdapter(db, legacy);
    await expect(store.read()).rejects.toThrow('invalid authorization');
    await expect(store.write(fixture(), null)).rejects.toThrow('uninitialized');
    expect(legacy).not.toHaveBeenCalled();
  });

  it('permits persistent local files for development and requires complete secure settings on Vercel', () => {
    expect(tursoConfig({})).toBeUndefined();
    expect(tursoConfig({ TURSO_DATABASE_URL: 'file:tree.db' })).toEqual({ url: 'file:tree.db' });
    for (const env of [{ TURSO_AUTH_TOKEN: 'a' }, { TURSO_DATABASE_URL: 'libsql://tree.test' }, { KCC_EVENT_STORAGE: 'turso' },
      { VERCEL: '1', TURSO_DATABASE_URL: 'file:tree.db', TURSO_AUTH_TOKEN: 'a' },
      { TURSO_DATABASE_URL: 'libsql://tree.test?tls=0', TURSO_AUTH_TOKEN: 'a' }]) expect(() => tursoConfig(env)).toThrow();
    expect(tursoConfig({ TURSO_DATABASE_URL: 'libsql://tree.test', TURSO_AUTH_TOKEN: 'a' })).toEqual({ url: 'libsql://tree.test', authToken: 'a' });
  });
});
