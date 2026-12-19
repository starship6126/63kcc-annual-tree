import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawWinners, eraseEvent, finishDraw, reveal, type State } from '../lib/domain';
import { signSession } from '../lib/security';
import { fixture, OPEN, write } from './fixtures';

const memory = vi.hoisted(() => ({
  state: null as State | null, version: 0, writes: 0, reads: 0,
  afterSnapshot: null as (() => void) | null,
}));
vi.mock('../lib/store', async importOriginal => {
  const store = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() { return { state: structuredClone(memory.state!), etag: String(memory.version) }; },
    async write(state: State, etag: string | null) {
      if (etag !== String(memory.version)) throw new Error('Precondition failed');
      memory.state = structuredClone(state); memory.version++; memory.writes++;
    },
  };
  return {
    async readState() {
      memory.reads++;
      const snapshot = structuredClone(memory.state!);
      const hook = memory.afterSnapshot; memory.afterSnapshot = null; hook?.();
      return snapshot;
    },
    transact: (fn: (state: State) => unknown) => store.transact(fn, adapter),
  };
});
import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const operator = () => `kcc_admin=${signSession('operator', 'admin')}`;
const attendee = (index = 0) => `kcc_member=${signSession(memory.state!.participants[index].id, 'member')}`;
async function request(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; cookie?: string; input?: unknown; origin?: string | null } = {}) {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET' && options.origin !== null) headers.origin = options.origin || HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json(), response };
}
const start = (input: unknown = {}) => request('admin/draw', { method: 'POST', cookie: operator(), input });
const finish = (input: unknown = {}) => request('admin/draw/finish', { method: 'POST', cookie: operator(), input });

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'race-api-test-only-secret-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(8);
  for (let index = 0; index < 8; index++) { write(memory.state, index); write(memory.state, index, (index + 1) % 8); }
  reveal(memory.state, OPEN);
  memory.version = 0; memory.writes = 0; memory.reads = 0; memory.afterSnapshot = null;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('server-authoritative finish-line race protocol', () => {
  it.each([1, 2])('draws once per click and puts every eligible writer back in the next round (pool of %i)', async count => {
    memory.state = fixture(4);
    for (let index = 0; index < count; index++) write(memory.state, index);
    const ids = memory.state.participants.slice(0, count).map(person => person.ticketId);
    const seeds = new Set<string>();
    let previousDrawnAt: string | null = null;
    for (let round = 0; round < 3; round++) {
      const response = await start({ previousDrawnAt });
      expect(response.status).toBe(200);
      const draw = response.data.draw;
      expect(draw.entrants.map((ticket: { id: string }) => ticket.id)).toEqual(ids);
      expect(draw.winners).toEqual([]);
      expect((await start({ previousDrawnAt })).data.draw).toEqual(draw);
      seeds.add(draw.seed);
      previousDrawnAt = draw.drawnAt;
      vi.setSystemTime(Date.parse(draw.drawnAt) + 30_000);
      const settled = await finish();
      expect(settled.status).toBe(200);
      expect(settled.data.draw.winners).toHaveLength(1);
      const [winner] = settled.data.draw.winners;
      expect(ids).toContain(winner.id);
      expect(settled.data.draw.finishes).toEqual([{ ticketId: winner.id, rank: 1, timeMs: expect.any(Number) }]);
    }
    expect(seeds.size).toBe(3);
  });

  it('starts a fresh stage round per click, even within the same millisecond, with the current eligible writers', async () => {
    const first = (await start({ previousDrawnAt: null })).data.draw;
    const originalTickets = first.entrants.map((t: { id: string }) => t.id);
    memory.state!.participants[0].attendsParty = false;
    const nextClick = { previousDrawnAt: first.drawnAt };
    const [one, duplicate] = await Promise.all([start(nextClick), start(nextClick)]);
    const second = one.data.draw;
    expect(one.status).toBe(200); expect(duplicate.data.draw).toEqual(second);
    expect(second.seed).not.toBe(first.seed);
    expect(Date.parse(second.drawnAt)).toBeGreaterThan(Date.parse(first.drawnAt));
    expect(second.entrants.map((t: { id: string }) => t.id)).toEqual(originalTickets.slice(1));
    vi.setSystemTime(OPEN + 31_000);
    const finished = (await request('tree')).data.draw;
    expect(finished).toMatchObject({ seed: second.seed, status: 'complete' });
    const third = (await start({ previousDrawnAt: finished.drawnAt })).data.draw;
    expect(third.seed).not.toBe(second.seed); expect(third.winners).toEqual([]);
    expect((await start(nextClick)).data.draw).toEqual(third);
    for (const person of memory.state!.participants) person.attendsParty = false;
    expect((await start({ previousDrawnAt: third.drawnAt })).status).toBe(400);
    expect(memory.state!.draw).toEqual(third);
  });

  it('can start from a saved legacy draw, with operator authorization and a valid round reference', async () => {
    const old = { entrants: [], winners: [], drawnAt: 'legacy' };
    expect((await start({ previousDrawnAt: old.drawnAt })).status).toBe(409);
    expect(memory.state!.draw).toBeNull();
    memory.state!.draw = old;
    expect((await start({ previousDrawnAt: 123 })).status).toBe(400);
    expect((await request('admin/draw', { method: 'POST', cookie: attendee(), input: { previousDrawnAt: old.drawnAt } })).status).toBe(401);
    expect(memory.state!.draw).toEqual(old);
    const round = (await start({ previousDrawnAt: old.drawnAt })).data.draw;
    expect(round).toMatchObject({ status: 'running', engineVersion: 2 });
    expect(round.drawnAt).not.toEqual(old.drawnAt);
  });

  it.each([true, false])('starts an actual writer-based race with writingOpen=%s before reading opens and preserves both settings', async writingOpen => {
    memory.state = fixture(4);
    for (let index = 0; index < 4; index++) write(memory.state, index);
    memory.state.writingOpen = writingOpen;
    const before = structuredClone(memory.state);
    for (const cookie of [undefined, attendee()]) expect((await request('admin/draw', { method: 'POST', cookie })).status).toBe(401);
    for (const origin of [null, 'https://attacker.example']) expect((await request('admin/draw', { method: 'POST', cookie: operator(), origin })).status).toBe(403);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    const started = await start({ writingOpen: false, readingOpen: true, seed: 'client-seed' });
    expect(started.status).toBe(200); expect(started.data.draw).toMatchObject({ status: 'running', winners: [] });
    expect(started.data.draw.entrants.map((ticket: { id: string }) => ticket.id)).toEqual(before.participants.map(member => member.ticketId));
    expect(new Set(started.data.draw.entrants.map((ticket: { id: string }) => ticket.id)).size).toBe(4);
    expect(memory.state).toEqual({ ...before, draw: started.data.draw, revision: before.revision + 1 });
    const polled = await request('event'); expect(polled.data).toMatchObject({ phase: writingOpen ? 'writing' : 'closed', writingOpen, readingOpen: false, revealedAt: null, draw: started.data.draw });
    vi.setSystemTime(OPEN + 29_999); expect((await finish()).status).toBe(409);
    vi.setSystemTime(OPEN + 30_000); const completed = await finish(); expect(completed.status).toBe(200);
    expect(completed.data.draw).toMatchObject({ status: 'complete', seed: started.data.draw.seed, entrants: started.data.draw.entrants });
    expect(completed.data.draw.winners).toHaveLength(1);
    expect(memory.state).toMatchObject({ writingOpen, readingOpen: false, revealedAt: null });
    expect((await start()).data.draw).toEqual(completed.data.draw);
  });

  it('rejects a fresh official race with no eligible writers and does not change settings', async () => {
    memory.state = fixture(4);
    const before = structuredClone(memory.state);
    expect((await start()).status).toBe(400); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
  });

  it('refuses to start an official race after event erasure without reviving participants', async () => {
    eraseEvent(memory.state!); const before = structuredClone(memory.state);
    expect((await start()).status).toBe(410); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
  });

  it('admits only attending public writers, deduplicates their letters, and keeps saved entrants after live eligibility changes', async () => {
    memory.state = fixture(6); memory.version = 0; memory.writes = 0;
    const empty = await request('event');
    expect(empty.data.stats).toEqual({ letters: 0, participants: 6, eligible: 0 });
    expect((await start()).status).toBe(400); expect(memory.state.draw).toBeNull(); expect(memory.writes).toBe(0);
    const send = async (author: number, body: string, ornament: string, recipient: number | null = null) => {
      const response = await request('letters', { method: 'POST', cookie: attendee(author), input: { body, ornament, recipientId: recipient === null ? null : memory.state!.participants[recipient].id } });
      expect(response.status).toBe(201); return response.data.letter.id as string;
    };
    const publicId = await send(0, 'PUBLIC-WRITER', 'heart');
    const extraId = await send(0, 'PRIVATE-EXTRA', 'gift', 1);
    const hiddenId = await send(2, 'HIDDEN-WRITER', 'star');
    expect((await request(`admin/letters/${hiddenId}`, { method: 'PATCH', cookie: operator(), input: { hidden: true } })).status).toBe(200);
    const firstPrivateId = await send(3, 'PRIVATE-WRITER-ONE', 'bell', 1);
    const secondPrivateId = await send(5, 'PRIVATE-WRITER-TWO', 'snow', 1);
    const beforeDraw = await request('event');
    expect(beforeDraw.data.stats).toEqual({ letters: 1, participants: 6, eligible: 1 });
    expect((await request('admin', { cookie: operator() })).data.event.stats).toEqual(beforeDraw.data.stats);
    expect(beforeDraw.data.ornaments).toEqual([{ id: publicId, ornament: 'heart', slot: 0, nickname: '별명0' }]);
    for (const value of [extraId, firstPrivateId, secondPrivateId, 'PRIVATE-EXTRA', 'PRIVATE-WRITER-ONE', 'PRIVATE-WRITER-TWO']) expect(JSON.stringify(beforeDraw.data)).not.toContain(value);
    const recipient = await request('event', { cookie: attendee(1) }); expect(recipient.data.inboxCount).toBe(3); expect(recipient.data.stats.eligible).toBe(1);
    const solo = await start();
    expect(solo.status).toBe(200); expect(solo.data.draw.entrants).toHaveLength(1);
    const publicThree = await send(3, 'PUBLIC-THREE', 'bell');
    await send(5, 'PUBLIC-FIVE', 'snow');
    const started = await start({ previousDrawnAt: solo.data.draw.drawnAt }); expect(started.status).toBe(200);
    const expectedIds = [0, 3, 5].map(index => memory.state!.participants[index].ticketId);
    expect(started.data.draw.entrants.map((ticket: { id: string }) => ticket.id)).toEqual(expectedIds);
    expect(started.data.draw.entrants.map((ticket: { ornament: string }) => ticket.ornament)).toEqual(['heart', 'bell', 'snow']);
    expect(new Set(started.data.draw.entrants.map((ticket: { id: string }) => ticket.id)).size).toBe(3);
    const snapshot = structuredClone(memory.state!.draw);
    for (const id of [publicId, extraId]) expect((await request(`letters/${id}`, { method: 'DELETE', cookie: attendee(0) })).status).toBe(200);
    const privateOperator = `${operator()}; kcc_private_admin=${signSession('operator', 'private-admin')}`;
    expect((await request(`admin/letters/${firstPrivateId}`, { method: 'PATCH', cookie: privateOperator, input: { hidden: true } })).status).toBe(200);
    expect((await request(`letters/${secondPrivateId}`, { method: 'DELETE', cookie: attendee(5) })).status).toBe(200);
    expect((await request(`letters/${publicThree}`, { method: 'DELETE', cookie: attendee(3) })).status).toBe(200);
    expect((await request(`admin/participants/${memory.state!.participants[5].ticketId}/attendance`, { method: 'PATCH', cookie: operator(), input: { attendsParty: false } })).status).toBe(200);
    const live = await request('event'); expect(live.data.stats).toEqual({ letters: 1, participants: 6, eligible: 0 });
    expect(live.data.draw).toEqual(snapshot); expect((await start()).data.draw).toEqual(snapshot);
    vi.setSystemTime(Date.parse(snapshot!.drawnAt) + 30_000);
    const completed = await request('event'); expect(completed.data.draw.status).toBe('complete');
    expect(completed.data.draw.entrants).toEqual(snapshot!.entrants);
    expect(completed.data.draw.winners).toHaveLength(1);
    expect(completed.data.draw.winners.every((ticket: { id: string }) => expectedIds.includes(ticket.id))).toBe(true);
    expect((await start()).data.draw).toEqual(completed.data.draw);
    expect(memory.state!.draw).toEqual(completed.data.draw);
  });

  it('starts one seeded race with one entrant per person and no preselected winners, ignoring client controls', async () => {
    const result = await start({ seed: 'client-controlled-seed', winners: [{ id: 'attacker' }], entrants: [{ id: 'attacker' }], status: 'complete' });
    expect(result.status).toBe(200);
    expect(result.data.draw).toMatchObject({ status: 'running', engineVersion: 2, winners: [] });
    expect(result.data.draw.seed).toEqual(expect.any(String));
    expect(result.data.draw.seed).not.toBe('client-controlled-seed');
    expect(result.data.draw.entrants).toHaveLength(8);
    expect(new Set(result.data.draw.entrants.map((entry: { id: string }) => entry.id)).size).toBe(8);
    expect(result.data.draw.entrants.some((entry: { id: string }) => entry.id === 'attacker')).toBe(false);
    expect((await start()).data).toEqual(result.data);
    expect(result.response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
  });

  it('authorizes finish requests on the server and rejects missing or foreign browser origins', async () => {
    await start(); const before = structuredClone(memory.state); const writes = memory.writes;
    for (const cookie of [undefined, attendee()]) expect((await request('admin/draw/finish', { method: 'POST', cookie })).status).toBe(401);
    for (const origin of [null, 'https://attacker.example']) expect((await request('admin/draw/finish', { method: 'POST', cookie: operator(), origin })).status).toBe(403);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(writes);
  });

  it('returns explicit errors for an absent race and refuses to settle one millisecond early', async () => {
    expect((await finish()).status).toBe(400);
    await start(); const before = structuredClone(memory.state); const writes = memory.writes;
    vi.setSystemTime(OPEN + 29_999);
    expect((await finish({ completedAt: new Date(OPEN + 999_999).toISOString() })).status).toBe(409);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(writes);
  });

  it('stores only the first simulated finisher after thirty seconds and never accepts posted winners', async () => {
    const started = await start(); vi.setSystemTime(OPEN + 30_000);
    const finished = await finish({ winners: [{ id: 'attacker', nickname: '조작된당첨자' }], seed: 'replacement-seed', finishes: [{ ticketId: 'attacker', timeMs: 0, rank: 1 }] });
    expect(finished.status).toBe(200); expect(finished.data.draw.status).toBe('complete');
    expect(finished.data.draw.seed).toBe(started.data.draw.seed);
    expect(finished.data.draw.entrants).toEqual(started.data.draw.entrants);
    expect(finished.data.draw.winners).toHaveLength(1);
    const finishes = finished.data.draw.finishes as { ticketId: string; rank: number; timeMs: number }[];
    expect(finishes).toHaveLength(1); expect(finishes[0].rank).toBe(1);
    expect(finishes.map(entry => entry.ticketId)).toEqual(finished.data.draw.winners.map((entry: { id: string }) => entry.id));
    expect(finishes[0].timeMs).toBeGreaterThan(0); expect(finishes[0].timeMs).toBeLessThanOrEqual(30_000);
    expect(JSON.stringify(finished.data)).not.toContain('attacker');
    expect((await finish()).data).toEqual(finished.data);
    expect((await start()).data).toEqual(finished.data);
    expect(memory.state!.draw).toEqual(finished.data.draw);
  });

  it('publishes the same persisted result when simultaneous finish requests retry through CAS', async () => {
    await start(); vi.setSystemTime(OPEN + 30_000);
    const responses = await Promise.all(Array.from({ length: 4 }, () => finish()));
    expect(responses.every(result => result.status === 200)).toBe(true);
    expect(responses.every(result => JSON.stringify(result.data) === JSON.stringify(responses[0].data))).toBe(true);
    expect(responses[0].data.draw.winners).toHaveLength(1);
    expect(memory.state!.draw).toEqual(responses[0].data.draw);
  });

  it('does not settle a running race on an early event poll, then automatically persists it when due', async () => {
    const started = await start(); const writes = memory.writes;
    vi.setSystemTime(OPEN + 29_999);
    const early = await request('event');
    expect(early.data.draw).toEqual(started.data.draw); expect(memory.writes).toBe(writes);
    vi.setSystemTime(OPEN + 30_000);
    const settled = await request('event');
    expect(settled.status).toBe(200); expect(settled.data.draw.status).toBe('complete');
    expect(settled.data.draw.winners).toHaveLength(1); expect(memory.writes).toBe(writes + 1);
    expect(memory.state!.draw).toEqual(settled.data.draw);
    expect(settled.response.headers.get('vary')).toBe('Cookie');
    const after = memory.writes; expect((await request('event')).data.draw).toEqual(settled.data.draw); expect(memory.writes).toBe(after);
  });

  it('checks operator identity before an admin poll can settle the race', async () => {
    await start(); vi.setSystemTime(OPEN + 30_000); const writes = memory.writes; memory.reads = 0;
    expect((await request('admin')).status).toBe(401); expect(memory.reads).toBe(0); expect(memory.writes).toBe(writes);
    const result = await request('admin', { cookie: operator() });
    expect(result.status).toBe(200); expect(result.data.event.draw.status).toBe('complete');
    expect(memory.writes).toBe(writes + 1);
  });

  it('rechecks an erased latest state instead of reviving a stale pending draw', async () => {
    await start(); vi.setSystemTime(OPEN + 30_000);
    memory.afterSnapshot = () => { eraseEvent(memory.state!); memory.version++; };
    const result = await request('event');
    expect(result.status).toBe(200); expect(result.data).toMatchObject({ phase: 'expired', draw: null, me: null });
    expect(memory.state).toMatchObject({ expired: true, draw: null, participants: [], letters: [], codes: [] });
    expect((await finish()).status).toBe(410);
  });

  it('preserves a result another request settled after the snapshot instead of starting a new race', async () => {
    const started = await start(); vi.setSystemTime(OPEN + 30_000);
    let expected: State['draw'] = null;
    memory.afterSnapshot = () => { expected = structuredClone(finishDraw(memory.state!, OPEN + 30_000)); memory.version++; };
    const result = await request('event');
    expect(result.data.draw).toEqual(expected); expect(result.data.draw.seed).toBe(started.data.draw.seed);
    expect(memory.state!.draw).toEqual(expected);
  });

  it('projects legacy saved results to registered real names without changing the stored result or starting a race', async () => {
    const entrants = memory.state!.participants.slice(0, 3).map(participant => ({ id: participant.ticketId, nickname: participant.nickname, ornament: 'star' as const }));
    const legacy = { entrants, winners: [...entrants].reverse(), drawnAt: new Date(OPEN - 10 * 60_000).toISOString() };
    const projected = (entries: typeof entrants) => entries.map(entry => {
      const name = memory.state!.participants.find(participant => participant.ticketId === entry.id)!.realName;
      return { ...entry, realName: name, nickname: name };
    });
    const expected = { ...legacy, entrants: projected(legacy.entrants), winners: projected(legacy.winners) };
    memory.state!.draw = structuredClone(legacy);
    const poll = await request('event'); expect(poll.data.draw).toEqual(expected); expect(memory.writes).toBe(0);
    expect((await request('admin', { cookie: operator() })).data.event.draw).toEqual(expected);
    expect((await start()).data.draw).toEqual(expected);
    expect((await finish()).data.draw).toEqual(expected);
    expect(memory.state!.draw).toEqual(legacy);
  });

  it('uses registered real names in both ticket label fields for new race responses', async () => {
    const result = await start(); expect(result.status).toBe(200);
    for (const ticket of result.data.draw.entrants) {
      const participant = memory.state!.participants.find(participant => participant.ticketId === ticket.id)!;
      expect(ticket).toMatchObject({ realName: participant.realName, nickname: participant.realName });
      expect(JSON.stringify(ticket)).not.toContain(participant.nickname);
    }
    vi.setSystemTime(OPEN + 30_000);
    const completed = await finish(); expect(completed.status).toBe(200);
    for (const ticket of completed.data.draw.winners) {
      const participant = memory.state!.participants.find(participant => participant.ticketId === ticket.id)!;
      expect(ticket).toMatchObject({ realName: participant.realName, nickname: participant.realName });
    }
  });

  it('uses ticket IDs for identity projection and never falls back to a legacy anonymous nickname', async () => {
    const member = memory.state!.participants[0];
    const entries = [
      { id: member.ticketId, nickname: 'FORGED-OLD-NICKNAME', realName: 'FORGED-STORED-NAME', ornament: 'star' as const },
      { id: 'orphan-legacy-ticket', nickname: 'ORPHAN-PRIVATE-NICKNAME', ornament: 'bell' as const },
      { id: 'orphan-new-ticket', nickname: 'OBSOLETE-NICKNAME', realName: '보존된실명', ornament: 'heart' as const },
    ];
    const legacy = { entrants: entries, winners: [entries[2], entries[0], entries[1]], drawnAt: new Date(OPEN - 10 * 60_000).toISOString() };
    memory.state!.draw = structuredClone(legacy);
    const expectedEntries = [
      { ...entries[0], realName: member.realName, nickname: member.realName },
      { ...entries[1], realName: '이름 확인 필요', nickname: '이름 확인 필요' },
      { ...entries[2], realName: '보존된실명', nickname: '보존된실명' },
    ];
    const expected = { ...legacy, entrants: expectedEntries, winners: [expectedEntries[2], expectedEntries[0], expectedEntries[1]] };
    const results = [await request('event'), await request('admin', { cookie: operator() }), await start(), await finish()];
    for (const result of results) {
      const actual = result.data.event ? result.data.event.draw : result.data.draw;
      expect(actual).toEqual(expected);
      for (const value of ['FORGED-OLD-NICKNAME', 'FORGED-STORED-NAME', 'ORPHAN-PRIVATE-NICKNAME', 'OBSOLETE-NICKNAME']) expect(JSON.stringify(actual)).not.toContain(value);
    }
    expect(memory.state!.draw).toEqual(legacy);
  });

  it('does not publish participant real names through an event before any draw exists', async () => {
    const event = await request('event'); expect(event.status).toBe(200); expect(event.data.draw).toBeNull();
    for (const participant of memory.state!.participants) expect(JSON.stringify(event.data)).not.toContain(participant.realName);
  });
});
