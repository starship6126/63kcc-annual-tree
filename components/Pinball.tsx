'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Ornament, Ticket } from '../lib/types';

interface PinballProps {
  entrants: Ticket[];
  winners: Ticket[];
  onComplete?: () => void;
  autoStart?: boolean;
  presentation?: boolean;
}

type Scene = 'ready' | 'running' | 'finished';
type Ball = {
  ticket: Ticket; x: number; y: number; vx: number; vy: number;
  originX: number; originY: number; delay: number; radius: number;
  winner: number; arrived: boolean; rotation: number; trail: { x: number; y: number }[];
};

const WIDTH = 720;
const HEIGHT = 840;
const PALETTE = ['#b95e55', '#d9b776', '#7d9e92', '#e0cec0'];
const WINNER_X = [278, 360, 442];

function hash(value: string) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

function unique(tickets: Ticket[]) {
  return [...new Map(tickets.map(ticket => [ticket.id, ticket])).values()];
}

function createBalls(tickets: Ticket[], winners: Ticket[]): Ball[] {
  return tickets.map((ticket, index) => {
    const seed = hash(ticket.id);
    const row = Math.floor(Math.sqrt(index + 1));
    const columns = 2 * row + 1;
    const position = index - (row * row - 1);
    const y = tickets.length > 1 ? 174 + (index / (tickets.length - 1)) * 360 : 310;
    const spread = (y - 110) * 0.42;
    const x = 360 + (((seed % 997) / 997) * 2 - 1) * spread;
    return {
      ticket, x, y, originX: x, originY: y,
      vx: ((seed % 113) / 113 - 0.5) * 80,
      vy: 0, delay: 0.65 + ((seed % 103) / 103) * 1.7,
      radius: tickets.length > 35 ? 10 : 12,
      winner: winners.findIndex(winner => winner.id === ticket.id),
      arrived: false, rotation: (position / columns) * Math.PI, trail: [],
    };
  });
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

const PEGS = Array.from({ length: 9 }, (_, row) => {
  const y = 224 + row * 48;
  const half = (y - 100) * 0.43;
  const count = 3 + row;
  return Array.from({ length: count }, (_, column) => ({
    x: 360 - half + 18 + column * (half * 2 - 36) / (count - 1), y,
  }));
}).flat();

function drawScene(context: CanvasRenderingContext2D, balls: Ball[], elapsed: number, scene: Scene) {
  context.clearRect(0, 0, WIDTH, HEIGHT);
  // The branches form the playing field; the page keeps its winter-night palette.
  const foliage = context.createLinearGradient(0, 130, 0, 680);
  foliage.addColorStop(0, 'rgba(42,74,63,.3)');
  foliage.addColorStop(1, 'rgba(32,61,53,.65)');
  context.fillStyle = foliage;
  context.beginPath();
  context.moveTo(360, 114);
  for (let level = 0; level < 8; level++) {
    const y = 180 + level * 66;
    const width = 45 + level * 34;
    context.quadraticCurveTo(360 + width * 0.6, y - 28, 360 + width, y + 22);
    context.quadraticCurveTo(360 + width * 0.76, y + 31, 360 + width * 0.65, y + 20);
  }
  context.lineTo(360, 690);
  for (let level = 7; level >= 0; level--) {
    const y = 180 + level * 66;
    const width = 45 + level * 34;
    context.lineTo(360 - width, y + 22);
    context.quadraticCurveTo(360 - width * 0.68, y - 25, 360 - Math.max(0, width - 34) * 0.65, y - 46);
  }
  context.closePath(); context.fill();
  context.strokeStyle = 'rgba(180,192,151,.17)'; context.lineWidth = 1; context.stroke();

  // Quiet, curved boughs replace the heavy machinery of a traditional pinball table.
  for (let row = 0; row < 9; row++) {
    const y = 215 + row * 48;
    const spread = (y - 100) * 0.43;
    context.beginPath(); context.moveTo(360 - spread, y);
    context.quadraticCurveTo(360, y + 35, 360 + spread, y);
    context.strokeStyle = 'rgba(211,189,141,.13)'; context.stroke();
  }
  for (const peg of PEGS) {
    context.beginPath(); context.arc(peg.x, peg.y, 2.3, 0, Math.PI * 2);
    context.fillStyle = '#c5ad79'; context.fill();
  }

  context.save(); context.translate(360, 96);
  context.fillStyle = '#e0c38b'; drawStar(context, 18); context.fill();
  context.restore();
  context.strokeStyle = 'rgba(218,194,146,.5)'; context.lineWidth = 1.3;
  context.beginPath(); context.moveTo(154, 708); context.quadraticCurveTo(180, 758, 230, 766);
  context.moveTo(566, 708); context.quadraticCurveTo(540, 758, 490, 766); context.stroke();
  WINNER_X.forEach(x => {
    context.beginPath(); context.ellipse(x, 777, 31, 8, 0, 0, Math.PI * 2);
    context.fillStyle = 'rgba(206,178,117,.1)'; context.fill();
    context.strokeStyle = 'rgba(218,194,146,.45)'; context.stroke();
  });

  balls.forEach((ball, index) => {
    const finishedLoser = ball.arrived && ball.winner < 0;
    if (finishedLoser) return;
    const opacity = ball.arrived && ball.winner >= 0 ? 1 : scene === 'finished' && ball.winner < 0 ? 0 : 1;
    context.save(); context.globalAlpha = opacity;
    context.translate(ball.x, ball.y);
    context.rotate(ball.rotation);
    if (scene === 'ready') {
      context.strokeStyle = 'rgba(218,194,146,.3)'; context.lineWidth = 0.8;
      context.beginPath(); context.moveTo(0, -ball.radius - 3); context.lineTo(0, -ball.radius - 15); context.stroke();
    }
    drawOrnament(context, ball.ticket.ornament, ball.radius, PALETTE[index % PALETTE.length]);
    context.restore();
  });
}

function stepBall(ball: Ball, dt: number, elapsed: number) {
  if (elapsed < ball.delay || ball.arrived) return;
  const accelerated = elapsed > 7.3;
  ball.vy += (accelerated ? 440 : 215) * dt;
  ball.vx *= Math.exp(-0.12 * dt);
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;
  ball.rotation += ball.vx * dt * 0.012;
  if (ball.y < 680 && !accelerated) {
    for (const peg of PEGS) {
      const dx = ball.x - peg.x;
      const dy = ball.y - peg.y;
      const distance = Math.hypot(dx, dy);
      const collisionDistance = ball.radius + 3.2;
      if (distance < collisionDistance && distance > 0) {
        const nx = dx / distance; const ny = dy / distance;
        ball.x = peg.x + nx * collisionDistance;
        ball.y = peg.y + ny * collisionDistance;
        const velocity = ball.vx * nx + ball.vy * ny;
        if (velocity < 0) {
          ball.vx -= 1.63 * velocity * nx;
          ball.vy -= 1.63 * velocity * ny;
          if (Math.abs(ball.vx) < 8) ball.vx += (hash(ball.ticket.id) % 2 ? 1 : -1) * 20;
        }
      }
    }
    const half = Math.max(43, (ball.y - 100) * 0.44);
    if (ball.x < 360 - half + ball.radius) {
      ball.x = 360 - half + ball.radius; ball.vx = Math.abs(ball.vx) * 0.74 + 10;
    }
    if (ball.x > 360 + half - ball.radius) {
      ball.x = 360 + half - ball.radius; ball.vx = -Math.abs(ball.vx) * 0.74 - 10;
    }
  }
  if (ball.y > 675) {
    // The server has already selected the outcome. The final branch carries it to its reveal cup.
    const targetX = ball.winner >= 0 ? WINNER_X[ball.winner] ?? 360 : ball.originX < 360 ? 75 : 645;
    ball.x += (targetX - ball.x) * Math.min(1, dt * 5.5);
    ball.vx *= Math.exp(-5 * dt);
    if (ball.y > 766 && ball.winner >= 0) {
      ball.y = 766; ball.x = targetX; ball.arrived = true;
    } else if (ball.y > 815) ball.arrived = true;
  }
  ball.trail.push({ x: ball.x, y: ball.y });
  if (ball.trail.length > 6) ball.trail.shift();
}

export default function Pinball({ entrants, winners, onComplete, autoStart = false, presentation = false }: PinballProps) {
  const signature = JSON.stringify([entrants, winners]);
  const snapshots = useMemo(() => {
    const entrantsOnce = unique(entrants);
    const ids = new Set(entrantsOnce.map(ticket => ticket.id));
    return { entrants: entrantsOnce, winners: unique(winners).filter(ticket => ids.has(ticket.id)).slice(0, 3) };
    // A parent refresh with equivalent data must not restart the animation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  const [scene, setScene] = useState<Scene>('ready');
  const [reducedMotion, setReducedMotion] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const completionRef = useRef(onComplete);
  const completedRef = useRef(false);
  const startedRef = useRef(false);
  const activeSnapshot = useRef(snapshots);
  completionRef.current = onComplete;

  const finish = useCallback(() => {
    setScene('finished');
    if (!completedRef.current) {
      completedRef.current = true;
      completionRef.current?.();
    }
  }, []);

  const start = useCallback(() => {
    if (startedRef.current || snapshots.entrants.length === 0 || snapshots.winners.length === 0) return;
    activeSnapshot.current = snapshots;
    startedRef.current = true;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
    else setScene('running');
  }, [finish, snapshots]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(media.matches);
    const update = () => setReducedMotion(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => { if (autoStart) start(); }, [autoStart, start]);

  const displayedSnapshot = scene === 'ready' ? snapshots : activeSnapshot.current;

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = WIDTH * ratio; canvas.height = HEIGHT * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const balls = createBalls(displayedSnapshot.entrants, displayedSnapshot.winners);
    if (scene === 'finished') {
      balls.forEach(ball => {
        if (ball.winner >= 0) { ball.x = WINNER_X[ball.winner]; ball.y = 766; }
        ball.arrived = true;
      });
      drawScene(context, balls, 12, scene); return;
    }
    if (scene === 'ready') { drawScene(context, balls, 0, scene); return; }
    let frame = 0; let startTime: number | null = null; let previous = 0; let lastSecond = -1;
    const animate = (time: number) => {
      if (startTime === null) { startTime = time; previous = time; }
      const seconds = (time - startTime) / 1000;
      const dt = Math.min((time - previous) / 1000, 0.035);
      previous = time;
      // Substeps keep peg collisions stable on mobile screens and slower projectors.
      for (let substep = 0; substep < 3; substep++) balls.forEach(ball => stepBall(ball, dt / 3, seconds));
      drawScene(context, balls, seconds, scene);
      const second = Math.floor(seconds);
      if (second !== lastSecond) { lastSecond = second; setElapsed(second); }
      if (seconds >= 11.5) { finish(); return; }
      frame = window.requestAnimationFrame(animate);
    };
    frame = window.requestAnimationFrame(animate);
    return () => window.cancelAnimationFrame(frame);
  }, [scene, finish, displayedSnapshot]);

  const results = startedRef.current ? activeSnapshot.current.winners : snapshots.winners;
  const count = startedRef.current ? activeSnapshot.current.entrants.length : snapshots.entrants.length;
  const invalid = count === 0 || results.length === 0;

  return (
    <section className="kcc-pinball" data-scene={scene} data-presentation={presentation ? 'true' : undefined} aria-label="트리 장식 럭키드로우">
      <div className="kcc-pinball-layout">
      <p className="kcc-pinball-meta"><span>참여 {count}명</span><span>1인 1개</span><span>2등 3명</span></p>
      <div className="kcc-pinball-field">
        <canvas ref={canvasRef} aria-label={`${count}명의 참여자를 장식 하나씩으로 표현한 트리 핀볼. ${scene === 'finished' ? '추첨 결과는 아래에 표시됩니다.' : '서버에 저장된 추첨 결과를 애니메이션으로 보여줍니다.'}`} role="img" />
      </div>
      <div className="kcc-pinball-outcome" tabIndex={presentation ? 0 : undefined} role={presentation ? 'region' : undefined} aria-label={presentation ? '추첨 진행과 결과' : undefined}>
        {scene === 'ready' && <div className="kcc-pinball-start">
          <button type="button" onClick={start} disabled={invalid}>{invalid ? '참여자를 기다리고 있어요' : reducedMotion ? '당첨자 확인하기' : '행운의 장식 떨어뜨리기'}<span aria-hidden="true">↘</span></button>
          <p>편지를 여러 장 써도 추첨 기회는 같아요</p>
        </div>}
        {scene === 'running' && <p className="kcc-pinball-running" aria-hidden="true">{elapsed < 3 ? '트리의 장식이 깨어나고 있어요' : elapsed < 8 ? '오늘의 행운은 누구에게 닿을까요' : '세 개의 행운이 도착하고 있어요'}</p>}
        {scene === 'finished' && <div className="kcc-pinball-winners" aria-label="2등 당첨자">
          {results.map(ticket => <div className="kcc-pinball-winner" key={ticket.id}>
            <span className="kcc-pinball-place">2등</span><strong>{ticket.nickname}</strong>
          </div>)}
        </div>}
      </div>
      </div>
      <div className="kcc-pinball-live" role="status" aria-live="polite">
        {scene === 'running' ? '참여자마다 장식 하나가 트리 아래로 내려오고 있습니다.' : scene === 'finished' ? `당첨을 축하합니다. ${results.map(ticket => ticket.nickname).join(', ')}` : ''}
      </div>
      <style>{`
        .kcc-pinball {width:100%;max-width:660px;margin:0 auto;color:#eee6d7;font-family:inherit;position:relative;isolation:isolate}
        .kcc-pinball * {box-sizing:border-box}
        .kcc-pinball-layout {display:contents}
        .kcc-pinball-meta {display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:0;margin:0;padding:0 0 4px;font-size:12px;font-weight:400;line-height:1.6;color:#b8b9ae;font-variant-numeric:tabular-nums;letter-spacing:0}
        .kcc-pinball-meta>span+span:before {content:'·';padding:0 12px;color:#7e8c86}
        .kcc-pinball-field {position:relative;margin:0 auto;width:100%;height:clamp(240px,44svh,416px);display:flex;align-items:center;justify-content:center}
        .kcc-pinball-field canvas {display:block;width:auto;height:100%;max-width:100%;object-fit:contain;aspect-ratio:720/840}
        .kcc-pinball-outcome {min-height:100px;border-top:1px solid #bfa87836;padding:16px 0 0;display:flex;align-items:flex-start;justify-content:center}
        .kcc-pinball-start {text-align:center;width:100%}
        .kcc-pinball-start button {display:inline-flex;align-items:center;justify-content:center;gap:20px;min-height:44px;max-width:100%;border:1px solid #ccb37f;border-radius:8px;background:#d5bc8c;color:#162b29;padding:12px 20px;font-family:inherit;font-size:14px;line-height:1.4;font-weight:600;cursor:pointer;transition:background .18s cubic-bezier(.22,1,.36,1)}
        .kcc-pinball-start button:hover {background:#e3cd9f}
        .kcc-pinball-start button:focus-visible {outline:2px solid #f4e9cc;outline-offset:4px}
        .kcc-pinball-start button:disabled {opacity:.55;cursor:default}
        .kcc-pinball-start p {font-size:12px;color:#a8b1a7;margin:8px 0 0;line-height:1.6}
        .kcc-pinball-running {align-self:center;margin:0 0 16px;text-align:center;color:#c9c4b5;font-size:14px;line-height:1.6}
        .kcc-pinball-live {position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
        .kcc-pinball-winners {display:grid;width:100%;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;padding:0 0 12px}
        .kcc-pinball-winner {display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center;min-width:0;padding:0 4px}
        .kcc-pinball-place {font-size:12px;font-weight:400;color:#bda77e;line-height:1.6;letter-spacing:0}
        .kcc-pinball-winner strong {display:block;max-width:100%;overflow-wrap:anywhere;word-break:keep-all;font-size:18px;font-weight:500;letter-spacing:-.02em;color:#f1e7d1;line-height:1.4}
        @media(max-width:480px){.kcc-pinball-meta>span+span:before{padding:0 8px}.kcc-pinball-winners{gap:8px}.kcc-pinball-start button{padding:12px 16px;gap:16px}}
        .kcc-pinball[data-presentation='true'] {container-name:kcc-draw;container-type:size;display:flex;flex-direction:column;flex:1;align-self:stretch;width:100%;height:100%;max-width:none;max-height:100%;min-width:0;min-height:0}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-layout {display:grid;flex:1;width:100%;height:100%;min-width:0;min-height:0;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) minmax(0,28%);gap:12px;gap:clamp(8px,min(2cqw,2cqh),24px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-meta {grid-column:1;grid-row:1;margin:0;padding:0;font-size:14px;font-size:clamp(14px,min(2cqw,3cqh),28px);line-height:1.5}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-meta>span+span:before {padding:0 12px;padding:0 clamp(8px,min(2cqw,2cqh),32px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-field {grid-column:1;grid-row:2;align-self:stretch;min-width:0;min-height:0;height:100%;max-height:100%;max-width:none;margin:0}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-field canvas {width:auto;height:100%;max-width:100%;max-height:100%;object-fit:contain}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-outcome {grid-column:1;grid-row:3;align-self:stretch;align-items:flex-start;width:100%;min-width:0;min-height:0;max-height:100%;padding:12px 0 0;padding-top:clamp(8px,2cqh,24px);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#8d805f #142b30;border-top:1px solid #bfa87836;border-left:0}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-start {width:100%;margin-block:auto;text-align:center}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-start button {min-height:44px;font-size:16px;font-size:clamp(16px,min(2.6cqw,4cqh),32px);padding:12px 20px;padding:clamp(12px,2cqh,20px) clamp(16px,2cqw,32px);gap:16px}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-start p {font-size:14px;font-size:clamp(14px,min(2cqw,3cqh),24px);line-height:1.6;margin-top:8px}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-running {width:100%;align-self:flex-start;margin:0;margin-block:auto;text-align:center;font-size:20px;font-size:clamp(20px,min(3cqw,4cqh),44px);line-height:1.5;word-break:keep-all;overflow-wrap:anywhere}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-winners {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-self:stretch;align-items:center;gap:12px;gap:clamp(8px,min(2cqw,2cqh),32px);min-width:0;min-height:0;padding:0 0 8px}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-winner {min-width:0;align-items:center;gap:4px;gap:clamp(4px,1cqh,16px);padding:0;text-align:center}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-place {font-size:14px;font-size:clamp(14px,min(2cqw,3cqh),28px);line-height:1.4}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-winner strong {font-size:20px;font-size:clamp(20px,min(3.8cqw,5cqh),64px);line-height:1.25;letter-spacing:-.02em;overflow-wrap:anywhere;word-break:keep-all}
        @container kcc-draw (min-aspect-ratio:5/4){
          .kcc-pinball[data-presentation='true'] .kcc-pinball-layout {grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);column-gap:clamp(16px,min(3cqw,5cqh),64px)}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-meta {grid-column:1/-1;grid-row:1;justify-content:flex-start}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-field {grid-column:1;grid-row:2}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-outcome {grid-column:2;grid-row:2;align-items:flex-start;padding:0 0 0 16px;padding-left:clamp(16px,min(3cqw,5cqh),64px);border-top:0;border-left:1px solid #bfa87836}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-start {text-align:left}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-start button {width:100%;justify-content:space-between}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-running {text-align:left}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-winners {display:flex;flex-direction:column;justify-content:space-evenly;align-items:stretch;gap:12px;gap:clamp(8px,2cqh,32px);height:100%;padding:0}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-winner {align-items:flex-start;flex:0 0 auto;text-align:left}
          .kcc-pinball[data-presentation='true'] .kcc-pinball-winner strong {font-size:20px;font-size:clamp(20px,min(3.8cqw,4.5cqh),64px)}
        }
        @media(prefers-reduced-motion:reduce){.kcc-pinball-start button{transition:none}}
      `}</style>
    </section>
  );
}
