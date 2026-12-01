import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseEvent, initialState, purgeExpired, reveal, type State } from '../lib/domain';
import { digest, signSession } from '../lib/security';
import { CLOSE, OPEN, fixture, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, start: vi.fn() }));
vi.mock('../lib/store', () => ({
  readState: vi.fn(async () => { purgeExpired(memory.state!); return memory.state!; }),
  transact: vi.fn(async (fn: (state: State) => unknown) => { purgeExpired(memory.state!); return fn(memory.state!); }),
}));
vi.mock('workflow/api', () => ({ start: memory.start }));
vi.mock('../workflows/retire-event', () => ({ retireEvent: vi.fn() }));

import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
function cookie(role: 'member' | 'admin', id?: string) {
  return `${role === 'member' ? 'kcc_member' : 'kcc_admin'}=${signSession(id || (role === 'admin' ? 'operator' : memory.state!.participants[0].id), role)}`;
}
async function request(path: string, options: { method?: string; cookie?: string; input?: unknown; origin?: string | null; raw?: string; authorization?: string; forwardedFor?: string } = {}) {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.authorization) headers.authorization = options.authorization;
  if (options.forwardedFor) headers['x-vercel-forwarded-for'] = options.forwardedFor;
  if (method !== 'GET' && options.origin !== null) headers.origin = options.origin || HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers,
    ...(method !== 'GET' ? { body: options.raw ?? JSON.stringify(options.input ?? {}) } : {}),
  });
  const res = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { res, data: await res.json() };
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'testing-only-32-character-session-secret');
  vi.stubEnv('ADMIN_KEY', 'operator-test-key');
  vi.stubEnv('CRON_SECRET', 'cron-test-key');
  vi.useFakeTimers(); vi.setSystemTime(OPEN); vi.clearAllMocks();
  memory.state = fixture(); memory.start.mockResolvedValue({ runId: 'test-run' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('route-level disclosure and authorization', () => {
  it('serves anonymous event metadata with strict no-cache headers and no private body or identities', async () => {
    write(memory.state!, 0, 1, '숨겨야할본문');
    const { res, data } = await request('event');
    expect(res.status).toBe(200); expect(data.me).toBeNull();
    expect(res.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(res.headers.get('vary')).toBe('Cookie');
    for (const secret of ['숨겨야할본문', '실명0', '별명0', 'authorId', 'codeHash', 'recipientId']) expect(JSON.stringify(data)).not.toContain(secret);
  });

  it('protects real-name recipient search and returns no nickname-to-real-name mapping', async () => {
    expect((await request('people?q=실명')).res.status).toBe(401);
    const result = await request('people?q=실명1', { cookie: cookie('member') });
    expect(result.data).toEqual({ people: [{ id: memory.state!.participants[1].id, name: '실명1' }] });
    expect(JSON.stringify(result.data)).not.toContain('별명');
    expect(JSON.stringify(result.data)).not.toContain(memory.state!.participants[1].ticketId);
    expect((await request('people', { cookie: cookie('member') })).data).toEqual({ people: [] });
  });

  it('shows operators public bodies before reveal while keeping private letters out of the default list', async () => {
    const state = memory.state!; const legacy = write(state, 0, 1, '개인편지비밀'); delete legacy.operatorReadable; write(state, 0, null, '전체편지내용');
    expect((await request('admin')).res.status).toBe(401);
    const before = await request('admin', { cookie: cookie('admin') });
    expect(before.data.letters.map((letter: { body: string }) => letter.body)).toEqual(['전체편지내용']);
    reveal(state, CLOSE); vi.setSystemTime(CLOSE);
    const after = await request('admin', { cookie: cookie('admin') });
    expect(after.data.letters.map((letter: { body: string }) => letter.body)).toEqual(['전체편지내용']);
    expect(after.data.letters[0].recipientId).toBeNull();
    expect(JSON.stringify(after.data)).not.toContain(legacy.id);
    const privateList = await request('admin/private/letters', { cookie: `${cookie('admin')}; kcc_private_admin=${signSession('operator', 'private-admin')}` });
    expect(privateList.data.letters).toHaveLength(1); expect(privateList.data.letters[0]).toMatchObject({ id: legacy.id, body: '', recipientId: 'private', senderName: '실명0', recipientName: '실명1' });
    expect(after.data.participants).toEqual(state.participants.map(p => ({ id: p.ticketId, nickname: p.nickname, realName: p.realName })));
    for (const secret of ['개인편지비밀', 'authorId', 'codeHash', state.participants[0].id]) expect(JSON.stringify(after.data)).not.toContain(secret);
  });

  it('allows admin stage public reading only after reveal and gives anonymous callers no inbox access', async () => {
    const state = memory.state!; write(state, 0, null, '공개편지'); write(state, 0, 1, '비밀편지');
    const adminCookie = cookie('admin');
    expect((await request('letters?mode=public', { cookie: adminCookie })).data).toEqual({ letters: [] });
    expect((await request('letters?mode=public')).res.status).toBe(401);
    reveal(state, CLOSE); vi.setSystemTime(CLOSE);
    const result = await request('letters?mode=public', { cookie: adminCookie });
    expect(result.data.letters.map((letter: { body: string }) => letter.body)).toEqual(['공개편지']);
    expect((await request('letters?mode=inbox', { cookie: adminCookie })).res.status).toBe(401);
  });

  it('applies the private-recipient boundary through actual route handlers', async () => {
    const state = memory.state!; const privateLetter = write(state, 0, 1, '특정수신자본문');
    const author = cookie('member', state.participants[0].id);
    const recipient = cookie('member', state.participants[1].id);
    const outsider = cookie('member', state.participants[2].id);
    expect((await request(`letters/${privateLetter.id}`, { cookie: author })).data.letter.body).toBe('특정수신자본문');
    expect((await request(`letters/${privateLetter.id}`, { cookie: recipient })).res.status).toBe(403);
    reveal(state, CLOSE); vi.setSystemTime(CLOSE);
    expect((await request(`letters/${privateLetter.id}`, { cookie: recipient })).data.letter.body).toBe('특정수신자본문');
    expect((await request(`letters/${privateLetter.id}`, { cookie: outsider })).res.status).toBe(403);
    expect((await request(`letters/${privateLetter.id}`)).res.status).toBe(401);
  });

  it('does not accept forged member IDs or member sessions as operator credentials', async () => {
    const state = memory.state!; const letter = write(state);
    const memberToken = signSession(state.participants[0].id, 'member');
    const result = await request(`admin/letters/${letter.id}`, { method: 'PATCH', cookie: `kcc_admin=${memberToken}`, input: { hidden: true } });
    expect(result.res.status).toBe(401); expect(letter.hidden).toBe(false);
    expect((await request('admin', { cookie: cookie('admin', 'not-the-operator') })).res.status).toBe(401);
    expect((await request('letters?mode=mine', { cookie: cookie('member', 'nonexistent-member') })).res.status).toBe(401);
  });
});

describe('write endpoints and safe errors', () => {
  it('rejects missing or cross-site origins before making any mutation', async () => {
    for (const origin of [null, 'https://attacker.example']) {
      const result = await request('letters', { method: 'POST', cookie: cookie('member'), input: { body: '시도', ornament: 'star' }, origin });
      expect(result.res.status).toBe(403);
    }
    expect(memory.state!.letters).toEqual([]);
  });

  it('returns only a new letter ID and enforces owner-only edit/delete', async () => {
    const state = memory.state!; const own = cookie('member');
    const create = await request('letters', { method: 'POST', cookie: own, input: { body: '첫본문', ornament: 'heart', recipientId: state.participants[1].id } });
    expect(create.res.status).toBe(201); expect(Object.keys(create.data.letter)).toEqual(['id']);
    const id = create.data.letter.id;
    expect((await request(`letters/${id}`, { method: 'PATCH', cookie: cookie('member', state.participants[2].id), input: { body: '가로채기', ornament: 'star' } })).res.status).toBe(404);
    expect((await request(`letters/${id}`, { method: 'PATCH', cookie: own, input: { body: '수정본문', ornament: 'star' } })).res.status).toBe(200);
    expect(state.letters[0].body).toBe('수정본문');
    expect((await request(`letters/${id}`, { method: 'DELETE', cookie: own })).res.status).toBe(200);
    expect(state.letters).toEqual([]);
    expect((await request('letters', { method: 'POST', input: { body: '무단', ornament: 'star' } })).res.status).toBe(401);
  });

  it('blocks oversized and malformed JSON bodies with explicit client errors', async () => {
    expect((await request('auth', { method: 'POST', raw: 'x'.repeat(16001) })).res.status).toBe(413);
    for (const raw of ['{', '[]', 'null', '10']) expect((await request('auth', { method: 'POST', raw })).res.status).toBe(400);
  });

  it('supports participation registration/resume with an HttpOnly same-site cookie', async () => {
    const code = '0123456789ABCDEF'; memory.state = initialState();
    memory.state.codes.push({ hash: digest(code), claimedBy: null });
    expect((await request('auth', { method: 'POST', input: { code } })).data).toEqual({ needsRegistration: true });
    const registration = await request('auth', { method: 'POST', input: { code: '0123-4567-89ab-cdef', realName: '김이름', nickname: '익명별명' } });
    expect(registration.res.status).toBe(200);
    expect(registration.data.me).toEqual({ id: memory.state.participants[0].id, realName: '김이름', nickname: '익명별명' });
    const setCookie = registration.res.headers.get('set-cookie')!;
    expect(setCookie).toContain('HttpOnly'); expect(setCookie).toContain('SameSite=strict');
    expect(setCookie).toContain('Max-Age=2592000');
    const resume = await request('auth', { method: 'POST', input: { code } });
    expect(resume.data.me.id).toBe(registration.data.me.id);
    expect(memory.state.participants).toHaveLength(1);
    expect((await request('auth', { method: 'POST', input: { code: 'bad' } })).res.status).toBe(401);
  });

  it('throttles repeated failed code attempts instead of accepting unlimited guesses', async () => {
    for (let i = 0; i < 10; i++) expect((await request('auth', { method: 'POST', input: { code: 'bad' } })).res.status).toBe(401);
    expect((await request('auth', { method: 'POST', input: { code: 'bad' } })).res.status).toBe(429);
  });

  it('admits 50 attendees checking, registering, and resuming through the same venue WiFi', async () => {
    memory.state = initialState();
    const codes = Array.from({ length: 50 }, (_, index) => (index + 1).toString(16).padStart(16, '0').toUpperCase());
    memory.state.codes = codes.map(code => ({ hash: digest(code), claimedBy: null }));
    const forwardedFor = '203.0.113.7';
    const ids = new Set<string>();
    for (const [index, code] of codes.entries()) {
      const verified = await request('auth', { method: 'POST', forwardedFor, input: { code } });
      expect(verified.res.status).toBe(200); expect(verified.data).toEqual({ needsRegistration: true });
      const signup = await request('auth', { method: 'POST', forwardedFor, input: { code, realName: `참가자${index}`, nickname: `눈꽃${index}` } });
      expect(signup.res.status).toBe(200); ids.add(signup.data.me.id);
      const resume = await request('auth', { method: 'POST', forwardedFor, input: { code } });
      expect(resume.res.status).toBe(200); expect(resume.data.me.id).toBe(signup.data.me.id);
    }
    expect(ids.size).toBe(50); expect(memory.state.participants).toHaveLength(50);
    expect(memory.state.attempts.filter(record => !record.key.endsWith(':burst'))).toEqual([]);
  });

  it('keeps invalid guesses throttled while valid codes still admit people on the same IP', async () => {
    const code = '0123456789ABCDEF';
    memory.state = initialState(); memory.state.codes.push({ hash: digest(code), claimedBy: null });
    const forwardedFor = '203.0.113.7';
    for (let index = 0; index < 10; index++) expect((await request('auth', { method: 'POST', forwardedFor, input: { code: 'bad' } })).res.status).toBe(401);
    expect((await request('auth', { method: 'POST', forwardedFor, input: { code: 'FFFFFFFFFFFFFFFF' } })).res.status).toBe(429);
    expect((await request('auth', { method: 'POST', forwardedFor, input: { code } })).data).toEqual({ needsRegistration: true });
    const signup = await request('auth', { method: 'POST', forwardedFor, input: { code, realName: '참가자', nickname: '겨울밤' } });
    expect(signup.res.status).toBe(200);
    expect((await request('auth', { method: 'POST', forwardedFor, input: { code } })).data.me.id).toBe(signup.data.me.id);
    // A success neither spends nor resets the shared failure budget.
    const failures = memory.state.attempts.filter(record => !record.key.endsWith(':burst')); expect(failures).toHaveLength(1); expect(failures[0].count).toBe(11);
    expect((await request('auth', { method: 'POST', forwardedFor, input: { code: 'FFFFFFFFFFFFFFFF' } })).res.status).toBe(429);
    vi.setSystemTime(OPEN + 15 * 60 * 1000);
    expect((await request('auth', { method: 'POST', forwardedFor, input: { code: 'FFFFFFFFFFFFFFFF' } })).res.status).toBe(401);
  });

  it('does not charge the shared IP for a valid code with invalid or duplicate registration names', async () => {
    const code = '0123456789ABCDEF'; memory.state!.codes.push({ hash: digest(code), claimedBy: null });
    expect((await request('auth', { method: 'POST', input: { code, realName: '가', nickname: '새별명' } })).res.status).toBe(400);
    for (let index = 0; index < 12; index++) expect((await request('auth', { method: 'POST', input: { code, realName: '참가자', nickname: '별명0' } })).res.status).toBe(409);
    expect(memory.state!.attempts.filter(record => !record.key.endsWith(':burst'))).toEqual([]);
    expect((await request('auth', { method: 'POST', input: { code, realName: '참가자', nickname: '새별명' } })).res.status).toBe(200);
    expect(memory.state!.attempts.filter(record => !record.key.endsWith(':burst'))).toEqual([]);
  });

  it('rejects login after explicit erasure without recreating failure data', async () => {
    eraseEvent(memory.state!);
    expect((await request('auth', { method: 'POST', input: { code: '0123456789ABCDEF' } })).res.status).toBe(410);
    expect(memory.state!.attempts.filter(record => !record.key.endsWith(':burst'))).toEqual([]); expect(memory.state!.codes).toEqual([]);
  });

  it('protects operator login, creates usable participation codes, and supports logout', async () => {
    expect((await request('admin/login', { method: 'POST', input: { key: 'wrong' } })).res.status).toBe(401);
    const login = await request('admin/login', { method: 'POST', input: { key: 'operator-test-key' } });
    expect(login.res.status).toBe(200); expect(login.res.headers.get('set-cookie')).toContain('kcc_admin=');
    expect((await request('admin/codes', { method: 'POST', cookie: cookie('admin'), input: { count: 0 } })).res.status).toBe(400);
    const result = await request('admin/codes', { method: 'POST', cookie: cookie('admin'), input: { count: 2 } });
    expect(result.data.codes).toHaveLength(2);
    expect(result.data.codes.every((code: string) => /^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]{5}$/.test(code))).toBe(true);
    expect(JSON.stringify(memory.state)).not.toContain(result.data.codes[0]);
    expect((await request('admin/codes', { method: 'POST', input: { count: 2 } })).res.status).toBe(401);
    for (const path of ['auth', 'admin/login']) expect((await request(path, { method: 'DELETE' })).res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('allows manual moderation and reveal without scheduling deletion, and returns an idempotent draw', async () => {
    const state = memory.state!; for (let i = 0; i < 4; i++) write(state, i);
    const adminCookie = cookie('admin'); const hiddenId = state.letters[3].id;
    expect((await request(`admin/letters/${hiddenId}`, { method: 'PATCH', cookie: adminCookie, input: { hidden: 'true' } })).res.status).toBe(400);
    expect((await request('admin/letters/missing', { method: 'PATCH', cookie: adminCookie, input: { hidden: true } })).res.status).toBe(404);
    expect((await request(`admin/letters/${hiddenId}`, { method: 'PATCH', cookie: adminCookie, input: { hidden: true } })).res.status).toBe(200);
    expect(state.letters[3].hidden).toBe(true);
    const release = await request('admin/reveal', { method: 'POST', cookie: adminCookie });
    expect(release.res.status).toBe(200);
    expect(memory.start).not.toHaveBeenCalled(); expect(release.data.expiresAt).toBeNull();
    const draw = await request('admin/draw', { method: 'POST', cookie: adminCookie });
    expect(draw.data.draw.entrants).toHaveLength(4); expect(draw.data.draw.entrants.map((ticket: { id: string }) => ticket.id)).toEqual(state.participants.map(participant => participant.ticketId)); expect(draw.data.draw.winners).toEqual([]);
    expect(draw.data.draw.status).toBe('running');
    expect((await request('admin/draw', { method: 'POST', cookie: adminCookie })).data).toEqual(draw.data);
    vi.setSystemTime(OPEN + 30_000);
    const completed = await request('admin/draw/finish', { method: 'POST', cookie: adminCookie });
    expect(completed.res.status).toBe(200); expect(completed.data.draw.status).toBe('complete');
    expect(completed.data.draw.winners).toHaveLength(3);
    expect((await request('admin/draw', { method: 'POST', cookie: adminCookie })).data).toEqual(completed.data);
  });

  it('keeps data after elapsed time and authenticated legacy cleanup, until an operator erases it', async () => {
    const state = memory.state!; write(state); reveal(state, CLOSE);
    const own = cookie('member');
    expect((await request('cron/cleanup')).res.status).toBe(401);
    vi.setSystemTime(CLOSE + 10 * 24 * 60 * 60 * 1000);
    const cleanup = await request('cron/cleanup', { authorization: 'Bearer cron-test-key' });
    expect(cleanup.data).toEqual({ ok: true, automaticCleanup: false });
    expect(state.participants).toHaveLength(4); expect(state.letters).toHaveLength(1);
    expect((await request('letters?mode=mine', { cookie: own })).res.status).toBe(200);
    const adminCookie = cookie('admin');
    expect((await request('admin/data', { method: 'DELETE', cookie: adminCookie, input: { confirm: '전체 자료 삭제' } })).res.status).toBe(200);
    expect(state.participants).toEqual([]); expect(state.codes).toEqual([]); expect(state.letters).toEqual([]);
    expect((await request('letters?mode=mine', { cookie: own })).res.status).toBe(410);
    expect((await request('admin', { cookie: adminCookie })).data).toMatchObject({ event: { phase: 'expired' }, letters: [], participants: [], participationCodes: [] });
    expect((await request('event')).data).toMatchObject({ phase: 'expired', me: null, ornaments: [], draw: null });
  });

  it('does not impose a 72-hour deadline on operator or participant reads', async () => {
    const state = memory.state!;
    write(state, 0, null, '운영자가지우기전까지보존'); reveal(state, CLOSE);
    vi.setSystemTime(CLOSE + 72 * 60 * 60 * 1000);
    const result = await request('admin', { cookie: cookie('admin') });
    expect(result.res.status).toBe(200); expect(result.data.event.expiresAt).toBeNull();
    expect(result.data.letters[0].body).toBe('운영자가지우기전까지보존');
    expect(result.data.participants).toHaveLength(4); expect(state.expired).toBe(false);
    expect((await request('admin')).res.status).toBe(401);
  });

  it('masks unexpected storage errors and manually retries reveal without changing its original timestamp', async () => {
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = await import('../lib/store');
    vi.mocked(store.transact).mockRejectedValueOnce(new Error('credential-that-must-not-leak'));
    const adminCookie = cookie('admin');
    const first = await request('admin/reveal', { method: 'POST', cookie: adminCookie });
    expect(first.res.status).toBe(503);
    expect(JSON.stringify(first.data)).not.toContain('credential-that-must-not-leak');
    expect(JSON.stringify(logger.mock.calls)).not.toContain('credential-that-must-not-leak');
    const revealed = await request('admin/reveal', { method: 'POST', cookie: adminCookie });
    vi.setSystemTime(OPEN + 1000);
    const retry = await request('admin/reveal', { method: 'POST', cookie: adminCookie });
    expect(retry.res.status).toBe(200); expect(retry.data.revealedAt).toBe(revealed.data.revealedAt);
    expect(retry.data.expiresAt).toBeNull();
    expect(memory.start).not.toHaveBeenCalled();
  });

  it('responds to unknown routes without exposing runtime details', async () => {
    expect((await request('missing')).res.status).toBe(404);
    expect((await request('missing', { method: 'POST' })).res.status).toBe(404);
  });
});
