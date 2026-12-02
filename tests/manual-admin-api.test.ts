import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../lib/domain';
import { initialState } from '../lib/domain';
import { signSession } from '../lib/security';
import { fixture, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, version: 0, writes: 0, scheduled: vi.fn() }));
vi.mock('../lib/store', async importOriginal => {
  const store = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() { return { state: structuredClone(memory.state!), etag: String(memory.version) }; },
    async write(state: State, etag: string | null) {
      if (etag !== String(memory.version)) throw new Error('Precondition failed');
      memory.state = structuredClone(state); memory.version++; memory.writes++;
    },
  };
  return { readState: () => store.readState(adapter), transact: (fn: (state: State) => unknown) => store.transact(fn, adapter) };
});
vi.mock('workflow/api', () => ({ start: memory.scheduled }));
vi.mock('../workflows/retire-event', () => ({ retireEvent: vi.fn() }));
import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const operator = () => `kcc_admin=${signSession('operator', 'admin')}`;
const unlocked = () => `${operator()}; kcc_private_admin=${signSession('operator', 'private-admin')}`;
const attendee = (index = 0) => `kcc_member=${signSession(memory.state!.participants[index].id, 'member')}`;
async function request(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; cookie?: string; input?: unknown; origin?: string | null; authorization?: string } = {}) {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.authorization) headers.authorization = options.authorization;
  if (method !== 'GET' && options.origin !== null) headers.origin = options.origin || HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, body: await response.json(), response };
}
const settings = (input: unknown) => request('admin/settings', { method: 'PATCH', cookie: operator(), input });
const letter = (body: string, extra: Record<string, unknown> = {}) => request('letters', { method: 'POST', cookie: attendee(), input: { body, ornament: 'heart', ...extra } });

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'manual-api-test-only-secret-at-least-32-characters');
  vi.stubEnv('ADMIN_KEY', 'disposable-operator-key'); vi.stubEnv('CRON_SECRET', 'disposable-cron-key');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
  memory.state = fixture(); memory.version = 0; memory.writes = 0; memory.scheduled.mockClear();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('manual organizer controls through actual route transactions', () => {
  it('starts writing now on December 1 with no expiration deadline', async () => {
    const event = await request('event');
    expect(event.status).toBe(200);
    expect(event.body).toMatchObject({ phase: 'writing', writingOpen: true, readingOpen: false, expiresAt: null });
    expect((await letter('지금남기는편지')).status).toBe(201);
  });

  it('denies unauthorized, member and cross-origin settings writes without changing stored state', async () => {
    const before = structuredClone(memory.state);
    for (const cookie of [undefined, attendee()]) expect((await request('admin/settings', { method: 'PATCH', cookie, input: { writingOpen: false } })).status).toBe(401);
    for (const origin of [null, 'https://attacker.example']) expect((await request('admin/settings', { method: 'PATCH', cookie: operator(), origin, input: { writingOpen: false } })).status).toBe(403);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
  });

  it('requires an explicit boolean setting instead of accepting empty or coerced values', async () => {
    for (const input of [{}, { writingOpen: 'false' }, { readingOpen: 0 }, { writingOpen: false, readingOpen: null }]) expect((await settings(input)).status).toBe(400);
    expect(memory.writes).toBe(0); expect(memory.state!.writingOpen).toBe(true);
  });

  it('binds writing close/reopen and reading open to letter creation and inbox permissions', async () => {
    expect((await settings({ writingOpen: false })).body.event.writingOpen).toBe(false);
    expect((await letter('닫혔을때시도')).status).toBe(403);
    expect((await settings({ writingOpen: true })).status).toBe(200);
    const publicLetter = await letter('전체공개본문'); expect(publicLetter.status).toBe(201);
    const privateLetter = await letter('지정수신자본문', { recipientId: memory.state!.participants[1].id });
    expect(privateLetter.status).toBe(201);
    const opened = await settings({ readingOpen: true });
    expect(opened.body.event).toMatchObject({ writingOpen: false, readingOpen: true, phase: 'revealed', expiresAt: null });
    expect((await request('letters?mode=public', { cookie: attendee(2) })).body.letters.map((entry: { body: string }) => entry.body)).toEqual(['전체공개본문']);
    expect((await request('letters?mode=inbox', { cookie: attendee(1) })).body.letters.map((entry: { body: string }) => entry.body)).toEqual(['지정수신자본문']);
    expect((await letter('공개후작성차단')).status).toBe(403);
  });

  it('closes recipient/public reading while keeping the author preview available', async () => {
    const privateLetter = write(memory.state!, 0, 1); write(memory.state!, 0);
    await settings({ readingOpen: true });
    const timestamp = memory.state!.revealedAt;
    const closed = await settings({ readingOpen: false });
    expect(closed.body.event).toMatchObject({ phase: 'closed', readingOpen: false });
    expect(memory.state!.revealedAt).toBe(timestamp);
    expect((await request('letters?mode=public', { cookie: attendee(2) })).body.letters).toEqual([]);
    expect((await request('letters?mode=public', { cookie: operator() })).body.letters).toEqual([]);
    expect((await request(`letters/${privateLetter.id}`, { cookie: attendee(1) })).status).toBe(403);
    expect((await request(`letters/${privateLetter.id}`, { cookie: attendee() })).status).toBe(200);
  });

  it('starts an operator draw independently from writing and reading while preserving both settings', async () => {
    for (let index = 0; index < 3; index++) write(memory.state!, index);
    await settings({ readingOpen: true });
    expect((await settings({ writingOpen: true })).body.event).toMatchObject({ phase: 'revealed', writingOpen: true, readingOpen: true });
    const before = { writingOpen: memory.state!.writingOpen, readingOpen: memory.state!.readingOpen, revealedAt: memory.state!.revealedAt };
    const drawn = await request('admin/draw', { method: 'POST', cookie: operator() }); expect(drawn.status).toBe(200);
    expect(memory.state).toMatchObject(before);
    expect((await letter('추가작성가능')).status).toBe(201);
    await settings({ writingOpen: false });
    expect((await request('admin/draw', { method: 'POST', cookie: operator() })).body).toEqual(drawn.body);
    await settings({ writingOpen: true, readingOpen: false });
    expect((await request('admin/draw', { method: 'POST', cookie: operator() })).body).toEqual(drawn.body);
  });

  it('reveals without a calendar gate or cleanup schedule and keeps data after the former deadline', async () => {
    write(memory.state!);
    const revealed = await request('admin/reveal', { method: 'POST', cookie: operator() });
    expect(revealed.status).toBe(200); expect(revealed.body.expiresAt).toBeNull();
    expect(memory.scheduled).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2027-12-01T10:00:00Z'));
    const event = await request('event');
    expect(event.body).toMatchObject({ phase: 'revealed', readingOpen: true, expiresAt: null, stats: { letters: 1, participants: 4 } });
    const cleanup = await request('cron/cleanup', { authorization: 'Bearer disposable-cron-key' });
    expect(cleanup.body).toEqual({ ok: true, automaticCleanup: false }); expect(memory.state!.letters).toHaveLength(1);
  });

  it('recovers registered accounts after refresh while retired code endpoints cannot alter admission', async () => {
    memory.state = initialState();
    const joined = await request('auth/register', { method: 'POST', input: { realName: '김참여', nickname: '따뜻한별', password: '1', passwordConfirm: '1' } });
    expect(joined.status).toBe(200);
    const first = await request('admin', { cookie: operator() }); const refreshed = await request('admin', { cookie: operator() });
    expect(refreshed.body.participants).toEqual(first.body.participants);
    expect(first.body.participants).toEqual([{ id: memory.state!.participants[0].ticketId, realName: '김참여', nickname: '따뜻한별', attendsParty: false, passwordSet: true }]);
    for (const key of ['codeStats', 'participationCodes', 'passwordHash', 'sessionToken']) expect(first.body).not.toHaveProperty(key);
    const before = structuredClone(memory.state);
    expect((await request('admin/codes', { method: 'POST', cookie: operator(), input: { count: 3 } })).status).toBe(410);
    expect((await request('admin/codes', { method: 'DELETE' })).status).toBe(401);
    expect((await request('admin/codes', { method: 'DELETE', cookie: operator() })).status).toBe(410);
    expect((await request('auth', { method: 'POST', input: { code: 'ABC12' } })).status).toBe(410);
    expect(memory.state).toEqual(before);
    const loggedIn = await request('auth/login', { method: 'POST', input: { nickname: '따뜻한별', password: '1' } });
    expect(loggedIn.status).toBe(200); expect(loggedIn.body.me.id).toBe(joined.body.me.id);
  });

  it('requires operator authentication, origin and exact confirmation before erasing all event data', async () => {
    write(memory.state!, 0, 1); const participantCookie = attendee();
    const before = structuredClone(memory.state);
    for (const cookie of [undefined, participantCookie]) expect((await request('admin/data', { method: 'DELETE', cookie, input: { confirm: '전체 자료 삭제' } })).status).toBe(401);
    expect((await request('admin/data', { method: 'DELETE', cookie: operator(), origin: 'https://attacker.example', input: { confirm: '전체 자료 삭제' } })).status).toBe(403);
    for (const confirm of [undefined, true, '삭제', '전체 자료 삭제 ']) expect((await request('admin/data', { method: 'DELETE', cookie: operator(), input: { confirm } })).status).toBe(400);
    expect(memory.state).toEqual(before);
    expect((await request('admin/data', { method: 'DELETE', cookie: operator(), input: { confirm: '전체 자료 삭제' } })).status).toBe(200);
    expect(memory.state).toMatchObject({ expired: true, writingOpen: false, readingOpen: false, participants: [], codes: [], letters: [], draw: null, attempts: [] });
    const admin = await request('admin', { cookie: operator() });
    expect(admin.body).toMatchObject({ event: { phase: 'expired', expiresAt: null, passwordSetupRequired: false }, participants: [], letters: [] });
    expect((await request('letters?mode=mine', { cookie: participantCookie })).status).toBe(410);
  });

  it('keeps private bodies redacted in management lists, including old operator-readable records', async () => {
    const recipientId = memory.state!.participants[1].id;
    const created = await letter('수신자전용개인본문', { recipientId, senderVisibility: 'named' }); expect(created.status).toBe(201);
    const legacy = write(memory.state!, 0, 1, '기존보호개인본문'); Object.assign(legacy, { operatorReadable: true });
    await letter('공개전전체본문');
    const ordinary = await request('admin', { cookie: operator() });
    expect(ordinary.body.letters).toHaveLength(1);
    expect(ordinary.body.letters[0].body).toBe('공개전전체본문');
    for (const id of [created.body.letter.id, legacy.id]) expect(JSON.stringify(ordinary.body)).not.toContain(id);
    expect((await request('admin/private/letters', { cookie: operator() })).status).toBe(403);
    const before = await request('admin/private/letters', { cookie: unlocked() });
    expect(before.body.letters).toHaveLength(2);
    expect(before.body.letters.every((entry: { recipientId: string }) => entry.recipientId === 'private')).toBe(true);
    for (const id of [created.body.letter.id, legacy.id]) {
      const entry = before.body.letters.find((entry: { id: string }) => entry.id === id);
      expect(entry.body).toBe('');
      expect(entry).toMatchObject({ senderName: '실명0', recipientName: '실명1', recipientId: 'private', senderVisibility: id === created.body.letter.id ? 'named' : 'anonymous' });
      for (const key of ['operatorReadable', 'authorId']) expect(entry).not.toHaveProperty(key);
    }
    expect(before.body.letters.some((entry: { body: string }) => entry.body === '공개전전체본문')).toBe(false);
    expect((await request(`letters/${created.body.letter.id}`, { cookie: attendee(1) })).status).toBe(403);
    expect((await request('letters?mode=public', { cookie: operator() })).body.letters).toEqual([]);
    await settings({ readingOpen: true });
    const after = await request('admin/private/letters', { cookie: unlocked() });
    for (const id of [created.body.letter.id, legacy.id]) expect(after.body.letters.find((entry: { id: string }) => entry.id === id).body).toBe('');
    expect((await request(`letters/${created.body.letter.id}`, { cookie: attendee(1) })).body.letter).toMatchObject({ body: '수신자전용개인본문', senderVisibility: 'named', senderName: '실명0' });
  });

  it('keeps public event metadata free of credentials, real names and private body/mapping fields', async () => {
    memory.state!.codes.push({ hash: 'private-code-hash', encryptedCode: 'private-encrypted-code', claimedBy: null });
    Object.assign(memory.state!.participants[2], { passwordHash: 'private-password-hash', sessionToken: 'private-session-token' });
    await letter('공개금지개인본문', { recipientId: memory.state!.participants[1].id });
    const event = await request('event'); const serialized = JSON.stringify(event.body);
    expect(event.body.me).toBeNull();
    for (const key of ['participationCodes', 'codeStats', 'codes', 'claimedBy', 'encryptedCode', 'codeHash', 'authorId', 'recipientId', 'operatorReadable', 'passwordHash', 'sessionToken']) expect(event.body).not.toHaveProperty(key);
    for (const text of ['private-code-hash', 'private-encrypted-code', 'private-password-hash', 'private-session-token', '실명0', '실명1', '별명0', '공개금지개인본문', 'claimedBy', 'codeHash', 'authorId', 'recipientId', 'operatorReadable']) expect(serialized).not.toContain(text);
  });
});
