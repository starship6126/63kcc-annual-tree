import { describe, expect, it } from 'vitest';
import { completeLogin, normalizeLoginNickname, passwordInput, passwordSnapshot, setAccountPassword, signupAccount, updateAccountName } from '../lib/account-auth';
import { isLoginBlocked, recordLoginFailure } from '../lib/admission';
import { drawWinners, eventView, initialState, memberForSession, memberSessionSubject, removeParticipant, resolveMemberSession, reveal, safeMember } from '../lib/domain';
import { transact, type Adapter } from '../lib/store';
import { fixture, OPEN, write } from './fixtures';

const input = (nickname = '겨울별') => ({ realName: '박참여', nickname, password: '1', passwordConfirm: '1' });
function storage(seed = initialState()) {
  let state = structuredClone(seed); let version = 0;
  const adapter: Adapter = {
    async read() { return { state: structuredClone(state), etag: String(version) }; },
    async write(next, etag) {
      if (etag !== String(version)) throw new Error('Precondition failed');
      state = structuredClone(next); version++;
    },
  };
  return { adapter, get state() { return structuredClone(state); } };
}

describe('account passwords and session migration', () => {
  it('rejects a legacy ID subject when a password hash exists even before its first new-session login', () => {
    const state = fixture(); const member = state.participants[0]; member.passwordHash = 'prepared-password-hash';
    expect(resolveMemberSession(state, member.id)).toBeNull();
  });
  it('asks only the current legacy member to set a password and never asks guests or expired members', () => {
    const state = fixture(); const member = state.participants[0];
    expect(eventView(state, member.id, false, OPEN).passwordSetupRequired).toBe(true);
    expect(eventView(state, null, false, OPEN).passwordSetupRequired).toBe(false);
    expect(eventView(state, null, true, OPEN).passwordSetupRequired).toBe(false);
    state.expired = true;
    expect(eventView(state, member.id, false, OPEN).passwordSetupRequired).toBe(false);
  });

  it.each(['x', '1', '1234', '한', ' ', '\t\n', ' A ', 'Ａ', 'e\u0301', '\u0000', '\ud800', 'a'.repeat(1024)])('keeps a permitted password literal unchanged: case %#', password => {
    expect(passwordInput({ password, passwordConfirm: password })).toBe(password);
  });

  it.each([undefined, null, false, 1, {}, [], '', 'a'.repeat(1025)])('rejects an absent or over-limit password without inventing character rules: case %#', password => {
    expect(() => passwordInput({ password, passwordConfirm: password })).toThrow(expect.objectContaining({ status: 400 }));
  });

  it.each([['a', 'A'], ['Ａ', 'A'], [' a ', 'a'], ['é', 'e\u0301'], ['1', undefined], ['1', 1]])('requires exact confirmation rather than normalizing either field: case %#', (password, passwordConfirm) => {
    expect(() => passwordInput({ password, passwordConfirm })).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('creates an independent account without a code and stores only prepared credentials and separate opaque IDs', () => {
    const state = initialState(); const fields = { ...input(), password: 'literal-password', passwordConfirm: 'literal-password', code: 'OLD-CODE', id: 'FORGED-ID', sessionToken: 'FORGED-TOKEN' };
    const member = signupAccount(state, fields, 'prepared-hash');
    expect(member).toMatchObject({ realName: fields.realName, nickname: fields.nickname, passwordHash: 'prepared-hash' });
    expect(member.id).not.toBe(member.ticketId); expect(member.sessionToken).not.toBe(member.id); expect(member.sessionToken).not.toBe('FORGED-TOKEN'); expect(member.id).not.toBe('FORGED-ID');
    expect(state.codes).toEqual([]); expect(member).not.toHaveProperty('codeHash');
    for (const field of ['password', 'passwordConfirm', 'code']) expect(member).not.toHaveProperty(field);
    expect(JSON.stringify(state)).not.toContain('literal-password');
    expect(eventView(state, member.id, false, OPEN).passwordSetupRequired).toBe(false);
    expect(safeMember(member)).toEqual({ id: member.id, realName: member.realName, nickname: member.nickname, attendsParty: false });
  });

  it('rejects public signup for an existing legacy nickname instead of taking over its account', () => {
    const state = fixture(1); const legacy = state.participants[0]; legacy.nickname = 'Winter Name'; legacy.nicknameKey = 'winter name';
    const before = structuredClone(state);
    expect(() => signupAccount(state, input(' ＷＩＮＴＥＲ  name '), 'new-hash')).toThrow(expect.objectContaining({ status: 409 }));
    expect(state).toEqual(before); expect(legacy.passwordHash).toBeUndefined(); expect(legacy.sessionToken).toBeUndefined();
  });

  it('admits only one of two concurrent normalized nickname signups under actual CAS', async () => {
    const store = storage();
    const results = await Promise.allSettled([
      transact(state => signupAccount(state, input('Winter Name'), 'first-hash'), store.adapter),
      transact(state => signupAccount(state, input('ＷＩＮＴＥＲ  name'), 'second-hash'), store.adapter),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    expect(store.state.participants).toHaveLength(1); expect(store.state.revision).toBe(1);
  });

  it('looks up normalized nicknames without exposing a mutable member or logging legacy passwordless accounts in', () => {
    const state = fixture(1); expect(passwordSnapshot(state, state.participants[0].nickname)).toBeNull();
    const member = signupAccount(state, input('Winter Name'), 'prepared-hash');
    expect(normalizeLoginNickname(' ＷＩＮＴＥＲ  name ')).toBe('winter name');
    for (const value of [null, 1, {}, 'x'.repeat(21)]) expect(normalizeLoginNickname(value)).toBe('');
    expect(passwordSnapshot(state, 'unknown')).toBeNull(); expect(passwordSnapshot(state, null)).toBeNull();
    const snapshot = passwordSnapshot(state, 'winter name')!;
    expect(snapshot).toEqual({ id: member.id, nicknameKey: 'winter name', passwordHash: 'prepared-hash', sessionToken: member.sessionToken });
    snapshot.passwordHash = 'changed-copy'; expect(member.passwordHash).toBe('prepared-hash');
    expect(completeLogin(state, snapshot)).toBeNull();
  });

  it('can log in a valid twenty-character nickname whose lowercase key expands in Unicode', () => {
    const state = initialState(); const nickname = 'İ'.repeat(20);
    const member = signupAccount(state, input(nickname), 'prepared-hash');
    expect(normalizeLoginNickname(nickname)).toBe('i\u0307'.repeat(20));
    expect(passwordSnapshot(state, nickname)).toMatchObject({ id: member.id, passwordHash: member.passwordHash });
  });

  it('keeps expanded canonical nickname failure budgets separate instead of collapsing them to an empty key', () => {
    const state = initialState(); const first = normalizeLoginNickname('İ'.repeat(20)); const other = normalizeLoginNickname('İ'.repeat(19));
    for (let attempt = 0; attempt < 10; attempt++) recordLoginFailure(state, 'shared-ip', first, OPEN);
    expect(isLoginBlocked(state, 'shared-ip', first, OPEN)).toBe(true);
    expect(isLoginBlocked(state, 'shared-ip', other, OPEN)).toBe(false);
  });

  it('retains existing session tokens across successful logins for multiple devices', () => {
    const state = initialState(); const member = signupAccount(state, input(), 'prepared-hash'); const token = member.sessionToken;
    for (let index = 0; index < 3; index++) expect(completeLogin(state, passwordSnapshot(state, member.nickname)!)).toBe(member);
    expect(member.sessionToken).toBe(token); expect(memberForSession(state, token!)).toBe(member);
    expect(resolveMemberSession(state, member.id)).toBeNull(); expect(() => memberForSession(state, member.id)).toThrow(expect.objectContaining({ status: 401 }));
  });

  it('rechecks a pending login against the current nickname after a rename', () => {
    const state = initialState(); const member = signupAccount(state, input('Winter Star'), 'prepared-hash');
    const before = passwordSnapshot(state, 'winter star')!;
    updateAccountName(state, member, 'nickname', 'WINTER STAR');
    expect(completeLogin(state, before)).toBe(member);
    updateAccountName(state, member, 'nickname', '다른별명');
    expect(completeLogin(state, before)).toBeNull();
    expect(completeLogin(state, passwordSnapshot(state, '다른별명')!)).toBe(member);
  });

  it('issues a first opaque token only after a hash-only legacy account has completed password login', () => {
    const state = fixture(1); const member = state.participants[0]; member.passwordHash = 'legacy-prepared-hash';
    expect(() => memberSessionSubject(member)).toThrow(expect.objectContaining({ status: 401 }));
    const snapshot = passwordSnapshot(state, member.nickname)!; expect(snapshot.sessionToken).toBeUndefined();
    expect(completeLogin(state, snapshot)).toBe(member); expect(member.sessionToken).toEqual(expect.any(String));
    expect(memberSessionSubject(member)).toBe(member.sessionToken); expect(resolveMemberSession(state, member.id)).toBeNull();
    expect(memberForSession(state, member.sessionToken!)).toBe(member);
  });

  it('sets a legacy password once while preserving account IDs, codes, letters, slots and draw history', () => {
    const state = fixture(); const member = state.participants[0]; const oldSubject = memberSessionSubject(member);
    write(state, 0); write(state, 1); write(state, 2); reveal(state, OPEN); drawWinners(state, OPEN); const before = structuredClone(state);
    expect(memberForSession(state, oldSubject)).toBe(member);
    const changed = setAccountPassword(state, member.id, undefined, 'new-prepared-hash', undefined);
    expect(changed).toBe(member); expect(changed.sessionToken).toEqual(expect.any(String)); expect(changed.sessionToken).not.toBe(oldSubject);
    expect(state).toEqual({ ...before, participants: before.participants.map(record => record.id === member.id ? { ...record, passwordHash: 'new-prepared-hash', sessionToken: member.sessionToken } : record) });
    expect(resolveMemberSession(state, oldSubject)).toBeNull(); expect(eventView(state, member.id, false, OPEN).passwordSetupRequired).toBe(false);
    expect(() => setAccountPassword(state, member.id, undefined, 'takeover-hash', undefined)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it.each(['hash', 'token'] as const)('rejects a prepared password write when the expected %s changed during hashing', changed => {
    const state = initialState(); const member = signupAccount(state, input(), 'original-hash'); const before = structuredClone(state);
    expect(() => setAccountPassword(state, member.id, changed === 'hash' ? 'stale-hash' : member.passwordHash, 'replacement-hash', changed === 'token' ? 'stale-token' : member.sessionToken)).toThrow(expect.objectContaining({ status: 409 }));
    expect(state).toEqual(before);
  });

  it('revokes every previous subject and in-flight login even when a reset intentionally retains the same prepared hash', () => {
    const state = initialState(); const member = signupAccount(state, input(), 'same-hash');
    const snapshot = passwordSnapshot(state, member.nickname)!; const oldToken = member.sessionToken!;
    setAccountPassword(state, member.id, snapshot.passwordHash, snapshot.passwordHash, snapshot.sessionToken);
    expect(member.sessionToken).not.toBe(oldToken); expect(resolveMemberSession(state, oldToken)).toBeNull(); expect(completeLogin(state, snapshot)).toBeNull();
    expect(memberForSession(state, member.sessionToken!)).toBe(member);
  });

  it('does not accept a login verified against an older password or a deleted account', () => {
    const state = initialState(); const member = signupAccount(state, input(), 'original-hash'); const snapshot = passwordSnapshot(state, member.nickname)!;
    setAccountPassword(state, member.id, snapshot.passwordHash, 'reset-hash', snapshot.sessionToken);
    expect(completeLogin(state, snapshot)).toBeNull();
    const latest = passwordSnapshot(state, member.nickname)!; removeParticipant(state, member.ticketId);
    expect(completeLogin(state, latest)).toBeNull(); expect(resolveMemberSession(state, member.sessionToken!)).toBeNull();
  });

  it('commits only one concurrent setup/reset against the same pre-hash account snapshot', async () => {
    const seed = fixture(1); const member = seed.participants[0]; const store = storage(seed);
    const results = await Promise.allSettled([
      transact(state => setAccountPassword(state, member.id, undefined, 'first-hash', undefined), store.adapter),
      transact(state => setAccountPassword(state, member.id, undefined, 'second-hash', undefined), store.adapter),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    expect(store.state.revision).toBe(1); expect(store.state.participants[0].id).toBe(member.id); expect(store.state.participants[0].ticketId).toBe(member.ticketId);
    expect(store.state.participants[0].sessionToken).toEqual(expect.any(String));
  });

  it('protects unused legacy codes when deleting a new account that has no legacy code hash', () => {
    const state = fixture(1); const before = structuredClone(state.codes); const member = signupAccount(state, input(), 'prepared-hash');
    state.codes.push({ hash: 'legacy-unused', claimedBy: null }); const retained = structuredClone(state.codes);
    expect(removeParticipant(state, member.ticketId)).toEqual({ deleted: true, removedLetters: 0, removedCodes: 0 });
    expect(state.codes).toEqual(retained); expect(state.codes.slice(0, before.length)).toEqual(before);
  });

  it('rejects missing accounts, invalid prepared hashes and expired operations without changing state', () => {
    const state = initialState(); const member = signupAccount(state, input(), 'prepared-hash'); let before = structuredClone(state);
    expect(() => setAccountPassword(state, 'missing', undefined, 'replacement', undefined)).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => signupAccount(state, input('다른별명'), '')).toThrow(expect.objectContaining({ status: 500 })); expect(state).toEqual(before);
    state.expired = true; before = structuredClone(state);
    for (const operation of [() => signupAccount(state, input('다른별명'), 'hash'), () => passwordSnapshot(state, member.nickname), () => completeLogin(state, { id: member.id, nicknameKey: member.nicknameKey, passwordHash: member.passwordHash!, sessionToken: member.sessionToken }), () => setAccountPassword(state, member.id, member.passwordHash, 'replacement', member.sessionToken), () => memberForSession(state, member.sessionToken!)]) expect(operation).toThrow(expect.objectContaining({ status: 410 }));
    expect(resolveMemberSession(state, member.sessionToken!)).toBeNull(); expect(resolveMemberSession(initialState(), null)).toBeNull(); expect(state).toEqual(before);
  });
});
