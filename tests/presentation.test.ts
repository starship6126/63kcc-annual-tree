import { describe, expect, it } from 'vitest';
import { getPresentationLimits, paginateLetter, shouldAutoPresentDraw } from '../lib/presentation';

function verifyPages(text: string, characters = 140, newlines = 3) {
  const pages = paginateLetter(text, characters, newlines);
  expect(pages.join('')).toBe(text);
  expect(pages.length).toBeGreaterThan(0);
  if (text) expect(pages.every(page => page.length > 0)).toBe(true);
  for (const page of pages) {
    expect(Array.from(page).length).toBeLessThanOrEqual(characters);
    expect((page.match(/\r\n|\r|\n/g) || []).length).toBeLessThanOrEqual(newlines);
    // A complete input code point cannot turn into an unpaired UTF-16 surrogate.
    expect(page.isWellFormed()).toBe(true);
  }
  return pages;
}

describe('exact-text TV letter pagination', () => {
  it('has one empty page for an empty letter', () => {
    expect(paginateLetter('')).toEqual(['']);
  });

  it.each(['반가워요! 함께한 올해도 고마웠어요.', 'Thank you for a wonderful year.', '한글 and English, with punctuation — 그대로.'])('preserves a short mixed-language letter: %s', text => {
    expect(paginateLetter(text)).toEqual([text]);
  });

  it('paginates a 500-character Korean letter without losing or repeating text', () => {
    const text = '올해도함께해서고마워'.repeat(50);
    expect(Array.from(text)).toHaveLength(500);
    expect(verifyPages(text)).toHaveLength(4);
  });

  it('does not create an empty tail at a full page boundary', () => {
    const text = '가'.repeat(280);
    expect(verifyPages(text)).toEqual(['가'.repeat(140), '가'.repeat(140)]);
  });

  it('favors a nearby English word boundary while preserving every separating space', () => {
    const pages = verifyPages('hello world again', 10);
    expect(pages[0]).toBe('hello ');
    expect(pages.join('')).toBe('hello world again');
  });

  it('preserves leading, trailing, and repeated whitespace rather than trimming it', () => {
    verifyPages('  첫째   둘째\t셋째\n\n  마지막  ', 8, 2);
  });

  it('keeps astral emoji intact at page boundaries and even at a one-character limit', () => {
    const text = '가🎄나🙂다🎁라🎉마';
    const pages = verifyPages(text, 2);
    expect(pages.some(page => page.includes('🎄'))).toBe(true);
    expect(verifyPages('🎄🙂🎁', 1)).toEqual(['🎄', '🙂', '🎁']);
  });

  it('preserves a full-length multilingual letter containing emoji and newlines', () => {
    const text = Array.from(('마음🎄 고마워🙂\nThank you!\n').repeat(30)).slice(0, 500).join('');
    expect(Array.from(text)).toHaveLength(500);
    expect(verifyPages(text).length).toBeGreaterThan(3);
  });

  it('bounds newline-only and alternating newline text and always makes progress', () => {
    const pages = verifyPages('\n'.repeat(500));
    expect(pages).toHaveLength(167);
    expect(pages[0]).toBe('\n\n\n');
    verifyPages(('가\n').repeat(250), 140, 3);
    expect(verifyPages('\n\n\n', 1, 1)).toEqual(['\n', '\n', '\n']);
  });

  it('counts Windows and legacy carriage-return line endings without normalizing them', () => {
    verifyPages('첫째\r\n둘째\r\n셋째\r\n넷째\r다섯째', 20, 2);
    verifyPages('a\rb\rc\rd', 140, 1);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('uses practical defaults for invalid page limits: %s', value => {
    const text = '가'.repeat(300);
    expect(paginateLetter(text, value)).toEqual(paginateLetter(text));
    const multiline = '가\n'.repeat(10);
    expect(paginateLetter(multiline, 140, value)).toEqual(paginateLetter(multiline));
  });

  it('accepts positive integer limits including a one-character minimum and a large limit', () => {
    expect(verifyPages('abc', 1, 1)).toEqual(['a', 'b', 'c']);
    expect(paginateLetter('가나다', Number.MAX_SAFE_INTEGER)).toEqual(['가나다']);
  });
});

describe('measured presentation budgets across screen shapes', () => {
  const shapes = [
    [390, 844], [1080, 1920], [1080, 1080], [1024, 768],
    [2560, 1080], [3840, 1080], [1280, 480],
  ];
  const fullLetter = Array.from(('고마워🎄 Thank you!\n함께한 마음🙂\n').repeat(40)).slice(0, 500).join('');

  it.each(shapes)('provides bounded integer budgets and preserves a complete letter for a %ix%i content box', (width, height) => {
    const limits = getPresentationLimits({ width, height, fontSize: 32, lineHeight: 50 });
    expect(Number.isInteger(limits.maxCharacters)).toBe(true);
    expect(Number.isInteger(limits.maxNewlines)).toBe(true);
    expect(limits.maxCharacters).toBeGreaterThanOrEqual(1); expect(limits.maxCharacters).toBeLessThanOrEqual(140);
    expect(limits.maxNewlines).toBeGreaterThanOrEqual(1); expect(limits.maxNewlines).toBeLessThanOrEqual(3);
    verifyPages(fullLetter, limits.maxCharacters, limits.maxNewlines);
  });

  it('reduces both budgets for an extremely short wide reading area', () => {
    const short = getPresentationLimits({ width: 3840, height: 96, fontSize: 40, lineHeight: 64 });
    const tall = getPresentationLimits({ width: 3840, height: 1080, fontSize: 40, lineHeight: 64 });
    expect(short.maxCharacters).toBeLessThan(tall.maxCharacters);
    expect(short.maxNewlines).toBeLessThan(tall.maxNewlines);
    verifyPages(fullLetter, short.maxCharacters, short.maxNewlines);
  });

  it('never reduces the character budget when only the available width grows', () => {
    const limits = [24, 48, 96, 192, 384, 768, 1536].map(width => getPresentationLimits({ width, height: 180, fontSize: 28, lineHeight: 44 }));
    for (let index = 1; index < limits.length; index++) {
      expect(limits[index].maxCharacters).toBeGreaterThanOrEqual(limits[index - 1].maxCharacters);
      expect(limits[index].maxNewlines).toBe(limits[index - 1].maxNewlines);
    }
    expect(limits.at(-1)!.maxCharacters).toBeGreaterThan(limits[0].maxCharacters);
  });

  it('never reduces either budget when only the available height grows', () => {
    const limits = [1, 48, 96, 144, 240, 480, 960].map(height => getPresentationLimits({ width: 300, height, fontSize: 28, lineHeight: 44 }));
    for (let index = 1; index < limits.length; index++) {
      expect(limits[index].maxCharacters).toBeGreaterThanOrEqual(limits[index - 1].maxCharacters);
      expect(limits[index].maxNewlines).toBeGreaterThanOrEqual(limits[index - 1].maxNewlines);
    }
  });

  it('uses actual available area and font metrics rather than assuming a screen ratio', () => {
    const smallSquare = getPresentationLimits({ width: 100, height: 100, fontSize: 28, lineHeight: 42 });
    const largeSquare = getPresentationLimits({ width: 1000, height: 1000, fontSize: 28, lineHeight: 42 });
    expect(largeSquare.maxCharacters).toBeGreaterThan(smallSquare.maxCharacters);
    expect(largeSquare.maxNewlines).toBeGreaterThan(smallSquare.maxNewlines);
    const largeFont = getPresentationLimits({ width: 300, height: 240, fontSize: 48, lineHeight: 72 });
    const smallFont = getPresentationLimits({ width: 300, height: 240, fontSize: 16, lineHeight: 24 });
    expect(largeFont.maxCharacters).toBeLessThan(smallFont.maxCharacters);
    expect(largeFont.maxNewlines).toBeLessThanOrEqual(smallFont.maxNewlines);
  });

  it.each(['width', 'height', 'fontSize', 'lineHeight'] as const)('falls back safely when %s is zero, negative, or nonfinite', field => {
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const limits = getPresentationLimits({ width: 600, height: 400, fontSize: 28, lineHeight: 44, [field]: value });
      expect(limits).toEqual({ maxCharacters: 1, maxNewlines: 1 });
      verifyPages(fullLetter, limits.maxCharacters, limits.maxNewlines);
    }
  });

  it('still progresses for a zero-sized resize observation and extremely small positive measurements', () => {
    for (const dimensions of [{ width: 0, height: 0 }, { width: Number.MIN_VALUE, height: Number.MIN_VALUE }]) {
      const limits = getPresentationLimits({ ...dimensions, fontSize: 28, lineHeight: 44 });
      expect(limits).toEqual({ maxCharacters: 1, maxNewlines: 1 });
      expect(verifyPages('가\n🎄', limits.maxCharacters, limits.maxNewlines)).toHaveLength(3);
    }
  });

  it('caps budgets even for very large finite measurement values', () => {
    const limits = getPresentationLimits({ width: Number.MAX_VALUE, height: Number.MAX_VALUE, fontSize: 28, lineHeight: 44 });
    expect(limits.maxCharacters).toBe(140); expect(limits.maxNewlines).toBe(3);
  });
});

describe('automatic draw presentation transitions', () => {
  const first = '2026-12-19T13:00:00.000Z';
  const second = '2026-12-19T13:01:00.000Z';

  it('never autoplays an existing draw on the first successful event load', () => {
    expect(shouldAutoPresentDraw({ hasLoaded: false, previousDrawnAt: null, currentDrawnAt: first, expired: false })).toBe(false);
    expect(shouldAutoPresentDraw({ hasLoaded: false, previousDrawnAt: null, currentDrawnAt: null, expired: false })).toBe(false);
  });

  it('presents a newly published draw after the TV has already loaded the event', () => {
    expect(shouldAutoPresentDraw({ hasLoaded: true, previousDrawnAt: null, currentDrawnAt: first, expired: false })).toBe(true);
    expect(shouldAutoPresentDraw({ hasLoaded: true, previousDrawnAt: first, currentDrawnAt: second, expired: false })).toBe(true);
  });

  it('ignores repeated polling, a missing draw, and empty timestamps', () => {
    expect(shouldAutoPresentDraw({ hasLoaded: true, previousDrawnAt: first, currentDrawnAt: first, expired: false })).toBe(false);
    expect(shouldAutoPresentDraw({ hasLoaded: true, previousDrawnAt: first, currentDrawnAt: null, expired: false })).toBe(false);
    expect(shouldAutoPresentDraw({ hasLoaded: true, previousDrawnAt: null, currentDrawnAt: '', expired: false })).toBe(false);
  });

  it('never starts playback after expiry even when a new draw arrives late', () => {
    for (const hasLoaded of [false, true]) {
      expect(shouldAutoPresentDraw({ hasLoaded, previousDrawnAt: null, currentDrawnAt: first, expired: true })).toBe(false);
      expect(shouldAutoPresentDraw({ hasLoaded, previousDrawnAt: first, currentDrawnAt: second, expired: true })).toBe(false);
    }
  });
});
