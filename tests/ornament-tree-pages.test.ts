import { describe, expect, it } from 'vitest';
import { getOrnamentTreePage, getOrnamentTreePageIndex } from '../lib/tree-pages';

describe('persistent ornament slot pages', () => {
  it('keeps every ornament in its reserved slot when more ornaments arrive', () => {
    const first = [{ id: 'first', slot: 0 }];
    const appended = [...first, ...Array.from({ length: 49 }, (_, index) => ({ id: `next-${index}`, slot: index + 1 }))];
    expect(getOrnamentTreePage(first, 0).items[0]).toBe(first[0]);
    expect(getOrnamentTreePage(appended, 0).items[0]).toBe(first[0]);
    expect(getOrnamentTreePage(appended, 0).items.map(item => item.slot)).toEqual(Array.from({ length: 24 }, (_, index) => index));
    expect(getOrnamentTreePage(appended, 2).items.map(item => item.slot)).toEqual([48, 49]);
  });

  it('leaves deleted/hidden slot holes and skips entirely empty trees without moving remaining slots', () => {
    const ornaments = [{ id: 'later', slot: 25 }, { id: 'first', slot: 1 }, { id: 'last', slot: 73 }];
    const frozen = ornaments.map(item => ({ ...item }));
    const pages = [0, 1, 2].map(index => getOrnamentTreePage(ornaments, index));
    expect(pages.map(page => page.slotPage)).toEqual([0, 1, 3]);
    expect(pages.map(page => page.items.map(item => item.slot))).toEqual([[1], [25], [73]]);
    expect(pages.map(page => page.totalPages)).toEqual([3, 3, 3]);
    expect(pages.map(page => page.total)).toEqual([3, 3, 3]);
    expect(ornaments).toEqual(frozen);
    expect(getOrnamentTreePageIndex(ornaments, 73)).toBe(2);
    expect(getOrnamentTreePageIndex(ornaments, 26)).toBe(1);
    expect(getOrnamentTreePageIndex(ornaments, 48)).toBe(0);
  });

  it('orders each tree by saved slot rather than letter creation or publication time', () => {
    const ornaments = Object.freeze([Object.freeze({ slot: 3 }), Object.freeze({ slot: 0 }), Object.freeze({ slot: 2 })]);
    expect(getOrnamentTreePage(ornaments, 0).items.map(item => item.slot)).toEqual([0, 2, 3]);
    expect(ornaments.map(item => item.slot)).toEqual([3, 0, 2]);
  });

  it('returns one empty usable tree after deletion of all public letters', () => {
    expect(getOrnamentTreePage([], 5)).toEqual({ items: [], index: 0, slotPage: 0, totalPages: 1, total: 0 });
    expect(getOrnamentTreePageIndex([], 0)).toBe(0);
  });

  it('supports legacy client payloads until all callers receive explicit slots', () => {
    const legacy = [{ id: 'legacy' }, { id: 'invalid', slot: -1 }, { id: 'invalid-number', slot: NaN }];
    expect(getOrnamentTreePage(legacy, 0).items).toEqual(legacy);
    expect(getOrnamentTreePageIndex(legacy, NaN)).toBe(0);
  });

  it.each([[-1, 0], [1.8, 1], [Infinity, 0], [NaN, 0], [99, 2]])('clamps requested page %s', (requested, expected) => {
    const page = getOrnamentTreePage([{ slot: 0 }, { slot: 24 }, { slot: 48 }], requested);
    expect(page.index).toBe(expected);
    expect(page.slotPage).toBe(expected);
  });
});
