import { describe, expect, it } from 'vitest';
import { getDrawCameraY, getDrawCorridor, getDrawMapMetrics, shortenDrawLabel } from '../lib/draw-map';

describe('a long draw course with a downward-moving world camera', () => {
  it.each([[390, 844], [1080, 1920], [1024, 768], [1920, 1080], [2560, 1080]])('keeps the map substantially longer than a %ix%i viewport', (width, height) => {
    const map = getDrawMapMetrics(width, height);
    expect(map.width).toBe(width); expect(map.viewHeight).toBe(height);
    expect(map.height).toBeGreaterThan(height * 3);
    expect(map.height).toBeGreaterThanOrEqual(height * 5);
    expect(map.height).toBeLessThanOrEqual(height * 7);
    expect(map.travel).toBe(map.height - map.viewHeight);
    expect(map.travel).toBeGreaterThan(0);
  });

  it('provides finite progress-making dimensions for invalid width or height observations', () => {
    for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      for (const map of [getDrawMapMetrics(bad, 700), getDrawMapMetrics(1000, bad)]) {
        expect(Object.values(map).every(Number.isFinite)).toBe(true);
        expect(map.width).toBeGreaterThanOrEqual(1); expect(map.viewHeight).toBeGreaterThanOrEqual(1);
        expect(map.height).toBeGreaterThan(map.viewHeight);
        expect(map.travel).toBe(map.height - map.viewHeight);
      }
    }
  });

  it('moves clearly down the map from two through twelve and twenty-two seconds', () => {
    const map = getDrawMapMetrics(1024, 768);
    const early = getDrawCameraY(2000, map);
    const middle = getDrawCameraY(12000, map);
    const late = getDrawCameraY(22000, map);
    expect(early).toBeGreaterThanOrEqual(0);
    expect(middle - early).toBeGreaterThan(map.travel * 0.05);
    expect(late - middle).toBeGreaterThan(map.travel * 0.05);
    expect(late).toBeLessThanOrEqual(map.travel);
    const samples = [0, 2000, 4000, 12000, 15000, 22000, 24000, 27000, 30000].map(time => getDrawCameraY(time, map));
    for (let index = 1; index < samples.length; index++) expect(samples[index]).toBeGreaterThanOrEqual(samples[index - 1]);
  });

  it('clamps before the beginning and at the finished course without overscrolling', () => {
    const map = getDrawMapMetrics(1024, 768);
    for (const time of [-1000, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(getDrawCameraY(time, map)).toBe(0);
    expect(getDrawCameraY(24000, map)).toBe(map.travel);
    expect(getDrawCameraY(27000, map)).toBe(map.travel);
    expect(getDrawCameraY(30000, map)).toBe(map.travel);
    expect(getDrawCameraY(90000, map)).toBe(map.travel);
  });

  it('preserves normalized course progress when the viewport changes shape', () => {
    const maps = [getDrawMapMetrics(390, 844), getDrawMapMetrics(1024, 768), getDrawMapMetrics(2560, 1080)];
    for (const time of [2000, 12000, 22000]) {
      const progress = maps.map(map => getDrawCameraY(time, map) / map.travel);
      expect(progress[1]).toBeCloseTo(progress[0], 6); expect(progress[2]).toBeCloseTo(progress[0], 6);
    }
  });

  it('keeps course walls finite and inside the map across its full world height', () => {
    const map = getDrawMapMetrics(1024, 768);
    for (const fraction of [-0.1, ...Array.from({ length: 51 }, (_, index) => index / 50), 1.1]) {
      const corridor = getDrawCorridor(map.height * fraction, map);
      expect(Object.values(corridor).every(Number.isFinite)).toBe(true);
      expect(corridor.left).toBeGreaterThanOrEqual(0);
      expect(corridor.left).toBeLessThan(corridor.center);
      expect(corridor.center).toBeLessThan(corridor.right);
      expect(corridor.right).toBeLessThanOrEqual(map.width);
    }
  });

  it('has distinct world-space course sections rather than one repeated fixed box', () => {
    const map = getDrawMapMetrics(1024, 768);
    const sections = [0, 0.1, 0.2, 0.4, 0.6, 0.8, 1].map(fraction => getDrawCorridor(map.height * fraction, map));
    expect(new Set(sections.map(section => Math.round(section.center))).size).toBeGreaterThan(3);
    expect(sections.some(section => section.leftSlope > 0)).toBe(true);
    expect(sections.some(section => section.rightSlope < 0)).toBe(true);
  });
});

describe('compact nickname markers with the full name retained in the roster', () => {
  const graphemes = (text: string) => [...new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(text)].map(part => part.segment);

  it('keeps a primary five-character nickname intact and shortens a long label with an honest ellipsis', () => {
    expect(shortenDrawLabel('별빛001')).toBe('별빛001');
    const longName = '가나다라마바사아자차카타파하거너더러머버';
    const label = shortenDrawLabel(longName);
    expect(label).toBe(graphemes(longName).slice(0, 10).join('') + '…');
    expect(graphemes(label)).toHaveLength(11);
    expect(longName).toHaveLength(20);
  });

  it('shortens at complete grapheme boundaries without breaking families, flags or combining marks', () => {
    const name = '👨‍👩‍👧‍👦🇰🇷e\u0301🎄우주👩🏽‍🚀';
    expect(shortenDrawLabel(name, 3)).toBe('👨‍👩‍👧‍👦🇰🇷e\u0301…');
    expect(shortenDrawLabel('👨‍👩‍👧‍👦🇰🇷e\u0301', 3)).toBe('👨‍👩‍👧‍👦🇰🇷e\u0301');
    expect(shortenDrawLabel('')).toBe('');
  });

  it('falls back to the ordinary compact limit for invalid label limits', () => {
    const name = '가나다라마바사아자차카타파하거너더러머버';
    for (const limit of [0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(shortenDrawLabel(name, limit)).toBe(shortenDrawLabel(name));
    expect(shortenDrawLabel(name, 1)).toBe('가…');
  });
});
