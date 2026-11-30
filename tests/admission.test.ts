import { describe, expect, it } from 'vitest';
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

describe('transactional participation admission', () => {
  it('commits invalid-code failures as outcomes so API errors cannot roll the counter back', async () => {
    const storage = storedAdmissions(initialState());
    for (let index = 0; index < 11; index++) {
      const result = await transact(state => attemptAdmission(state, 'unknown-code-hash', {}, 'shared-ip-hash', OPEN), storage.adapter, OPEN);
      expect(result.kind).toBe(index < 10 ? 'invalid' : 'throttled');
    }
    expect(storage.state.attempts).toEqual([{ key: 'shared-ip-hash', count: 11, until: OPEN + 15 * 60 * 1000 }]);
    expect(storage.writes).toBe(11); expect(storage.state.participants).toEqual([]);
  });

  it('does not lose failed guesses when concurrent attempts retry against the same state', async () => {
    const storage = storedAdmissions(initialState());
    const results = await Promise.all([
      transact(state => attemptAdmission(state, null, {}, 'shared-ip-hash', OPEN), storage.adapter, OPEN),
      transact(state => attemptAdmission(state, 'unknown-code-hash', {}, 'shared-ip-hash', OPEN), storage.adapter, OPEN),
    ]);
    expect(results.map(result => result.kind)).toEqual(['invalid', 'invalid']);
    expect(storage.state.attempts[0].count).toBe(2); expect(storage.state.attempts).toHaveLength(1);
  });

  it('keeps valid admission and one-account claiming atomic alongside a throttled invalid attempt', async () => {
    const seed = initialState(); seed.codes.push({ hash: 'valid-code-hash', claimedBy: null });
    for (let index = 0; index < 10; index++) throttle(seed, 'shared-ip-hash', OPEN);
    const storage = storedAdmissions(seed);
    const validInput = { realName: '참가자', nickname: '겨울눈꽃' };
    const results = await Promise.all([
      transact(state => attemptAdmission(state, null, {}, 'shared-ip-hash', OPEN), storage.adapter, OPEN),
      transact(state => attemptAdmission(state, 'valid-code-hash', validInput, 'shared-ip-hash', OPEN), storage.adapter, OPEN),
      transact(state => attemptAdmission(state, 'valid-code-hash', validInput, 'shared-ip-hash', OPEN), storage.adapter, OPEN),
    ]);
    expect(results[0].kind).toBe('throttled');
    const members = results.slice(1).map(result => result.kind === 'admitted' ? result.member : null);
    expect(members.every(member => member !== null)).toBe(true);
    expect(members[0]?.id).toBe(members[1]?.id);
    expect(storage.state.participants).toHaveLength(1);
    expect(storage.state.codes[0].claimedBy).toBe(members[0]?.id);
    expect(storage.state.attempts[0].count).toBe(11);
  });

  it('does not consume or clear existing failure records during code verification', async () => {
    const seed = initialState(); seed.codes.push({ hash: 'valid-code-hash', claimedBy: null });
    throttle(seed, 'shared-ip-hash', OPEN);
    const storage = storedAdmissions(seed);
    for (let index = 0; index < 20; index++) {
      expect(await transact(state => attemptAdmission(state, 'valid-code-hash', {}, 'shared-ip-hash', OPEN), storage.adapter, OPEN)).toEqual({ kind: 'admitted', member: null });
    }
    expect(storage.state.attempts).toEqual(seed.attempts);
    expect(storage.state.codes[0].claimedBy).toBeNull();
  });

  it('rejects expired admission before creating any new failure state', () => {
    const state = initialState(); reveal(state, CLOSE);
    expect(() => attemptAdmission(state, null, {}, 'shared-ip-hash', CLOSE + 72 * 60 * 60 * 1000)).toThrowError(expect.objectContaining({ status: 410 }));
    expect(state.attempts).toEqual([]);
  });
});
