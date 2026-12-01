import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reveal, saveLetter, type State } from '../lib/domain';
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
const unlocked = (cookie = operator()) => `${cookie}; kcc_private_admin=${signSession('operator', 'private-admin')}`;
const attendee = (index = 0) => `kcc_member=${signSession(memory.state!.participants[index].id, 'member')}`;
const combined = (index: number) => `${operator()}; ${attendee(index)}`;
async function request(path: string, options: { method?: 'GET' | 'PATCH'; cookie?: string; input?: unknown } = {}) {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET') headers.origin = HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json(), response };
}
function privateLetter() {
  const state = memory.state!;
  const letter = saveLetter(state, state.participants[0].id, {
    body: 'MODERATION-PRIVATE-BODY', ornament: 'heart', recipientId: state.participants[1].id, senderVisibility: 'named',
  }, undefined, OPEN);
  Object.assign(letter, { operatorReadable: true, senderName: 'STORED-FORGED-NAME', recipientName: 'STORED-FORGED-RECIPIENT', nickname: 'STORED-FORGED-NICKNAME' });
  return letter;
}
const preview = (id: string, cookie = unlocked()) => request(`admin/letters/${id}`, { cookie });
function expectPrivateHeaders(response: Response) {
  expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
  expect(response.headers.get('vary')).toBe('Cookie');
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'admin-preview-test-only-secret-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(); memory.version = 0; memory.reads = 0; memory.writes = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('explicit single-letter operator moderation preview', () => {
  it.each([
    { readingOpen: false, hidden: false }, { readingOpen: true, hidden: false },
    { readingOpen: false, hidden: true }, { readingOpen: true, hidden: true },
  ])('allows an unlocked operator one private body with readingOpen=$readingOpen hidden=$hidden', async ({ readingOpen, hidden }) => {
    const state = memory.state!; const letter = privateLetter(); letter.hidden = hidden;
    if (readingOpen) reveal(state, OPEN);
    for (const cookie of [operator(), combined(0), combined(1), combined(2)]) {
      const result = await preview(letter.id, unlocked(cookie));
      expect(result.status).toBe(200);
      expect(result.data).toEqual({ letter: { id: letter.id, body: letter.body, ornament: 'heart', recipientId: 'private', createdAt: letter.createdAt, hidden, senderVisibility: 'named' } });
      expectPrivateHeaders(result.response);
      const text = JSON.stringify(result.data);
      for (const value of ['senderName', 'authorId', 'nickname', 'operatorReadable', 'STORED-FORGED', ...state.participants.flatMap(member => [member.id, member.ticketId, member.realName, member.nickname])]) expect(text).not.toContain(value);
    }
    expect(memory.writes).toBe(0); expect(memory.state).toEqual(state);
    const adminList = await request('admin', { cookie: operator() });
    expect(adminList.data.letters).toEqual([]);
    expect(JSON.stringify(adminList.data)).not.toContain(letter.id);
    expect((await request('admin', { cookie: unlocked() })).data.letters).toEqual([]);
    const privateList = await request('admin/private/letters', { cookie: unlocked() });
    const entry = privateList.data.letters.find((entry: { id: string }) => entry.id === letter.id);
    expect(entry.body).toBe('');
    expect(entry).toMatchObject({ senderName: state.participants[0].realName, recipientName: state.participants[1].realName, recipientId: 'private', senderVisibility: 'named' });
    for (const field of ['authorId', 'nickname', 'operatorReadable']) expect(entry).not.toHaveProperty(field);
    expect(JSON.stringify(entry)).not.toContain('STORED-FORGED');
  });

  it('requires the actual operator session before reading state, regardless of member identity', async () => {
    const letter = privateLetter();
    const cookies = [
      undefined, attendee(0), attendee(1), attendee(2),
      `kcc_admin=${signSession('operator', 'member')}`,
      `kcc_admin=${signSession(memory.state!.participants[0].id, 'admin')}`,
      `kcc_admin=${signSession('operator', 'admin', OPEN - 24 * 60 * 60 * 1000 - 1)}`,
      'kcc_admin=tampered-session',
      `kcc_private_admin=${signSession('operator', 'private-admin')}`,
    ];
    for (const cookie of cookies) {
      const result = await request(`admin/letters/${letter.id}`, { cookie });
      expect(result.status).toBe(401); expectPrivateHeaders(result.response);
      expect(JSON.stringify(result.data)).not.toContain(letter.body);
    }
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
  });

  it('keeps participant authorization and public/event/list redaction unchanged after a preview', async () => {
    const state = memory.state!; const letter = privateLetter();
    expect((await preview(letter.id)).status).toBe(200);
    expect((await request(`letters/${letter.id}`, { cookie: operator() })).status).toBe(401);
    expect((await request(`letters/${letter.id}`, { cookie: attendee(1) })).status).toBe(403);
    expect((await request(`letters/${letter.id}`, { cookie: combined(2) })).status).toBe(403);
    reveal(state, OPEN);
    expect((await request(`letters/${letter.id}`, { cookie: attendee(1) })).data.letter).toMatchObject({ body: letter.body, senderName: '실명0' });
    expect((await request(`letters/${letter.id}`, { cookie: combined(2) })).status).toBe(403);
    for (const cookie of [undefined, attendee(2), operator(), combined(2)]) {
      const event = await request('event', { cookie }); expect(event.status).toBe(200);
      expect(JSON.stringify(event.data)).not.toContain(letter.body);
    }
    for (const cookie of [attendee(2), operator(), combined(2)]) {
      expect((await request('letters?mode=public', { cookie })).data.letters).toEqual([]);
    }
    expect((await request('letters?mode=inbox', { cookie: combined(2) })).data.letters).toEqual([]);
    expect((await request('admin', { cookie: operator() })).data.letters).toEqual([]);
    expect((await request('admin/private/letters', { cookie: unlocked() })).data.letters[0].body).toBe('');
  });

  it('lets operators inspect hidden content while participant detail stays unavailable', async () => {
    const letter = privateLetter();
    const changed = await request(`admin/letters/${letter.id}`, { method: 'PATCH', cookie: unlocked(), input: { hidden: true } });
    expect(changed.status).toBe(200);
    expect((await preview(letter.id)).data.letter).toMatchObject({ body: letter.body, hidden: true });
    reveal(memory.state!, OPEN);
    for (const cookie of [attendee(0), attendee(1), combined(0), combined(1)]) expect((await request(`letters/${letter.id}`, { cookie })).status).toBe(404);
    expect((await request('event')).data.ornaments).toEqual([]);
  });

  it('returns 404 for missing letters and 410 after manual expiry, with private cache headers', async () => {
    const letter = privateLetter();
    const missing = await preview('missing-letter'); expect(missing.status).toBe(404); expectPrivateHeaders(missing.response);
    memory.state!.expired = true;
    const expired = await preview(letter.id); expect(expired.status).toBe(410); expectPrivateHeaders(expired.response);
    expect(JSON.stringify(expired.data)).not.toContain(letter.body);
    expect((await request(`admin/letters/${letter.id}`, { cookie: attendee() })).status).toBe(401);
  });

  it('previews only the requested public letter without adding a bulk body endpoint', async () => {
    const state = memory.state!;
    const publicLetter = write(state, 0, null, 'ONE-PUBLIC-BODY');
    const second = privateLetter();
    const result = await preview(publicLetter.id, operator());
    expect(result.data).toEqual({ letter: { id: publicLetter.id, body: publicLetter.body, ornament: 'star', recipientId: null, createdAt: publicLetter.createdAt, hidden: false } });
    expect(JSON.stringify(result.data)).not.toContain(second.body);
    const adminList = await request('admin', { cookie: operator() });
    const publicEntry = adminList.data.letters.find((entry: { id: string }) => entry.id === publicLetter.id);
    expect(publicEntry.body).toBe(publicLetter.body);
    for (const field of ['senderName', 'recipientName', 'authorId']) expect(publicEntry).not.toHaveProperty(field);
    for (const path of ['admin/letters', 'admin/letters?mode=all', `admin/letters/${publicLetter.id}/all`]) {
      const bulk = await request(path, { cookie: operator() });
      expect(bulk.status).toBe(404); expect(JSON.stringify(bulk.data)).not.toContain(second.body);
    }
  });

  it('requires a fresh private scope for private review and moderation while public controls remain available', async () => {
    const state = memory.state!; const letter = privateLetter(); const publicLetter = write(state, 2);
    const before = structuredClone(state);
    const expiredScope = `${operator()}; kcc_private_admin=${signSession('operator', 'private-admin', OPEN - 15 * 60_000 - 1)}`;
    const wrongScope = `${operator()}; kcc_private_admin=${signSession('operator', 'admin')}`;
    for (const cookie of [operator(), combined(0), combined(1), combined(2), expiredScope, wrongScope]) {
      expect((await preview(letter.id, cookie)).status).toBe(403);
      expect((await request('admin/private/letters', { cookie })).status).toBe(403);
      expect((await request(`admin/letters/${letter.id}`, { method: 'PATCH', cookie, input: { hidden: true } })).status).toBe(403);
    }
    const scopeOnly = `kcc_private_admin=${signSession('operator', 'private-admin')}`;
    expect((await request('admin/private/letters', { cookie: scopeOnly })).status).toBe(401);
    expect((await request(`admin/letters/${letter.id}`, { method: 'PATCH', cookie: scopeOnly, input: { hidden: true } })).status).toBe(401);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    expect((await preview(publicLetter.id, operator())).status).toBe(200);
    expect((await request(`admin/letters/${publicLetter.id}`, { method: 'PATCH', cookie: operator(), input: { hidden: true } })).status).toBe(200);
    expect((await preview(letter.id, unlocked())).status).toBe(200);
  });
});
