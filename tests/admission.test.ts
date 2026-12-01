import { describe, expect, it, vi } from 'vitest';
import { attemptAdmission } from '../lib/admission';
import { initialState, reveal, throttle, type State } from '../lib/domain';
import { transact, type Adapter } from '../lib/store';
import { CLOSE, OPEN } from './fixtures';

function storedAdmissions(seed: State) {
  let state = structuredClone(seed);
  let revision = 0;
  let writes = 0;
  const adapter: Adapter = {
    async read() { return { state: structuredClone(state), etag: String(revision) }; },
    async write(next, etag) {
      if (etag !== String(revision)) throw new Error('Precondition failed');
      state = structuredClone(next); revision++; writes++;
    },
  };
  return { adapter, get state() { return structuredClone(state); }, get writes() { return writes; } };
}
const KEY = 'shared-ip-hash';
const record = (state: State, key = KEY) => state.attempts.find(item => item.key === key);
async function commitWithTimers<T>(work: () => Promise<T>): Promise<T> {
  const result = work();
  await vi.runAllTimersAsync();
  return result;
}

describe('transactional participation admission', () => {
  it('commits invalid-code failures as outcomes so API errors cannot roll either counter back', async () => {
    const storage = storedAdmissions(initialState());
    for (let index = 0; index < 11; index++) {
      const result = await transact(state => attemptAdmission(state, 'unknown-code-hash', {}, KEY, OPEN), storage.adapter, OPEN);
      expect(result.kind).toBe(index < 10 ? 'invalid' : 'throttled');
    }
    expect(record(storage.state)).toEqual({ key: KEY, count: 11, until: OPEN + 15 * 60 * 1000 });
    expect(record(storage.state, `${KEY}:burst`)).toEqual({ key: `${KEY}:burst`, count: 11, until: OPEN + 60 * 1000 });
    expect(storage.writes).toBe(11); expect(storage.state.participants).toEqual([]);
  });

  it('does not lose failed guesses or burst slots when concurrent requests retry against the same state', async () => {
    const storage = storedAdmissions(initialState());
    const results = await Promise.all([
      transact(state => attemptAdmission(state, null, {}, KEY, OPEN), storage.adapter, OPEN),
      transact(state => attemptAdmission(state, 'unknown-code-hash', {}, KEY, OPEN), storage.adapter, OPEN),
    ]);
    expect(results.map(result => result.kind)).toEqual(['invalid', 'invalid']);
    expect(record(storage.state)?.count).toBe(2);
    expect(record(storage.state, `${KEY}:burst`)?.count).toBe(2);
    expect(storage.state.attempts).toHaveLength(2);
  });

  it('keeps valid admission and one-account claiming atomic alongside a throttled invalid guess', async () => {
    const seed = initialState(); seed.codes.push({ hash: 'valid-code-hash', claimedBy: null });
    for (let index = 0; index < 10; index++) throttle(seed, KEY, OPEN);
    const storage = storedAdmissions(seed);
    const validInput = { realName: '참가자', nickname: '겨울눈꽃' };
    const results = await Promise.all([
      transact(state => attemptAdmission(state, null, {}, KEY, OPEN), storage.adapter, OPEN),
      transact(state => attemptAdmission(state, 'valid-code-hash', validInput, KEY, OPEN), storage.adapter, OPEN),
      transact(state => attemptAdmission(state, 'valid-code-hash', validInput, KEY, OPEN), storage.adapter, OPEN),
    ]);
    expect(results[0].kind).toBe('throttled');
    const members = results.slice(1).map(result => result.kind === 'admitted' ? result.member : null);
    expect(members.every(member => member !== null)).toBe(true);
    expect(members[0]?.id).toBe(members[1]?.id);
    expect(storage.state.participants).toHaveLength(1);
    expect(storage.state.codes[0].claimedBy).toBe(members[0]?.id);
    expect(record(storage.state)?.count).toBe(11);
    expect(record(storage.state, `${KEY}:burst`)?.count).toBe(3);
  });

  it('allows 50 attendees sharing one venue IP to verify, register and resume without spending the invalid budget', async () => {
    const seed = initialState();
    seed.codes = Array.from({ length: 50 }, (_, index) => ({ hash: `code-${index}`, claimedBy: null }));
    throttle(seed, KEY, OPEN);
    const storage = storedAdmissions(seed);
    for (let index = 0; index < 50; index++) {
      const code = `code-${index}`;
      expect(await transact(state => attemptAdmission(state, code, {}, KEY, OPEN), storage.adapter, OPEN)).toEqual({ kind: 'admitted', member: null });
      const joined = await transact(state => attemptAdmission(state, code, { realName: `참석자${index}`, nickname: `별명${index}` }, KEY, OPEN), storage.adapter, OPEN);
      expect(joined.kind).toBe('admitted');
      const resumed = await transact(state => attemptAdmission(state, code, {}, KEY, OPEN), storage.adapter, OPEN);
      expect(resumed).toEqual(joined);
    }
    expect(storage.state.participants).toHaveLength(50);
    expect(record(storage.state)).toEqual(record(seed));
    expect(record(storage.state, `${KEY}:burst`)?.count).toBe(150);
  });

  it('caps even valid-code requests at 300 per minute and reopens at the exact burst deadline', async () => {
    vi.useFakeTimers();
    try {
    const seed = initialState(); seed.codes.push({ hash: 'valid-code-hash', claimedBy: null });
    const storage = storedAdmissions(seed);
    for (let index = 0; index < 300; index++) {
      expect((await commitWithTimers(() => transact(state => attemptAdmission(state, 'valid-code-hash', {}, KEY, OPEN), storage.adapter, OPEN))).kind).toBe('admitted');
    }
    expect(await commitWithTimers(() => transact(state => attemptAdmission(state, 'valid-code-hash', {}, KEY, OPEN + 59999), storage.adapter, OPEN + 59999))).toEqual({ kind: 'throttled' });
    expect(record(storage.state, `${KEY}:burst`)?.count).toBe(300);
    expect(record(storage.state)).toBeUndefined();
    expect(await commitWithTimers(() => transact(state => attemptAdmission(state, 'valid-code-hash', {}, KEY, OPEN + 60000), storage.adapter, OPEN + 60000))).toEqual({ kind: 'admitted', member: null });
    expect(record(storage.state, `${KEY}:burst`)).toEqual({ key: `${KEY}:burst`, count: 1, until: OPEN + 120000 });
    } finally { vi.useRealTimers(); }
  });

  it('keeps the failed-guess budget across burst windows and resets it only at fifteen minutes', () => {
    const state = initialState();
    for (let index = 0; index < 10; index++) expect(attemptAdmission(state, null, {}, KEY, OPEN).kind).toBe('invalid');
    expect(attemptAdmission(state, null, {}, KEY, OPEN + 60000).kind).toBe('throttled');
    expect(record(state)?.count).toBe(11);
    expect(record(state, `${KEY}:burst`)?.count).toBe(1);
    expect(attemptAdmission(state, null, {}, KEY, OPEN + 15 * 60000).kind).toBe('invalid');
    expect(record(state)?.count).toBe(1);
  });

  it('commits burst usage for a known code even when registration validation rejects the profile', async () => {
    vi.useFakeTimers();
    try {
    const state = initialState(); state.codes.push({ hash: 'known-code', claimedBy: null });
    const storage = storedAdmissions(state);
    for (let index = 0; index < 300; index++) {
      const result = await commitWithTimers(() => transact(s => attemptAdmission(s, 'known-code', { realName: '짧', nickname: '별명' }, KEY, OPEN), storage.adapter, OPEN));
      expect(result).toMatchObject({ kind: 'rejected', status: 400 });
    }
    expect(await commitWithTimers(() => transact(s => attemptAdmission(s, 'known-code', {}, KEY, OPEN), storage.adapter, OPEN))).toEqual({ kind: 'throttled' });
    expect(record(storage.state, `${KEY}:burst`)?.count).toBe(300);
    expect(record(storage.state)).toBeUndefined();
    expect(storage.state.participants).toEqual([]);
    expect(storage.state.codes[0].claimedBy).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('does not convert unexpected server failures into recoverable validation outcomes', async () => {
    const state = initialState(); state.codes.push({ hash: 'known-code', claimedBy: null });
    const storage = storedAdmissions(state);
    const input = { get realName(): string { throw new Error('unexpected failure'); }, nickname: '별명' };
    await expect(transact(s => attemptAdmission(s, 'known-code', input, KEY, OPEN), storage.adapter, OPEN)).rejects.toThrow('unexpected failure');
    expect(storage.writes).toBe(0);
  });

  it('rejects manually closed admission before creating any new attempt state', () => {
    const state = initialState(); state.expired = true;
    expect(() => attemptAdmission(state, null, {}, KEY, OPEN)).toThrowError(expect.objectContaining({ status: 410 }));
    expect(state.attempts).toEqual([]);
  });

  it('keeps admission open after 72 hours until the operator explicitly deletes the event data', () => {
    const state = initialState(); state.codes.push({ hash: 'known-code', claimedBy: null }); reveal(state, CLOSE);
    expect(attemptAdmission(state, 'known-code', {}, KEY, CLOSE + 72 * 60 * 60 * 1000)).toEqual({ kind: 'admitted', member: null });
    expect(state.expired).toBe(false);
  });
});
