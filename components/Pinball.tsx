'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Ornament, Ticket } from '../lib/types';
import { DRAW_DURATION_MS, getDrawTimeline, prepareDraw, visibleDrawWinners } from '../lib/draw-animation';
import { DRAW_TRACK_POINTS, getDrawCameraY, getDrawCorridor, getDrawMapMetrics, shortenDrawLabel, type DrawMapMetrics } from '../lib/draw-map';

interface PinballProps { entrants: Ticket[]; winners: Ticket[]; onComplete?: () => void; autoStart?: boolean; presentation?: boolean }
type Scene = 'ready' | 'running' | 'finished';
type Ball = { ticket: Ticket; index: number; seed: number; x: number; y: number; vx: number; vy: number; radius: number; rotation: number; captured: number };
type Peg = { x: number; y: number; radius: number };
type Slope = { ax: number; ay: number; bx: number; by: number };
type World = { width: number; height: number; ratio: number; map: DrawMapMetrics; cameraY: number; balls: Ball[]; pegs: Peg[]; slopes: Slope[]; labels: string[]; fontSize: number; fontFamily: string };
const PALETTE = ['#d78f80', '#e6c47e', '#a7c6ac', '#e7dec9', '#a8bdd0'];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
function hash(value: string) { let result = 2166136261; for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619); return result >>> 0; }
function createBalls(tickets: Ticket[], width: number, height: number): Ball[] {
  const columns = Math.max(3, Math.min(10, Math.ceil(Math.sqrt(tickets.length * width / Math.max(1, height)))));
  const radius = clamp(Math.min(width, height) * .015, 7, 12);
  return tickets.map((ticket, index) => ({ ticket, index, seed: hash(ticket.id), x: width * .34 + ((index % columns) + .5) * width * .32 / columns,
    y: height * .07 + Math.floor(index / columns) * radius * 2.8, vx: (hash(ticket.id) % 61) - 30, vy: 30 + index % 17,
    radius, rotation: 0, captured: -1 }));
}
function resizeWorld(world: World, width: number, height: number) {
  const old = world.map;
  world.map = getDrawMapMetrics(width, height);
  world.balls.forEach(ball => { ball.x *= width / old.width; ball.y *= world.map.height / old.height; ball.vx *= width / old.width; ball.vy *= world.map.height / old.height; });
  world.width = width; world.height = height; world.fontSize = clamp(width / 95, 11, 13);
  world.labels = world.balls.map(ball => { ball.radius = clamp(Math.min(width, height) * .015, 7, 12); return shortenDrawLabel(ball.ticket.nickname, width < 480 ? 8 : 10); });
  world.pegs = [];
  for (const section of [.235, .28, .565, .605, .805, .85]) {
    for (let row = 0; row < 3; row++) {
      const y = world.map.height * section + row * height * .055; const rail = getDrawCorridor(y, world.map);
      const count = width < 500 ? 4 : 6;
      for (let col = 0; col < count; col++) world.pegs.push({ x: rail.left + (col + .6 + (row % 2 ? .2 : 0)) * (rail.right - rail.left) / (count + .5), y, radius: 3.5 });
    }
  }
  world.slopes = [.115, .365, .44, .675, .755].map((part, index) => {
    const y = world.map.height * part; const rail = getDrawCorridor(y, world.map); const span = rail.right - rail.left;
    return index % 2 ? { ax: rail.right - span * .06, ay: y, bx: rail.left + span * .3, by: y + height * .13 }
      : { ax: rail.left + span * .06, ay: y, bx: rail.right - span * .3, by: y + height * .13 };
  });
}
function bounce(ball: Ball, nx: number, ny: number, elasticity = .75) {
  const approach = ball.vx * nx + ball.vy * ny;
  if (approach < 0) { ball.vx -= (1 + elasticity) * approach * nx; ball.vy -= (1 + elasticity) * approach * ny; }
}
function stepWorld(world: World, dt: number, elapsedMs: number, revealed: readonly Ticket[]) {
  const { width, height, balls, map, cameraY } = world;
  const pace = map.travel / 30; const seconds = elapsedMs / 1000;
  const gravity = clamp(height * .32, 110, 320);
  for (const ball of balls) {
    const capture = revealed.findIndex(ticket => ticket.id === ball.ticket.id);
    if (capture >= 0) ball.captured = capture;
    if (ball.captured >= 0) {
      const goalY = Math.min(map.height - height * .16, cameraY + height * .82);
      const lane = getDrawCorridor(goalY, map);
      const goalX = lane.center + (ball.captured - 1) * Math.min(width * .08, 60);
      if (elapsedMs >= DRAW_DURATION_MS) { ball.x = goalX; ball.y = goalY; ball.rotation = 0; }
      else { ball.x += (goalX - ball.x) * Math.min(1, dt * 5); ball.y += (goalY - ball.y) * Math.min(1, dt * 5); ball.rotation *= Math.exp(-dt * 3); }
      continue;
    }
    const target = Math.min(map.height - height * .46, cameraY + height * (.22 + (ball.seed % 30) / 100));
    ball.vy += (gravity + (target - ball.y) * 1.6 - (ball.vy - pace) * .9) * dt;
    const corridor = getDrawCorridor(ball.y, map);
    ball.vx += ((corridor.center - ball.x) * .22 + Math.sin(seconds * 1.4 + ball.seed % 13) * 55) * dt;
    ball.vx *= Math.exp(-dt * .25);
    ball.vx = clamp(ball.vx, -width * .55, width * .55); ball.vy = clamp(ball.vy, -pace * .8, pace * 2.6 + 50);
    ball.x += ball.vx * dt; ball.y += ball.vy * dt; ball.rotation += ball.vx * dt * .016;
    const rail = getDrawCorridor(ball.y, map); const radius = ball.radius;
    if (ball.x < rail.left + radius) { ball.x = rail.left + radius; const n = Math.hypot(1, rail.leftSlope); bounce(ball, 1 / n, -rail.leftSlope / n); }
    if (ball.x > rail.right - radius) { ball.x = rail.right - radius; const n = Math.hypot(1, rail.rightSlope); bounce(ball, -1 / n, rail.rightSlope / n); }
    ball.y = clamp(ball.y, radius, map.height - radius);
    for (const peg of world.pegs) {
      if (Math.abs(ball.y - peg.y) > radius + peg.radius) continue;
      const dx = ball.x - peg.x; const dy = ball.y - peg.y; const distance = Math.hypot(dx, dy); const contact = radius + peg.radius;
      if (distance > 0 && distance < contact) { const nx = dx / distance; const ny = dy / distance; ball.x = peg.x + nx * contact; ball.y = peg.y + ny * contact; bounce(ball, nx, ny, .9); ball.vx += nx * 10; }
    }
    for (const slope of world.slopes) {
      if (ball.y < slope.ay - radius || ball.y > slope.by + radius) continue;
      const sx = slope.bx - slope.ax; const sy = slope.by - slope.ay;
      const t = clamp(((ball.x - slope.ax) * sx + (ball.y - slope.ay) * sy) / (sx * sx + sy * sy), 0, 1);
      const px = slope.ax + sx * t; const py = slope.ay + sy * t;
      const dx = ball.x - px; const dy = ball.y - py; const distance = Math.hypot(dx, dy);
      if (distance > 0 && distance < radius + 3) { const nx = dx / distance; const ny = dy / distance; ball.x = px + nx * (radius + 3); ball.y = py + ny * (radius + 3); bounce(ball, nx, ny, .65); ball.vx += Math.sign(sx) * 14; }
    }
  }
  for (let a = 0; a < balls.length; a++) for (let b = a + 1; b < balls.length; b++) {
    const left = balls[a]; const right = balls[b]; if (left.captured >= 0 || right.captured >= 0) continue;
    const dx = right.x - left.x; const dy = right.y - left.y; const distance = Math.hypot(dx, dy); const contact = left.radius + right.radius;
    if (distance > 0 && distance < contact) { const nx = dx / distance; const ny = dy / distance; const separation = (contact - distance) / 2;
      left.x -= nx * separation; left.y -= ny * separation; right.x += nx * separation; right.y += ny * separation;
      const velocity = (right.vx - left.vx) * nx + (right.vy - left.vy) * ny;
      if (velocity < 0) { left.vx += velocity * nx * .8; left.vy += velocity * ny * .8; right.vx -= velocity * nx * .8; right.vy -= velocity * ny * .8; }
    }
  }
}
function drawStar(context: CanvasRenderingContext2D, radius: number) {
  context.beginPath();
  for (let point = 0; point < 10; point++) {
    const angle = -Math.PI / 2 + point * Math.PI / 5;
    const distance = point % 2 === 0 ? radius : radius * 0.48;
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    if (point === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.closePath();
}

function drawOrnament(context: CanvasRenderingContext2D, ornament: Ornament, radius: number, color: string) {
  context.lineWidth = 1.1;
  context.strokeStyle = 'rgba(255,240,207,.65)';
  context.fillStyle = color;
  context.beginPath();
  if (ornament === 'star') {
    drawStar(context, radius * 1.15);
  } else if (ornament === 'heart') {
    context.moveTo(0, radius * 0.9);
    context.bezierCurveTo(-radius * 1.6, -radius * 0.2, -radius * 0.75, -radius * 1.4, 0, -radius * 0.55);
    context.bezierCurveTo(radius * 0.75, -radius * 1.4, radius * 1.6, -radius * 0.2, 0, radius * 0.9);
  } else if (ornament === 'gift') {
    context.roundRect(-radius * 0.85, -radius * 0.75, radius * 1.7, radius * 1.55, 2);
  } else if (ornament === 'bell') {
    context.moveTo(-radius * 0.9, radius * 0.6);
    context.quadraticCurveTo(-radius * 0.65, radius * 0.15, -radius * 0.65, -radius * 0.3);
    context.bezierCurveTo(-radius * 0.65, -radius * 1.1, radius * 0.65, -radius * 1.1, radius * 0.65, -radius * 0.3);
    context.quadraticCurveTo(radius * 0.65, radius * 0.15, radius * 0.9, radius * 0.6);
    context.closePath();
  } else {
    context.arc(0, 0, radius, 0, Math.PI * 2);
  }
  context.fill();
  context.stroke();
  if (ornament === 'gift' || ornament === 'snow') {
    context.strokeStyle = 'rgba(255,245,218,.85)';
    context.beginPath();
    context.moveTo(0, -radius * 0.72); context.lineTo(0, radius * 0.75);
    context.moveTo(-radius * 0.75, 0); context.lineTo(radius * 0.75, 0);
    if (ornament === 'snow') {
      context.moveTo(-radius * 0.53, -radius * 0.53); context.lineTo(radius * 0.53, radius * 0.53);
      context.moveTo(-radius * 0.53, radius * 0.53); context.lineTo(radius * 0.53, -radius * 0.53);
    }
    context.stroke();
  } else if (ornament === 'bauble') {
    context.fillStyle = 'rgba(255,252,232,.4)';
    context.beginPath(); context.ellipse(-radius * 0.3, -radius * 0.35, radius * 0.2, radius * 0.33, 0.4, 0, Math.PI * 2); context.fill();
  }
  context.fillStyle = '#d6bc87';
  context.fillRect(-2, -radius - 3, 4, 3);
}

function paintWorld(context: CanvasRenderingContext2D, world: World, _elapsedMs: number, motionReduced: boolean) {
  const { width, height, map, cameraY, balls } = world;
  context.clearRect(0, 0, width, height);
  context.save(); context.translate(0, -cameraY);
  // The full course lives in world space. Rails, slopes and pin rooms pass upward as the camera descends.
  context.beginPath();
  DRAW_TRACK_POINTS.forEach(([fraction, center, half], index) => { const x = (center - half) * width; const y = fraction * map.height; if (index === 0) context.moveTo(x, y); else context.lineTo(x, y); });
  [...DRAW_TRACK_POINTS].reverse().forEach(([fraction, center, half]) => context.lineTo((center + half) * width, fraction * map.height));
  context.closePath(); context.fillStyle = 'rgba(24,48,42,.58)'; context.fill();
  for (const side of [-1, 1]) {
    context.beginPath(); DRAW_TRACK_POINTS.forEach(([fraction, center, half], index) => { const x = (center + side * half) * width; const y = fraction * map.height; if (index === 0) context.moveTo(x, y); else context.lineTo(x, y); });
    context.strokeStyle = '#cdb987'; context.lineWidth = 2.2; context.lineJoin = 'round'; context.stroke();
  }
  for (const slope of world.slopes) {
    if (slope.by < cameraY - 20 || slope.ay > cameraY + height + 20) continue;
    context.beginPath(); context.moveTo(slope.ax, slope.ay); context.lineTo(slope.bx, slope.by);
    context.strokeStyle = '#83a18e'; context.lineWidth = 5; context.lineCap = 'round'; context.stroke();
    context.beginPath(); context.arc(slope.ax, slope.ay, 5, 0, Math.PI * 2); context.fillStyle = '#cdb987'; context.fill();
  }
  for (const peg of world.pegs) {
    if (peg.y < cameraY - 10 || peg.y > cameraY + height + 10) continue;
    context.beginPath(); context.arc(peg.x, peg.y, peg.radius, 0, Math.PI * 2); context.fillStyle = '#c9ad74'; context.fill();
  }
  const finishY = map.height - height * .22; const finishRail = getDrawCorridor(finishY, map);
  if (finishY >= cameraY && finishY < cameraY + height) {
    const squares = 16; const block = (finishRail.right - finishRail.left) / squares;
    for (let index = 0; index < squares; index++) { context.fillStyle = index % 2 ? '#355347' : '#e5d2a3'; context.fillRect(finishRail.left + index * block, finishY, block, 8); }
  }
  for (const ball of balls) {
    if (ball.y < cameraY - 30 || ball.y > cameraY + height + 30) continue;
    context.save(); context.translate(ball.x, ball.y); context.rotate(motionReduced ? 0 : ball.rotation);
    if (ball.captured >= 0) { context.beginPath(); context.arc(0, 0, ball.radius + 5, 0, Math.PI * 2); context.fillStyle = 'rgba(223,189,120,.18)'; context.fill(); context.strokeStyle = '#ead293'; context.lineWidth = 1.2; context.stroke(); }
    drawOrnament(context, ball.ticket.ornament, ball.radius, PALETTE[ball.index % PALETTE.length]); context.restore();
  }
  context.restore();
  context.font = `500 ${world.fontSize}px ${world.fontFamily}`; context.textAlign = 'left'; context.textBaseline = 'middle';
  for (const ball of balls) {
    const y = ball.y - cameraY; if (y < -20 || y > height + 20) continue;
    const name = world.labels[ball.index] || ''; const length = context.measureText(name).width;
    let x = ball.x + ball.radius + 4; if (x + length > width - 4) x = ball.x - ball.radius - 4 - length;
    context.lineWidth = 3.5; context.strokeStyle = 'rgba(5,15,24,.95)'; context.lineJoin = 'round';
    context.strokeText(name, x, y); context.fillStyle = PALETTE[ball.index % PALETTE.length]; context.fillText(name, x, y);
  }
  // A small whole-course map keeps off-screen participants visible without forcing every label into this view.
  const miniWidth = clamp(width * .10, 42, 86); const miniHeight = Math.min(height * .50, miniWidth * 4.5);
  const miniX = 8; const miniY = 10;
  context.fillStyle = 'rgba(7,19,29,.84)'; context.fillRect(miniX - 4, miniY - 4, miniWidth + 8, miniHeight + 8);
  const mx = (x: number) => miniX + x / width * miniWidth; const my = (y: number) => miniY + y / map.height * miniHeight;
  for (const side of [-1, 1]) {
    context.beginPath(); DRAW_TRACK_POINTS.forEach(([fraction, center, half], index) => { const x = miniX + (center + side * half) * miniWidth; const y = miniY + fraction * miniHeight; if (!index) context.moveTo(x, y); else context.lineTo(x, y); });
    context.strokeStyle = '#778b79'; context.lineWidth = .8; context.stroke();
  }
  balls.forEach(ball => { context.beginPath(); context.arc(mx(ball.x), my(ball.y), 1.3, 0, Math.PI * 2); context.fillStyle = PALETTE[ball.index % PALETTE.length]; context.fill(); });
  context.strokeStyle = '#d4bc83'; context.lineWidth = 1; context.strokeRect(miniX, my(cameraY), miniWidth, height / map.height * miniHeight);
}

export default function Pinball({ entrants, winners, onComplete, autoStart = false, presentation = false }: PinballProps) {
  const signature = JSON.stringify([entrants, winners]);
  // Equal polling responses retain the same snapshot; a started draw keeps its original outcome.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const snapshots = useMemo(() => prepareDraw(entrants, winners), [signature]);
  const [scene, setScene] = useState<Scene>('ready'); const [elapsedMs, setElapsedMs] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null); const canvasRef = useRef<HTMLCanvasElement>(null);
  const completionRef = useRef(onComplete); completionRef.current = onComplete;
  const startedRef = useRef(false); const completedRef = useRef(false); const startTimeRef = useRef<number | null>(null);
  const activeSnapshot = useRef(snapshots); const motionRef = useRef(false); const wakeRef = useRef<(() => void) | null>(null);
  const finish = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true; setElapsedMs(DRAW_DURATION_MS); setScene('finished'); completionRef.current?.();
  }, []);
  const start = useCallback(() => {
    if (startedRef.current || !snapshots.entrants.length || !snapshots.winners.length) return;
    activeSnapshot.current = snapshots; startedRef.current = true; startTimeRef.current = performance.now();
    setScene('running'); wakeRef.current?.();
  }, [snapshots]);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => { motionRef.current = media.matches; setReducedMotion(media.matches); wakeRef.current?.(); };
    update(); media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const displayedSnapshot = startedRef.current ? activeSnapshot.current : snapshots;
  useEffect(() => {
    const canvas = canvasRef.current; const field = fieldRef.current; const context = canvas?.getContext('2d');
    if (!canvas || !field || !context) return;
    let frame = 0; let previous = performance.now(); let previousTick = -1; let stopped = false;
    const rect = field.getBoundingClientRect();
    const world: World = { width: Math.max(1, rect.width), height: Math.max(1, rect.height), ratio: 1,
      map: getDrawMapMetrics(Math.max(1, rect.width), Math.max(1, rect.height)), cameraY: 0, balls: createBalls(displayedSnapshot.entrants, Math.max(1, rect.width), Math.max(1, rect.height)), pegs: [], slopes: [], labels: [], fontSize: 12, fontFamily: getComputedStyle(canvas).fontFamily || 'system-ui, sans-serif' };
    function resize() {
      const measured = field!.getBoundingClientRect(); if (measured.width < 1 || measured.height < 1) return;
      world.ratio = Math.min(window.devicePixelRatio || 1, 3);
      canvas!.width = Math.round(measured.width * world.ratio); canvas!.height = Math.round(measured.height * world.ratio);
      context!.setTransform(world.ratio, 0, 0, world.ratio, 0, 0);
      resizeWorld(world, measured.width, measured.height);
      sectionRef.current?.setAttribute('data-map-height', world.map.height.toFixed(2));
      sectionRef.current?.setAttribute('data-view-height', world.height.toFixed(2));
      wake();
    }
    function animate(time: number) {
      frame = 0; if (stopped) return;
      const elapsed = startTimeRef.current === null ? 0 : Math.min(DRAW_DURATION_MS, Math.max(0, time - startTimeRef.current));
      const timeline = getDrawTimeline(elapsed); const dt = Math.min(.034, Math.max(0, (time - previous) / 1000)); previous = time;
      const revealed = visibleDrawWinners(displayedSnapshot.winners, elapsed);
      world.cameraY = motionRef.current ? 0 : getDrawCameraY(elapsed, world.map);
      sectionRef.current?.setAttribute('data-camera-y', world.cameraY.toFixed(2));
      if (startedRef.current && !completedRef.current && !motionRef.current) {
        for (let step = 0; step < 2; step++) stepWorld(world, dt / 2, elapsed, revealed);
      } else if (motionRef.current) {
        // Reduced motion keeps the same suspense and disclosure times, with a static labeled field.
        world.balls.forEach(ball => { ball.captured = revealed.findIndex(ticket => ticket.id === ball.ticket.id); });
      }
      paintWorld(context!, world, elapsed, motionRef.current);
      const tick = Math.floor(elapsed / 100);
      if (startedRef.current && tick !== previousTick) { previousTick = tick; setElapsedMs(elapsed); }
      if (timeline.complete && startedRef.current) { finish(); return; }
      if (startedRef.current && !completedRef.current) frame = requestAnimationFrame(animate);
    }
    function wake() { if (!stopped && !frame) { previous = performance.now(); frame = requestAnimationFrame(animate); } }
    wakeRef.current = wake;
    resize(); const observer = new ResizeObserver(resize); observer.observe(field);
    window.addEventListener('resize', resize);
    return () => { stopped = true; cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('resize', resize); if (wakeRef.current === wake) wakeRef.current = null; };
  }, [displayedSnapshot, finish]);
  useEffect(() => { if (autoStart) start(); }, [autoStart, start]);

  const timeline = getDrawTimeline(elapsedMs); const results = visibleDrawWinners(displayedSnapshot.winners, elapsedMs);
  const count = displayedSnapshot.entrants.length; const invalid = !count || !displayedSnapshot.winners.length;
  const status = timeline.stage === 'gathering' ? '내 닉네임 공을 찾아보세요' : timeline.stage === 'mixing' ? '구불구불, 행운을 향해 내려가요' : timeline.stage === 'rally' ? '조금만 더! 행운이 가까워졌어요' : timeline.stage === 'revealing' ? '오늘의 행운이 도착하고 있어요' : '당첨을 축하해요';
  return (
    <section ref={sectionRef} className="kcc-pinball" data-scene={scene} data-presentation={presentation ? 'true' : undefined} aria-label="닉네임 장식 럭키드로우">
      <div className="kcc-pinball-layout">
        <p className="kcc-pinball-meta"><span>{count}명 참여</span><span>1인 1개</span><span>2등 3명</span></p>
        <div className="kcc-pinball-field" ref={fieldRef}>
          <canvas ref={canvasRef} role="img" aria-label={`${count}명의 닉네임 장식이 긴 코스를 내려가는 추첨. 왼쪽 작은 지도에서 전체 위치를 볼 수 있어요.`} />
        </div>
        <div className="kcc-pinball-outcome" tabIndex={presentation ? 0 : undefined} role="region" aria-label="추첨 진행과 결과">
          {scene === 'ready' ? <div className="kcc-pinball-start"><p>내 닉네임 공을 찾아보세요</p><button type="button" onClick={start} disabled={invalid}>{invalid ? '참여자를 기다리고 있어요' : '추첨 시작하기'}<span aria-hidden="true">↘</span></button><span>장식이 모여 세 사람의 행운을 전해요</span></div> : <>
            <div className="kcc-pinball-progress"><p>{status}</p><output aria-label="추첨 남은 시간">{timeline.remainingSeconds}<small>초</small></output><span>{reducedMotion ? '동작을 줄인 화면' : '장식마다 닉네임을 확인해보세요'}</span><div className="kcc-pinball-progress-track" aria-hidden="true"><i style={{ width: `${Math.min(100, elapsedMs / DRAW_DURATION_MS * 100)}%` }} /></div></div>
            {results.length > 0 && <div className="kcc-pinball-winners" aria-label="공개된 2등 당첨자">{results.map(ticket => <div className="kcc-pinball-winner" key={ticket.id}><span className="kcc-pinball-place">2등</span><strong>{ticket.nickname}</strong></div>)}</div>}
          </>}
          <details className="kcc-pinball-roster"><summary>참여 닉네임 {count}명 보기</summary><ul>{displayedSnapshot.entrants.map(ticket => <li key={ticket.id}>{ticket.nickname}</li>)}</ul></details>
        </div>
      </div>
      <div className="kcc-pinball-live" role="status" aria-live="polite">{scene === 'ready' ? '' : `${status}.${results.length ? ` 공개된 당첨자 ${results.map(ticket => ticket.nickname).join(', ')}` : ''}`}</div>
      <style>{`
        .kcc-pinball{width:100%;max-width:900px;margin:0 auto;color:#eee6d7;font-family:inherit;position:relative;min-width:0}
        .kcc-pinball *{box-sizing:border-box}.kcc-pinball-layout{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto 360px auto;gap:12px}
        .kcc-pinball-meta{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;margin:0;padding:0;font-size:12px;line-height:1.5;color:#bdc2b7;font-variant-numeric:tabular-nums}
        .kcc-pinball-meta>span+span:before{content:'·';padding:0 12px;color:#7e8c86}
        .kcc-pinball-field{position:relative;width:100%;height:100%;min-height:0;min-width:0;overflow:hidden}
        .kcc-pinball-field canvas{display:block;width:100%;height:100%;font-family:inherit}
        .kcc-pinball-outcome{border-top:1px solid #bfa87836;padding:16px 0 0;min-height:0;min-width:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;display:flex;flex-direction:column;gap:16px}
        .kcc-pinball-start{text-align:center}.kcc-pinball-start p{font-size:18px;line-height:1.5;margin:0 0 16px}.kcc-pinball-start>span{display:block;font-size:12px;line-height:1.6;color:#a8b1a7;margin-top:12px}
        .kcc-pinball-start button{display:inline-flex;align-items:center;justify-content:space-between;gap:20px;min-height:44px;max-width:100%;border:1px solid #ccb37f;border-radius:8px;background:#d5bc8c;color:#162b29;padding:12px 20px;font-family:inherit;font-size:16px;font-weight:600;cursor:pointer}
        .kcc-pinball-start button:hover{background:#e3cd9f}.kcc-pinball-start button:focus-visible,.kcc-pinball-roster summary:focus-visible{outline:2px solid #f4e9cc;outline-offset:4px}.kcc-pinball-start button:disabled{opacity:.55;cursor:default}
        .kcc-pinball-progress{text-align:center}.kcc-pinball-progress>p{margin:0 0 8px;font-size:16px;line-height:1.5;word-break:keep-all}.kcc-pinball-progress output{display:block;font-size:28px;font-weight:500;line-height:1.2;color:#ead6ac;font-variant-numeric:tabular-nums}.kcc-pinball-progress output small{font-size:14px;margin-left:6px;font-weight:400}.kcc-pinball-progress>span{display:block;margin-top:8px;font-size:12px;line-height:1.5;color:#aab7ad}.kcc-pinball-progress-track{height:2px;width:100%;background:#c8b58524;margin-top:16px}.kcc-pinball-progress-track i{display:block;height:100%;background:#d4b77d}
        .kcc-pinball-winners{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.kcc-pinball-winner{min-width:0;padding:0 4px;text-align:center}.kcc-pinball-place{display:block;font-size:12px;color:#bda77e;line-height:1.5;margin-bottom:4px}.kcc-pinball-winner strong{display:block;overflow-wrap:anywhere;word-break:keep-all;font-size:20px;font-weight:500;line-height:1.3;color:#f1e7d1}
        .kcc-pinball-roster{font-size:12px;line-height:1.6;color:#b8c1b7;margin-top:auto}.kcc-pinball-roster summary{min-height:44px;display:flex;align-items:center;cursor:pointer;list-style:inside}.kcc-pinball-roster ul{padding:0;margin:8px 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:8px;list-style:none}.kcc-pinball-roster li{overflow-wrap:anywhere;color:#e1e5d9}
        .kcc-pinball-live{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
        .kcc-pinball[data-presentation='true']{container-name:kcc-draw;container-type:size;display:flex;flex:1;align-self:stretch;width:100%;height:100%;max-width:none;max-height:100%;min-width:0;min-height:0}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-layout{flex:1;width:100%;height:100%;min-width:0;min-height:0;grid-template-rows:auto minmax(0,1fr) minmax(0,20%);gap:clamp(8px,min(1.5cqw,1.5cqh),20px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-meta{font-size:clamp(12px,min(1.5cqw,2.6cqh),22px);grid-column:1;grid-row:1}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-field{grid-column:1;grid-row:2}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-outcome{grid-column:1;grid-row:3;padding:clamp(8px,1.5cqh,20px) 0 0;gap:clamp(8px,2cqh,24px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-progress{display:grid;grid-template-columns:1fr auto;column-gap:12px;align-items:center;text-align:left}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>p{font-size:clamp(12px,min(1.3cqw,2cqh),18px);margin:0}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress output{font-size:clamp(22px,min(3cqw,4cqh),36px);grid-column:2;grid-row:1/3}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>span{font-size:clamp(11px,min(1.1cqw,1.8cqh),14px);margin:4px 0 0}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress-track{grid-column:1/-1;margin-top:12px}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-winner strong{font-size:clamp(14px,min(1.8cqw,2.8cqh),28px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-place{font-size:clamp(11px,min(1.1cqw,1.8cqh),14px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-roster{font-size:clamp(11px,min(1.1cqw,1.8cqh),14px)}
        .kcc-pinball[data-scene='finished'] .kcc-pinball-progress output,.kcc-pinball[data-scene='finished'] .kcc-pinball-progress>span,.kcc-pinball[data-scene='finished'] .kcc-pinball-progress-track{display:none}
        @container kcc-draw (min-aspect-ratio:5/4){.kcc-pinball[data-presentation='true'] .kcc-pinball-layout{grid-template-columns:minmax(0,4fr) minmax(140px,1fr);grid-template-rows:auto minmax(0,1fr);column-gap:clamp(16px,min(2.2cqw,4cqh),56px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-meta{grid-column:1/-1;justify-content:flex-start}.kcc-pinball[data-presentation='true'] .kcc-pinball-outcome{grid-column:2;grid-row:2;border-top:0;border-left:1px solid #bfa87836;padding:0 0 0 clamp(12px,min(2cqw,3cqh),40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress{display:block}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>p{margin-bottom:12px}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress output{font-size:clamp(24px,min(3cqw,4cqh),40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>span{margin-top:12px}.kcc-pinball[data-presentation='true'] .kcc-pinball-winners{display:flex;flex-direction:column;gap:clamp(16px,3cqh,40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-winner{text-align:left;padding:0}.kcc-pinball[data-presentation='true'] .kcc-pinball-roster{margin-top:auto}}
      `}</style>
    </section>
  );
}
