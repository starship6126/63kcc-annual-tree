import { describe, expect, it } from 'vitest';
import { deleteManagedLetter, eventView } from '../lib/domain';
import { fixture, OPEN, write } from './fixtures';

describe('single managed letter removal', () => {
  it('deletes only the specified letter even while writing and reading are closed', () => {
    const state = fixture(); const target = write(state, 0); const other = write(state, 1); const privateLetter = write(state, 2, 3);
    state.nextTreeSlot = 20; state.writingOpen = false; state.readingOpen = false;
    const before = structuredClone(state);
    expect(deleteManagedLetter(state, target.id)).toEqual({ deleted: true });
    expect(state).toEqual({ ...before, letters: [other, privateLetter] });
    expect(eventView(state, null, false, OPEN).ornaments.map(letter => letter.id)).toEqual([other.id]);
  });

  it.each([false, true])('supports removing a private hidden=%s record once its caller has authorized it', hidden => {
    const state = fixture(); const privateLetter = write(state, 0, 1); privateLetter.hidden = hidden; const retained = write(state, 2);
    const before = structuredClone(state);
    expect(deleteManagedLetter(state, privateLetter.id)).toEqual({ deleted: true });
    expect(state).toEqual({ ...before, letters: [retained] });
    expect(eventView(state, state.participants[1].id, false, OPEN).inboxCount).toBe(0);
  });

  it('rejects unknown IDs and expired events before changing any legacy slot or event state', () => {
    const state = fixture(); const letter = write(state); delete letter.treeSlot; delete state.nextTreeSlot;
    for (const id of ['missing-letter', state.participants[0].id]) {
      const before = structuredClone(state);
      expect(() => deleteManagedLetter(state, id)).toThrow(expect.objectContaining({ status: 404 })); expect(state).toEqual(before);
    }
    state.expired = true; const before = structuredClone(state);
    expect(() => deleteManagedLetter(state, letter.id)).toThrow(expect.objectContaining({ status: 410 })); expect(state).toEqual(before);
  });

  it('migrates the final legacy ornament before deleting it so its old slot can never be reused', () => {
    const state = fixture(); const letter = write(state); delete letter.treeSlot; delete state.nextTreeSlot;
    expect(eventView(state, null, false, OPEN).ornaments[0].slot).toBe(0);
    deleteManagedLetter(state, letter.id);
    expect(state.letters).toEqual([]); expect(state.nextTreeSlot).toBe(1);
    const appended = write(state); expect(appended.treeSlot).toBe(1); expect(state.nextTreeSlot).toBe(2);
  });
});
