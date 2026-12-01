'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Ornament, Ticket } from '../lib/types';
import { DRAW_DURATION_MS, getDrawTimeline, prepareDraw, visibleDrawWinners, wrapDrawName } from '../lib/draw-animation';

interface PinballProps { entrants: Ticket[]; winners: Ticket[]; onComplete?: () => void; autoStart?: boolean; presentation?: boolean }
type Scene = 'ready' | 'running' | 'finished';
type Ball = { ticket: Ticket; index: number; seed: number; x: number; y: number; vx: number; vy: number; radius: number; rotation: number; captured: number; labelSlot: number; labelCell?: number };
type Peg = { x: number; y: number; radius: number };
type Label = { lines: string[]; width: number; height: number };
type World = { width: number; height: number; ratio: number; balls: Ball[]; pegs: Peg[]; labels: Label[]; fontSize: number; fontFamily: string };
type Rect = { x: number; y: number; width: number; height: number };
const PALETTE = ['#c88072', '#dfbd78', '#9db8a2', '#e2d9c4'];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function hash(value: string) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  return result >>> 0;
}
function createBalls(tickets: Ticket[], width: number, height: number): Ball[] {
  const columns = Math.max(1, Math.ceil(Math.sqrt(tickets.length * width / Math.max(1, height))));
  const rows = Math.max(1, Math.ceil(tickets.length / columns));
  const radius = clamp(Math.sqrt(width * height / Math.max(1, tickets.length)) * .1, 10, 22);
  return tickets.map((ticket, index) => {
    const seed = hash(ticket.id);
    return { ticket, index, seed, x: ((index % columns) + .5) * width / columns,
      y: (Math.floor(index / columns) + .5) * height / rows,
      vx: ((seed % 127) / 127 - .5) * 120, vy: -30 - (seed % 60), radius,
      rotation: 0, captured: -1, labelSlot: index % 8 };
  });
}
function resizeWorld(world: World, width: number, height: number, context: CanvasRenderingContext2D) {
  const previousWidth = world.width || width; const previousHeight = world.height || height;
  world.balls.forEach(ball => { ball.x *= width / previousWidth; ball.y *= height / previousHeight; });
  world.width = width; world.height = height;
  const count = Math.max(1, world.balls.length);
  const radius = clamp(Math.sqrt(width * height / count) * .1, 10, 22);
  world.fontSize = clamp(Math.sqrt(width * height / count) * .12, 12, 18);
  context.font = `500 ${world.fontSize}px ${world.fontFamily}`;
  world.labels = world.balls.map(ball => {
    ball.radius = radius;
    const maxWidth = Math.max(world.fontSize * 4, Math.min(160, width * (width < 600 ? .24 : .13)));
    const lines = wrapDrawName(ball.ticket.nickname, maxWidth, text => context.measureText(text).width);
    return { lines, width: Math.min(width - 8, Math.max(...lines.map(line => context.measureText(line).width), 1) + 12), height: lines.length * (world.fontSize + 3) + 10 };
  });
  const rows = height > width ? 7 : 5;
  const columns = width > 900 ? 10 : width > 500 ? 7 : 4;
  world.pegs = Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, col) => ({
    x: (col + .5 + (row % 2 ? .22 : -.22)) * width / columns,
    y: height * .12 + row * height * .74 / Math.max(1, rows - 1), radius: clamp(radius * .32, 3, 6),
  }))).flat();
}
function stepWorld(world: World, dt: number, elapsedMs: number, revealed: readonly Ticket[]) {
  const { width, height, balls } = world;
  const seconds = elapsedMs / 1000; const stage = getDrawTimeline(elapsedMs).stage;
  const scale = clamp(Math.min(width, height) / 580, .6, 2.4);
  const speed = stage === 'gathering' ? .55 : stage === 'rally' ? 1.45 : 1;
  for (const ball of balls) {
    const capture = revealed.findIndex(ticket => ticket.id === ball.ticket.id);
    if (capture >= 0) ball.captured = capture;
    if (ball.captured >= 0) {
      const targetX = width * (.28 + ball.captured * .22); const targetY = height * .79;
      ball.x += (targetX - ball.x) * Math.min(1, dt * 4.5);
      ball.y += (targetY - ball.y) * Math.min(1, dt * 4.5);
      ball.rotation *= Math.exp(-dt * 3); continue;
    }
    const phase = (ball.seed % 1000) / 100;
    ball.vx += (Math.sin(seconds * 1.65 + phase) * 150 + Math.cos(seconds * .7) * 65) * scale * dt * speed;
    ball.vy += (160 + Math.sin(seconds * 1.3 + phase) * 100) * scale * dt * speed;
    ball.vx = clamp(ball.vx, -350 * scale, 350 * scale);
    const verticalLimit = Math.max(420 * scale, Math.sqrt(2 * 260 * scale * speed * height * 1.15));
    ball.vy = clamp(ball.vy, -verticalLimit, verticalLimit);
    ball.x += ball.vx * dt; ball.y += ball.vy * dt;
    ball.rotation += ball.vx * dt * .012;
    const edge = ball.radius + 8;
    if (ball.x < edge) { ball.x = edge; ball.vx = Math.abs(ball.vx) * .88 + 20 * scale; }
    if (ball.x > width - edge) { ball.x = width - edge; ball.vx = -Math.abs(ball.vx) * .88 - 20 * scale; }
    if (ball.y < edge) { ball.y = edge; ball.vy = Math.abs(ball.vy) * .8; }
    if (ball.y > height - edge) {
      ball.y = height - edge;
      const reach = .65 + ((ball.seed + Math.floor(seconds * 7)) % 36) / 100;
      ball.vy = -Math.sqrt(2 * 260 * scale * speed * height * reach);
    }
    for (const peg of world.pegs) {
      const dx = ball.x - peg.x; const dy = ball.y - peg.y; const distance = Math.hypot(dx, dy);
      const contact = ball.radius + peg.radius;
      if (distance > 0 && distance < contact) {
        const nx = dx / distance; const ny = dy / distance;
        ball.x = peg.x + nx * contact; ball.y = peg.y + ny * contact;
        const normalSpeed = ball.vx * nx + ball.vy * ny;
        if (normalSpeed < 0) { ball.vx -= normalSpeed * nx * 1.85; ball.vy -= normalSpeed * ny * 1.85; }
        ball.vx += nx * 18 * scale;
        if (Math.abs(ball.vx) < 15) ball.vx += (ball.seed % 2 ? 1 : -1) * 30 * scale;
      }
    }
  }
  for (let left = 0; left < balls.length; left++) for (let right = left + 1; right < balls.length; right++) {
    const a = balls[left]; const b = balls[right];
    if (a.captured >= 0 || b.captured >= 0) continue;
    const dx = b.x - a.x; const dy = b.y - a.y; const distance = Math.hypot(dx, dy); const contact = a.radius + b.radius;
    if (distance > 0 && distance < contact) {
      const nx = dx / distance; const ny = dy / distance; const overlap = (contact - distance) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap; b.x += nx * overlap; b.y += ny * overlap;
      const relative = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (relative < 0) { const impulse = -relative * .88; a.vx -= impulse * nx; a.vy -= impulse * ny; b.vx += impulse * nx; b.vy += impulse * ny; }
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

function overlap(a: Rect, b: Rect) { return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)); }
function paintWorld(context: CanvasRenderingContext2D, world: World, elapsedMs: number, motionReduced: boolean) {
  const { width, height, balls } = world;
  context.clearRect(0, 0, width, height);
  const wash = context.createRadialGradient(width * .5, height * .45, 10, width * .5, height * .5, Math.max(width, height) * .7);
  wash.addColorStop(0, 'rgba(26,58,49,.38)'); wash.addColorStop(1, 'rgba(9,24,39,0)');
  context.fillStyle = wash; context.fillRect(0, 0, width, height);
  context.strokeStyle = 'rgba(209,180,120,.23)'; context.lineWidth = 1;
  context.beginPath(); context.roundRect(6, 6, Math.max(1, width - 12), Math.max(1, height - 12), 20); context.stroke();
  for (let row = 0; row < 4; row++) {
    const y = height * (.2 + row * .2);
    context.beginPath(); context.moveTo(width * .06, y);
    context.bezierCurveTo(width * .33, y + (row % 2 ? -1 : 1) * height * .1, width * .66, y + (row % 2 ? 1 : -1) * height * .1, width * .94, y);
    context.strokeStyle = 'rgba(209,180,120,.12)'; context.stroke();
  }
  for (const peg of world.pegs) {
    context.beginPath(); context.arc(peg.x, peg.y, peg.radius, 0, Math.PI * 2);
    context.fillStyle = '#a48e64'; context.fill();
  }
  for (const ball of balls) {
    context.save(); context.translate(ball.x, ball.y); context.rotate(motionReduced ? 0 : ball.rotation);
    if (ball.captured >= 0) {
      context.beginPath(); context.arc(0, 0, ball.radius + 7, 0, Math.PI * 2);
      context.fillStyle = 'rgba(223,189,120,.16)'; context.fill(); context.strokeStyle = '#e2c88b'; context.lineWidth = 1.5; context.stroke();
    }
    drawOrnament(context, ball.ticket.ornament, ball.radius, PALETTE[ball.index % PALETTE.length]); context.restore();
  }
  const placed: Rect[] = [];
  context.font = `500 ${world.fontSize}px ${world.fontFamily}`; context.textAlign = 'left'; context.textBaseline = 'top';
  const gap = Math.max(4, world.fontSize * .3);
  const cellWidth = Math.max(...world.labels.map(label => label.width), 1) + gap;
  const cellHeight = Math.max(...world.labels.map(label => label.height), 1) + gap;
  const columns = Math.max(1, Math.floor((width - 8) / cellWidth));
  const rows = Math.max(1, Math.floor((height - 8) / cellHeight));
  const grid = Array.from({ length: columns * rows }, (_, index) => ({
    x: 4 + (index % columns + .5) * (width - 8) / columns,
    y: 4 + (Math.floor(index / columns) + .5) * (height - 8) / rows,
  }));
  // Prefer an upright label beside its moving ornament. Dense clusters may use clear space elsewhere.
  for (const ball of balls) {
    const label = world.labels[ball.index]; if (!label) continue;
    let best: Rect = { x: 0, y: 0, width: label.width, height: label.height }; let score = Infinity; let bestSlot = ball.labelSlot;
    const candidateScore = (candidate: Rect) => placed.reduce((total, rect) => total + overlap(candidate, rect) * 16, 0) + Math.hypot(candidate.x + label.width / 2 - ball.x, candidate.y + label.height / 2 - ball.y) * .25;
    for (let option = 0; option < 24; option++) {
      const slot = (option + ball.labelSlot) % 8; const ring = Math.floor(option / 8) + 1; const angle = slot * Math.PI / 4;
      const distance = ball.radius + 7 + ring * (Math.max(label.width, label.height) * .3);
      const candidate = { x: clamp(ball.x + Math.cos(angle) * distance - label.width / 2, 4, Math.max(4, width - label.width - 4)), y: clamp(ball.y + Math.sin(angle) * distance - label.height / 2, 4, Math.max(4, height - label.height - 4)), width: label.width, height: label.height };
      const nextScore = candidateScore(candidate) + (slot === ball.labelSlot ? 0 : 3);
      if (nextScore < score) { score = nextScore; best = candidate; bestSlot = slot; }
    }
    if (placed.some(rect => overlap(best, rect) > 1)) {
      for (const cell of grid) {
        const candidate = { x: cell.x - label.width / 2, y: cell.y - label.height / 2, width: label.width, height: label.height };
        const nextScore = candidateScore(candidate);
        if (nextScore < score) { score = nextScore; best = candidate; }
      }
    }
    ball.labelSlot = bestSlot; placed.push(best);
  }
  const stillOverlapping = placed.some((rect, index) => placed.slice(0, index).some(other => overlap(rect, other) > 1));
  if (stillOverlapping && grid.length >= balls.length) {
    const available = new Set(grid.map((_, index) => index));
    balls.forEach(ball => {
      const label = world.labels[ball.index]; let selected = -1; let nearest = Infinity;
      for (const index of available) {
        const cell = grid[index];
        const distance = Math.hypot(cell.x - ball.x, cell.y - ball.y) - (ball.labelCell === index ? 50 : 0);
        if (distance < nearest) { nearest = distance; selected = index; }
      }
      if (selected < 0) return;
      available.delete(selected); ball.labelCell = selected;
      placed[ball.index] = { x: grid[selected].x - label.width / 2, y: grid[selected].y - label.height / 2, width: label.width, height: label.height };
    });
  }
  // Leaders stay behind every backplate, so another participant's connector never crosses a name.
  balls.forEach(ball => {
    const rect = placed[ball.index]; if (!rect) return;
    context.strokeStyle = `${PALETTE[ball.index % PALETTE.length]}70`; context.lineWidth = .8;
    context.beginPath(); context.moveTo(ball.x, ball.y); context.lineTo(rect.x + rect.width / 2, rect.y + rect.height / 2); context.stroke();
  });
  balls.forEach(ball => {
    const label = world.labels[ball.index]; const rect = placed[ball.index]; if (!label || !rect) return;
    const color = PALETTE[ball.index % PALETTE.length];
    context.beginPath(); context.roundRect(rect.x, rect.y, rect.width, rect.height, 5);
    context.fillStyle = 'rgba(5,20,30,.94)'; context.fill(); context.strokeStyle = `${color}aa`; context.lineWidth = .8; context.stroke();
    context.fillStyle = '#f4eddf';
    label.lines.forEach((line, index) => context.fillText(line, rect.x + 6, rect.y + 5 + index * (world.fontSize + 3)));
  });
}

export default function Pinball({ entrants, winners, onComplete, autoStart = false, presentation = false }: PinballProps) {
  const signature = JSON.stringify([entrants, winners]);
  // Equal polling responses retain the same snapshot; a started draw keeps its original outcome.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const snapshots = useMemo(() => prepareDraw(entrants, winners), [signature]);
  const [scene, setScene] = useState<Scene>('ready'); const [elapsedMs, setElapsedMs] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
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
      balls: createBalls(displayedSnapshot.entrants, Math.max(1, rect.width), Math.max(1, rect.height)), pegs: [], labels: [], fontSize: 12, fontFamily: getComputedStyle(canvas).fontFamily || 'system-ui, sans-serif' };
    function resize() {
      const measured = field!.getBoundingClientRect(); if (measured.width < 1 || measured.height < 1) return;
      world.ratio = Math.min(window.devicePixelRatio || 1, 3);
      canvas!.width = Math.round(measured.width * world.ratio); canvas!.height = Math.round(measured.height * world.ratio);
      context!.setTransform(world.ratio, 0, 0, world.ratio, 0, 0);
      resizeWorld(world, measured.width, measured.height, context!); wake();
    }
    function animate(time: number) {
      frame = 0; if (stopped) return;
      const elapsed = startTimeRef.current === null ? 0 : Math.min(DRAW_DURATION_MS, Math.max(0, time - startTimeRef.current));
      const timeline = getDrawTimeline(elapsed); const dt = Math.min(.034, Math.max(0, (time - previous) / 1000)); previous = time;
      const revealed = visibleDrawWinners(displayedSnapshot.winners, elapsed);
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
  const status = timeline.stage === 'gathering' ? '내 닉네임 장식을 찾아보세요' : timeline.stage === 'mixing' ? '장식들이 행운을 모으고 있어요' : timeline.stage === 'rally' ? '조금만 더! 행운이 가까워졌어요' : timeline.stage === 'revealing' ? '오늘의 행운이 도착하고 있어요' : '당첨을 축하해요';
  return (
    <section className="kcc-pinball" data-scene={scene} data-presentation={presentation ? 'true' : undefined} aria-label="닉네임 장식 럭키드로우">
      <div className="kcc-pinball-layout">
        <p className="kcc-pinball-meta"><span>{count}명 참여</span><span>1인 1개</span><span>2등 3명</span></p>
        <div className="kcc-pinball-field" ref={fieldRef}>
          <canvas ref={canvasRef} role="img" aria-label={`${count}명의 닉네임이 각 장식 옆에 표시된 추첨 경기장. 동작을 줄인 화면에서도 공개 시간은 같아요.`} />
        </div>
        <div className="kcc-pinball-outcome" tabIndex={presentation ? 0 : undefined} role="region" aria-label="추첨 진행과 결과">
          {scene === 'ready' ? <div className="kcc-pinball-start"><p>내 닉네임 장식을 찾아보세요</p><button type="button" onClick={start} disabled={invalid}>{invalid ? '참여자를 기다리고 있어요' : '추첨 시작하기'}<span aria-hidden="true">↘</span></button><span>장식이 모여 세 사람의 행운을 전해요</span></div> : <>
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
        .kcc-pinball-progress{text-align:center}.kcc-pinball-progress>p{margin:0 0 8px;font-size:16px;line-height:1.5;word-break:keep-all}.kcc-pinball-progress output{display:block;font-size:44px;font-weight:500;line-height:1.2;color:#ead6ac;font-variant-numeric:tabular-nums}.kcc-pinball-progress output small{font-size:14px;margin-left:6px;font-weight:400}.kcc-pinball-progress>span{display:block;margin-top:8px;font-size:12px;line-height:1.5;color:#aab7ad}.kcc-pinball-progress-track{height:2px;width:100%;background:#c8b58524;margin-top:16px}.kcc-pinball-progress-track i{display:block;height:100%;background:#d4b77d}
        .kcc-pinball-winners{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.kcc-pinball-winner{min-width:0;padding:0 4px;text-align:center}.kcc-pinball-place{display:block;font-size:12px;color:#bda77e;line-height:1.5;margin-bottom:4px}.kcc-pinball-winner strong{display:block;overflow-wrap:anywhere;word-break:keep-all;font-size:20px;font-weight:500;line-height:1.3;color:#f1e7d1}
        .kcc-pinball-roster{font-size:12px;line-height:1.6;color:#b8c1b7;margin-top:auto}.kcc-pinball-roster summary{min-height:44px;display:flex;align-items:center;cursor:pointer;list-style:inside}.kcc-pinball-roster ul{padding:0;margin:8px 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:8px;list-style:none}.kcc-pinball-roster li{overflow-wrap:anywhere;color:#e1e5d9}
        .kcc-pinball-live{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
        .kcc-pinball[data-presentation='true']{container-name:kcc-draw;container-type:size;display:flex;flex:1;align-self:stretch;width:100%;height:100%;max-width:none;max-height:100%;min-width:0;min-height:0}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-layout{flex:1;width:100%;height:100%;min-width:0;min-height:0;grid-template-rows:auto minmax(0,1fr) minmax(0,25%);gap:clamp(8px,min(1.5cqw,1.5cqh),20px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-meta{font-size:clamp(12px,min(1.5cqw,2.6cqh),22px);grid-column:1;grid-row:1}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-field{grid-column:1;grid-row:2}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-outcome{grid-column:1;grid-row:3;padding:clamp(8px,1.5cqh,20px) 0 0;gap:clamp(8px,2cqh,24px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-progress{display:grid;grid-template-columns:1fr auto;column-gap:12px;align-items:center;text-align:left}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>p{font-size:clamp(14px,min(2cqw,3cqh),28px);margin:0}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress output{font-size:clamp(28px,min(5cqw,8cqh),64px);grid-column:2;grid-row:1/3}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>span{font-size:clamp(12px,min(1.6cqw,2.5cqh),20px);margin:4px 0 0}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress-track{grid-column:1/-1;margin-top:12px}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-winner strong{font-size:clamp(20px,min(3.2cqw,4.5cqh),52px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-place{font-size:clamp(12px,min(1.5cqw,2.5cqh),24px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-roster{font-size:clamp(12px,min(1.4cqw,2.3cqh),20px)}
        .kcc-pinball[data-scene='finished'] .kcc-pinball-progress output,.kcc-pinball[data-scene='finished'] .kcc-pinball-progress>span,.kcc-pinball[data-scene='finished'] .kcc-pinball-progress-track{display:none}
        @container kcc-draw (min-aspect-ratio:5/4){.kcc-pinball[data-presentation='true'] .kcc-pinball-layout{grid-template-columns:minmax(0,3.2fr) minmax(200px,1fr);grid-template-rows:auto minmax(0,1fr);column-gap:clamp(16px,min(2.2cqw,4cqh),56px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-meta{grid-column:1/-1;justify-content:flex-start}.kcc-pinball[data-presentation='true'] .kcc-pinball-outcome{grid-column:2;grid-row:2;border-top:0;border-left:1px solid #bfa87836;padding:0 0 0 clamp(12px,min(2cqw,3cqh),40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress{display:block}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>p{margin-bottom:12px}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress output{font-size:clamp(36px,min(6cqw,9cqh),88px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>span{margin-top:12px}.kcc-pinball[data-presentation='true'] .kcc-pinball-winners{display:flex;flex-direction:column;gap:clamp(16px,3cqh,40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-winner{text-align:left;padding:0}.kcc-pinball[data-presentation='true'] .kcc-pinball-roster{margin-top:auto}}
      `}</style>
    </section>
  );
}
