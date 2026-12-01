import { describe, expect, it } from 'vitest';
import type { Ticket } from '../lib/types';
import { DRAW_DURATION_MS, WINNER_REVEAL_MS, getDrawTimeline, prepareDraw, visibleDrawWinners, wrapDrawName } from '../lib/draw-animation';

function ticket(index: number, nickname = `겨울별${index}`): Ticket {
  return { id: `ticket-${index}`, nickname, ornament: 'star' };
}

describe('thirty-second draw timeline and individual result disclosure', () => {
  it('uses the same thirty-second contract for the presentation clock', () => {
    expect(DRAW_DURATION_MS).toBe(30000);
    expect(WINNER_REVEAL_MS).toEqual([24000, 27000, 30000]);
  });

  it.each([
    [0, 'gathering', 0, 30],
    [3999, 'gathering', 0, 27], [4000, 'mixing', 0, 26],
    [14999, 'mixing', 0, 16], [15000, 'rally', 0, 15],
    [23999, 'rally', 0, 7], [24000, 'revealing', 1, 6],
    [26999, 'revealing', 1, 4], [27000, 'revealing', 2, 3],
    [29999, 'revealing', 2, 1], [30000, 'complete', 3, 0],
  ] as const)('at %i ms reports %s with %i visible result(s)', (time, stage, revealedCount, remainingSeconds) => {
    const timeline = getDrawTimeline(time);
    expect(timeline).toMatchObject({ elapsedMs: time, stage, revealedCount, remainingSeconds, complete: time === 30000 });
  });

  it('does not finish early and clamps long or suspended-frame clocks to the completed result', () => {
    expect(getDrawTimeline(29999.99).complete).toBe(false);
    expect(getDrawTimeline(90000)).toMatchObject({ elapsedMs: 30000, remainingSeconds: 0, revealedCount: 3, complete: true });
  });

  it.each([-1, -30000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('starts safely at zero for invalid elapsed time %s', time => {
    expect(getDrawTimeline(time)).toEqual(getDrawTimeline(0));
  });

  it('never gives a result identity to the UI before its individual reveal boundary', () => {
    const winners = Object.freeze([Object.freeze(ticket(37)), Object.freeze(ticket(2)), Object.freeze(ticket(49))]);
    expect(visibleDrawWinners(winners, 23999)).toEqual([]);
    expect(visibleDrawWinners(winners, 24000).map(winner => winner.id)).toEqual(['ticket-37']);
    expect(visibleDrawWinners(winners, 26999).map(winner => winner.id)).toEqual(['ticket-37']);
    expect(visibleDrawWinners(winners, 27000).map(winner => winner.id)).toEqual(['ticket-37', 'ticket-2']);
    expect(visibleDrawWinners(winners, 29999).map(winner => winner.id)).toEqual(['ticket-37', 'ticket-2']);
    expect(visibleDrawWinners(winners, 30000)).toEqual(winners);
    expect(winners).toHaveLength(3);
  });
});

describe('one canonical participant ball and unchanged server-selected winners', () => {
  it('deduplicates fifty people by ID while preserving each first canonical nickname and ornament', () => {
    const people = Array.from({ length: 50 }, (_, index) => ticket(index));
    const entrants = [...people, { ...ticket(0), nickname: '중복수정시도', ornament: 'heart' as const }, ticket(2)];
    const result = prepareDraw(entrants, [ticket(37), ticket(2), ticket(49)]);
    expect(result.entrants).toHaveLength(50);
    expect(new Set(result.entrants.map(person => person.id)).size).toBe(50);
    expect(result.entrants[0]).toEqual(ticket(0));
    expect(result.entrants.map(person => person.id)).toEqual(people.map(person => person.id));
  });

  it('keeps server winner order, filters unknown/duplicate IDs, and uses canonical participant labels', () => {
    const entrants = Array.from({ length: 50 }, (_, index) => ticket(index));
    const input = [{ ...ticket(37), nickname: '다른표시이름' }, ticket(37), ticket(99), ticket(2), ticket(49), ticket(1)];
    const result = prepareDraw(entrants, input);
    expect(result.winners).toEqual([ticket(37), ticket(2), ticket(49)]);
    expect(prepareDraw(entrants, input)).toEqual(result);
    expect(prepareDraw([], input)).toEqual({ entrants: [], winners: [] });
  });

  it('does not mutate frozen server arrays or their ticket objects', () => {
    const entrants = Object.freeze([Object.freeze(ticket(0)), Object.freeze(ticket(1)), Object.freeze(ticket(2))]);
    const winners = Object.freeze([Object.freeze(ticket(2)), Object.freeze(ticket(0)), Object.freeze(ticket(1))]);
    const before = JSON.stringify({ entrants, winners });
    expect(() => prepareDraw(entrants, winners)).not.toThrow();
    expect(JSON.stringify({ entrants, winners })).toBe(before);
    expect(visibleDrawWinners(winners, 24000)).toEqual([ticket(2)]);
    expect(JSON.stringify({ entrants, winners })).toBe(before);
  });
});

describe('full nickname canvas wrapping', () => {
  const graphemes = (value: string) => [...new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(value)].map(part => part.segment);
  const measure = (value: string) => graphemes(value).length * 10;

  it('preserves an entire twenty-character Korean nickname without ellipsis or dropped characters', () => {
    const nickname = '가나다라마바사아자차카타파하거너더러머버';
    expect(Array.from(nickname)).toHaveLength(20);
    const lines = wrapDrawName(nickname, 50, measure);
    expect(lines.join('')).toBe(nickname); expect(lines.length).toBeGreaterThan(1);
    expect(lines.every(line => measure(line) <= 50)).toBe(true);
    expect(lines.join('')).not.toMatch(/\.\.\.|…/);
  });

  it('never splits emoji families, combining marks, or flags across nickname lines', () => {
    const nickname = '👨‍👩‍👧‍👦가e\u0301🇰🇷🎄👩🏽‍🚀';
    const lines = wrapDrawName(nickname, 20, measure);
    expect(lines.join('')).toBe(nickname);
    expect(lines.flatMap(graphemes)).toEqual(graphemes(nickname));
    expect(lines.every(line => measure(line) <= 20)).toBe(true);
  });

  it('preserves spaces and empty nicknames without introducing or trimming text', () => {
    const nickname = '  겨울 별  산책 ';
    expect(wrapDrawName(nickname, 30, measure).join('')).toBe(nickname);
    expect(wrapDrawName('', 30, measure).join('')).toBe('');
  });

  it.each([0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('uses a progress-making minimum for invalid width %s', width => {
    const nickname = '가👨‍👩‍👧‍👦나';
    const lines = wrapDrawName(nickname, width, measure);
    expect(lines).toEqual(graphemes(nickname));
    expect(lines.join('')).toBe(nickname);
    expect(lines.every(line => line.length > 0)).toBe(true);
  });
});
