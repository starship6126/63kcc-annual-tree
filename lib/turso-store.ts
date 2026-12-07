import { randomUUID } from 'node:crypto';
import type { Client, Config } from '@libsql/client';
import type { State } from './domain';
import type { Adapter, Snapshot } from './store';

type Database = Pick<Client, 'execute'>;
type Saved = { etag: string; payload: string };
export class EventVersionConflict extends Error {}

export function tursoConfig(env: Record<string, string | undefined>): Config | undefined {
  const url = env.TURSO_DATABASE_URL;
  const authToken = env.TURSO_AUTH_TOKEN || env.TURSO_DATABASE_AUTH_TOKEN;
  if (!url && !authToken && env.KCC_EVENT_STORAGE !== 'turso') return undefined;
  if (url?.startsWith('file:') && !env.VERCEL && !env.VERCEL_ENV) return { url };
  if (!url || !authToken) throw new Error('Turso connection settings are incomplete');
  const target = new URL(url);
  if (!['libsql:', 'https:'].includes(target.protocol) || target.searchParams.get('tls') === '0')
    throw new Error('Turso requires a secure database URL');
  return { url, authToken };
}

/** Accept the complete private snapshot, including older accounts without attendance or passwords. */
function assertSnapshot(value: unknown): asserts value is State {
  const s = value as Partial<State> | null;
  const invalid = () => new Error('Expected a complete private event snapshot');
  if (!s || typeof s.revision !== 'number' || !Number.isSafeInteger(s.revision) || s.revision < 0
      || typeof s.expired !== 'boolean' || !(s.revealedAt === null || typeof s.revealedAt === 'string')) throw invalid();
  const hasText = (record: unknown, ...keys: string[]) => !!record && typeof record === 'object'
    && keys.every(key => typeof (record as Record<string, unknown>)[key] === 'string');
  const nullableText = (item: unknown) => item === null || typeof item === 'string';
  const membersValid = Array.isArray(s.participants) && s.participants.every(p => hasText(p, 'id', 'ticketId', 'nicknameKey', 'realName', 'nickname'));
  const lettersValid = Array.isArray(s.letters) && s.letters.every(l => hasText(l, 'id', 'authorId', 'body', 'ornament', 'createdAt') && nullableText(l.recipientId));
  const codesValid = Array.isArray(s.codes) && s.codes.every(c => hasText(c, 'hash') && nullableText(c.claimedBy));
  const attemptsValid = Array.isArray(s.attempts) && s.attempts.every(a => hasText(a, 'key') && Number.isFinite(a.count) && Number.isFinite(a.until));
  const drawValid = s.draw === null || (s.draw && Array.isArray(s.draw.entrants) && Array.isArray(s.draw.winners) && typeof s.draw.drawnAt === 'string');
  if (!membersValid || !lettersValid || !codesValid || !attemptsValid || !drawValid) throw invalid();
}

/** Insert once. A second import, another instance or an active event always wins over a stale backup. */
export async function initializeEventDatabase(db: Database, state: unknown): Promise<boolean> {
  assertSnapshot(state);
  await db.execute(`CREATE TABLE IF NOT EXISTS kcc_event (
    id INTEGER PRIMARY KEY CHECK (id = 1), etag TEXT NOT NULL, payload TEXT NOT NULL
  )`);
  const result = await db.execute({
    sql: 'INSERT INTO kcc_event (id, etag, payload) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING',
    args: [randomUUID(), JSON.stringify(state)],
  });
  return result.rowsAffected === 1;
}

export function tursoAdapter(db: Database, loadLegacy?: () => Promise<Snapshot>): Adapter {
  let cached: Saved | undefined;
  let reading: Promise<Saved> | undefined;
  let retryReadAt = 0;
  let readDelay = 5000;
  let retryWriteAt = 0;

  async function select(): Promise<Saved | undefined> {
    const previous = cached;
    // Every read verifies the version at the DB. Unchanged private data stays on the server.
    const { rows } = await db.execute({
      sql: 'SELECT etag, CASE WHEN etag = ? THEN NULL ELSE payload END AS payload FROM kcc_event WHERE id = 1',
      args: [previous?.etag ?? null],
    });
    if (!rows.length) return undefined;
    const { etag, payload } = rows[0];
    if (previous && previous.etag === etag && payload === null) return previous;
    if (typeof etag !== 'string' || typeof payload !== 'string') throw new Error('Invalid event database row');
    return { etag, payload };
  }

  async function load(): Promise<Saved> {
    try {
      let saved: Saved | undefined;
      try { saved = await select(); }
      catch (error) {
        if (!(error instanceof Error && /no such table: (?:main\.)?kcc_event\b/i.test(error.message))) throw error;
      }
      if (!saved) {
        if (!loadLegacy) throw new Error('Event database requires an operator restore');
        const source = await loadLegacy();
        if (!source.etag) throw new Error('Waiting for the original event snapshot');
        await initializeEventDatabase(db, source.state);
        saved = await select();
        if (!saved) throw new Error('Event snapshot unavailable after import');
      }
      cached = saved;
      readDelay = 5000;
      return saved;
    } catch (error) {
      // All callers on this instance share the cooldown, including during a provider outage.
      retryReadAt = Date.now() + readDelay;
      readDelay = Math.min(readDelay * 2, 300_000);
      throw error;
    }
  }

  return {
    async read() {
      if (Date.now() < retryReadAt) throw new Error('Event storage is temporarily unavailable');
      const pending = reading ??= load();
      try {
        const saved = await pending;
        return { state: JSON.parse(saved.payload) as State, etag: saved.etag };
      } finally {
        if (reading === pending) reading = undefined;
      }
    },
    async write(state, etag) {
      if (!etag) throw new Error('Cannot update an uninitialized event');
      if (Date.now() < retryWriteAt) throw new Error('Event storage writes are temporarily unavailable');
      const next = { etag: randomUUID(), payload: JSON.stringify(state) };
      try {
        const result = await db.execute({
          sql: 'UPDATE kcc_event SET etag = ?, payload = ? WHERE id = 1 AND etag = ?',
          args: [next.etag, next.payload, etag],
        });
        if (result.rowsAffected !== 1) throw new EventVersionConflict('Event version changed');
        cached = next;
      } catch (error) {
        if (error instanceof EventVersionConflict) throw error;
        retryWriteAt = Date.now() + 30_000;
        // A lost acknowledgement can follow a successful commit. Never feed its
        // provider-specific message into the legacy Blob conflict classifier.
        throw new Error('Event database write failed', { cause: error });
      } finally {
        // A request started after this write must perform its own version check.
        reading = undefined;
      }
    },
  };
}
