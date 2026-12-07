import { describe, expect, it } from 'vitest';
import { arrangeTreeOrnaments, getTreePage, ORNAMENTS_PER_TREE } from '../lib/tree-pages';

function ornamentsAt(slots: number[]) {
  return slots.map(slot => ({ id: `letter-${slot}`, slot }));
}

describe('visible ornament placement', () => {
  it('fills branches from the top in saved order even when the first saved slots are empty', () => {
    const residents = ornamentsAt(Array.from({ length: 14 }, (_, i) => 10 + i));
    const overflow = ornamentsAt([24, 49]);
    const visible = Object.freeze([...residents, ...overflow].reverse().map(item => Object.freeze(item)));
    const placements = arrangeTreeOrnaments(visible);
    const page = getTreePage(placements, 1);

    expect(page).toMatchObject({ index: 0, totalPages: 1, total: 16 });
    expect(page.items).toEqual([...residents, ...overflow].map((ornament, branch) => ({ ornament, branch })));
    expect(page.items[0].ornament).toBe(visible[visible.length - 1]);
  });

  it.each([0, 1, 23, 24, 25, 47, 48, 49, 72, 73])('packs %i visible ornaments across sparse saved slots', count => {
    const visible = ornamentsAt(Array.from({ length: count }, (_, i) => i * 25 + 5));
    const placements = arrangeTreeOrnaments(visible);
    const pages = Math.max(1, Math.ceil(count / ORNAMENTS_PER_TREE));
    for (let index = 0; index < pages; index++) {
      const page = getTreePage(placements, index);
      expect(page.totalPages).toBe(pages);
      expect(page.items).toHaveLength(Math.min(ORNAMENTS_PER_TREE, count - index * ORNAMENTS_PER_TREE));
      const branches = page.items.map(item => item.branch);
      expect(branches).toEqual(Array.from({ length: page.items.length }, (_, branch) => branch));
    }
    expect(placements.map(entry => entry.ornament)).toEqual(visible);
  });

  it('appends new ornaments after the existing ones and starts the next tree at its top', () => {
    const initial = ornamentsAt([3, 9, 19, 24, 27]);
    const appended = [...initial, ...ornamentsAt(Array.from({ length: 20 }, (_, i) => i + 30))];
    const placements = arrangeTreeOrnaments(appended);
    expect(placements.slice(0, initial.length)).toEqual(arrangeTreeOrnaments(initial));
    expect(getTreePage(placements, 0).items).toHaveLength(24);
    expect(getTreePage(placements, 1).items).toEqual([{ ornament: appended[24], branch: 0 }]);
  });

  it('moves later ornaments up in order when a branch is vacated and drops the empty second tree', () => {
    const visible = ornamentsAt(Array.from({ length: 25 }, (_, i) => i));
    const first = arrangeTreeOrnaments(visible);
    const remaining = arrangeTreeOrnaments(visible.filter(ornament => ornament.slot !== 7));
    const page = getTreePage(remaining, 1);
    expect(page).toMatchObject({ index: 0, totalPages: 1, total: 24 });
    expect(page.items.slice(0, 7)).toEqual(first.slice(0, 7));
    expect(page.items.slice(7)).toEqual(visible.slice(8).map((ornament, index) => ({ ornament, branch: index + 7 })));
    expect(getTreePage(first, 1).items).toEqual([{ ornament: visible[24], branch: 0 }]);
  });

  it('gives missing, invalid and duplicate legacy slots distinct branches without changing the input', () => {
    const visible = [{ id: 'no slot' }, { id: 'negative', slot: -8 }, { id: 'invalid', slot: NaN },
      { id: 'duplicate', slot: 0 }, { id: 'distant', slot: Number.MAX_SAFE_INTEGER - 1 }];
    const original = structuredClone(visible);
    const placed = arrangeTreeOrnaments(visible);
    expect(visible).toEqual(original);
    expect(placed.map(entry => entry.ornament.id)).toEqual(['no slot', 'duplicate', 'negative', 'invalid', 'distant']);
    expect(new Set(placed.map(entry => entry.branch)).size).toBe(5);
  });
});
