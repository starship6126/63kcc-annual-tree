import type { Ticket } from './types';
import { DRAW_TRACK_POINTS, getDrawCorridor } from './draw-map';

export const RACE_DURATION_MS = 30_000;
export const RACE_STEP_MS = 1_000 / 120;
export const RACE_MAP = Object.freeze({ width: 1_000, height: 6_000, viewHeight: 1_000, travel: 5_000, finishY: 5_780 });
export const RACE_TRACK_POINTS = DRAW_TRACK_POINTS;
export interface RaceBall { ticketId: string; index: number; x: number; y: number; vx: number; vy: number; radius: number; rotation: number; finishedAtMs: number | null }
export interface RaceFinish { ticketId: string; timeMs: number; rank: number }
export interface DrawRace { seed: string; elapsedMs: number; step: number; balls: RaceBall[]; finishes: RaceFinish[]; complete: boolean }
export interface RacePeg { x: number; y: number; radius: number }
export interface RaceSlope { ax: number; ay: number; bx: number; by: number; thickness: number }
const DT = RACE_STEP_MS / 1_000;
const STEPS = Math.round(RACE_DURATION_MS / RACE_STEP_MS);
const GRAVITY = 380;
const DRAG = 1.1;
const BALL_RADIUS = 10;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const rounded = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export function getRaceCorridor(worldY: number) { return getDrawCorridor(worldY, RACE_MAP); }
export const RACE_PEGS: readonly RacePeg[] = Object.freeze([.235, .28, .565, .605, .805, .85].flatMap(section =>
  Array.from({ length: 3 }, (_, row) => {
    const y = RACE_MAP.height * section + row * RACE_MAP.viewHeight * .055; const rail = getRaceCorridor(y);
    return Array.from({ length: 6 }, (_, column) => Object.freeze({ x: rail.left + (column + .6 + (row % 2 ? .2 : 0)) * (rail.right - rail.left) / 6.5, y, radius: 3.5 }));
  }).flat()));
export const RACE_SLOPES: readonly RaceSlope[] = Object.freeze([.115, .365, .44, .675, .755].map((part, index) => {
  const y = RACE_MAP.height * part; const rail = getRaceCorridor(y); const span = rail.right - rail.left;
  const endY = y + 130; const end = getRaceCorridor(endY); const endSpan = end.right - end.left;
  return Object.freeze(index % 2
    ? { ax: rail.right + BALL_RADIUS * 2, ay: y, bx: end.left + endSpan * .3, by: endY, thickness: 3 }
    : { ax: rail.left - BALL_RADIUS * 2, ay: y, bx: end.right - endSpan * .3, by: endY, thickness: 3 });
}));

function seededRandom(seed: string) {
  let state = 2166136261;
  for (let index = 0; index < seed.length; index++) state = Math.imul(state ^ seed.charCodeAt(index), 16777619);
  return () => {
    state += 0x6D2B79F5;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
    return ((value ^ value >>> 14) >>> 0) / 4_294_967_296;
  };
}
function uniqueTickets(tickets: readonly Ticket[]): Ticket[] {
  const ids = new Set<string>(); return tickets.filter(ticket => { if (ids.has(ticket.id)) return false; ids.add(ticket.id); return true; });
}
export function createDrawRace(entrants: readonly Ticket[], seed: string): DrawRace {
  if (typeof seed !== 'string' || seed.length === 0) throw new Error('A race seed is required');
  const random = seededRandom(seed); const tickets = uniqueTickets(entrants);
  const slots = tickets.map((_, index) => index);
  for (let index = slots.length - 1; index > 0; index--) { const other = Math.floor(random() * (index + 1)); [slots[index], slots[other]] = [slots[other], slots[index]]; }
  const columns = Math.max(3, Math.min(12, Math.ceil(Math.sqrt(tickets.length) * 1.3)));
  const balls = tickets.map((ticket, index) => {
    const slot = slots[index];
    return { ticketId: ticket.id, index, x: 315 + (slot % columns + .5) * 370 / columns + (random() - .5) * 6,
      y: 70 + Math.floor(slot / columns) * 26 + random() * 5, vx: (random() - .5) * 60, vy: 20 + random() * 25,
      radius: BALL_RADIUS, rotation: 0, finishedAtMs: null };
  });
  return { seed, elapsedMs: 0, step: 0, balls, finishes: [], complete: false };
}
function bounce(ball: RaceBall, nx: number, ny: number, restitution: number) {
  const velocity = ball.vx * nx + ball.vy * ny;
  if (velocity < 0) { ball.vx -= (1 + restitution) * velocity * nx; ball.vy -= (1 + restitution) * velocity * ny; }
}
function collideCourse(ball: RaceBall) {
  const rail = getRaceCorridor(ball.y);
  if (ball.x < rail.left + ball.radius) { ball.x = rail.left + ball.radius; const n = Math.sqrt(1 + rail.leftSlope ** 2); bounce(ball, 1 / n, -rail.leftSlope / n, .45); }
  if (ball.x > rail.right - ball.radius) { ball.x = rail.right - ball.radius; const n = Math.sqrt(1 + rail.rightSlope ** 2); bounce(ball, -1 / n, rail.rightSlope / n, .45); }
  if (ball.y < ball.radius) { ball.y = ball.radius; ball.vy = Math.abs(ball.vy) * .5; }
  for (const peg of RACE_PEGS) {
    const contact = ball.radius + peg.radius; if (Math.abs(ball.y - peg.y) >= contact) continue;
    const dx = ball.x - peg.x; const dy = ball.y - peg.y; const squared = dx * dx + dy * dy;
    if (squared > 0 && squared < contact * contact) { const distance = Math.sqrt(squared); const nx = dx / distance; const ny = dy / distance;
      ball.x = peg.x + nx * contact; ball.y = peg.y + ny * contact; bounce(ball, nx, ny, .65);
    }
  }
  for (const slope of RACE_SLOPES) {
    const contact = ball.radius + slope.thickness; if (ball.y < slope.ay - contact || ball.y > slope.by + contact) continue;
    const sx = slope.bx - slope.ax; const sy = slope.by - slope.ay;
    const t = clamp(((ball.x - slope.ax) * sx + (ball.y - slope.ay) * sy) / (sx * sx + sy * sy), 0, 1);
    const px = slope.ax + sx * t; const py = slope.ay + sy * t; const dx = ball.x - px; const dy = ball.y - py; const squared = dx * dx + dy * dy;
    if (squared > 0 && squared < contact * contact) { const distance = Math.sqrt(squared); const nx = dx / distance; const ny = dy / distance;
      ball.x = px + nx * contact; ball.y = py + ny * contact; bounce(ball, nx, ny, .35);
    }
  }
}
function tick(race: DrawRace) {
  const previousY = race.balls.map(ball => ball.y + ball.radius);
  const drag = Math.exp(-DRAG * DT);
  // The same global acceleration applies to every marble; no identity or prospective winner enters physics.
  const seconds = race.step * DT;
  const gravity = GRAVITY * (1 + Math.max(0, seconds - 18) / 12 * 2.4) + Math.max(0, seconds - 25) * 700;
  for (const ball of race.balls) {
    if (ball.finishedAtMs !== null) continue;
    ball.vy = (ball.vy + gravity * DT) * drag;
    const wind = Math.floor(seconds / 3) % 2 ? -18 : 18;
    ball.vx = (ball.vx + wind * DT) * Math.exp(-.08 * DT);
    ball.x += ball.vx * DT; ball.y += ball.vy * DT; ball.rotation += ball.vx * DT * .018;
    collideCourse(ball);
  }
  for (let a = 0; a < race.balls.length; a++) for (let b = a + 1; b < race.balls.length; b++) {
    const left = race.balls[a]; const right = race.balls[b]; if (left.finishedAtMs !== null || right.finishedAtMs !== null) continue;
    const dx = right.x - left.x; const dy = right.y - left.y; const contact = left.radius + right.radius; const squared = dx * dx + dy * dy;
    if (squared > 0 && squared < contact * contact) {
      const distance = Math.sqrt(squared); const nx = dx / distance; const ny = dy / distance; const shift = (contact - distance) / 2;
      left.x -= nx * shift; left.y -= ny * shift; right.x += nx * shift; right.y += ny * shift;
      const velocity = (right.vx - left.vx) * nx + (right.vy - left.vy) * ny;
      if (velocity < 0) { left.vx += velocity * nx * .85; left.vy += velocity * ny * .85; right.vx -= velocity * nx * .85; right.vy -= velocity * ny * .85; }
    }
  }
  const crossings: { ball: RaceBall; timeMs: number }[] = [];
  for (const ball of race.balls) {
    if (ball.finishedAtMs !== null) continue;
    ball.x = rounded(ball.x); ball.y = rounded(ball.y); ball.vx = rounded(ball.vx); ball.vy = rounded(ball.vy); ball.rotation = rounded(ball.rotation);
    // A finish is a physical crossing, never a ticket-ID choice or a timed per-ball animation.
    const currentY = ball.y + ball.radius; const before = previousY[ball.index];
    if (before < RACE_MAP.finishY && currentY >= RACE_MAP.finishY) {
      const fraction = (RACE_MAP.finishY - before) / (currentY - before);
      crossings.push({ ball, timeMs: (race.step + fraction) * RACE_STEP_MS });
    }
  }
  crossings.sort((a, b) => a.timeMs - b.timeMs || a.ball.index - b.ball.index);
  for (const { ball, timeMs } of crossings) {
    ball.finishedAtMs = timeMs;
    race.finishes.push({ ticketId: ball.ticketId, timeMs, rank: race.finishes.length + 1 });
  }
  race.step++; race.elapsedMs = Math.min(RACE_DURATION_MS, race.step * RACE_STEP_MS); race.complete = race.step >= STEPS;
}
export function advanceDrawRace(race: DrawRace, targetElapsedMs: number): DrawRace {
  if (!Number.isFinite(targetElapsedMs) || targetElapsedMs <= race.elapsedMs || race.complete) return race;
  const target = Math.min(STEPS, Math.floor(Math.min(RACE_DURATION_MS, targetElapsedMs) / RACE_STEP_MS + 1e-9));
  while (race.step < target) tick(race);
  return race;
}
export function simulateDrawRace(entrants: readonly Ticket[], seed: string, winnerCount: 1 | 3 = 1): { winners: Ticket[]; finishes: RaceFinish[]; durationMs: number } {
  const tickets = uniqueTickets(entrants);
  if (tickets.length < winnerCount) throw new Error('Not enough participants for this draw');
  const race = advanceDrawRace(createDrawRace(tickets, seed), RACE_DURATION_MS);
  const finishes = race.finishes.slice(0, winnerCount);
  if (finishes.length !== winnerCount) throw new Error('The race did not produce enough finishers');
  const byId = new Map(tickets.map(ticket => [ticket.id, ticket]));
  return { winners: finishes.map(finish => byId.get(finish.ticketId)!), finishes, durationMs: RACE_DURATION_MS };
}
