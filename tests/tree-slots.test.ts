import { describe, expect, it } from 'vitest';
import { ensureTreeSlots, eventView, removeLetter, removeParticipant, saveLetter, type State } from '../lib/domain';
import { transact, type Adapter } from '../lib/store';
import { fixture, OPEN, write } from './fixtures';

const visible = (state: State) => eventView(state, null, false, OPEN).ornaments;
const positions = (state: State) => Object.fromEntries(visible(state).map(letter => [letter.id, letter.slot]));
function legacy(state: State) {
  delete state.nextTreeSlot;
  for (const letter of state.letters) delete letter.treeSlot;
  return state;
}

describe('permanent append-only tree positions', () => {
  it('starts at zero, crosses a 24-ornament tree boundary and retains every existing position after appends and reloads', () => {
    const state = fixture(1);
    for (let index = 0; index < 24; index++) write(state, 0, null, `처음 편지 ${index}`);
    const first = positions(state);
    expect(Object.values(first)).toEqual(Array.from({ length: 24 }, (_, index) => index));
    for (let index = 0; index < 6; index++) write(state, 0, null, `새 편지 ${index}`);
    for (const [id, slot] of Object.entries(first)) expect(positions(state)[id]).toBe(slot);
    const reloaded: State = JSON.parse(JSON.stringify(state));
    const previous = positions(reloaded); const added = write(reloaded);
    expect(added.treeSlot).toBe(30); expect(reloaded.nextTreeSlot).toBe(31);
    expect(positions(reloaded)).toMatchObject(previous);
    expect(new Set(visible(reloaded).map(letter => letter.slot)).size).toBe(31);
  });

  it('leaves holes after hiding, deleting and participant removal rather than moving or reusing other ornaments', () => {
    const state = fixture(3);
    const first = write(state, 0), hidden = write(state, 1), deleted = write(state, 2);
    hidden.hidden = true; removeLetter(state, state.participants[2].id, deleted.id, OPEN);
    const added = write(state, 0);
    expect(positions(state)).toEqual({ [first.id]: 0, [added.id]: 3 });
    hidden.hidden = false;
    expect(positions(state)).toEqual({ [first.id]: 0, [hidden.id]: 1, [added.id]: 3 });
    removeParticipant(state, state.participants[1].ticketId);
    const next = write(state, 0);
    expect(positions(state)).toEqual({ [first.id]: 0, [added.id]: 3, [next.id]: 4 });
  });

  it('allocates only when a private letter first becomes public and keeps that slot through later private conversions', () => {
    const state = fixture(2); const author = state.participants[0].id;
    const privateLetter = write(state, 0, 1), publicLetter = write(state, 0);
    expect(privateLetter.treeSlot).toBeUndefined(); expect(publicLetter.treeSlot).toBe(0);
    saveLetter(state, author, { body: '전체에게', ornament: 'heart', recipientId: null }, privateLetter.id, OPEN);
    expect(privateLetter.treeSlot).toBe(1);
    const formerPublicId = privateLetter.id;
    saveLetter(state, author, { body: '다시 비밀', ornament: 'bell', recipientId: state.participants[1].id }, privateLetter.id, OPEN);
    expect(privateLetter.id).not.toBe(formerPublicId); expect(privateLetter.treeSlot).toBe(1);
    expect(visible(state).map(letter => letter.id)).toEqual([publicLetter.id]);
    expect(JSON.stringify(visible(state))).not.toContain(privateLetter.id);
    expect(write(state, 0).treeSlot).toBe(2);
    saveLetter(state, author, { body: '다시 전체에게', ornament: 'snow', recipientId: null }, privateLetter.id, OPEN);
    expect(positions(state)[privateLetter.id]).toBe(1); expect(state.nextTreeSlot).toBe(3);
  });

  it('projects visible legacy letters in their existing filtered order without changing GET state, then persists exactly that projection', () => {
    const state = fixture(3);
    write(state, 0, 1);
    const hidden = write(state, 0); hidden.hidden = true;
    const first = write(state, 1), second = write(state, 2);
    legacy(state); const before = structuredClone(state);
    expect(positions(state)).toEqual({ [first.id]: 0, [second.id]: 1 });
    expect(state).toEqual(before);
    ensureTreeSlots(state);
    expect(positions(state)).toEqual({ [first.id]: 0, [second.id]: 1 });
    expect(hidden.treeSlot).toBe(2); expect(state.letters[0].treeSlot).toBeUndefined();
    const reloaded: State = JSON.parse(JSON.stringify(state));
    expect(write(reloaded).treeSlot).toBe(3);
    expect(positions(reloaded)).toMatchObject({ [first.id]: 0, [second.id]: 1 });
  });

  it('reserves stored private and hidden slots, repairs invalid or duplicate slots deterministically, and never trusts a smaller counter', () => {
    const state = fixture(2);
    const privateLetter = write(state, 0, 1), fixed = write(state, 0), duplicate = write(state, 0);
    const missing = write(state, 0), invalid = write(state, 0), negative = write(state, 0), fractional = write(state, 0);
    privateLetter.treeSlot = 7; fixed.treeSlot = 2; duplicate.treeSlot = 2;
    delete missing.treeSlot;
    Object.assign(invalid, { treeSlot: null }); negative.treeSlot = -1; fractional.treeSlot = 1.5;
    state.nextTreeSlot = 1;
    const projected = positions(state);
    expect(projected).toEqual({ [fixed.id]: 2, [duplicate.id]: 8, [missing.id]: 9, [invalid.id]: 10, [negative.id]: 11, [fractional.id]: 12 });
    ensureTreeSlots(state);
    expect(positions(state)).toEqual(projected); expect(privateLetter.treeSlot).toBe(7);
    expect(write(state, 0).treeSlot).toBe(13);
  });

  it('keeps the saved counter when the final public letter disappears, including after a reload', () => {
    const state = fixture(1); const letter = write(state);
    state.nextTreeSlot = 20;
    removeLetter(state, state.participants[0].id, letter.id, OPEN);
    const reloaded: State = JSON.parse(JSON.stringify(state));
    expect(write(reloaded).treeSlot).toBe(20);
    Object.assign(reloaded, { nextTreeSlot: Number.NaN });
    expect(write(reloaded).treeSlot).toBe(21);
  });

  it('repairs non-numeric, non-finite, fractional and unsafe legacy positions without mutating their GET projection', () => {
    for (const value of [null, Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, '0', Number.MAX_SAFE_INTEGER]) {
      const state = fixture(1); const letter = write(state); Object.assign(letter, { treeSlot: value });
      delete state.nextTreeSlot;
      expect(positions(state)).toEqual({ [letter.id]: 0 });
      expect(Object.is(letter.treeSlot, value)).toBe(true);
      ensureTreeSlots(state); expect(letter.treeSlot).toBe(0); expect(write(state).treeSlot).toBe(1);
    }
  });

  it('migrates before a non-letter transaction hides a legacy ornament and retains the migration on a CAS retry', async () => {
    const state = fixture(2); const first = write(state, 0), second = write(state, 1); legacy(state);
    let persisted = structuredClone(state); let version = 0; let writes = 0;
    const adapter: Adapter = {
      async read() { return { state: structuredClone(persisted), etag: String(version) }; },
      async write(next, etag) {
        writes++;
        if (writes === 1) { version++; throw new Error('Precondition failed'); }
        expect(etag).toBe(String(version)); persisted = structuredClone(next); version++;
      },
    };
    await transact(current => { current.letters.find(letter => letter.id === first.id)!.hidden = true; }, adapter);
    expect(writes).toBe(2); expect(persisted.letters.find(letter => letter.id === first.id)!.treeSlot).toBe(0);
    expect(positions(persisted)).toEqual({ [second.id]: 1 });
    expect(write(persisted).treeSlot).toBe(2);
  });

  it('snapshots legacy slots before direct deletion or participant deletion can compact the visible array', () => {
    const state = fixture(3); const first = write(state, 0), second = write(state, 1), third = write(state, 2); legacy(state);
    removeLetter(state, state.participants[0].id, first.id, OPEN);
    expect(positions(state)).toEqual({ [second.id]: 1, [third.id]: 2 });
    removeParticipant(state, state.participants[1].ticketId);
    expect(positions(state)).toEqual({ [third.id]: 2 }); expect(write(state, 0).treeSlot).toBe(3);
  });
});
