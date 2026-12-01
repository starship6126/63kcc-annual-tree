import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eligibleTickets, eraseEvent, eventView, removeLetter, reveal, saveLetter, type State } from '../lib/domain';
import { signSession } from '../lib/security';
import { fixture, OPEN, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, version: 0 }));
vi.mock('../lib/store', async importOriginal => {
  const store = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() { return { state: structuredClone(memory.state!), etag: String(memory.version) }; },
    async write(state: State, etag: string | null) {
      if (etag !== String(memory.version)) throw new Error('Precondition failed');
      memory.state = structuredClone(state); memory.version++;
    },
  };
  return { readState: () => store.readState(adapter), transact: (fn: (state: State) => unknown) => store.transact(fn, adapter) };
});
import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const operator = () => `kcc_admin=${signSession('operator', 'admin')}`;
const attendee = (index = 0) => `kcc_member=${signSession(memory.state!.participants[index].id, 'member')}`;
const combined = (index: number) => `${operator()}; ${attendee(index)}`;
async function request(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; cookie?: string; input?: unknown } = {}) {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET') headers.origin = HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json() };
}
function privateLetter(state: State, author: number, visibility?: 'anonymous' | 'named') {
  return saveLetter(state, state.participants[author].id, {
    body: `PRIVATE-BODY-${author}-${visibility ?? 'legacy'}`, ornament: 'heart', recipientId: state.participants[1].id,
    ...(visibility ? { senderVisibility: visibility } : {}),
  }, undefined, OPEN);
}
function mixedLetters(state: State) {
  const publicLetter = write(state, 0, null, 'PUBLIC-BODY');
  const anonymous = privateLetter(state, 0, 'anonymous');
  const named = privateLetter(state, 2, 'named');
  const legacy = privateLetter(state, 3);
  delete legacy.senderVisibility;
  Object.assign(legacy, { operatorReadable: true, nickname: 'STORED-PRIVATE-NICKNAME', senderName: 'STORED-PRIVATE-SENDER' });
  return { publicLetter, anonymous, named, legacy };
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'ornament-nickname-test-only-secret-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(); memory.version = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('public ornament nickname metadata', () => {
  it('labels a public ornament with the registered nickname without disclosing the author identity', () => {
    const state = memory.state!;
    const letter = write(state, 0);
    const view = eventView(state, null, false, OPEN);
    expect(view.ornaments).toEqual([{ id: letter.id, ornament: 'star', nickname: state.participants[0].nickname }]);
    const metadata = JSON.stringify(view.ornaments);
    for (const value of [state.participants[0].realName, state.participants[0].id, state.participants[0].ticketId, state.participants[0].codeHash]) expect(metadata).not.toContain(value);
  });

  it.each([false, true])('omits all private labels for every viewer when readingOpen=%s', readingOpen => {
    const state = memory.state!;
    const letters = mixedLetters(state);
    if (readingOpen) reveal(state, OPEN);
    const expected = [
      { id: letters.publicLetter.id, ornament: 'star', nickname: state.participants[0].nickname },
      ...[letters.anonymous, letters.named, letters.legacy].map(letter => ({ id: letter.id, ornament: 'heart' })),
    ];
    for (const memberId of [null, ...state.participants.map(member => member.id)]) {
      for (const isAdmin of [false, true]) {
        expect(eventView(state, memberId, isAdmin, OPEN).ornaments).toEqual(expected);
      }
    }
    const metadata = JSON.stringify(eventView(state, null, false, OPEN).ornaments);
    for (const value of ['PRIVATE-BODY', 'STORED-PRIVATE-NICKNAME', 'STORED-PRIVATE-SENDER', '별명2', '별명3', ...state.participants.flatMap(member => [member.realName, member.id, member.ticketId])]) expect(metadata).not.toContain(value);
  });

  it('removes hidden and deleted public ornaments instead of leaving their nicknames behind', () => {
    const state = memory.state!;
    const visible = write(state, 0);
    const hidden = write(state, 2); hidden.hidden = true;
    const deleted = write(state, 3); removeLetter(state, state.participants[3].id, deleted.id, OPEN);
    const ornaments = eventView(state, null, false, OPEN).ornaments;
    expect(ornaments).toEqual([{ id: visible.id, ornament: 'star', nickname: state.participants[0].nickname }]);
    for (const value of [hidden.id, deleted.id, '별명2', '별명3']) expect(JSON.stringify(ornaments)).not.toContain(value);
  });

  it('discloses no nickname after manual expiry even when old records remain in storage', () => {
    const state = memory.state!; mixedLetters(state); state.expired = true;
    for (const isAdmin of [false, true]) {
      const view = eventView(state, state.participants[0].id, isAdmin, OPEN);
      expect(view.ornaments).toEqual([]); expect(view.me).toBeNull();
      expect(view.stats).toEqual({ letters: 0, participants: 0, eligible: 0 });
      expect(JSON.stringify(view)).not.toContain('별명');
    }
  });

  it('ignores input nicknames and uses the authenticated account for new and edited public letters', () => {
    const state = memory.state!;
    const author = state.participants[0];
    const input = { body: 'PUBLIC-BODY', ornament: 'bell', nickname: 'FORGED-NICKNAME', senderName: 'FORGED-NAME', authorId: state.participants[2].id };
    const letter = saveLetter(state, author.id, input, undefined, OPEN);
    expect(eventView(state, null, false, OPEN).ornaments).toEqual([{ id: letter.id, ornament: 'bell', nickname: author.nickname }]);
    saveLetter(state, author.id, { ...input, ornament: 'gift', nickname: state.participants[2].nickname }, letter.id, OPEN);
    expect(eventView(state, null, false, OPEN).ornaments).toEqual([{ id: letter.id, ornament: 'gift', nickname: author.nickname }]);
    expect(letter).not.toHaveProperty('nickname');
  });

  it('rotates a previously public letter ID when made private so its nickname mapping cannot follow it', () => {
    const state = memory.state!;
    const letter = write(state, 0);
    const publicId = letter.id;
    const input = { body: 'CHANGED-BODY', ornament: 'snow', nickname: 'FORGED-NICKNAME' };
    saveLetter(state, state.participants[0].id, { ...input, recipientId: state.participants[1].id, senderVisibility: 'anonymous' }, publicId, OPEN);
    expect(letter.id).not.toBe(publicId);
    expect(eventView(state, null, false, OPEN).ornaments).toEqual([{ id: letter.id, ornament: 'snow' }]);
    saveLetter(state, state.participants[0].id, { ...input, recipientId: null }, letter.id, OPEN);
    expect(eventView(state, null, false, OPEN).ornaments).toEqual([{ id: letter.id, ornament: 'snow', nickname: '별명0' }]);
  });

  it('uses the same nickname on multiple public letters while retaining one draw ticket per account', () => {
    const state = memory.state!;
    const publicLetters = [write(state, 0), write(state, 0), write(state, 0)];
    const privateEntry = privateLetter(state, 0, 'named');
    const view = eventView(state, null, false, OPEN);
    expect(view.ornaments).toEqual([
      ...publicLetters.map(letter => ({ id: letter.id, ornament: 'star', nickname: '별명0' })),
      { id: privateEntry.id, ornament: 'heart' },
    ]);
    expect(view.stats).toMatchObject({ letters: 4, eligible: 1 });
    expect(eligibleTickets(state)).toEqual([{ id: state.participants[0].ticketId, realName: '실명0', nickname: '실명0', ornament: 'star' }]);
  });

  it('omits a label for an orphaned public letter rather than substituting the viewer nickname', () => {
    const state = memory.state!;
    const letter = write(state, 0);
    state.participants.splice(0, 1);
    expect(eventView(state, state.participants[0].id, true, OPEN).ornaments).toEqual([{ id: letter.id, ornament: 'star' }]);
  });
});

describe('ornament nickname metadata in actual API responses', () => {
  it.each([false, true])('only labels public ornaments in event and embedded admin event when readingOpen=%s', async readingOpen => {
    const state = memory.state!;
    const letters = mixedLetters(state);
    if (readingOpen) reveal(state, OPEN);
    const expected = [
      { id: letters.publicLetter.id, ornament: 'star', nickname: '별명0' },
      ...[letters.anonymous, letters.named, letters.legacy].map(letter => ({ id: letter.id, ornament: 'heart' })),
    ];
    for (const cookie of [undefined, attendee(0), attendee(1), attendee(2), attendee(3), operator(), combined(0), combined(1), combined(2), combined(3)]) {
      const result = await request('event', { cookie }); expect(result.status).toBe(200);
      expect(result.data.ornaments).toEqual(expected);
      const metadata = JSON.stringify(result.data.ornaments);
      for (const value of ['PRIVATE-BODY', 'STORED-PRIVATE-NICKNAME', 'STORED-PRIVATE-SENDER', '별명2', '별명3', ...state.participants.flatMap(member => [member.realName, member.id, member.ticketId])]) expect(metadata).not.toContain(value);
    }
    for (const cookie of [operator(), combined(0), combined(1), combined(2), combined(3)]) {
      const result = await request('admin', { cookie }); expect(result.status).toBe(200);
      expect(result.data.event.ornaments).toEqual(expected);
      for (const letter of [letters.anonymous, letters.named, letters.legacy]) {
        const entry = result.data.letters.find((entry: { id: string }) => entry.id === letter.id);
        expect(entry.body).toBe('');
        for (const field of ['nickname', 'senderName', 'senderVisibility', 'authorId']) expect(entry).not.toHaveProperty(field);
      }
    }
  });

  it('ignores forged nicknames and invalidates a public ID when PATCH changes the letter to private', async () => {
    const input = { body: 'API-PUBLIC', ornament: 'bell', recipientId: null, nickname: 'FORGED-API-NICKNAME', authorId: memory.state!.participants[2].id };
    const created = await request('letters', { method: 'POST', cookie: attendee(), input });
    expect(created.status).toBe(201); const id = created.data.letter.id;
    expect((await request('event')).data.ornaments).toEqual([{ id, ornament: 'bell', nickname: '별명0' }]);
    const changed = await request(`letters/${id}`, { method: 'PATCH', cookie: attendee(), input: { ...input, recipientId: memory.state!.participants[1].id, senderVisibility: 'named', nickname: 'ANOTHER-FORGED-NICKNAME' } });
    expect(changed.status).toBe(200);
    const own = await request('letters?mode=mine', { cookie: attendee() }); expect(own.status).toBe(200);
    const privateId = own.data.letters[0].id;
    expect(privateId).not.toBe(id);
    for (const cookie of [attendee(), attendee(1), combined(0), combined(1), combined(2)]) expect((await request(`letters/${id}`, { cookie })).status).toBe(404);
    for (const cookie of [undefined, attendee(), attendee(1), operator(), combined(0), combined(1)]) expect((await request('event', { cookie })).data.ornaments).toEqual([{ id: privateId, ornament: 'bell' }]);
    expect((await request(`letters/${privateId}`, { cookie: attendee(1) })).status).toBe(403);
    reveal(memory.state!, OPEN);
    for (const cookie of [attendee(1), combined(1)]) {
      const received = await request(`letters/${privateId}`, { cookie }); expect(received.status).toBe(200);
      expect(received.data.letter).toMatchObject({ body: 'API-PUBLIC', senderVisibility: 'named', senderName: '실명0' });
      expect(received.data.letter).not.toHaveProperty('nickname');
      expect((await request(`letters/${id}`, { cookie })).status).toBe(404);
    }
  });

  it('retains named and anonymous sender rules in own, inbox and detail responses without adding nickname labels', async () => {
    const state = memory.state!;
    const publicLetter = write(state, 0);
    const named = privateLetter(state, 0, 'named');
    const anonymous = privateLetter(state, 0, 'anonymous');
    const legacy = privateLetter(state, 0); delete legacy.senderVisibility;
    Object.assign(legacy, { operatorReadable: true, nickname: 'LEGACY-NICKNAME', senderName: 'LEGACY-FORGED-NAME' });
    for (const cookie of [attendee(1), combined(1)]) {
      expect((await request(`letters/${named.id}`, { cookie })).status).toBe(403);
      expect((await request('letters?mode=inbox', { cookie })).data.letters).toEqual([]);
    }
    const own = await request('letters?mode=mine', { cookie: combined(0) }); expect(own.status).toBe(200);
    expect(own.data.letters).toHaveLength(4);
    for (const entry of own.data.letters) expect(entry).not.toHaveProperty('nickname');
    expect(own.data.letters.find((entry: { id: string }) => entry.id === named.id)).toMatchObject({ senderVisibility: 'named', senderName: '실명0' });
    reveal(state, OPEN);
    for (const cookie of [attendee(1), combined(1)]) {
      const inbox = await request('letters?mode=inbox', { cookie }); expect(inbox.status).toBe(200);
      expect(inbox.data.letters).toHaveLength(3);
      for (const letter of [named, anonymous, legacy]) {
        const detail = await request(`letters/${letter.id}`, { cookie }); expect(detail.status).toBe(200);
        const entry = inbox.data.letters.find((entry: { id: string }) => entry.id === letter.id);
        for (const value of [detail.data.letter, entry]) {
          expect(value).not.toHaveProperty('nickname'); expect(value).not.toHaveProperty('authorId');
          expect(value.recipientId).toBe('private');
          if (letter.id === named.id) expect(value).toMatchObject({ senderVisibility: 'named', senderName: '실명0' });
          else { expect(value.senderVisibility).toBe('anonymous'); expect(value).not.toHaveProperty('senderName'); }
        }
      }
      const publicDetail = await request(`letters/${publicLetter.id}`, { cookie }); expect(publicDetail.status).toBe(200);
      for (const field of ['nickname', 'senderName', 'senderVisibility', 'authorId']) expect(publicDetail.data.letter).not.toHaveProperty(field);
    }
    expect((await request(`letters/${named.id}`, { cookie: operator() })).status).toBe(401);
    expect((await request(`letters/${named.id}`, { cookie: combined(2) })).status).toBe(403);
  });

  it('excludes hidden, deleted and manually erased labels from event responses', async () => {
    const state = memory.state!;
    const visible = write(state, 0);
    const hidden = write(state, 2); hidden.hidden = true;
    const deleted = write(state, 3);
    expect((await request(`letters/${deleted.id}`, { method: 'DELETE', cookie: attendee(3) })).status).toBe(200);
    expect((await request('event')).data.ornaments).toEqual([{ id: visible.id, ornament: 'star', nickname: '별명0' }]);
    eraseEvent(memory.state!);
    for (const cookie of [undefined, operator()]) {
      const result = await request('event', { cookie }); expect(result.status).toBe(200);
      expect(result.data.ornaments).toEqual([]); expect(result.data.me).toBeNull();
      expect(JSON.stringify(result.data)).not.toContain('별명');
    }
    const admin = await request('admin', { cookie: operator() });
    expect(admin.data.event.ornaments).toEqual([]); expect(admin.data.letters).toEqual([]); expect(admin.data.participants).toEqual([]);
  });
});
