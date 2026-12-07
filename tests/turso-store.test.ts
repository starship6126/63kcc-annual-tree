import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client, type InStatement } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialState } from '../lib/domain';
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
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await adapter.read()).state.participants).toHaveLength(4);
  });

  it('rejects public projections, truncated backups and invalid records before initializing', async () => {
    const db = connect();
    for (const value of [null, [], { revision: 2, ornaments: [] }, { ...fixture(), letters: [null] }, { ...fixture(), attempts: undefined }])
      await expect(initializeEventDatabase(db, value)).rejects.toThrow('complete private event');
    expect((await db.execute("SELECT name FROM sqlite_master WHERE name = 'kcc_event'")).rows).toHaveLength(0);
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
