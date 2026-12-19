import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawWinners, initialState, reveal, saveLetter, type State } from '../lib/domain';
import { hashPassword, verifyPassword } from '../lib/passwords';
import * as passwords from '../lib/passwords';
import { takeAccountAuthBurst } from '../lib/admission';
import { digest, readSession, signSession } from '../lib/security';
import { fixture, OPEN } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, version: 0, reads: 0, writes: 0,
  conflictAtWrite: 0, conflictUpdate: null as ((state: State) => void) | null }));
vi.mock('../lib/store', async importOriginal => {
  const original = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() { memory.reads++; return { state: structuredClone(memory.state!), etag: String(memory.version) }; },
    async write(state: State, etag: string | null) {
      memory.writes++;
      if (memory.conflictAtWrite === memory.writes) {
        memory.conflictUpdate?.(memory.state!); memory.version++;
        throw new Error('Precondition failed');
      }
      if (etag !== String(memory.version)) throw new Error('Precondition failed');
      memory.state = structuredClone(state); memory.version++;
    },
  };
  return { readState: () => original.readState(adapter), transact: (fn: (state: State) => unknown) => original.transact(fn, adapter) };
});
import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const admin = () => `kcc_admin=${signSession('operator', 'admin')}`;
const privateAdmin = () => `${admin()}; kcc_private_admin=${signSession('operator', 'private-admin')}`;
const memberCookie = (subject: string) => `kcc_member=${signSession(subject, 'member')}`;
async function request(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; cookie?: string; input?: unknown; origin?: string | null; ip?: string } = {}) {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { 'x-forwarded-for': options.ip ?? '203.0.113.4' };
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET' && options.origin !== null) headers.origin = options.origin ?? HOST;
  const response = await GET(new NextRequest(`${HOST}/api/${path}`, { method, headers,
    ...(method === 'GET' ? {} : { body: JSON.stringify(options.input ?? {}) }) }), { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  const bytes = new Uint8Array(await response.arrayBuffer()); const text = Buffer.from(bytes).toString('utf8');
  return { status: response.status, headers: response.headers, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null, text, bytes };
}
const cookieFrom = (response: Awaited<ReturnType<typeof request>>) => {
  const value = response.headers.get('set-cookie')?.match(/(?:^|,\s*)kcc_member=([^;]+)/)?.[1];
  expect(value).toBeTruthy(); return `kcc_member=${value}`;
};
async function signup(nickname = '겨울별', password = '암호한글문장', realName = '김참여') {
  const response = await request('auth/register', { method: 'POST', input: { realName, nickname, password, passwordConfirm: password } });
  expect(response.status).toBe(200); return { response, cookie: cookieFrom(response), member: memory.state!.participants.find(participant => participant.id === response.data.me.id)! };
}
const login = (nickname: string, password: string) => request('auth/login', { method: 'POST', input: { nickname, password } });

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'account-auth-test-only-secret-more-than-32-characters');
  vi.stubEnv('ADMIN_KEY', 'account-admin-test-key');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = initialState(); memory.version = 0; memory.reads = 0; memory.writes = 0;
  memory.conflictAtWrite = 0; memory.conflictUpdate = null;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('explicit nickname and password registration', () => {
  it('joins without a code, stores a salted hash and opaque session token, and returns only safe member fields', async () => {
    const { response, cookie, member } = await signup();
    expect(response.data).toEqual({ me: { id: member.id, realName: '김참여', nickname: '겨울별', attendsParty: false } });
    expect(memory.state!.codes).toEqual([]); expect(member.passwordHash).toBeTruthy(); expect(member.sessionToken).toBeTruthy();
    expect(member.sessionToken).not.toBe(member.id); expect(await verifyPassword('암호한글문장', member.passwordHash!)).toBe(true);
    expect(JSON.stringify(memory.state)).not.toContain('암호한글문장');
    expect(response.headers.get('set-cookie')).toContain('HttpOnly'); expect(response.headers.get('set-cookie')).toContain('SameSite=strict');
    expect(response.headers.get('set-cookie')).toContain('Max-Age=2592000');
    expect(readSession(cookie.slice('kcc_member='.length), 'member')).toBe(member.sessionToken);
    const event = await request('event', { cookie });
    expect(event.data.me.id).toBe(member.id); expect(event.data.passwordSetupRequired).toBe(false); expect(event.data.stats.eligible).toBe(0);
    for (const secret of [member.passwordHash!, member.sessionToken!, 'passwordHash', 'sessionToken']) expect(JSON.stringify(event.data)).not.toContain(secret);
    const staleId = await request('event', { cookie: memberCookie(member.id) }); expect(staleId.data.me).toBeNull();
  });

  it.each(['1', '한', ' ', '  비 밀  '])('accepts a nonempty literal password %j without trimming or complexity rules', async password => {
    await signup('짧은암호별', password);
    expect((await login('짧은암호별', password)).status).toBe(200);
    if (password.trim() !== password) expect((await login('짧은암호별', password.trim() || '다른값')).status).toBe(401);
  });

  it('normalizes nickname uniqueness and permits only one account when equivalent registrations race', async () => {
    const input = { realName: '김등록', nickname: 'ＡＢ  C', password: '1', passwordConfirm: '1' };
    const responses = await Promise.all([
      request('auth/register', { method: 'POST', input }),
      request('auth/register', { method: 'POST', input: { ...input, realName: '이등록', nickname: 'ab c' } }),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    expect(memory.state!.participants).toHaveLength(1);
  });

  it('rejects missing fields, mismatched confirmation and overlong passwords without creating an account', async () => {
    for (const input of [{}, { realName: '김가입', nickname: '닉네임', password: '', passwordConfirm: '' },
      { realName: '김가입', nickname: '닉네임', password: '1', passwordConfirm: '2' },
      { realName: '김가입', nickname: '닉네임', password: 'a'.repeat(1025), passwordConfirm: 'a'.repeat(1025) },
      { code: 'OLD2A' }]) {
      expect((await request('auth/register', { method: 'POST', input })).status).toBe(400);
    }
    expect(memory.state!.participants).toEqual([]); expect(memory.state!.codes).toEqual([]);
  });

  it('checks origin before registration, login or password hashing can mutate state', async () => {
    for (const path of ['auth/register', 'auth/login', 'auth/password']) for (const origin of [null, 'https://attacker.example']) {
      expect((await request(path, { method: 'POST', origin, input: { realName: '김가입', nickname: '닉네임', password: '1', passwordConfirm: '1' } })).status).toBe(403);
    }
    expect(memory.writes).toBe(0); expect(memory.reads).toBe(0);
  });
});

describe('login and session resolution', () => {
  it('rejects missing, empty, non-string and overlong login passwords before storage or hashing', async () => {
    const verify = vi.spyOn(passwords, 'verifyPassword');
    for (const password of [undefined, '', 1, null, 'a'.repeat(1025)]) {
      const response = await request('auth/login', { method: 'POST', input: { nickname: '겨울별', password } });
      expect(response.status).toBe(400); expect(response.headers.get('set-cookie')).toBeNull();
    }
    expect(memory.reads).toBe(0); expect(memory.writes).toBe(0); expect(verify).not.toHaveBeenCalled();
  });

  it('logs in by normalized nickname, keeps exact password text and never treats a nickname as a real-name session', async () => {
    const { member } = await signup('ＡＢ  C', ' 123 ');
    const success = await login('ab c', ' 123 '); expect(success.status).toBe(200);
    expect(success.data.me.id).toBe(member.id); expect((await login('ab c', '123')).status).toBe(401);
    expect((await login('김참여', ' 123 ')).status).toBe(401);
    expect((await login('없는별명', ' 123 ')).data).toEqual((await login('ab c', '틀린암호')).data);
    expect((await request('people?q=김', { cookie: `kcc_member=${signSession(member.sessionToken!, 'admin')}` })).status).toBe(401);
  });

  it('blocks a failed nickname/IP pair before another verification, including a correct password, while other venue users can enter', async () => {
    await signup('집중시도별', '1'); await signup('다른참여별', '2');
    for (let index = 0; index < 10; index++) expect((await login('집중시도별', 'wrong')).status).toBe(401);
    const verify = vi.spyOn(passwords, 'verifyPassword');
    expect((await login('집중시도별', '1')).status).toBe(429);
    expect(verify).not.toHaveBeenCalled();
    expect((await login('다른참여별', '2')).status).toBe(200);
    vi.setSystemTime(OPEN + 15 * 60 * 1000);
    expect((await login('집중시도별', '1')).status).toBe(200);
  });

  it('rejects exhausted venue burst requests before either registration hashing or login verification', async () => {
    const { member } = await signup();
    for (let index = 1; index < 300; index++) expect(takeAccountAuthBurst(memory.state!, digest('account-auth:203.0.113.4'))).toBe(true);
    const hash = vi.spyOn(passwords, 'hashPassword'); const verify = vi.spyOn(passwords, 'verifyPassword');
    expect((await request('auth/register', { method: 'POST', input: { realName: '이참여', nickname: '다른참여', password: '1', passwordConfirm: '1' } })).status).toBe(429);
    expect((await login(member.nickname, '암호한글문장')).status).toBe(429);
    expect(hash).not.toHaveBeenCalled(); expect(verify).not.toHaveBeenCalled();
    expect(memory.state!.participants).toHaveLength(1);
  });

  it('uses the current session token for every member route and passes the actual member ID to letter ownership', async () => {
    const { member, cookie } = await signup();
    const created = await request('letters', { method: 'POST', cookie, input: { body: '토큰세션이 쓴 편지', ornament: 'heart' } });
    expect(created.status).toBe(201); const id = created.data.letter.id;
    expect(memory.state!.letters[0].authorId).toBe(member.id);
    expect((await request('people?q=김', { cookie })).data.people).toEqual([{ id: member.id, name: '김참여' }]);
    expect((await request('letters?mode=mine', { cookie })).data.letters[0].id).toBe(id);
    expect((await request(`letters/${id}`, { cookie })).status).toBe(200);
    expect((await request(`letters/${id}`, { method: 'PATCH', cookie, input: { body: '토큰세션 수정', ornament: 'bell' } })).status).toBe(200);
    const combined = await request('admin', { cookie: `${admin()}; ${cookie}` }); expect(combined.data.event.me.id).toBe(member.id);
    for (const path of ['people?q=김', 'letters?mode=mine', `letters/${id}`]) expect((await request(path, { cookie: memberCookie(member.id) })).status).toBe(401);
    expect((await request('letters', { method: 'POST', cookie: memberCookie(member.id), input: { body: '옛id시도', ornament: 'star' } })).status).toBe(401);
    expect((await request(`letters/${id}`, { method: 'PATCH', cookie: memberCookie(member.id), input: { body: '옛id수정', ornament: 'star' } })).status).toBe(401);
    expect((await request(`letters/${id}`, { method: 'DELETE', cookie: memberCookie(member.id) })).status).toBe(401);
    expect((await request(`letters/${id}`, { method: 'DELETE', cookie })).status).toBe(200);
  });

  it('does not issue a login cookie when a concurrent CAS writer replaces the verified password and token', async () => {
    const { member } = await signup('경합로그인별', 'old'); const replacementHash = await hashPassword('new');
    memory.conflictAtWrite = memory.writes + 2;
    memory.conflictUpdate = state => { const current = state.participants.find(participant => participant.id === member.id)!; current.passwordHash = replacementHash; current.sessionToken = 'replacement-session-token'; };
    const stale = await login('경합로그인별', 'old');
    expect(stale.status).toBe(401); expect(stale.headers.get('set-cookie')).toBeNull();
    expect((await login('경합로그인별', 'new')).status).toBe(200);
  });
});

describe('one-time password setup for an existing signed member', () => {
  it('rejects anonymous and wrong-role sessions without creating a password', async () => {
    memory.state = fixture(1); const member = memory.state.participants[0];
    for (const cookie of [undefined, `kcc_member=${signSession(member.id, 'admin')}`]) {
      expect((await request('auth/password', { method: 'POST', cookie, input: { password: '1', passwordConfirm: '1' } })).status).toBe(401);
    }
    expect(memory.state.participants[0].passwordHash).toBeUndefined();
  });
  it.each([undefined, ''])('rotates a legacy ID session after setup with an unset password hash (%j)', async passwordHash => {
    memory.state = fixture(1); const member = memory.state.participants[0]; const oldCookie = memberCookie(member.id);
    member.passwordHash = passwordHash;
    expect((await request('event', { cookie: oldCookie })).data.passwordSetupRequired).toBe(true);
    expect((await login(member.nickname, 'anything')).status).toBe(401);
    const setup = await request('auth/password', { method: 'POST', cookie: oldCookie, input: { password: ' ', passwordConfirm: ' ' } });
    expect(setup.status).toBe(200); const newCookie = cookieFrom(setup);
    expect((await request('event', { cookie: newCookie })).data.passwordSetupRequired).toBe(false);
    expect((await request('event', { cookie: oldCookie })).data.me).toBeNull();
    expect((await request('auth/password', { method: 'POST', cookie: newCookie, input: { password: '2', passwordConfirm: '2' } })).status).toBe(409);
    expect((await login(member.nickname, ' ')).status).toBe(200);
  });

  it('allows one concurrent setup to win and never overwrites it with another stale legacy session', async () => {
    memory.state = fixture(1); const member = memory.state.participants[0]; const cookie = memberCookie(member.id);
    const attempts = await Promise.all(['first', 'second'].map(password => request('auth/password', { method: 'POST', cookie, input: { password, passwordConfirm: password } })));
    expect(attempts.filter(response => response.status === 200)).toHaveLength(1);
    expect(attempts.filter(response => [401, 409].includes(response.status))).toHaveLength(1);
    const winner = attempts[0].status === 200 ? 'first' : 'second';
    expect((await login(member.nickname, winner)).status).toBe(200);
    expect((await login(member.nickname, winner === 'first' ? 'second' : 'first')).status).toBe(401);
  });
});

describe('member profile settings', () => {
  const patch = (path: string, cookie: string | undefined, input: unknown) => request(`auth/${path}`, { method: 'PATCH', cookie, input });

  it('updates the login nickname and existing ornaments without changing ownership or attendance', async () => {
    const { member, cookie } = await signup();
    const other = await signup('다른사람');
    const letter = saveLetter(memory.state!, member.id, { body: '기존 편지', ornament: 'star' });
    const beforeLetters = structuredClone(memory.state!.letters);
    expect((await patch('nickname', cookie, { nickname: '다른사람' })).status).toBe(409);
    expect((await patch('nickname', cookie, { nickname: '별' })).status).toBe(400);
    const saved = await patch('nickname', cookie, { nickname: '  Ｓtar  ', id: other.member.id, realName: '다른 이름', attendsParty: true });
    expect(saved.status).toBe(200);
    expect(saved.data.me).toEqual({ id: member.id, nickname: 'Star', realName: member.realName, attendsParty: false });
    expect(saved.headers.get('set-cookie')).toBeNull();
    expect(memory.state!.participants[0]).toEqual({ ...member, nickname: 'Star', nicknameKey: 'star' });
    expect(memory.state!.participants[1]).toEqual(other.member);
    expect(memory.state!.letters).toEqual(beforeLetters);
    expect((await request('tree')).data.ornaments[0]).toMatchObject({ id: letter.id, nickname: 'Star', slot: 0 });
    expect((await request('letters?mode=mine', { cookie })).data.letters[0].id).toBe(letter.id);
    expect((await login(member.nickname, '암호한글문장')).status).toBe(401);
    expect((await login('star', '암호한글문장')).data.me.id).toBe(member.id);
  });

  it('allows only one member to claim equivalent nicknames when their updates arrive together', async () => {
    const first = await signup('첫번째별'); const second = await signup('두번째별');
    const results = await Promise.all([patch('nickname', first.cookie, { nickname: 'WINTER' }), patch('nickname', second.cookie, { nickname: 'Ｗinter' })]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect(memory.state!.participants.filter(person => person.nicknameKey === 'winter')).toHaveLength(1);
  });

  it('uses a corrected real name for recipient search, existing private letters and the official entrant list, then locks it at draw start', async () => {
    memory.state = fixture(2);
    const { cookie, member } = await signup('마지막별', '비번', '김참어');
    const state = memory.state!;
    state.participants.find(person => person.id === member.id)!.attendsParty = true;
    for (const person of state.participants) saveLetter(state, person.id, { body: '전체편지', ornament: 'heart' });
    const sender = state.participants[0];
    const letter = saveLetter(state, sender.id, { recipientId: member.id, body: '받은 편지', ornament: 'star' });
    const senderCookie = memberCookie(sender.id);
    expect((await patch('real-name', cookie, { realName: '김' })).status).toBe(400);
    const corrected = await patch('real-name', cookie, { realName: '  김참여  ' });
    expect(corrected.data.me).toEqual({ id: member.id, realName: '김참여', nickname: member.nickname, attendsParty: true });
    expect((await request('people?q=김참여', { cookie: senderCookie })).data.people).toEqual([{ id: member.id, name: '김참여' }]);
    expect((await request('people?q=김참어', { cookie: senderCookie })).data.people).toEqual([]);
    expect((await request(`letters/${letter.id}`, { cookie: senderCookie })).data.letter).toMatchObject({ recipientId: member.id, recipientName: '김참여' });
    expect((await request('event', { cookie })).data.inboxCount).toBe(1);
    expect((await request('tree')).text).not.toContain('김참여');
    // The draw wins this storage conflict after the member opened the edit form.
    memory.conflictAtWrite = memory.writes + 1;
    memory.conflictUpdate = latest => { drawWinners(latest); };
    expect((await patch('real-name', cookie, { realName: '김새이름' })).status).toBe(409);
    expect(memory.state!.draw!.entrants.find(ticket => ticket.id === member.ticketId)?.realName).toBe('김참여');
    expect(memory.state!.participants.find(person => person.id === member.id)?.realName).toBe('김참여');
    expect((await patch('nickname', cookie, { nickname: '추첨후별' })).status).toBe(200);
    memory.state!.draw!.status = 'complete';
    expect((await patch('real-name', cookie, { realName: '김새이름' })).status).toBe(409);
  });

  it('requires the current password, keeps the changing browser signed in and revokes the previous sessions', async () => {
    const { member, cookie } = await signup();
    const input = { currentPassword: '암호한글문장', password: ' 새 비밀 ', passwordConfirm: ' 새 비밀 ' };
    expect((await patch('password', cookie, { ...input, currentPassword: '' })).status).toBe(400);
    expect((await patch('password', cookie, { ...input, passwordConfirm: '새 비밀' })).status).toBe(400);
    expect((await patch('password', cookie, { ...input, currentPassword: '다른 암호' })).status).toBe(403);
    expect(memory.state!.participants[0]).toEqual(member);
    const changed = await patch('password', cookie, input);
    expect(changed.status).toBe(200); const fresh = cookieFrom(changed);
    expect(fresh).not.toBe(cookie);
    expect((await request('event', { cookie: fresh })).data.me.id).toBe(member.id);
    expect((await request('event', { cookie })).data.me).toBeNull();
    expect((await patch('nickname', cookie, { nickname: '시도한별' })).status).toBe(401);
    expect((await login(member.nickname, '암호한글문장')).status).toBe(401);
    expect((await login(member.nickname, input.password)).status).toBe(200);
  });

  it('reserves all profile writes for signed-in members with an active password', async () => {
    memory.state = fixture(1); const legacyCookie = memberCookie(memory.state.participants[0].id);
    for (const [path, input] of Object.entries({ nickname: { nickname: '새닉네임' }, 'real-name': { realName: '김참여' },
      password: { currentPassword: '전', password: '새', passwordConfirm: '새' } })) {
      expect((await patch(path, undefined, input)).status).toBe(401);
      expect((await patch(path, admin(), input)).status).toBe(401);
      expect((await patch(path, legacyCookie, input)).status).toBe(409);
      expect((await request(`auth/${path}`, { method: 'PATCH', cookie: legacyCookie, input, origin: null })).status).toBe(403);
    }
    expect(memory.writes).toBe(0);
  });
});

describe('member account deletion', () => {
  const remove = (cookie?: string, currentPassword: unknown = '암호한글문장', extra = {}) =>
    request('auth/account', { method: 'DELETE', cookie, input: { ...extra, currentPassword } });

  it('requires the signed-in member’s current password and removes that account, its ornaments and incoming mail', async () => {
    const owner = await signup(); const other = await signup('남은별');
    const state = memory.state!;
    const add = (authorId: string, recipientId: string | null) => saveLetter(state, authorId, { body: '계정 편지', ornament: 'heart', recipientId });
    add(owner.member.id, null); add(owner.member.id, other.member.id); add(other.member.id, owner.member.id);
    const retained = add(other.member.id, null);
    expect((await remove()).status).toBe(401);
    expect((await remove(admin())).status).toBe(401);
    expect((await request('auth/account', { method: 'DELETE', cookie: owner.cookie, origin: null, input: { currentPassword: '암호한글문장' } })).status).toBe(403);
    expect((await remove(owner.cookie, null)).status).toBe(400);
    expect((await remove(owner.cookie, '틀린 비밀번호')).status).toBe(403);
    expect(memory.state!.letters).toHaveLength(4);
    const result = await remove(owner.cookie, '암호한글문장', { id: other.member.id, ticketId: other.member.ticketId });
    expect(result.status).toBe(200); expect(result.data).toMatchObject({ deleted: true, removedLetters: 3 });
    expect(result.headers.get('set-cookie')).toContain('kcc_member=;');
    expect(result.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(memory.state!.participants.map(person => person.id)).toEqual([other.member.id]);
    expect(memory.state!.letters.map(letter => letter.id)).toEqual([retained.id]);
    expect((await request('event', { cookie: owner.cookie })).data.me).toBeNull();
    expect((await login(owner.member.nickname, '암호한글문장')).status).toBe(401);
    expect((await remove(owner.cookie)).status).toBe(401);
    expect((await request('event', { cookie: other.cookie })).data.me.id).toBe(other.member.id);
  });

  it('allows an entrant to leave when the live round ends and anonymizes both their entrant and winner tickets', async () => {
    memory.state = fixture(2); const owner = await signup('탈퇴전별', '암호한글문장', '삭제대상실명');
    for (const person of memory.state.participants) {
      person.attendsParty = person.id === owner.member.id;
      saveLetter(memory.state, person.id, { body: '추첨 편지', ornament: 'star' });
    }
    const draw = drawWinners(memory.state, OPEN);
    expect((await remove(owner.cookie)).status).toBe(409);
    expect(memory.state.participants).toHaveLength(3);
    vi.setSystemTime(OPEN + 31_000);
    expect((await remove(owner.cookie)).status).toBe(200);
    const current = (await request('tree')).data.draw;
    expect(current).toMatchObject({ seed: draw.seed, status: 'complete' });
    expect(current.winners).toHaveLength(1);
    for (const group of [current.entrants, current.winners])
      expect(group.find((ticket: { id: string }) => ticket.id === owner.member.ticketId)).toMatchObject({ realName: '탈퇴한 참가자', nickname: '탈퇴한 참가자' });
    expect(JSON.stringify(memory.state)).not.toContain('삭제대상실명');
  });

  it('rechecks the account and session if a password reset commits during deletion', async () => {
    const owner = await signup();
    memory.conflictAtWrite = memory.writes + 2;
    memory.conflictUpdate = state => { state.participants[0].sessionToken = 'new-session-after-reset'; };
    expect((await remove(owner.cookie)).status).toBe(401);
    expect(memory.state!.participants[0].id).toBe(owner.member.id);
  });
});

describe('party attendance', () => {
  const account = { realName: '김참여', nickname: '겨울밤', password: 'p', passwordConfirm: 'p' };
  it.each([true, false])('uses the attendance chosen during signup (%s) for official draw eligibility', async attendsParty => {
    const result = await request('auth/register', { method: 'POST', input: { ...account, attendsParty } });
    expect(result.status).toBe(200);
    const person = memory.state!.participants[0];
    expect(person.attendsParty).toBe(attendsParty);
    saveLetter(memory.state!, person.id, { body: '전체편지', ornament: 'bauble' });
    expect((await request('event')).data.stats.eligible).toBe(attendsParty ? 1 : 0);
  });

  it('treats an existing account as unchecked until an operator sets its attendance', async () => {
    memory.state = fixture(2);
    const [person, other] = memory.state.participants;
    delete person.attendsParty;
    saveLetter(memory.state, person.id, { body: '기존 공개편지', ornament: 'heart' });
    const path = `admin/participants/${person.ticketId}/attendance`;
    const set = (value: unknown, cookie?: string) => request(path, { method: 'PATCH', input: { attendsParty: value }, cookie });
    expect((await request('admin', { cookie: admin() })).data.participants[0].attendsParty).toBe(false);
    expect((await request('event', { cookie: memberCookie(person.id) })).data.me.attendsParty).toBe(false);
    expect((await set(true)).status).toBe(401);
    expect((await set(true, memberCookie(person.id))).status).toBe(401);
    expect((await set('false', admin())).status).toBe(400);
    for (const value of [true, true, false]) {
      expect((await set(value, admin())).status).toBe(200);
      const view = (await request('admin', { cookie: admin() })).data;
      expect(view.participants[0].attendsParty).toBe(value);
      expect((await request('event', { cookie: memberCookie(person.id) })).data.me.attendsParty).toBe(value);
      expect(view.participants[1].attendsParty).toBe(other.attendsParty);
      expect(view.event.stats.eligible).toBe(value ? 1 : 0);
    }
    expect((await request('tree')).text).not.toContain('attendsParty');
    expect((await request('admin/participants/missing/attendance', { method: 'PATCH', cookie: admin(), input: { attendsParty: true } })).status).toBe(404);
    memory.state!.expired = true;
    expect((await set(true, admin())).status).toBe(410);
  });
  it('rejects a malformed attendance value during signup', async () => {
    expect((await request('auth/register', { method: 'POST', input: { ...account, attendsParty: 'true' } })).status).toBe(400);
    expect(memory.state!.participants).toHaveLength(0);
  });
});

describe('organizer participant data, CSV and password reset', () => {
  it('publishes attendance and password status in organizer DTOs and exports safe CSV without hashes, tokens or old code inventory', async () => {
    const { member } = await signup('=악성별명', 'password-secret', '+김참여');
    const legacy = fixture(1).participants[0]; delete legacy.attendsParty; memory.state!.participants.push(legacy);
    const result = await request('admin', { cookie: admin() }); expect(result.status).toBe(200);
    expect(result.data.participants).toEqual([{ id: member.ticketId, realName: '+김참여', nickname: '=악성별명', attendsParty: false, passwordSet: true }, { id: legacy.ticketId, realName: legacy.realName, nickname: legacy.nickname, attendsParty: false, passwordSet: false }]);
    expect(result.data).not.toHaveProperty('codeStats'); expect(result.data).not.toHaveProperty('participationCodes');
    const exported = await request('admin/participants/export.csv', { cookie: admin() }); expect(exported.status).toBe(200);
    expect([...exported.bytes.slice(0, 3)]).toEqual([239, 187, 191]);
    expect(exported.headers.get('content-type')).toContain('text/csv; charset=utf-8'); expect(exported.headers.get('content-disposition')).toContain('kcc-participants.csv');
    expect(exported.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(exported.text).toContain('"\'+김참여","\'=악성별명","설정됨"'); expect(exported.text).toContain('"미설정"');
    for (const secret of [member.passwordHash!, member.sessionToken!, 'password-secret', member.id, 'codeHash', 'sessionToken']) {
      expect(JSON.stringify(result.data)).not.toContain(secret); expect(exported.text).not.toContain(secret);
    }
    expect((await request('admin/participants/export.csv')).status).toBe(401);
    expect((await request('admin/participants/export.csv', { cookie: memberCookie(member.sessionToken!) })).status).toBe(401);
  });

  it('requires an actual admin session, matching ticket confirmation and same-site origin before resetting anything', async () => {
    const { member, cookie } = await signup(); const before = structuredClone(memory.state!.participants);
    const path = `admin/participants/${member.ticketId}/password`; const input = { password: 'new', passwordConfirm: 'new', confirm: member.ticketId };
    for (const denied of [undefined, cookie, `kcc_private_admin=${signSession('operator', 'private-admin')}`]) expect((await request(path, { method: 'POST', cookie: denied, input })).status).toBe(401);
    const forgedAdmin = `kcc_admin=${signSession('operator', 'member')}`;
    expect((await request(path, { method: 'POST', cookie: forgedAdmin, input })).status).toBe(401);
    expect((await request(path, { method: 'POST', cookie: admin(), input, origin: 'https://attacker.example' })).status).toBe(403);
    expect((await request(path, { method: 'POST', cookie: admin(), input: { ...input, confirm: 'other-ticket' } })).status).toBe(400);
    expect((await request(path, { method: 'POST', cookie: admin(), input: { ...input, passwordConfirm: 'wrong' } })).status).toBe(400);
    expect((await request(`admin/participants/${member.id}/password`, { method: 'POST', cookie: admin(), input: { ...input, confirm: member.id } })).status).toBe(404);
    const expiredAdmin = admin(); vi.setSystemTime(OPEN + 24 * 60 * 60 * 1000);
    expect((await request(path, { method: 'POST', cookie: expiredAdmin, input })).status).toBe(401);
    expect(memory.state!.participants).toEqual(before);
  });

  it('resets with an expired private PIN grant while the separate private-letter scope stays locked', async () => {
    const { member } = await signup(); const cookie = privateAdmin();
    vi.setSystemTime(OPEN + 15 * 60 * 1000);
    const reset = await request(`admin/participants/${member.ticketId}/password`, { method: 'POST', cookie, input: { confirm: member.ticketId, password: 'new', passwordConfirm: 'new' } });
    expect(reset.status).toBe(200); expect(reset.data).toEqual({ reset: true });
    expect((await request('admin/private/letters', { cookie })).status).toBe(403);
    expect((await login('겨울별', 'new')).status).toBe(200);
  });

  it('rotates all prior sessions on reset while preserving account IDs, letters, slots and the saved draw', async () => {
    memory.state = fixture(3); const target = memory.state.participants[0]; const legacyCookie = memberCookie(target.id);
    const setup = await request('auth/password', { method: 'POST', cookie: legacyCookie, input: { password: 'old', passwordConfirm: 'old' } }); const oldCookie = cookieFrom(setup);
    const letter = saveLetter(memory.state!, target.id, { body: '기존장식본문', ornament: 'star' });
    for (const participant of memory.state!.participants.slice(1)) saveLetter(memory.state!, participant.id, { body: '추첨참여편지', ornament: 'bauble' });
    reveal(memory.state!, OPEN); drawWinners(memory.state!, OPEN);
    const before = structuredClone(memory.state!); const path = `admin/participants/${target.ticketId}/password`;
    const reset = await request(path, { method: 'POST', cookie: admin(), input: { confirm: target.ticketId, password: 'new', passwordConfirm: 'new' } });
    expect(reset.status).toBe(200); expect(reset.data).toEqual({ reset: true }); expect(reset.headers.get('set-cookie')).toBeNull();
    expect(memory.state!.letters).toEqual(before.letters); expect(memory.state!.draw).toEqual(before.draw); expect(memory.state!.nextTreeSlot).toBe(before.nextTreeSlot);
    expect(memory.state!.participants[0].id).toBe(target.id); expect(memory.state!.participants[0].ticketId).toBe(target.ticketId);
    for (const staleCookie of [oldCookie, legacyCookie]) {
      expect((await request('event', { cookie: staleCookie })).data.me).toBeNull();
      expect((await request('people?q=실명', { cookie: staleCookie })).status).toBe(401);
      expect((await request(`letters/${letter.id}`, { cookie: staleCookie })).status).toBe(401);
    }
    expect((await login(target.nickname, 'old')).status).toBe(401);
    const fresh = await login(target.nickname, 'new'); expect(fresh.status).toBe(200);
    expect((await request('event', { cookie: cookieFrom(fresh) })).data.me.id).toBe(target.id);
  });

  it('rejects a stale reset after a concurrent CAS writer changes that account password and session token', async () => {
    const { member } = await signup(); const replacementHash = await hashPassword('other-reset');
    memory.conflictAtWrite = memory.writes + 1;
    memory.conflictUpdate = state => { const current = state.participants[0]; current.passwordHash = replacementHash; current.sessionToken = 'other-reset-token'; };
    const reset = await request(`admin/participants/${member.ticketId}/password`, { method: 'POST', cookie: admin(), input: { confirm: member.ticketId, password: 'stale-reset', passwordConfirm: 'stale-reset' } });
    expect(reset.status).toBe(409); expect(memory.state!.participants[0].passwordHash).toBe(replacementHash);
    expect((await login('겨울별', 'other-reset')).status).toBe(200); expect((await login('겨울별', 'stale-reset')).status).toBe(401);
  });

  it('rechecks admin session expiry after asynchronous hashing before committing a reset', async () => {
    const { member } = await signup(); const previous = structuredClone(memory.state!.participants);
    const actualHash = passwords.hashPassword;
    vi.spyOn(passwords, 'hashPassword').mockImplementationOnce(async password => {
      const hash = await actualHash(password); vi.setSystemTime(OPEN + 24 * 60 * 60 * 1000); return hash;
    });
    const reset = await request(`admin/participants/${member.ticketId}/password`, { method: 'POST', cookie: admin(), input: { confirm: member.ticketId, password: 'new', passwordConfirm: 'new' } });
    expect(reset.status).toBe(401); expect(memory.state!.participants).toEqual(previous);
  });
});
