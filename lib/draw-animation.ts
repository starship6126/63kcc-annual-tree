import type { Ticket } from './types';

export const DRAW_DURATION_MS = 30_000;
export const WINNER_REVEAL_MS = [24_000, 27_000, 30_000] as const;
export type DrawStage = 'gathering' | 'mixing' | 'rally' | 'revealing' | 'complete';

export function getDrawTimeline(value: number) {
  const elapsedMs = Number.isFinite(value) ? Math.max(0, Math.min(DRAW_DURATION_MS, value)) : 0;
  const stage: DrawStage = elapsedMs < 4_000 ? 'gathering' : elapsedMs < 15_000 ? 'mixing' : elapsedMs < 24_000 ? 'rally' : elapsedMs < DRAW_DURATION_MS ? 'revealing' : 'complete';
  return { elapsedMs, remainingSeconds: Math.ceil((DRAW_DURATION_MS - elapsedMs) / 1_000),
    revealedCount: WINNER_REVEAL_MS.filter(at => elapsedMs >= at).length, stage, complete: elapsedMs === DRAW_DURATION_MS };
}

export function prepareDraw(entrants: readonly Ticket[], winners: readonly Ticket[]) {
  const byId = new Map<string, Ticket>();
  for (const ticket of entrants) if (!byId.has(ticket.id)) byId.set(ticket.id, ticket);
  const selected = new Set<string>();
  const fixedWinners: Ticket[] = [];
  for (const winner of winners) {
    const ticket = byId.get(winner.id);
    if (ticket && !selected.has(ticket.id) && fixedWinners.length < 3) {
      selected.add(ticket.id); fixedWinners.push(ticket);
    }
  }
  return { entrants: [...byId.values()], winners: fixedWinners };
}

export function visibleDrawWinners(winners: readonly Ticket[], elapsedMs: number): Ticket[] {
  return winners.slice(0, getDrawTimeline(elapsedMs).revealedCount);
}

export function wrapDrawName(name: string, requestedWidth: number, measure: (text: string) => number): string[] {
  const width = Number.isFinite(requestedWidth) && requestedWidth > 0 ? requestedWidth : 1;
  const segments = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(name), part => part.segment)
    : Array.from(name);
  const lines: string[] = [];
  let line = '';
  for (const segment of segments) {
    if (line && measure(line + segment) > width) { lines.push(line); line = segment; }
    else line += segment;
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}
