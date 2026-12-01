import { describe, expect, it } from 'vitest';
import { isLoginBlocked, recordLoginFailure, takeAccountAuthBurst } from '../lib/admission';
import { initialState, type State } from '../lib/domain';
import { transact, type Adapter } from '../lib/store';

const NOW = Date.parse('2026-12-19T10:00:00Z');
const MINUTE = 60_000;

function memoryAdapter(seed: State = initialState()) {
  let stored = structuredClone(seed); let version = 0; let conflicts = 0;
  const adapter: Adapter = {
    async read() { return { state: structuredClone(stored), etag: String(version) }; },
    async write(state, etag) {
      // Independent server queues can have provider requests in flight together.
      await new Promise(resolve => setTimeout(resolve, 2));
      if (etag !== String(version)) { conflicts++; throw new Error('Precondition failed'); }
      stored = structuredClone(state); version++;
    },
  };
  return { adapter, fork: (): Adapter => ({ ...adapter }), get state() { return structuredClone(stored); }, get conflicts() { return conflicts; } };
}

describe('account authentication admission budgets', () => {
  it('allows 50 people sharing one IP to make signup, login and password-setup requests without spending failed-login budgets', () => {
    const state = initialState();
    for (let participant = 0; participant < 50; participant++) {
      for (const _operation of ['signup', 'login', 'password-setup']) expect(takeAccountAuthBurst(state, 'shared-ip', NOW)).toBe(true);
    }
    expect(state.attempts).toEqual([{ key: 'account:shared-ip:burst', count: 150, until: NOW + MINUTE }]);
    for (let participant = 0; participant < 50; participant++) expect(isLoginBlocked(state, 'shared-ip', `참여자${participant}`, NOW)).toBe(false);
  });

  it('caps all requests at 300 per IP and resets at exactly sixty seconds without a sliding window', () => {
    const state = initialState();
    for (let attempt = 0; attempt < 300; attempt++) expect(takeAccountAuthBurst(state, 'busy-ip', NOW)).toBe(true);
    expect(takeAccountAuthBurst(state, 'busy-ip', NOW)).toBe(false);
    expect(takeAccountAuthBurst(state, 'busy-ip', NOW + MINUTE - 1)).toBe(false);
    expect(state.attempts.find(record => record.key === 'account:busy-ip:burst')).toEqual({ key: 'account:busy-ip:burst', count: 300, until: NOW + MINUTE });
    expect(takeAccountAuthBurst(state, 'other-ip', NOW + MINUTE - 1)).toBe(true);
    expect(takeAccountAuthBurst(state, 'busy-ip', NOW + MINUTE)).toBe(true);
    expect(state.attempts.find(record => record.key === 'account:busy-ip:burst')).toEqual({ key: 'account:busy-ip:burst', count: 1, until: NOW + 2 * MINUTE });
  });

  it('blocks preflight after ten failed logins and leaves another IP or nickname unaffected', () => {
    const state = initialState();
    for (let attempt = 0; attempt < 10; attempt++) {
      expect(isLoginBlocked(state, 'shared-ip', '겨울별', NOW)).toBe(false);
      expect(recordLoginFailure(state, 'shared-ip', '겨울별', NOW)).toBe('invalid');
    }
    expect(state.attempts.find(record => record.key === 'account-login:shared-ip:겨울별')).toEqual({ key: 'account-login:shared-ip:겨울별', count: 10, until: NOW + 15 * MINUTE });
    expect(isLoginBlocked(state, 'shared-ip', '겨울별', NOW)).toBe(true);
    expect(isLoginBlocked(state, 'other-ip', '겨울별', NOW)).toBe(false);
    expect(isLoginBlocked(state, 'shared-ip', '다른별', NOW)).toBe(false);
    expect(recordLoginFailure(state, 'shared-ip', '겨울별', NOW)).toBe('throttled');
  });

  it('keeps 50 legitimate nicknames usable on the same IP after one nickname exhausts its failed-login budget', () => {
    const state = initialState();
    for (let attempt = 0; attempt < 10; attempt++) recordLoginFailure(state, 'shared-ip', '차단대상', NOW);
    for (let participant = 0; participant < 50; participant++) {
      const nickname = `정상참여자${participant}`;
      expect(isLoginBlocked(state, 'shared-ip', nickname, NOW)).toBe(false);
      for (let request = 0; request < 3; request++) expect(takeAccountAuthBurst(state, 'shared-ip', NOW)).toBe(true);
    }
    expect(state.attempts.filter(record => record.key.startsWith('account-login:'))).toEqual([{ key: 'account-login:shared-ip:차단대상', count: 10, until: NOW + 15 * MINUTE }]);
    expect(isLoginBlocked(state, 'shared-ip', '차단대상', NOW)).toBe(true);
  });

  it('shares one failed-login budget between fullwidth, case and whitespace aliases', () => {
    const state = initialState();
    const aliases = ['Winter Star', '  WINTER   STAR  ', 'ＷＩＮＴＥＲ　ＳＴＡＲ', 'winter\tstar'];
    for (let attempt = 0; attempt < 10; attempt++) expect(recordLoginFailure(state, 'shared-ip', aliases[attempt % aliases.length], NOW)).toBe('invalid');
    expect(state.attempts).toEqual([{ key: 'account-login:shared-ip:winter star', count: 10, until: NOW + 15 * MINUTE }]);
    for (const alias of aliases) expect(isLoginBlocked(state, 'shared-ip', alias, NOW)).toBe(true);
    expect(recordLoginFailure(state, 'shared-ip', 'ｗｉｎｔｅｒ　ｓｔａｒ', NOW)).toBe('throttled');
  });

  it('expires a failed-login budget at exactly fifteen minutes and starts a fresh fixed window', () => {
    const state = initialState();
    for (let attempt = 0; attempt < 10; attempt++) recordLoginFailure(state, 'ip', '겨울별', NOW + attempt);
    expect(isLoginBlocked(state, 'ip', '겨울별', NOW + 15 * MINUTE - 1)).toBe(true);
    const before = structuredClone(state);
    expect(isLoginBlocked(state, 'ip', '겨울별', NOW + 15 * MINUTE)).toBe(false);
    expect(state).toEqual(before);
    expect(recordLoginFailure(state, 'ip', '겨울별', NOW + 15 * MINUTE)).toBe('invalid');
    expect(state.attempts).toEqual([{ key: 'account-login:ip:겨울별', count: 1, until: NOW + 30 * MINUTE }]);
  });

  it('keeps failed-login and all-request windows separate and never clears failures during successful traffic', () => {
    const state = initialState();
    for (let attempt = 0; attempt < 10; attempt++) recordLoginFailure(state, 'ip', '겨울별', NOW);
    for (let attempt = 0; attempt < 300; attempt++) takeAccountAuthBurst(state, 'ip', NOW);
    expect(takeAccountAuthBurst(state, 'ip', NOW)).toBe(false);
    expect(takeAccountAuthBurst(state, 'ip', NOW + MINUTE)).toBe(true);
    const before = structuredClone(state);
    for (let request = 0; request < 3; request++) expect(isLoginBlocked(state, 'ip', '겨울별', NOW + MINUTE)).toBe(true);
    expect(state).toEqual(before);
    expect(state.attempts.find(record => record.key === 'account-login:ip:겨울별')).toMatchObject({ count: 10, until: NOW + 15 * MINUTE });
  });

  it('rejects expired events before touching any attempt state', () => {
    const state = initialState(); state.expired = true;
    state.attempts.push({ key: 'existing', count: 3, until: NOW + MINUTE });
    const before = structuredClone(state);
    for (const action of [() => takeAccountAuthBurst(state, 'ip', NOW), () => recordLoginFailure(state, 'ip', '겨울별', NOW), () => isLoginBlocked(state, 'ip', '겨울별', NOW)]) {
      expect(action).toThrow(expect.objectContaining({ status: 410 })); expect(state).toEqual(before);
    }
  });

  it('persists every simultaneous failed login through actual CAS retries without lost counter updates', async () => {
    const memory = memoryAdapter();
    const outcomes: string[] = [];
    for (const count of [4, 4, 2]) {
      outcomes.push(...await Promise.all(Array.from({ length: count }, () => transact(state => recordLoginFailure(state, 'shared-ip', '겨울별', NOW), memory.fork(), NOW))));
    }
    expect(outcomes).toEqual(Array(10).fill('invalid'));
    expect(memory.state.attempts).toEqual([{ key: 'account-login:shared-ip:겨울별', count: 10, until: NOW + 15 * MINUTE }]);
    expect(memory.state.revision).toBe(10); expect(memory.conflicts).toBeGreaterThan(0);
    expect(isLoginBlocked(memory.state, 'shared-ip', '겨울별', NOW)).toBe(true);
    expect(isLoginBlocked(memory.state, 'shared-ip', '다른별', NOW)).toBe(false);
  });

  it('allows only the two remaining burst slots when four requests compete through CAS', async () => {
    const state = initialState();
    for (let request = 0; request < 298; request++) takeAccountAuthBurst(state, 'shared-ip', NOW);
    const memory = memoryAdapter(state);
    const outcomes = await Promise.all(Array.from({ length: 4 }, () => transact(latest => takeAccountAuthBurst(latest, 'shared-ip', NOW), memory.fork(), NOW)));
    expect(outcomes.filter(Boolean)).toHaveLength(2); expect(outcomes.filter(value => !value)).toHaveLength(2);
    expect(memory.state.attempts).toEqual([{ key: 'account:shared-ip:burst', count: 300, until: NOW + MINUTE }]);
    expect(memory.state.revision).toBe(4); expect(memory.conflicts).toBeGreaterThan(0);
  });
});
