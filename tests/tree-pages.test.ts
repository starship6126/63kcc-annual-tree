import { describe, expect, it } from 'vitest';
import { getTreePage, ORNAMENTS_PER_TREE } from '../lib/tree-pages';

describe('ornament tree pages', () => {
  it('keeps an empty tree as one usable page', () => {
    expect(getTreePage([], 0)).toEqual({ items: [], index: 0, totalPages: 1, total: 0 });
    expect(ORNAMENTS_PER_TREE).toBe(24);
  });

  it.each([1, 24, 25, 49, 80])('shows all %i ornaments exactly once in their existing order', total => {
    const ornaments = Array.from({ length: total }, (_, id) => Object.freeze({ id: `letter-${id}` }));
    const original = [...ornaments];
    Object.freeze(ornaments);
    const totalPages = Math.ceil(total / 24);
    const pages = Array.from({ length: totalPages }, (_, index) => getTreePage(ornaments, index));
    for (const [index, page] of pages.entries()) {
      expect(page.index).toBe(index);
      expect(page.totalPages).toBe(totalPages);
      expect(page.total).toBe(total);
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.items.length).toBeLessThanOrEqual(24);
    }
    const flattened = pages.flatMap(page => page.items);
    expect(flattened).toEqual(original);
    expect(new Set(flattened.map(item => item.id)).size).toBe(total);
    expect(ornaments).toEqual(original);
  });

  it('clamps the selected tree when ornaments have been deleted or hidden', () => {
    const ornaments = Array.from({ length: 49 }, (_, id) => id);
    expect(getTreePage(ornaments, 2).items).toEqual([48]);
    expect(getTreePage(ornaments.slice(0, 24), 2)).toEqual({
      items: ornaments.slice(0, 24), index: 0, totalPages: 1, total: 24,
    });
    expect(getTreePage([], 2).index).toBe(0);
  });

  it.each([[-1, 0], [1.8, 1], [99, 2], [NaN, 0], [Infinity, 0], [-Infinity, 0]])(
    'normalizes page index %s to %i', (requested, expected) => {
      const page = getTreePage(Array.from({ length: 49 }, (_, id) => id), requested);
      expect(page.index).toBe(expected);
      expect(page.items[0]).toBe(expected * 24);
    },
  );
});
