import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawWinners, eligibleTickets, reveal, type State } from '../lib/domain';
import { signSession } from '../lib/security';
import { fixture, OPEN, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, version: 0, reads: 0, writes: 0, afterRead: null as (() => void) | null }));
vi.mock('../lib/store', async importOriginal => {
  const store = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() {
      memory.reads++; const result = { state: structuredClone(memory.state!), etag: String(memory.version) };
      const hook = memory.afterRead; memory.afterRead = null; hook?.(); return result;
    },
    async write(state: State, etag: string | null) {
      if (etag !== String(memory.version)) throw new Error('Precondition failed');
      memory.state = structuredClone(state); memory.version++; memory.writes++;
    },
  };
  return { readState: () => store.readState(adapter), transact: (fn: (state: State) => unknown) => store.transact(fn, adapter) };
});
import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const operator = () => `kcc_admin=${signSession('operator', 'admin')}`;
const attendee = (index = 0) => `kcc_member=${signSession(memory.state!.participants[index].id, 'member')}`;
const unlocked = () => `${operator()}; kcc_private_admin=${signSession('operator', 'private-admin')}`;
async function request(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; cookie?: string; input?: unknown; origin?: string | null } = {}) {
  const method = options.method ?? 'GET'; const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET' && options.origin !== null) headers.origin = options.origin ?? HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json(), response };
}
const remove = (id: string, options: { cookie?: string; input?: unknown; origin?: string | null } = {}) => request(`admin/letters/${id}`, { method: 'DELETE', cookie: operator(), input: { confirm: id }, ...options });

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'managed-letter-delete-test-only-secret-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(); memory.version = 0; memory.reads = 0; memory.writes = 0; memory.afterRead = null;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('operator public prereading and managed letter deletion', () => {
  it('shows public bodies to operator management before reveal while participant and stage routes remain gated', async () => {
    const state = memory.state!; const letter = write(state, 0, null, 'OPERATOR-PREVIEW'); const privateLetter = write(state, 0, 1, 'PRIVATE-SECRET');
    expect((await request('admin', { cookie: operator() })).data.letters).toEqual([{ id: letter.id, body: letter.body, ornament: 'star', recipientId: null, createdAt: letter.createdAt, hidden: false }]);
    for (const cookie of [operator(), attendee(1)]) expect((await request('letters?mode=public', { cookie })).data.letters).toEqual([]);
    expect((await request(`letters/${letter.id}`, { cookie: attendee(1) })).status).toBe(403);
    expect((await request(`admin/letters/${privateLetter.id}`, { cookie: operator() })).status).toBe(403);
    expect((await request('admin/private/letters', { cookie: operator() })).status).toBe(403);
  });

  it.each([false, true])('permanently removes only one public letter when hidden=%s without changing accounts, codes or the slot counter', async hidden => {
    const state = memory.state!; const letter = write(state, 0); letter.hidden = hidden; const kept = write(state, 1);
    state.nextTreeSlot = 20; const before = structuredClone(state);
    const result = await remove(letter.id); expect(result.status).toBe(200); expect(result.data).toEqual({ deleted: true });
    expect(result.response.headers.get('cache-control')).toBe('private, no-store, max-age=0'); expect(result.response.headers.get('vary')).toBe('Cookie');
    expect(memory.state!.letters).toEqual([kept]); expect(memory.state!.participants).toEqual(before.participants); expect(memory.state!.codes).toEqual(before.codes);
    expect(memory.state!.nextTreeSlot).toBe(20); expect(memory.state!.draw).toBe(before.draw); expect(memory.state!.revision).toBe(before.revision + 1);
    expect((await request('event')).data.ornaments.map((entry: { id: string }) => entry.id)).toEqual([kept.id]);
    expect((await request('admin', { cookie: operator() })).data.letters.map((entry: { id: string }) => entry.id)).toEqual([kept.id]);
    expect((await request(`admin/letters/${letter.id}`, { cookie: operator() })).status).toBe(404);
    reveal(memory.state!, OPEN);
    expect((await request('letters?mode=public', { cookie: attendee(2) })).data.letters.map((entry: { id: string }) => entry.id)).toEqual([kept.id]);
    expect((await request(`letters/${letter.id}`, { cookie: attendee(0) })).status).toBe(404);
    expect((await remove(letter.id)).status).toBe(404);
  });

  it('requires strict operator authentication, browser origin and exact letter confirmation before mutation', async () => {
    const letter = write(memory.state!, 0); const before = structuredClone(memory.state);
    for (const cookie of [undefined, attendee(), `kcc_private_admin=${signSession('operator', 'private-admin')}`, `kcc_admin=${signSession('operator', 'member')}`]) expect((await request(`admin/letters/${letter.id}`, { method: 'DELETE', cookie, input: { confirm: letter.id } })).status).toBe(401);
    for (const origin of [null, 'https://attacker.example']) expect((await remove(letter.id, { origin })).status).toBe(403);
    for (const confirm of [undefined, null, true, 42, {}, '', 'different-id']) expect((await remove(letter.id, { input: { confirm } })).status).toBe(400);
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0); expect(memory.state).toEqual(before);
  });

  it('requires the separate private scope for private deletion and removes the private letter from recipient views', async () => {
    const state = memory.state!; const letter = write(state, 0, 1, 'PRIVATE-DELETE'); const before = structuredClone(state);
    const bad = [operator(), `${operator()}; kcc_private_admin=${signSession('operator', 'admin')}`, `${operator()}; kcc_private_admin=${signSession('operator', 'private-admin', OPEN - 15 * 60_000)}`];
    for (const cookie of bad) expect((await remove(letter.id, { cookie })).status).toBe(403);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    expect((await remove(letter.id, { cookie: unlocked() })).data).toEqual({ deleted: true });
    expect((await request('event', { cookie: attendee(1) })).data.inboxCount).toBe(0);
    reveal(memory.state!, OPEN);
    expect((await request('letters?mode=inbox', { cookie: attendee(1) })).data.letters).toEqual([]);
    expect((await request(`letters/${letter.id}`, { cookie: attendee(1) })).status).toBe(404);
    expect((await request('admin/private/letters', { cookie: unlocked() })).data.letters).toEqual([]);
  });

  it('checks private scope at the transaction snapshot even if it expires while storage is loading', async () => {
    const state = memory.state!; const letter = write(state, 0, 1); const cookie = unlocked(); const before = structuredClone(state);
    vi.setSystemTime(OPEN + 15 * 60_000 - 1); memory.afterRead = () => vi.setSystemTime(OPEN + 15 * 60_000);
    expect((await remove(letter.id, { cookie })).status).toBe(403); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
  });

  it('returns missing and manually expired errors without changing stored letters or counters', async () => {
    const state = memory.state!; const letter = write(state); let before = structuredClone(state);
    expect((await remove('unknown-letter')).status).toBe(404); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    state.expired = true; before = structuredClone(state);
    expect((await remove(letter.id)).status).toBe(410); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
  });

  it.each(['running', 'complete', 'legacy'] as const)('preserves the full saved %s draw while removing a former writer from live eligibility after deletion', async mode => {
    const state = memory.state!; const letter = write(state); write(state, 1); write(state, 2);
    reveal(state, OPEN); const running = drawWinners(state, OPEN);
    state.draw = mode === 'running' ? running : mode === 'complete' ? { ...running, status: 'complete', winners: running.entrants.slice(0, 3), completedAt: new Date(OPEN + 30_000).toISOString() } : { entrants: running.entrants, winners: running.entrants.slice(0, 3), drawnAt: running.drawnAt };
    const before = structuredClone(state.draw); const tickets = structuredClone(eligibleTickets(state));
    expect((await remove(letter.id)).status).toBe(200); expect(memory.state!.draw).toEqual(before);
    expect(eligibleTickets(memory.state!).map(ticket => ticket.id)).toEqual(tickets.slice(1).map(ticket => ticket.id));
    const event = await request('event'); expect(event.data.stats.eligible).toBe(2); expect(event.data.draw).toEqual(before);
  });

  it.each([true, false])('does not resurrect a deleted letter when racing an author edit, deleteFirst=%s', async deleteFirst => {
    const state = memory.state!; const letter = write(state); const member = attendee();
    const edit = () => request(`letters/${letter.id}`, { method: 'PATCH', cookie: member, input: { body: 'EDIT-CONCURRENT', ornament: 'heart' } });
    const operations = deleteFirst ? [remove(letter.id), edit()] : [edit(), remove(letter.id)];
    const results = await Promise.all(operations); const deleted = results[deleteFirst ? 0 : 1]; const edited = results[deleteFirst ? 1 : 0];
    expect(deleted.status).toBe(200); expect([200, 404]).toContain(edited.status);
    expect(memory.state!.letters.find(entry => entry.id === letter.id)).toBeUndefined();
  });

  it('keeps unrelated concurrent writes and permanently consumes the old public slot when duplicate deletes retry', async () => {
    const state = memory.state!; const letter = write(state); state.nextTreeSlot = 20;
    const results = await Promise.all([remove(letter.id), remove(letter.id), request('letters', { method: 'POST', cookie: attendee(1), input: { body: 'NEW-INDEPENDENT', ornament: 'bell' } })]);
    expect(results.slice(0, 2).map(result => result.status).sort()).toEqual([200, 404]); expect(results[2].status).toBe(201);
    expect(memory.state!.letters).toHaveLength(1); expect(memory.state!.letters[0]).toMatchObject({ body: 'NEW-INDEPENDENT', treeSlot: 20 });
    expect(memory.state!.nextTreeSlot).toBe(21); expect(memory.state!.revision).toBe(2);
  });
});
