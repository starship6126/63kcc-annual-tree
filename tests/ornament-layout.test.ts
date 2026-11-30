import { describe, expect, it } from 'vitest';
import { ornamentPosition } from '../lib/ornament-layout';

function point(index: number, total: number) {
  const style = ornamentPosition(index, total);
  expect(style.left).toMatch(/^\d+(?:\.\d+)?%$/);
  expect(style.top).toMatch(/^\d+(?:\.\d+)?%$/);
  return { x: Number.parseFloat(style.left), y: Number.parseFloat(style.top), style };
}

describe('tree ornament geometry', () => {
  it('provides a finite bounded fallback for an empty tree without division by zero', () => {
    const position = point(0, 0);
    expect(Number.isFinite(position.x)).toBe(true); expect(Number.isFinite(position.y)).toBe(true);
    expect(position.x).toBeGreaterThanOrEqual(10); expect(position.x).toBeLessThanOrEqual(90);
    expect(position.y).toBeGreaterThanOrEqual(20); expect(position.y).toBeLessThanOrEqual(85);
    expect(position.style.width).not.toMatch(/NaN|Infinity/);
  });

  it('centers a single letter within the tree rather than crowding the tip or trunk', () => {
    const position = point(0, 1);
    expect(position.x).toBe(50);
    expect(position.y).toBeGreaterThan(30); expect(position.y).toBeLessThan(75);
  });

  it.each([50, 100])('keeps %i letters distinct inside a narrow-top, wide-bottom tree', total => {
    const positions = Array.from({ length: total }, (_, index) => point(index, total));
    const rows = new Map<number, number[]>();
    for (const position of positions) {
      expect(Number.isFinite(position.x) && Number.isFinite(position.y)).toBe(true);
      expect(position.x).toBeGreaterThanOrEqual(10); expect(position.x).toBeLessThanOrEqual(90);
      expect(position.y).toBeGreaterThanOrEqual(20); expect(position.y).toBeLessThanOrEqual(85);
      // The top of the tree cannot have a full-width strip of ornaments.
      expect(Math.abs(position.x - 50)).toBeLessThanOrEqual((position.y - 20) * 0.7 + 5);
      rows.set(position.y, [...(rows.get(position.y) || []), position.x]);
    }
    const orderedRows = [...rows].sort(([a], [b]) => a - b);
    expect(orderedRows.length).toBeGreaterThan(3);
    expect(orderedRows[0][1]).toHaveLength(1);
    expect(orderedRows[0][1][0]).toBe(50);
    for (const [, columns] of orderedRows) expect(new Set(columns).size).toBe(columns.length);
    expect(new Set(positions.map(p => `${p.x},${p.y}`)).size).toBe(total);
    const spread = (columns: number[]) => Math.max(...columns) - Math.min(...columns);
    const upper = orderedRows.slice(0, Math.ceil(orderedRows.length / 3));
    const lower = orderedRows.slice(-Math.ceil(orderedRows.length / 3));
    expect(Math.max(...lower.map(([, columns]) => spread(columns))))
      .toBeGreaterThan(Math.max(...upper.map(([, columns]) => spread(columns))));
  });

  it('caps ornament size while preserving a usable minimum at different densities', () => {
    const preferredWidths = [1, 50, 100].map(total => {
      const style = ornamentPosition(0, total);
      const sizes = /^clamp\((\d+)px, ([\d.]+)%, (\d+)px\)$/.exec(style.width);
      expect(sizes).not.toBeNull();
      const [, minimum, preferred, maximum] = sizes!;
      expect(Number(minimum)).toBeGreaterThanOrEqual(24);
      expect(Number(maximum)).toBeLessThanOrEqual(48);
      expect(Number(minimum)).toBeLessThanOrEqual(Number(maximum));
      expect(Number(preferred)).toBeGreaterThan(0); expect(Number(preferred)).toBeLessThanOrEqual(10);
      expect(style.height).toBe('auto');
      const [width, height] = style.aspectRatio.split('/').map(Number);
      expect(width / height).toBeGreaterThan(0); expect(Number.isFinite(width / height)).toBe(true);
      return Number(preferred);
    });
    expect(preferredWidths[2]).toBeLessThan(preferredWidths[0]);
  });
});
