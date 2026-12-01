import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseEvent, reveal, type State } from '../lib/domain';
import { digest, encryptCode, readSession, signSession } from '../lib/security';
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
const scope = (now = Date.now()) => `kcc_private_admin=${signSession('operator', 'private-admin', now)}`;
const unlocked = () => `${operator()}; ${scope()}`;
async function request(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; cookie?: string; input?: unknown; origin?: string | null } = {}) {
  const method = options.method ?? 'GET'; const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET' && options.origin !== null) headers.origin = options.origin ?? HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  const bytes = new Uint8Array(await response.arrayBuffer()); const text = Buffer.from(bytes).toString('utf8');
  return { status: response.status, data: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : null, response, text, bytes };
}
const unlock = (input: unknown = { pin: '1040' }) => request('admin/private/unlock', { method: 'POST', cookie: operator(), input });
function seed() {
  const state = memory.state!;
  const publicLetter = write(state, 0, null, 'PUBLIC-BODY');
  const privateLetter = write(state, 1, 2, 'PRIVATE-BODY');
  const hidden = write(state, 0, 2, 'HIDDEN-PRIVATE-BODY'); hidden.hidden = true;
  Object.assign(privateLetter, { senderName: 'FORGED-STORED-NAME', recipientName: 'FORGED-STORED-RECIPIENT' });
  return { publicLetter, privateLetter, hidden };
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'private-scope-test-only-secret-at-least-32-characters');
  vi.stubEnv('ADMIN_KEY', 'scope-test-operator-key');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(); memory.version = 0; memory.reads = 0; memory.writes = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('short-lived private management scope', () => {
  it.each([false, true])('keeps the default admin response public-only with full public bodies when readingOpen=%s', async readingOpen => {
    const state = memory.state!; const letters = seed(); if (readingOpen) reveal(state, OPEN);
    for (const cookie of [operator(), unlocked()]) {
      const result = await request('admin', { cookie }); expect(result.status).toBe(200);
      expect(result.data.letters).toEqual([{ id: letters.publicLetter.id, body: 'PUBLIC-BODY', ornament: 'star', recipientId: null, hidden: false, createdAt: letters.publicLetter.createdAt }]);
      expect(result.data).not.toHaveProperty('privateLetterCount');
      for (const field of ['senderName', 'recipientName', 'authorId']) expect(result.data.letters[0]).not.toHaveProperty(field);
      for (const letter of [letters.privateLetter, letters.hidden]) for (const value of [letter.id, letter.body]) expect(result.text).not.toContain(value);
    }
  });

  it('unlocks only after the exact PIN and emits a scoped production cookie with the same fifteen-minute response deadline', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const pin of [undefined, null, 1040, '1040 ', 'wrong']) {
      const wrong = await unlock({ pin }); expect(wrong.status).toBe(403); expect(wrong.response.cookies.get('kcc_private_admin')).toBeUndefined();
    }
    const result = await unlock(); expect(result.status).toBe(200);
    expect(result.data).toEqual({ unlocked: true, expiresAt: new Date(OPEN + 15 * 60_000).toISOString() });
    const cookie = result.response.cookies.get('kcc_private_admin')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'strict', secure: true, path: '/api/admin', maxAge: 900 });
    expect(readSession(cookie.value, 'private-admin', OPEN)).toBe('operator');
    expect(readSession(cookie.value, 'admin', OPEN)).toBeNull();
    expect(readSession(cookie.value, 'member', OPEN)).toBeNull();
  });

  it('requires operator authentication and same origin before any unlock or lock state access', async () => {
    for (const method of ['POST', 'DELETE'] as const) {
      for (const cookie of [undefined, attendee(), scope()]) expect((await request('admin/private/unlock', { method, cookie, input: { pin: '1040' } })).status).toBe(401);
      for (const origin of [null, 'https://attacker.example']) expect((await request('admin/private/unlock', { method, cookie: operator(), origin, input: { pin: '1040' } })).status).toBe(403);
    }
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
  });

  it('rejects missing, forged, cross-role, expired or standalone private scopes before loading private lists', async () => {
    seed();
    for (const cookie of [undefined, attendee(), scope()]) expect((await request('admin/private/letters', { cookie })).status).toBe(401);
    const badScopes = ['', `kcc_private_admin=${signSession('operator', 'admin')}`, `kcc_private_admin=${signSession('operator', 'member')}`, `kcc_private_admin=${signSession('someone', 'private-admin')}`, 'kcc_private_admin=tampered', scope(OPEN - 15 * 60_000)];
    for (const token of badScopes) expect((await request('admin/private/letters', { cookie: `${operator()}; ${token}` })).status).toBe(403);
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
  });

  it('returns only redacted private summaries after unlock and derives both names without actual account IDs', async () => {
    const state = memory.state!; const letters = seed();
    const result = await request('admin/private/letters', { cookie: unlocked() }); expect(result.status).toBe(200);
    expect(result.data.letters).toEqual([letters.privateLetter, letters.hidden].map(letter => ({ id: letter.id, body: '', ornament: 'star', recipientId: 'private', createdAt: letter.createdAt, hidden: letter.hidden, senderVisibility: 'anonymous',
      senderName: state.participants.find(member => member.id === letter.authorId)!.realName, recipientName: state.participants[2].realName })));
    for (const value of [letters.publicLetter.id, letters.privateLetter.body, letters.hidden.body, 'FORGED-STORED', ...state.participants.map(member => member.id)]) expect(result.text).not.toContain(value);
    expect(result.response.headers.get('cache-control')).toBe('private, no-store, max-age=0'); expect(result.response.headers.get('vary')).toBe('Cookie');
    expect(memory.writes).toBe(0);
  });

  it.each([undefined, 'anonymous', 'named', 'unexpected', null])('reports the explicit private sender choice %j and treats missing or invalid legacy choices as anonymous', async senderVisibility => {
    const state = memory.state!; const letter = write(state, 0, 1, 'VISIBILITY-PRIVATE-BODY');
    Object.assign(letter, { senderVisibility, senderName: 'FORGED-NAME' });
    const expected = senderVisibility === 'named' ? 'named' : 'anonymous';
    const summary = await request('admin/private/letters', { cookie: unlocked() });
    expect(summary.status).toBe(200);
    expect(summary.data.letters).toEqual([{ id: letter.id, body: '', ornament: 'star', recipientId: 'private', hidden: false, createdAt: letter.createdAt,
      senderVisibility: expected, senderName: state.participants[0].realName, recipientName: state.participants[1].realName }]);
    const preview = await request(`admin/letters/${letter.id}`, { cookie: unlocked() });
    expect(preview.data.letter).toMatchObject({ body: 'VISIBILITY-PRIVATE-BODY', senderVisibility: expected });
    for (const value of [state.participants[0].id, state.participants[1].id, 'authorId', 'FORGED-NAME']) {
      expect(summary.text).not.toContain(value); expect(preview.text).not.toContain(value);
    }
    expect(summary.text).not.toContain('VISIBILITY-PRIVATE-BODY');
    const ordinary = await request('admin', { cookie: operator() });
    expect(ordinary.text).not.toContain(letter.id); expect(ordinary.data.letters).toEqual([]);
    expect((await request('admin/private/letters', { cookie: operator() })).status).toBe(403);
    expect((await request(`admin/letters/${letter.id}`, { cookie: operator() })).status).toBe(403);
  });

  it('gates private body preview and moderation on scope while leaving public management unchanged', async () => {
    const state = memory.state!; const letters = seed(); const before = structuredClone(state);
    expect((await request(`admin/letters/${letters.privateLetter.id}`, { cookie: operator() })).status).toBe(403);
    expect((await request(`admin/letters/${letters.privateLetter.id}`, { method: 'PATCH', cookie: operator(), input: { hidden: true } })).status).toBe(403);
    expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
    expect((await request(`admin/letters/${letters.publicLetter.id}`, { cookie: operator() })).data.letter.body).toBe('PUBLIC-BODY');
    const privatePreview = await request(`admin/letters/${letters.hidden.id}`, { cookie: unlocked() }); expect(privatePreview.status).toBe(200);
    expect(privatePreview.data.letter).toEqual({ id: letters.hidden.id, body: letters.hidden.body, ornament: 'star', recipientId: 'private', createdAt: letters.hidden.createdAt, hidden: true, senderVisibility: 'anonymous' });
    expect((await request(`admin/letters/${letters.privateLetter.id}`, { method: 'PATCH', cookie: unlocked(), input: { hidden: true } })).status).toBe(200);
    expect((await request(`admin/letters/${letters.publicLetter.id}`, { method: 'PATCH', cookie: operator(), input: { hidden: true } })).status).toBe(200);
  });

  it('expires at the exact fifteen-minute boundary while the operator session remains valid', async () => {
    seed(); const cookie = unlocked();
    vi.setSystemTime(OPEN + 15 * 60_000 - 1); expect((await request('admin/private/letters', { cookie })).status).toBe(200);
    vi.setSystemTime(OPEN + 15 * 60_000); expect((await request('admin/private/letters', { cookie })).status).toBe(403);
    expect((await request('admin', { cookie })).status).toBe(200);
  });

  it('clears the private cookie on explicit lock and operator logout using its original path', async () => {
    const locked = await request('admin/private/unlock', { method: 'DELETE', cookie: unlocked() }); expect(locked.status).toBe(200);
    expect(locked.data).toEqual({ unlocked: false }); expect(locked.response.cookies.get('kcc_private_admin')).toMatchObject({ value: '', path: '/api/admin', maxAge: 0, httpOnly: true });
    const logout = await request('admin/login', { method: 'DELETE', cookie: unlocked() }); expect(logout.status).toBe(200);
    expect(logout.response.cookies.get('kcc_admin')).toMatchObject({ value: '', path: '/', maxAge: 0 });
    expect(logout.response.cookies.get('kcc_private_admin')).toMatchObject({ value: '', path: '/api/admin', maxAge: 0 });
    const login = await request('admin/login', { method: 'POST', cookie: unlocked(), input: { key: 'scope-test-operator-key' } }); expect(login.status).toBe(200);
    expect(login.response.cookies.get('kcc_admin')?.value).not.toBe('');
    expect(login.response.cookies.get('kcc_private_admin')).toMatchObject({ value: '', path: '/api/admin', maxAge: 0 });
  });

  it('persists ten wrong PIN attempts, throttles a correct eleventh, and resets without spending the main login budget', async () => {
    for (let attempt = 0; attempt < 10; attempt++) expect((await unlock({ pin: 'wrong' })).status).toBe(403);
    const blocked = await unlock(); expect(blocked.status).toBe(429); expect(blocked.response.cookies.get('kcc_private_admin')).toBeUndefined();
    expect(memory.state!.attempts.find(record => record.key === digest('private:local'))).toMatchObject({ count: 11, until: OPEN + 15 * 60_000 });
    expect((await request('admin/login', { method: 'POST', input: { key: 'scope-test-operator-key' } })).status).toBe(200);
    vi.setSystemTime(OPEN + 15 * 60_000); expect((await unlock()).status).toBe(200);
  });

  it('does not revive erased event state or allow the old scope to read erased private records', async () => {
    seed(); const cookie = unlocked(); eraseEvent(memory.state!); const before = structuredClone(memory.state);
    expect((await request('admin/private/letters', { cookie })).status).toBe(410);
    expect((await unlock()).status).toBe(410); expect(memory.state).toEqual(before); expect(memory.writes).toBe(0);
  });
});

describe('operator participant CSV endpoint', () => {
  it('authenticates export before loading state and never treats a private scope as an operator session', async () => {
    for (const cookie of [undefined, attendee(), scope()]) expect((await request('admin/participants/export.csv', { cookie })).status).toBe(401);
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0);
  });

  it('exports only participant data with BOM, CSV escaping and spreadsheet formula protection', async () => {
    const state = memory.state!; const member = state.participants[0];
    member.realName = '=HYPERLINK("danger")'; member.nickname = '별명,줄\n바꿈';
    state.codes = [{ hash: digest('AB2CD'), encryptedCode: encryptCode('AB2CD'), claimedBy: member.id, createdAt: '2026-12-01T10:00:00.000Z' }, { hash: digest('CD3EF'), encryptedCode: encryptCode('CD3EF'), claimedBy: null }];
    member.passwordHash = 'secret-password-hash'; member.sessionToken = 'secret-session-token';
    const result = await request('admin/participants/export.csv', { cookie: operator() }); expect(result.status).toBe(200);
    expect([...result.bytes.slice(0, 3)]).toEqual([239, 187, 191]);
    expect(result.response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(result.response.headers.get('content-disposition')).toContain('attachment; filename="kcc-participants.csv"');
    expect(result.response.headers.get('cache-control')).toBe('private, no-store, max-age=0'); expect(result.response.headers.get('vary')).toBe('Cookie');
    expect(result.text).toContain('"순번","실명","닉네임","비밀번호 설정 여부"\r\n');
    expect(result.text).toContain('"1","\'=HYPERLINK(""danger"")","별명,줄\n바꿈","설정됨"\r\n');
    expect(result.text).toContain('"2","실명1","별명1","미설정"\r\n');
    for (const value of [member.id, member.codeHash!, member.passwordHash, member.sessionToken, state.codes[0].encryptedCode!, 'AB2CD', 'CD3EF', '2026-12-01T10:00:00.000Z', 'claimedBy', 'encryptedCode']) expect(result.text).not.toContain(value);
    expect(memory.writes).toBe(0);
  });
});
