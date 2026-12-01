import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, initialState, register } from '../lib/domain';
import { deleteUnusedParticipationCodes, issueParticipationCodes, participationCodeInventory } from '../lib/participation-codes';
import * as security from '../lib/security';

const NOW = Date.parse('2026-12-01T12:00:00+09:00');
const FIRST = 'A1B2C';
const SECOND = 'D3E4F';
const THIRD = 'G5H6J';

beforeEach(() => vi.stubEnv('SESSION_SECRET', 'participation-code-tests-secret-at-least-32-characters'));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

function fixedCodes(...codes: string[]) {
  const generator = vi.spyOn(security, 'newCode');
  for (const code of codes) generator.mockReturnValueOnce(code);
  return generator;
}

function expectStatus(action: () => unknown, status: number) {
  try { action(); throw new Error('Expected operation to fail'); }
  catch (error) { expect(error).toBeInstanceOf(AppError); expect((error as AppError).status).toBe(status); }
}

describe('durable organizer participation-code inventory', () => {
  it('issues exactly the requested number, keeping encrypted codes and hashes without plaintext fields', () => {
    const state = initialState(); fixedCodes(FIRST, SECOND);
    const codes = issueParticipationCodes(state, 2, NOW);
    expect(codes).toEqual([FIRST, SECOND]);
    expect(state.codes).toHaveLength(2); expect(state.participants).toEqual([]);
    expect(new Set(state.codes.map(code => code.id)).size).toBe(2);
    for (const [index, record] of state.codes.entries()) {
      expect(record.hash).toBe(security.digest(codes[index]));
      expect(record.claimedBy).toBeNull();
      expect(record.createdAt).toBe(new Date(NOW).toISOString());
      expect(record.encryptedCode).toBeTruthy(); expect(record.encryptedCode).not.toBe(codes[index]);
      expect(record).not.toHaveProperty('code');
      expect(security.decryptCode(record.encryptedCode!)).toBe(codes[index]);
    }
    const serialized = JSON.stringify(state);
    for (const code of codes) expect(serialized).not.toContain(JSON.stringify(code));
  });

  it('recovers code inventory after serializing and reloading persisted state without changing IDs', () => {
    const state = initialState(); fixedCodes(FIRST, SECOND); issueParticipationCodes(state, 2, NOW);
    const serialized = JSON.stringify(state);
    const reloaded = JSON.parse(serialized) as typeof state;
    expect(participationCodeInventory(reloaded, NOW)).toEqual(state.codes.map((record, index) => ({
      id: record.id, code: [FIRST, SECOND][index], used: false, realName: null, nickname: null,
      createdAt: new Date(NOW).toISOString(), legacy: false,
    })));
    expect(JSON.stringify(reloaded)).toBe(serialized);
    expect(participationCodeInventory(reloaded, NOW)).toEqual(participationCodeInventory(state, NOW));
  });

  it('shows the actual registrant name and nickname after a code is claimed, including a return visit', () => {
    const state = initialState(); fixedCodes(FIRST, SECOND); issueParticipationCodes(state, 2, NOW);
    const joined = register(state, security.digest(FIRST), { realName: '김참여', nickname: '작은겨울별' }, NOW)!;
    const reloaded = JSON.parse(JSON.stringify(state)) as typeof state;
    const inventory = participationCodeInventory(reloaded, NOW);
    expect(inventory[0]).toMatchObject({ code: FIRST, used: true, realName: '김참여', nickname: '작은겨울별', legacy: false });
    expect(inventory[1]).toMatchObject({ code: SECOND, used: false, realName: null, nickname: null });
    expect(register(reloaded, security.digest(FIRST), {}, NOW)?.id).toBe(joined.id);
    expect(participationCodeInventory(reloaded, NOW)).toEqual(inventory);
    expect(Object.keys(inventory[0]).sort()).toEqual(['id', 'code', 'used', 'realName', 'nickname', 'createdAt', 'legacy'].sort());
  });

  it('keeps legacy hash-only codes identifiable without claiming they can be recovered', () => {
    const state = initialState();
    state.codes = [{ hash: 'legacy-used-hash', claimedBy: 'missing-member' }, { hash: 'legacy-unused-hash', claimedBy: null }];
    expect(participationCodeInventory(state, NOW)).toEqual([
      { id: 'legacy-used-hash', code: null, used: true, realName: null, nickname: null, createdAt: null, legacy: true },
      { id: 'legacy-unused-hash', code: null, used: false, realName: null, nickname: null, createdAt: null, legacy: true },
    ]);
  });

  it('fails closed instead of exposing a plaintext fallback when an encrypted record cannot be read', () => {
    const state = initialState(); fixedCodes(FIRST); issueParticipationCodes(state, 1, NOW);
    state.codes[0].encryptedCode = 'damaged-ciphertext';
    expect(() => participationCodeInventory(state, NOW)).toThrow();
    expect(JSON.stringify(state)).not.toContain(JSON.stringify(FIRST));
  });
});

describe('deleting only unused participation codes', () => {
  it('removes unused new and legacy codes while protecting every claimed record and preserving return login', () => {
    const state = initialState(); fixedCodes(FIRST, SECOND); issueParticipationCodes(state, 2, NOW);
    const member = register(state, security.digest(FIRST), { realName: '박참여', nickname: '밤하늘' }, NOW)!;
    state.codes.push({ hash: 'orphan-claimed-hash', claimedBy: 'missing-member' }, { hash: 'legacy-unused-hash', claimedBy: null });
    const protectedRecords = structuredClone(state.codes.filter(code => code.claimedBy !== null));
    expect(deleteUnusedParticipationCodes(state, NOW)).toEqual({ deleted: 2, protected: 2 });
    expect(state.codes).toEqual(protectedRecords); expect(state.participants).toHaveLength(1);
    expect(register(state, security.digest(FIRST), {}, NOW)?.id).toBe(member.id);
    expect(participationCodeInventory(state, NOW).map(code => code.used)).toEqual([true, true]);
    expect(deleteUnusedParticipationCodes(state, NOW)).toEqual({ deleted: 0, protected: 2 });
  });

  it('treats a claimed code as protected even when its participant record is missing', () => {
    const state = initialState(); state.codes = [{ hash: 'already-claimed', claimedBy: 'not-in-member-list' }];
    const before = structuredClone(state);
    expect(deleteUnusedParticipationCodes(state, NOW)).toEqual({ deleted: 0, protected: 1 });
    expect(state).toEqual(before);
  });

  it('handles empty inventory without inventing deleted or protected codes', () => {
    const state = initialState();
    expect(deleteUnusedParticipationCodes(state, NOW)).toEqual({ deleted: 0, protected: 0 });
    expect(participationCodeInventory(state, NOW)).toEqual([]);
  });
});

describe('atomic issuance, uniqueness, and manual expiry', () => {
  it.each([0, -1, 101, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', true, false, null, undefined, {}, []])('rejects invalid count %j before generating or mutating anything', count => {
    const state = initialState(); const before = structuredClone(state); const generator = vi.spyOn(security, 'newCode');
    expectStatus(() => issueParticipationCodes(state, count, NOW), 400);
    expect(generator).not.toHaveBeenCalled(); expect(state).toEqual(before);
  });

  it('accepts the upper batch limit and produces distinct encrypted inventory entries', () => {
    const state = initialState();
    const codes = issueParticipationCodes(state, 100, NOW);
    expect(codes).toHaveLength(100); expect(new Set(codes).size).toBe(100);
    expect(new Set(state.codes.map(code => code.hash)).size).toBe(100);
    expect(participationCodeInventory(JSON.parse(JSON.stringify(state)), NOW).map(code => code.code)).toEqual(codes);
  });

  it('skips existing and in-batch collisions before committing a complete batch', () => {
    const state = initialState(); state.codes.push({ hash: security.digest(FIRST), claimedBy: null });
    fixedCodes(FIRST, SECOND, SECOND, THIRD);
    expect(issueParticipationCodes(state, 2, NOW)).toEqual([SECOND, THIRD]);
    expect(state.codes).toHaveLength(3); expect(new Set(state.codes.map(code => code.hash)).size).toBe(3);
  });

  it('bounds repeated collisions and leaves the original inventory unchanged instead of storing a partial batch', () => {
    const state = initialState(); state.codes.push({ hash: security.digest(FIRST), claimedBy: null });
    const before = structuredClone(state);
    const generator = vi.spyOn(security, 'newCode').mockReturnValue(FIRST).mockReturnValueOnce(SECOND);
    expectStatus(() => issueParticipationCodes(state, 2, NOW), 503);
    expect(generator.mock.calls.length).toBeGreaterThan(1); expect(generator.mock.calls.length).toBeLessThanOrEqual(64);
    expect(state).toEqual(before);
  });

  it('does not store any of a batch if encryption fails midway', () => {
    const state = initialState(); const before = structuredClone(state); fixedCodes(FIRST, SECOND);
    const firstEncrypted = security.encryptCode(FIRST);
    vi.spyOn(security, 'encryptCode').mockReturnValueOnce(firstEncrypted).mockImplementationOnce(() => { throw new Error('encryption unavailable'); });
    expect(() => issueParticipationCodes(state, 2, NOW)).toThrow('encryption unavailable');
    expect(state).toEqual(before);
  });

  it('hides inventory and rejects issuance or deletion when organizers manually end the event', () => {
    const state = initialState(); fixedCodes(FIRST); issueParticipationCodes(state, 1, NOW);
    state.expired = true; const before = structuredClone(state);
    expect(participationCodeInventory(state, NOW)).toEqual([]);
    expectStatus(() => issueParticipationCodes(state, 1, NOW), 410);
    expectStatus(() => deleteUnusedParticipationCodes(state, NOW), 410);
    expect(state).toEqual(before);
  });

  it('keeps inventory available after calendar dates pass until the explicit expiry flag is set', () => {
    const state = initialState(); state.revealedAt = '2026-12-19T22:00:00+09:00';
    const later = Date.parse('2027-01-01T12:00:00+09:00');
    fixedCodes(FIRST); expect(issueParticipationCodes(state, 1, later)).toEqual([FIRST]);
    expect(participationCodeInventory(state, later)[0].code).toBe(FIRST);
    expect(deleteUnusedParticipationCodes(state, later)).toEqual({ deleted: 1, protected: 0 });
  });
});
