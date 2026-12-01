import { describe, expect, it } from 'vitest';
import { advanceDrawRace, createDrawRace, RACE_DURATION_MS, RACE_MAP, RACE_PEGS, RACE_SLOPES, RACE_STEP_MS, getRaceCorridor, simulateDrawRace } from '../lib/draw-race';
import type { Ticket } from '../lib/types';
const entrants = (count = 12): Ticket[] => Array.from({ length: count }, (_, index) => ({ id: `ticket-${index}`, nickname: `겨울별${index}`, ornament: 'bauble' }));
const run = (count: number, seed: string) => advanceDrawRace(createDrawRace(entrants(count), seed), RACE_DURATION_MS);

describe('actual finish-line order with deterministic shared physics', () => {
  it('starts without any future finish identities or selected winners', () => {
    const race = createDrawRace(entrants(), 'winter-course');
    expect(race.finishes).toEqual([]); expect(race.complete).toBe(false); expect(race.elapsedMs).toBe(0);
    expect(race.balls.every(ball => ball.finishedAtMs === null)).toBe(true);
    expect(race).not.toHaveProperty('winners');
    expect(race.balls.every(ball => !('captured' in ball) && !('winner' in ball))).toBe(true);
  });

  it('replays exactly the same positions, velocities and crossings from the same seed', () => {
    expect(run(12, 'same-seed')).toEqual(run(12, 'same-seed'));
  });

  it('is independent of RAF frequency, chunk sizes, skipped frames and repeated polling', () => {
    const direct = run(12, 'frame-independent');
    const sixty = createDrawRace(entrants(), 'frame-independent');
    for (let frame = 1; frame <= 1800; frame++) advanceDrawRace(sixty, frame * 1000 / 60);
    expect(sixty).toEqual(direct);
    const irregular = createDrawRace(entrants(), 'frame-independent');
    for (const time of [3, 11, 19, 333, 1900, 1900, 800, 10_001, 14_900, 25_001, 30_000]) advanceDrawRace(irregular, time);
    expect(irregular).toEqual(direct);
  });

  it('awards the first three physical crossings within a tick, rather than array order or reveal timestamps', () => {
    const race = createDrawRace(entrants(3), 'crossing-order');
    race.balls.forEach((ball, index) => { ball.x = 450 + index * 50; ball.y = RACE_MAP.finishY - ball.radius - [3, 1, 2][index]; ball.vx = 0; ball.vy = 400; });
    advanceDrawRace(race, RACE_STEP_MS);
    expect(race.finishes.map(finish => finish.ticketId)).toEqual(['ticket-1', 'ticket-2', 'ticket-0']);
    expect(race.finishes.map(finish => finish.rank)).toEqual([1, 2, 3]);
    expect(race.finishes[0].timeMs).toBeGreaterThan(0);
    expect(race.finishes[2].timeMs).toBeLessThan(RACE_STEP_MS);
    expect(race.finishes[0].timeMs).toBeLessThan(race.finishes[1].timeMs);
    expect(race.finishes[1].timeMs).toBeLessThan(race.finishes[2].timeMs);
    expect(race.balls.every(ball => ball.y + ball.radius >= RACE_MAP.finishY)).toBe(true);
  });

  it('uses stable ranks for a genuinely simultaneous pair crossing', () => {
    const race = createDrawRace(entrants(3), 'simultaneous-crossings');
    race.balls.forEach((ball, index) => { ball.x = 440 + index * 55; ball.y = RACE_MAP.finishY - ball.radius - 1; ball.vx = 0; ball.vy = 300; });
    advanceDrawRace(race, RACE_STEP_MS);
    expect(race.finishes.map(finish => finish.ticketId)).toEqual(['ticket-0', 'ticket-1', 'ticket-2']);
    expect(new Set(race.finishes.map(finish => finish.timeMs)).size).toBe(1);
  });

  it('derives server winners solely from the recorded first three finish events', () => {
    const state = run(50, 'actual-physical-order'); const result = simulateDrawRace(entrants(50), 'actual-physical-order');
    expect(result.winners.map(ticket => ticket.id)).toEqual(state.finishes.slice(0, 3).map(finish => finish.ticketId));
    expect(result.finishes).toEqual(state.finishes.slice(0, 3)); expect(result.durationMs).toBe(30_000);
    expect(result.finishes.every(finish => ![24_000, 27_000, 30_000].includes(finish.timeMs))).toBe(true);
    expect(new Set(result.winners.map(ticket => ticket.id)).size).toBe(3);
  });

  it('does not change physical motion when IDs, names or ornament choices change', () => {
    const original = entrants();
    const renamed = original.map((ticket, index) => ({ ...ticket, id: `unrelated-person-${index}`, nickname: `다른이름${index}`, ornament: 'heart' as const }));
    const a = advanceDrawRace(createDrawRace(original, 'identity-independent'), RACE_DURATION_MS);
    const b = advanceDrawRace(createDrawRace(renamed, 'identity-independent'), RACE_DURATION_MS);
    const motion = (race: typeof a) => race.balls.map(({ ticketId: _ticketId, ...physical }) => physical);
    expect(motion(a)).toEqual(motion(b));
    expect(a.finishes.map(finish => original.findIndex(ticket => ticket.id === finish.ticketId))).toEqual(b.finishes.map(finish => renamed.findIndex(ticket => ticket.id === finish.ticketId)));
  });

  it('gives a duplicated participant exactly one physical marble and does not mutate inputs', () => {
    const list = entrants(3); const frozen = Object.freeze([...list, { ...list[0] }, { ...list[1] }].map(ticket => Object.freeze(ticket)));
    const race = createDrawRace(frozen, 'duplicate-entry');
    expect(race.balls).toHaveLength(3); expect(new Set(race.balls.map(ball => ball.ticketId)).size).toBe(3);
    expect(race).toEqual(createDrawRace(list, 'duplicate-entry'));
    expect(simulateDrawRace(frozen, 'duplicate-entry').winners).toHaveLength(3);
    expect(frozen).toHaveLength(5);
  });

  it('keeps already finished marbles fixed and never records the same finisher twice', () => {
    const race = createDrawRace(entrants(50), 'finish-only-once'); advanceDrawRace(race, 26_000);
    expect(race.finishes.length).toBeGreaterThanOrEqual(3);
    const first = structuredClone(race.balls.find(ball => ball.ticketId === race.finishes[0].ticketId));
    advanceDrawRace(race, 30_000);
    expect(race.balls.find(ball => ball.ticketId === first!.ticketId)).toEqual(first);
    expect(new Set(race.finishes.map(finish => finish.ticketId)).size).toBe(race.finishes.length);
  });

  it('does not rewind or advance for invalid timestamps and stops exactly at the race deadline', () => {
    const race = createDrawRace(entrants(3), 'clock-boundaries');
    for (const invalid of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) advanceDrawRace(race, invalid);
    expect(race.elapsedMs).toBe(0); expect(race.finishes).toEqual([]);
    advanceDrawRace(race, 10_000); const earlier = structuredClone(race);
    advanceDrawRace(race, 9000); expect(race).toEqual(earlier);
    advanceDrawRace(race, 99_000); expect(race.elapsedMs).toBe(30_000); expect(race.complete).toBe(true);
    const complete = structuredClone(race); advanceDrawRace(race, 100_000); expect(race).toEqual(complete);
  });

  it('uses a real long course with passable slope exits and stable geometry', () => {
    expect(RACE_MAP.height).toBeGreaterThan(RACE_MAP.viewHeight * 5); expect(RACE_MAP.finishY).toBeLessThan(RACE_MAP.height);
    expect(RACE_PEGS.length).toBeGreaterThan(20); expect(RACE_SLOPES.length).toBeGreaterThan(3);
    expect(RACE_SLOPES.every(slope => slope.by > slope.ay)).toBe(true);
  });

  it('requires a seed and three distinct participants for server finalization', () => {
    expect(() => createDrawRace(entrants(), '')).toThrow('seed');
    expect(() => simulateDrawRace(entrants(2), 'too-few')).toThrow('three');
  });
});

describe('real course contact responses through the public simulation', () => {
  function contactRace() {
    const race = createDrawRace(entrants(3), 'course-contact');
    race.balls.forEach((ball, index) => { ball.x = 500; ball.y = 50 + index * 70; ball.vx = 0; ball.vy = 0; });
    return race;
  }

  it.each(['left', 'right'] as const)('keeps an outward-moving marble inside the %s wall and reflects its normal velocity', side => {
    const race = contactRace(); const ball = race.balls[0]; ball.y = 400;
    const before = getRaceCorridor(ball.y);
    ball.x = side === 'left' ? before.left + ball.radius - 2 : before.right - ball.radius + 2;
    ball.vx = side === 'left' ? -200 : 200;
    advanceDrawRace(race, RACE_STEP_MS);
    const rail = getRaceCorridor(ball.y);
    if (side === 'left') {
      expect(ball.x).toBeGreaterThanOrEqual(rail.left + ball.radius - .00001);
      expect(ball.vx - ball.vy * rail.leftSlope).toBeGreaterThan(0);
    } else {
      expect(ball.x).toBeLessThanOrEqual(rail.right - ball.radius + .00001);
      expect(-ball.vx + ball.vy * rail.rightSlope).toBeGreaterThan(0);
    }
  });

  it('separates a marble from a peg and bounces an incoming downward velocity upward', () => {
    const race = contactRace(); const ball = race.balls[0]; const peg = RACE_PEGS[0];
    ball.x = peg.x; ball.y = peg.y - peg.radius - ball.radius + 2; ball.vy = 120;
    advanceDrawRace(race, RACE_STEP_MS);
    expect(Math.hypot(ball.x - peg.x, ball.y - peg.y)).toBeGreaterThanOrEqual(ball.radius + peg.radius - .00001);
    expect(ball.vy).toBeLessThan(0);
    expect(ball.finishedAtMs).toBeNull();
  });

  it('separates a marble from a sloped paddle and reflects its incoming normal velocity', () => {
    const race = contactRace(); const ball = race.balls[0]; const slope = RACE_SLOPES[0];
    const sx = slope.bx - slope.ax; const sy = slope.by - slope.ay; const length = Math.hypot(sx, sy);
    const nx = sy / length; const ny = -sx / length; const contact = ball.radius + slope.thickness;
    ball.x = (slope.ax + slope.bx) / 2 + nx * (contact - 2);
    ball.y = (slope.ay + slope.by) / 2 + ny * (contact - 2);
    ball.vx = -nx * 150; ball.vy = -ny * 150;
    advanceDrawRace(race, RACE_STEP_MS);
    const perpendicularDistance = Math.abs((ball.x - slope.ax) * nx + (ball.y - slope.ay) * ny);
    expect(perpendicularDistance).toBeGreaterThanOrEqual(contact - .00001);
    expect(ball.vx * nx + ball.vy * ny).toBeGreaterThan(0);
    expect(ball.finishedAtMs).toBeNull();
  });
});

describe('bounded completion without seed resampling or fallback picks', () => {
  it.each(Array.from({ length: 48 }, (_, index) => index + 3))('produces at least three actual finishers by 30 seconds for %i participants', count => {
    for (const seed of ['winter-route-A', 'winter-route-B']) {
      const race = run(count, `${seed}-${count}`);
      expect(race.finishes.length).toBeGreaterThanOrEqual(3);
      expect(race.finishes[2].timeMs).toBeLessThanOrEqual(30_000);
      expect(race.finishes[0].timeMs).toBeGreaterThan(15_000);
      expect(race.finishes.every((finish, index) => finish.rank === index + 1 && (index === 0 || finish.timeMs >= race.finishes[index - 1].timeMs))).toBe(true);
      expect(race.balls.every(ball => [ball.x, ball.y, ball.vx, ball.vy].every(Number.isFinite))).toBe(true);
    }
  });
  it('also finishes sparse three-person races across diverse seed values', () => {
    for (let index = 0; index < 100; index++) { const race = run(3, `sparse-${index}`); expect(race.finishes, `seed sparse-${index}`).toHaveLength(3); }
  });
  it('keeps the demo seed reproducible and derives different physical orders from different seeds', () => {
    const result = simulateDrawRace(entrants(), 'kcc-annual-demo-race-v1'); expect(result.winners).toHaveLength(3);
    const orders = Array.from({ length: 6 }, (_, index) => simulateDrawRace(entrants(), `order-${index}`).winners.map(ticket => ticket.id).join(','));
    expect(new Set(orders).size).toBeGreaterThan(1);
  });
});
