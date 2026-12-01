import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawWinners, eventView, removeLetter, removeParticipant, reveal, saveLetter, type State } from '../lib/domain';
import { signSession } from '../lib/security';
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
const combined = (index: number) => `${operator()}; ${attendee(index)}`;
const privateOperator = () => `${operator()}; kcc_private_admin=${signSession('operator', 'private-admin')}`;
async function request(path: string, options: { method?: 'GET' | 'PATCH'; cookie?: string; input?: unknown } = {}) {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET') headers.origin = HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json(), response };
}
function seed() {
  const state = memory.state!;
  const publicLetter = write(state, 0, null, 'PUBLIC-VISIBLE');
  const hiddenPublic = write(state, 1, null, 'PUBLIC-HIDDEN'); hiddenPublic.hidden = true;
  const anonymous = write(state, 1, 3, 'PRIVATE-ANONYMOUS');
  const named = saveLetter(state, state.participants[2].id, { body: 'PRIVATE-NAMED', ornament: 'heart', recipientId: state.participants[3].id, senderVisibility: 'named' }, undefined, OPEN);
  const legacy = write(state, 4, 3, 'PRIVATE-LEGACY'); delete legacy.senderVisibility; Object.assign(legacy, { operatorReadable: true, senderName: 'STORED-NAME' });
  const hiddenPrivate = write(state, 2, 3, 'PRIVATE-HIDDEN'); hiddenPrivate.hidden = true;
  const otherPrivate = write(state, 0, 4, 'PRIVATE-OTHER');
  return { publicLetter, hiddenPublic, anonymous, named, legacy, hiddenPrivate, otherPrivate, privateLetters: [anonymous, named, legacy, hiddenPrivate, otherPrivate] };
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'private-visibility-test-only-secret-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(5); memory.version = 0; memory.reads = 0; memory.writes = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('private letters stay off the public tree and retain personal mailbox and operator access', () => {
  it.each([false, true])('keeps the public tree and collected-letter count free of all private metadata when readingOpen=%s', readingOpen => {
    const state = memory.state!; const letters = seed(); if (readingOpen) reveal(state, OPEN);
    for (const memberId of [null, ...state.participants.map(member => member.id), 'deleted-member']) for (const isAdmin of [false, true]) {
      const view = eventView(state, memberId, isAdmin, OPEN);
      expect(view.ornaments).toEqual([{ id: letters.publicLetter.id, ornament: 'star', slot: 0, nickname: '별명0' }]);
      expect(view.stats).toEqual({ letters: 1, participants: 5, eligible: 4 });
      for (const letter of letters.privateLetters) expect(JSON.stringify(view.ornaments)).not.toContain(letter.id);
    }
  });

  it.each([false, true])('counts only the current existing member incoming non-hidden private letters when readingOpen=%s', readingOpen => {
    const state = memory.state!; seed(); if (readingOpen) reveal(state, OPEN);
    for (const isAdmin of [false, true]) {
      expect(eventView(state, state.participants[3].id, isAdmin, OPEN).inboxCount).toBe(3);
      expect(eventView(state, state.participants[4].id, isAdmin, OPEN).inboxCount).toBe(1);
      for (const memberId of [null, state.participants[0].id, 'deleted-member']) expect(eventView(state, memberId, isAdmin, OPEN).inboxCount).toBe(0);
    }
    state.expired = true;
    expect(eventView(state, state.participants[3].id, true, OPEN)).toMatchObject({ inboxCount: 0, ornaments: [], me: null, stats: { letters: 0, participants: 0, eligible: 0 } });
  });

  it('updates personal counts after edits, hiding, removal and participant deletion without changing the public total', () => {
    const state = memory.state!; const letters = seed(); const recipient = state.participants[3];
    saveLetter(state, state.participants[1].id, { body: letters.anonymous.body, ornament: 'star', recipientId: state.participants[4].id }, letters.anonymous.id, OPEN);
    expect(eventView(state, recipient.id, false).inboxCount).toBe(2);
    letters.named.hidden = true; expect(eventView(state, recipient.id, false).inboxCount).toBe(1);
    removeLetter(state, state.participants[4].id, letters.legacy.id, OPEN);
    expect(eventView(state, recipient.id, false).inboxCount).toBe(0);
    removeParticipant(state, recipient.ticketId);
    expect(eventView(state, recipient.id, false)).toMatchObject({ inboxCount: 0, me: null, stats: { letters: 1 } });
  });

  it('gives an orphaned signed identity no inbox count and never substitutes stored operator identity fields', async () => {
    const state = memory.state!; const letters = seed(); const staleCookie = attendee(3);
    const recipient = state.participants[3]; const author = state.participants[4];
    Object.assign(letters.legacy, { senderName: 'FORGED-ORPHAN-SENDER', recipientName: 'FORGED-ORPHAN-RECIPIENT' });
    state.participants = state.participants.filter(member => member.id !== recipient.id && member.id !== author.id);
    expect(eventView(state, recipient.id, false)).toMatchObject({ inboxCount: 0, me: null });
    expect((await request('event', { cookie: staleCookie })).data).toMatchObject({ inboxCount: 0, me: null });
    const result = await request('admin/private/letters', { cookie: privateOperator() });
    const entry = result.data.letters.find((entry: { id: string }) => entry.id === letters.legacy.id);
    expect(entry).toMatchObject({ body: '', recipientId: 'private' });
    for (const field of ['senderName', 'recipientName', 'authorId', 'memberId']) expect(entry).not.toHaveProperty(field);
    for (const value of ['FORGED-ORPHAN', recipient.id, author.id]) expect(JSON.stringify(entry)).not.toContain(value);
  });

  it.each([false, true])('provides only operators server-derived private sender and recipient context when readingOpen=%s', async readingOpen => {
    const state = memory.state!; const letters = seed(); if (readingOpen) reveal(state, OPEN);
    for (const cookie of [operator(), combined(0), combined(3)]) {
      const result = await request('admin', { cookie }); expect(result.status).toBe(200);
      expect(result.data).not.toHaveProperty('privateLetterCount');
      expect(result.data.letters).toHaveLength(2);
      for (const letter of [letters.publicLetter, letters.hiddenPublic]) {
        const entry = result.data.letters.find((entry: { id: string }) => entry.id === letter.id);
        expect(entry).toEqual({ id: letter.id, body: letter.body, ornament: letter.ornament, recipientId: null, createdAt: letter.createdAt, hidden: letter.hidden });
      }
      const privateList = await request('admin/private/letters', { cookie: `${cookie}; kcc_private_admin=${signSession('operator', 'private-admin')}` });
      expect(privateList.status).toBe(200); expect(privateList.data.letters).toHaveLength(5);
      for (const letter of letters.privateLetters) {
        expect(result.data.letters.find((entry: { id: string }) => entry.id === letter.id)).toBeUndefined();
        const entry = privateList.data.letters.find((entry: { id: string }) => entry.id === letter.id);
        expect(entry).toEqual({ id: letter.id, body: '', ornament: letter.ornament, recipientId: 'private', createdAt: letter.createdAt, hidden: letter.hidden, senderVisibility: letter.senderVisibility === 'named' ? 'named' : 'anonymous',
          senderName: state.participants.find(member => member.id === letter.authorId)!.realName,
          recipientName: state.participants.find(member => member.id === letter.recipientId)!.realName });
        for (const value of [letter.body, letter.authorId, letter.recipientId!, 'STORED-NAME']) expect(JSON.stringify(entry)).not.toContain(value);
        expect(JSON.stringify(result.data.event)).not.toContain(letter.id);
      }
      expect(result.data.event.inboxCount).toBe(cookie === combined(3) ? 3 : 0);
      expect(result.response.headers.get('cache-control')).toBe('private, no-store, max-age=0'); expect(result.response.headers.get('vary')).toBe('Cookie');
    }
  });

  it('shows the recipient count before reveal without releasing inbox contents or a private detail', async () => {
    const state = memory.state!; const letters = seed();
    for (const cookie of [attendee(3), combined(3)]) {
      expect((await request('event', { cookie })).data.inboxCount).toBe(3);
      expect((await request('letters?mode=inbox', { cookie })).data.letters).toEqual([]);
      expect((await request(`letters/${letters.named.id}`, { cookie })).status).toBe(403);
    }
    for (const cookie of [undefined, operator(), attendee(0)]) expect((await request('event', { cookie })).data.inboxCount).toBe(0);
    reveal(state, OPEN);
    const inbox = await request('letters?mode=inbox', { cookie: attendee(3) }); expect(inbox.data.letters).toHaveLength(3);
    expect(inbox.data.letters.find((letter: { id: string }) => letter.id === letters.named.id)).toMatchObject({ senderName: '실명2', senderVisibility: 'named' });
    for (const letter of [letters.anonymous, letters.legacy]) expect(inbox.data.letters.find((entry: { id: string }) => entry.id === letter.id)).not.toHaveProperty('senderName');
    expect((await request(`letters/${letters.named.id}`, { cookie: attendee(4) })).status).toBe(403);
    state.expired = true;
    expect((await request('event', { cookie: attendee(3) })).data.inboxCount).toBe(0);
    expect((await request('admin', { cookie: operator() })).data).toMatchObject({ letters: [] });
  });

  it('preserves private operator review and moderation while keeping participant counts and the tree private', async () => {
    const state = memory.state!; const letters = seed();
    expect((await request(`admin/letters/${letters.named.id}`, { method: 'PATCH', cookie: privateOperator(), input: { hidden: true } })).status).toBe(200);
    expect((await request(`admin/letters/${letters.named.id}`, { cookie: privateOperator() })).data.letter).toMatchObject({ body: letters.named.body, hidden: true, recipientId: 'private' });
    expect((await request('event', { cookie: attendee(3) })).data).toMatchObject({ inboxCount: 2, stats: { letters: 1 } });
    expect((await request(`admin/letters/${letters.publicLetter.id}`, { method: 'PATCH', cookie: operator(), input: { hidden: true } })).status).toBe(200);
    expect((await request('event')).data).toMatchObject({ ornaments: [], stats: { letters: 0, eligible: 3 } });
  });

  it('keeps private-only authors eligible for exactly one draw ball without putting their letters on the tree', () => {
    const state = memory.state!;
    for (let author = 0; author < 3; author++) { write(state, author, 4); write(state, author, 4); }
    expect(eventView(state, null, false, OPEN)).toMatchObject({ ornaments: [], stats: { letters: 0, eligible: 3 } });
    reveal(state, OPEN); const draw = drawWinners(state, OPEN);
    expect(draw.entrants).toHaveLength(3); expect(new Set(draw.entrants.map(ticket => ticket.id)).size).toBe(3);
    expect(draw.entrants.map(ticket => ticket.id)).toEqual(state.participants.slice(0, 3).map(member => member.ticketId));
  });
});
