import { describe, expect, it } from 'vitest';
import { arrangeTreeOrnaments, getTreePage, ORNAMENTS_PER_TREE } from '../lib/tree-pages';

function ornamentsAt(slots: number[]) {
  return slots.map(slot => ({ id: `letter-${slot}`, slot }));
}

describe('visible ornament placement', () => {
  it('brings overflow onto a partly filled tree and preserves its occupied branches', () => {
    const residents = ornamentsAt(Array.from({ length: 14 }, (_, i) => 10 + i));
    const overflow = ornamentsAt([24, 49]);
    const visible = Object.freeze([...residents, ...overflow].reverse().map(item => Object.freeze(item)));
    const placements = arrangeTreeOrnaments(visible);
    const page = getTreePage(placements, 1);

    expect(page).toMatchObject({ index: 0, totalPages: 1, total: 16 });
    expect(page.items).toEqual([
      ...residents.map(ornament => ({ ornament, branch: ornament.slot })),
      { ornament: overflow[0], branch: 0 },
      { ornament: overflow[1], branch: 1 },
    ]);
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
      expect(new Set(branches).size).toBe(branches.length);
      expect(branches.every(branch => branch >= 0 && branch < ORNAMENTS_PER_TREE)).toBe(true);
    }
    expect(placements.map(entry => entry.ornament)).toEqual(visible);
  });

  it('keeps existing placements when new ornaments fill gaps and start another tree', () => {
    const initial = ornamentsAt([3, 9, 19, 24, 27]);
    const appended = [...initial, ...ornamentsAt(Array.from({ length: 20 }, (_, i) => i + 30))];
    const placements = arrangeTreeOrnaments(appended);
    expect(placements.slice(0, initial.length)).toEqual(arrangeTreeOrnaments(initial));
    expect(getTreePage(placements, 0).items).toHaveLength(24);
    expect(getTreePage(placements, 1).items).toEqual([{ ornament: appended[24], branch: 0 }]);
  });

  it('fills a newly vacant branch from the second tree and clamps the page when that tree empties', () => {
    const visible = ornamentsAt(Array.from({ length: 25 }, (_, i) => i));
    const first = arrangeTreeOrnaments(visible);
    const remaining = arrangeTreeOrnaments(visible.filter(ornament => ornament.slot !== 7));
    const page = getTreePage(remaining, 1);
    expect(page).toMatchObject({ index: 0, totalPages: 1, total: 24 });
    expect(page.items.slice(0, -1)).toEqual(first.slice(0, 24).filter(entry => entry.branch !== 7));
    expect(page.items.at(-1)).toEqual({ ornament: visible[24], branch: 7 });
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
