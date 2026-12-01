import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawWinners, eligibleTickets, register, reveal, type State } from '../lib/domain';
import { digest, signSession } from '../lib/security';
import { fixture, OPEN, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, version: 0, reads: 0, writes: 0 }));
vi.mock('../lib/store', async importOriginal => {
  const store = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() { memory.reads++; return { state: structuredClone(memory.state!), etag: String(memory.version) }; },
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
async function request(path: string, options: { method?: 'GET' | 'POST' | 'DELETE'; cookie?: string; input?: unknown; origin?: string | null } = {}) {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET' && options.origin !== null) headers.origin = options.origin ?? HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json(), response };
}
function remove(ticketId: string, options: { cookie?: string; input?: unknown; origin?: string | null } = {}) {
  return request(`admin/participants/${ticketId}`, { method: 'DELETE', cookie: operator(), input: { confirm: ticketId }, ...options });
}
function seedRelatedLetters() {
  const state = memory.state!;
  const target = state.participants[0];
  const removed = [write(state, 0), write(state, 0, 1), write(state, 0, 0), write(state, 1, 0), write(state, 2, 0)];
  removed[3].hidden = true;
  const retained = [write(state, 1), write(state, 2, 3)];
  state.codes[0].claimedBy = null;
  state.codes.push({ hash: 'alias-claimed-by-target', claimedBy: target.id }, { hash: 'unused-other-code', claimedBy: null });
  return { target, removed, retained };
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'participant-delete-api-test-only-secret-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(); memory.version = 0; memory.reads = 0; memory.writes = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('operator deletes one participant atomically', () => {
  it('deletes the selected account, its codes and both directions of private mail while preserving unrelated records', async () => {
    const { target, retained } = seedRelatedLetters();
    const before = structuredClone(memory.state!);
    const result = await remove(target.ticketId);
    expect(result.status).toBe(200);
    expect(result.data).toEqual({ deleted: true, removedLetters: 5, removedCodes: 2 });
    expect(result.response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(result.response.headers.get('vary')).toBe('Cookie');
    expect(memory.state!.participants).toEqual(before.participants.slice(1));
    expect(memory.state!.letters).toEqual(retained);
    expect(memory.state!.codes).toEqual(before.codes.filter(code => code.hash !== target.codeHash && code.claimedBy !== target.id));
    expect(memory.state!.revision).toBe(before.revision + 1); expect(memory.writes).toBe(1);
    const list = await request('admin', { cookie: operator() });
    expect(list.data.participants.map((member: { id: string }) => member.id)).not.toContain(target.ticketId);
    for (const participant of list.data.participants) expect(participant).not.toHaveProperty('memberId');
  });

  it('requires an operator cookie and does not let a participant delete their own or another account', async () => {
    const target = memory.state!.participants[0]; const before = structuredClone(memory.state);
    for (const cookie of [undefined, attendee(0), attendee(1), `kcc_admin=${signSession('operator', 'member')}`]) {
      const result = await request(`admin/participants/${target.ticketId}`, { method: 'DELETE', cookie, input: { confirm: target.ticketId } });
      expect(result.status).toBe(401);
    }
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0); expect(memory.state).toEqual(before);
  });

  it('requires same origin and an exact ticket ID confirmation before starting the transaction', async () => {
    const target = memory.state!.participants[0]; const before = structuredClone(memory.state);
    for (const origin of [null, 'https://attacker.example']) expect((await remove(target.ticketId, { origin })).status).toBe(403);
    for (const confirm of [undefined, null, false, 42, {}, '', target.id, 'different-ticket']) expect((await remove(target.ticketId, { input: { confirm } })).status).toBe(400);
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0); expect(memory.state).toEqual(before);
  });

  it('rejects unknown/account IDs, expired events and running race entrants without committing changes', async () => {
    const state = memory.state!; const target = state.participants[0];
    for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, OPEN); drawWinners(state, OPEN);
    let before = structuredClone(state);
    expect((await remove(target.ticketId)).status).toBe(409); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    for (const id of ['unknown-ticket', target.id]) expect((await remove(id)).status).toBe(404);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    memory.state!.expired = true; before = structuredClone(memory.state!);
    expect((await remove(target.ticketId)).status).toBe(410); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
  });

  it('can remove a non-entrant during a race and preserves a completed saved draw when an entrant is removed later', async () => {
    const state = memory.state!;
    for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, OPEN); const draw = drawWinners(state, OPEN); const running = structuredClone(draw);
    state.codes.push({ hash: 'late-code', claimedBy: null });
    const nonEntrant = register(state, 'late-code', { realName: '늦은등록', nickname: '늦은별명' }, OPEN)!;
    expect((await remove(nonEntrant.ticketId)).data).toEqual({ deleted: true, removedLetters: 0, removedCodes: 1 });
    expect(memory.state!.draw).toEqual(running);
    memory.state!.draw = { ...running, status: 'complete', winners: running.entrants.slice(0, 3), completedAt: new Date(OPEN + 30_000).toISOString() };
    const completed = structuredClone(memory.state!.draw); const entrant = memory.state!.participants[0];
    expect((await remove(entrant.ticketId)).status).toBe(200); expect(memory.state!.draw).toEqual(completed);
    const event = await request('event');
    expect(event.data.draw.entrants.map((ticket: { id: string }) => ticket.id)).toEqual(completed!.entrants.map(ticket => ticket.id));
    expect(event.data.draw.entrants.find((ticket: { id: string }) => ticket.id === entrant.ticketId).realName).toBe(entrant.realName);
  });

  it('invalidates a signed member session and prevents the deleted participation code from registering again', async () => {
    const state = memory.state!; const target = state.participants[0]; const oldCookie = attendee();
    const code = 'AB2CD'; target.codeHash = digest(code); state.codes[0].hash = target.codeHash;
    const letter = write(state, 0);
    expect((await remove(target.ticketId)).status).toBe(200);
    expect((await request('event', { cookie: oldCookie })).data.me).toBeNull();
    for (const path of ['letters?mode=mine', 'people?q=실명', `letters/${letter.id}`]) expect((await request(path, { cookie: oldCookie })).status).toBe(401);
    const reenter = await request('auth', { method: 'POST', input: { code, realName: '재등록', nickname: '다시별명' } });
    expect(reenter.status).toBe(401); expect(memory.state!.participants.some(member => member.id === target.id)).toBe(false);
    expect((await remove(target.ticketId)).status).toBe(404);
  });

  it.each(['author', 'recipient'] as const)('leaves no dangling private letters when deletion races a write involving the %s', async role => {
    const state = memory.state!; const target = state.participants[0]; const targetCookie = attendee(); const otherCookie = attendee(1);
    const [written, deleted] = await Promise.all([
      request('letters', { method: 'POST', cookie: role === 'author' ? targetCookie : otherCookie, input: { body: 'CONCURRENT-PRIVATE', ornament: 'heart', recipientId: role === 'author' ? state.participants[1].id : target.id } }),
      remove(target.ticketId),
    ]);
    expect(deleted.status).toBe(200);
    expect([201, role === 'author' ? 401 : 400]).toContain(written.status);
    expect(memory.state!.participants.some(member => member.id === target.id)).toBe(false);
    expect(memory.state!.letters.filter(letter => letter.authorId === target.id || letter.recipientId === target.id)).toEqual([]);
    expect(memory.state!.codes.some(code => code.claimedBy === target.id || code.hash === target.codeHash)).toBe(false);
  });

  it('preserves an unrelated concurrent write and commits a duplicate deletion only once', async () => {
    const state = memory.state!; const target = state.participants[0]; const otherCookie = attendee(1);
    const results = await Promise.all([
      remove(target.ticketId), remove(target.ticketId),
      request('letters', { method: 'POST', cookie: otherCookie, input: { body: 'UNRELATED-CONCURRENT', ornament: 'star' } }),
    ]);
    expect(results.slice(0, 2).map(result => result.status).sort()).toEqual([200, 404]);
    expect(results[2].status).toBe(201);
    expect(memory.state!.letters).toHaveLength(1); expect(memory.state!.letters[0].body).toBe('UNRELATED-CONCURRENT');
    expect(memory.state!.participants).toHaveLength(3); expect(memory.state!.revision).toBe(2);
  });

  it('keeps either a complete deletion or a protected running entrant when deletion races a draw start', async () => {
    const state = memory.state!; const target = state.participants[0];
    for (let index = 0; index < 4; index++) write(state, index);
    reveal(state, OPEN);
    const [deleted, started] = await Promise.all([remove(target.ticketId), request('admin/draw', { method: 'POST', cookie: operator() })]);
    expect(started.status).toBe(200); expect([200, 409]).toContain(deleted.status);
    const stillPresent = memory.state!.participants.some(member => member.id === target.id);
    expect(stillPresent).toBe(deleted.status === 409);
    expect(memory.state!.draw!.entrants.some(ticket => ticket.id === target.ticketId)).toBe(stillPresent);
    expect(new Set(eligibleTickets(memory.state!).map(ticket => ticket.id)).size).toBe(stillPresent ? 4 : 3);
  });
});
