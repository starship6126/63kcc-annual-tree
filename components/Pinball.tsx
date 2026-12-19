'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Ornament, Ticket } from '../lib/types';
import { advanceDrawRace, createDrawRace, getRaceCorridor, RACE_DURATION_MS, RACE_MAP, RACE_PEGS, RACE_SLOPES, RACE_TRACK_POINTS, type DrawRace, type RaceFinish } from '../lib/draw-race';
import { raceWinnerCount } from '../lib/draw-rules';
import { shortenDrawLabel } from '../lib/draw-map';
import { drawTicketName } from '../lib/draw-identity';

interface PinballProps {
  entrants: Ticket[]; winners: Ticket[]; seed?: string; engineVersion?: number;
  onComplete?: () => void; autoStart?: boolean; presentation?: boolean;
}
type Scene = 'ready' | 'running' | 'finished';
type View = { width: number; height: number; cameraY: number; cameraX: number; scale: number; fontFamily: string };
const PALETTE = ['#d78f80', '#e6c47e', '#a7c6ac', '#e7dec9', '#a8bdd0'];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function snapshotDraw(entrants: Ticket[], winners: Ticket[]) {
  const byId = new Map<string, Ticket>();
  entrants.forEach(ticket => { if (!byId.has(ticket.id)) byId.set(ticket.id, { ...ticket }); });
  const seen = new Set<string>();
  const legacyWinners = winners.flatMap(winner => {
    const ticket = byId.get(winner.id);
    if (!ticket || seen.has(ticket.id)) return [];
    seen.add(ticket.id); return [ticket];
  }).slice(0, 3);
  return { entrants: [...byId.values()], legacyWinners };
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


// The viewport only transforms the fixed engine world; it never changes the race.
function paintRace(context: CanvasRenderingContext2D, race: DrawRace, tickets: Ticket[], view: View, reduced: boolean, winningFinishes: RaceFinish[]) {
  const { width, height } = view;
  const scale = Math.min(Math.max(width / RACE_MAP.width, Math.min(height / 850, width / 600)), height / 400);
  const visibleHeight = height / scale; const visibleWidth = width / scale;
  const leadY = Math.max(70, ...race.balls.map(ball => ball.y));
  const targetY = reduced ? RACE_MAP.finishY - visibleHeight * .6 : leadY - visibleHeight * .58;
  view.cameraY = clamp(Math.max(view.cameraY, targetY), 0, Math.max(0, RACE_MAP.height - visibleHeight));
  view.cameraX = visibleWidth >= RACE_MAP.width ? (RACE_MAP.width - visibleWidth) / 2
    : clamp(getRaceCorridor(Math.min(RACE_MAP.finishY, leadY)).center - visibleWidth / 2, 0, RACE_MAP.width - visibleWidth);
  view.scale = scale;
  const cameraY = view.cameraY;
  context.clearRect(0, 0, width, height);
  context.save(); context.scale(scale, scale); context.translate(-view.cameraX, -cameraY);
  context.beginPath();
  RACE_TRACK_POINTS.forEach(([fraction, center, half], index) => {
    const x = (center - half) * RACE_MAP.width; const y = fraction * RACE_MAP.height;
    if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
  });
  [...RACE_TRACK_POINTS].reverse().forEach(([fraction, center, half]) => context.lineTo((center + half) * RACE_MAP.width, fraction * RACE_MAP.height));
  context.closePath(); context.fillStyle = '#18302a'; context.fill();
  for (const side of [-1, 1]) {
    context.beginPath();
    RACE_TRACK_POINTS.forEach(([fraction, center, half], index) => {
      const x = (center + side * half) * RACE_MAP.width; const y = fraction * RACE_MAP.height;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.strokeStyle = '#cdb987'; context.lineWidth = 2.2; context.lineJoin = 'round'; context.stroke();
  }
  for (const slope of RACE_SLOPES) {
    if (slope.by < cameraY - 20 || slope.ay > cameraY + visibleHeight + 20) continue;
    context.beginPath(); context.moveTo(slope.ax, slope.ay); context.lineTo(slope.bx, slope.by);
    context.strokeStyle = '#83a18e'; context.lineWidth = slope.thickness * 2; context.lineCap = 'round'; context.stroke();
    context.beginPath(); context.arc(slope.ax, slope.ay, 5, 0, Math.PI * 2); context.fillStyle = '#cdb987'; context.fill();
  }
  for (const peg of RACE_PEGS) {
    if (peg.y < cameraY - 10 || peg.y > cameraY + visibleHeight + 10) continue;
    context.beginPath(); context.arc(peg.x, peg.y, peg.radius, 0, Math.PI * 2); context.fillStyle = '#c9ad74'; context.fill();
  }
  const goal = getRaceCorridor(RACE_MAP.finishY); const squares = 16; const block = (goal.right - goal.left) / squares;
  for (let row = 0; row < 2; row++) for (let index = 0; index < squares; index++) {
    context.fillStyle = (index + row) % 2 ? '#355347' : '#e5d2a3';
    context.fillRect(goal.left + index * block, RACE_MAP.finishY + row * 7, block + .1, 7);
  }
  const winnerIds = new Set(winningFinishes.map(finish => finish.ticketId));
  // Crossed balls leave the visible course after a short fade; their engine positions stay untouched.
  const ballOpacity = (finishedAtMs: number | null) => finishedAtMs === null ? 1 : clamp(1 - (race.elapsedMs - finishedAtMs - 500) / 900, 0, 1);
  for (const ball of race.balls) {
    if (ball.y < cameraY - 30 || ball.y > cameraY + visibleHeight + 30) continue;
    const opacity = ballOpacity(ball.finishedAtMs); if (opacity === 0) continue;
    const ticket = tickets[ball.index];
    context.save(); context.globalAlpha = opacity; context.translate(ball.x, ball.y); context.rotate(reduced ? 0 : ball.rotation);
    if (winnerIds.has(ball.ticketId)) {
      context.beginPath(); context.arc(0, 0, ball.radius + 5, 0, Math.PI * 2);
      context.fillStyle = 'rgba(223,189,120,.18)'; context.fill(); context.strokeStyle = '#ead293'; context.lineWidth = 1.2; context.stroke();
    }
    drawOrnament(context, ticket.ornament, ball.radius, PALETTE[ball.index % PALETTE.length]); context.restore();
  }
  context.restore();
  context.font = `500 ${clamp(width / 95, 11, 13)}px ${view.fontFamily}`; context.textAlign = 'left'; context.textBaseline = 'middle';
  for (const ball of race.balls) {
    const y = (ball.y - cameraY) * scale; const x = (ball.x - view.cameraX) * scale;
    if (y < -20 || y > height + 20 || x < -20 || x > width + 20) continue;
    const opacity = ballOpacity(ball.finishedAtMs); if (opacity === 0) continue;
    context.save(); context.globalAlpha = opacity;
    const name = shortenDrawLabel(drawTicketName(tickets[ball.index]), width < 480 ? 8 : 10);
    const length = context.measureText(name).width;
    let labelX = x + ball.radius * scale + 4;
    if (labelX + length > width - 4) labelX = x - ball.radius * scale - 4 - length;
    labelX = clamp(labelX, 4, Math.max(4, width - length - 4));
    context.lineWidth = 3.5; context.strokeStyle = 'rgba(5,15,24,.95)'; context.lineJoin = 'round';
    context.strokeText(name, labelX, y); context.fillStyle = PALETTE[ball.index % PALETTE.length]; context.fillText(name, labelX, y); context.restore();
  }
  if (RACE_MAP.finishY >= cameraY && RACE_MAP.finishY <= cameraY + visibleHeight) {
    context.font = `500 12px ${view.fontFamily}`; context.fillStyle = '#e5d2a3'; context.textAlign = 'center';
    context.fillText('결승선', (goal.center - view.cameraX) * scale, (RACE_MAP.finishY - cameraY) * scale + 32);
  }
  // Overview markers are the same physical balls, including those outside the main camera.
  const miniWidth = clamp(width * .08, 34, 72); const miniHeight = Math.min(height * .48, miniWidth * 4.5);
  const miniX = 8; const miniY = 10;
  context.fillStyle = 'rgba(7,19,29,.88)'; context.fillRect(miniX - 4, miniY - 4, miniWidth + 8, miniHeight + 8);
  for (const side of [-1, 1]) {
    context.beginPath(); RACE_TRACK_POINTS.forEach(([fraction, center, half], index) => {
      const x = miniX + (center + side * half) * miniWidth; const y = miniY + fraction * miniHeight;
      if (!index) context.moveTo(x, y); else context.lineTo(x, y);
    }); context.strokeStyle = '#778b79'; context.lineWidth = .8; context.stroke();
  }
  race.balls.forEach(ball => {
    context.beginPath(); context.arc(miniX + ball.x / RACE_MAP.width * miniWidth, miniY + ball.y / RACE_MAP.height * miniHeight, 1.3, 0, Math.PI * 2);
    context.fillStyle = PALETTE[ball.index % PALETTE.length]; context.fill();
  });
  const goalMiniY = miniY + RACE_MAP.finishY / RACE_MAP.height * miniHeight;
  context.fillStyle = '#e5d2a3'; context.fillRect(miniX + goal.left / RACE_MAP.width * miniWidth, goalMiniY, (goal.right - goal.left) / RACE_MAP.width * miniWidth, 1.5);
  context.strokeStyle = '#d4bc83'; context.lineWidth = 1;
  context.strokeRect(miniX + view.cameraX / RACE_MAP.width * miniWidth, miniY + cameraY / RACE_MAP.height * miniHeight, visibleWidth / RACE_MAP.width * miniWidth, visibleHeight / RACE_MAP.height * miniHeight);
}

export default function Pinball({ entrants, winners, seed, engineVersion, onComplete, autoStart = false, presentation = false }: PinballProps) {
  // Keep the race inputs fixed while allowing a polled name change to reach the display.
  const [snapshot] = useState(() => ({ ...snapshotDraw(entrants, seed ? [] : winners), seed, engineVersion }));
  const displayTickets = useMemo(() => {
    const latest = new Map(entrants.map(ticket => [ticket.id, ticket]));
    return snapshot.entrants.map(ticket => {
      const current = latest.get(ticket.id);
      return current ? { ...ticket, realName: current.realName, nickname: current.nickname } : ticket;
    });
  }, [entrants, snapshot]);
  const displayRef = useRef(displayTickets);
  const seeded = Boolean(snapshot.seed);
  const winnerCount = seeded ? raceWinnerCount(snapshot.engineVersion) : snapshot.legacyWinners.length;
  const compatible = !seeded || winnerCount > 0;
  const [scene, setScene] = useState<Scene>(seeded && compatible ? 'ready' : 'finished');
  const [elapsedMs, setElapsedMs] = useState(0); const [finishes, setFinishes] = useState<RaceFinish[]>([]);
  const [reducedMotion, setReducedMotion] = useState(false);
  const sectionRef = useRef<HTMLElement>(null); const fieldRef = useRef<HTMLDivElement>(null); const canvasRef = useRef<HTMLCanvasElement>(null);
  const raceRef = useRef<DrawRace | null>(null);
  const completionRef = useRef(onComplete); completionRef.current = onComplete;
  const startedRef = useRef(false); const completedRef = useRef(false); const startTimeRef = useRef<number | null>(null);
  const motionRef = useRef(false); const wakeRef = useRef<(() => void) | null>(null);
  useEffect(() => { displayRef.current = displayTickets; wakeRef.current?.(); }, [displayTickets]);
  const valid = winnerCount > 0 && snapshot.entrants.length >= winnerCount;
  const finish = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true; setElapsedMs(RACE_DURATION_MS); setScene('finished'); completionRef.current?.();
  }, []);
  const start = useCallback(() => {
    if (startedRef.current || !snapshot.seed || !valid) return;
    raceRef.current ??= createDrawRace(snapshot.entrants, snapshot.seed);
    startedRef.current = true; startTimeRef.current = performance.now(); setScene('running'); wakeRef.current?.();
  }, [snapshot, valid]);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => { motionRef.current = media.matches; setReducedMotion(media.matches); wakeRef.current?.(); };
    update(); media.addEventListener('change', update); return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!snapshot.seed || !valid) return;
    const canvas = canvasRef.current; const field = fieldRef.current; const context = canvas?.getContext('2d');
    if (!canvas || !field || !context) return;
    const race = raceRef.current ??= createDrawRace(snapshot.entrants, snapshot.seed);
    const view: View = { width: 1, height: 1, cameraY: 0, cameraX: 0, scale: 1, fontFamily: getComputedStyle(canvas).fontFamily || 'system-ui, sans-serif' };
    let frame = 0; let stopped = false; let previousTick = -1; let previousFinishCount = -1;
    function animate(time: number) {
      frame = 0; if (stopped) return;
      const elapsed = startTimeRef.current === null ? 0 : clamp(time - startTimeRef.current, 0, RACE_DURATION_MS);
      if (startedRef.current) advanceDrawRace(race, elapsed);
      const winningFinishes = race.finishes.slice(0, winnerCount);
      paintRace(context!, race, displayRef.current, view, motionRef.current, winningFinishes);
      sectionRef.current?.setAttribute('data-camera-y', view.cameraY.toFixed(2));
      sectionRef.current?.setAttribute('data-race-elapsed', race.elapsedMs.toFixed(2));
      sectionRef.current?.setAttribute('data-finish-count', String(winningFinishes.length));
      sectionRef.current?.setAttribute('data-finish-ids', JSON.stringify(winningFinishes.map(item => item.ticketId)));
      const goalScreenY = (RACE_MAP.finishY - view.cameraY) * view.scale;
      sectionRef.current?.setAttribute('data-finish-line-y', goalScreenY.toFixed(2));
      sectionRef.current?.setAttribute('data-finish-line-visible', String(goalScreenY >= 0 && goalScreenY <= view.height));
      const tick = Math.floor(elapsed / 100);
      if (startedRef.current && tick !== previousTick) { previousTick = tick; setElapsedMs(elapsed); }
      if (winningFinishes.length !== previousFinishCount) {
        previousFinishCount = winningFinishes.length; setFinishes(winningFinishes);
      }
      if (race.complete && startedRef.current) { finish(); return; }
      if (startedRef.current && !completedRef.current) frame = requestAnimationFrame(animate);
    }
    function wake() { if (!stopped && !frame) frame = requestAnimationFrame(animate); }
    function resize() {
      const measured = field!.getBoundingClientRect(); if (measured.width < 1 || measured.height < 1) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      view.width = measured.width; view.height = measured.height;
      canvas!.width = Math.round(measured.width * ratio); canvas!.height = Math.round(measured.height * ratio);
      context!.setTransform(ratio, 0, 0, ratio, 0, 0);
      sectionRef.current?.setAttribute('data-map-height', String(RACE_MAP.height));
      sectionRef.current?.setAttribute('data-view-height', view.height.toFixed(2));
      wake();
    }
    wakeRef.current = wake; resize();
    const observer = new ResizeObserver(resize); observer.observe(field); window.addEventListener('resize', resize);
    return () => { stopped = true; cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('resize', resize); if (wakeRef.current === wake) wakeRef.current = null; };
  }, [snapshot, finish, valid, winnerCount]);
  useEffect(() => { if (autoStart) start(); }, [autoStart, start]);

  const byId = useMemo(() => new Map(displayTickets.map(ticket => [ticket.id, ticket])), [displayTickets]);
  const results = seeded ? finishes.flatMap(item => { const ticket = byId.get(item.ticketId); return ticket ? [{ ticket, timeMs: item.timeMs, rank: item.rank }] : []; })
    : snapshot.legacyWinners.map((ticket, index) => ({ ticket: byId.get(ticket.id) ?? ticket, rank: index + 1, timeMs: null }));
  const count = snapshot.entrants.length; const remaining = Math.max(0, Math.ceil((RACE_DURATION_MS - elapsedMs) / 1000));
  const status = !compatible ? '지원하지 않는 추첨 기록이에요' : !seeded ? snapshot.legacyWinners.length ? '저장된 추첨 결과' : '저장된 당첨자 정보가 없어요' : scene === 'finished'
    ? results.length >= winnerCount ? '당첨을 축하해요!' : '도착 결과를 확인하고 있어요'
    : results.length ? `${results.length}명이 도착했어요` : '누가 가장 먼저 도착할까요?';
  const finishRule = `결승선을 먼저 통과한 ${winnerCount}명이 당첨돼요`;
  return (
    <section ref={sectionRef} className="kcc-pinball" data-scene={scene} data-race-mode={seeded ? 'seeded' : 'legacy'}
      data-presentation={presentation ? 'true' : undefined} data-single-result={winnerCount === 1 && results.length === 1 ? true : undefined}
      aria-label="실명 장식 럭키드로우">
      <div className="kcc-pinball-layout">
        <p className="kcc-pinball-meta"><span>{count}명 참여</span><span>1인 1개</span>{winnerCount > 0 && <span>당첨 {winnerCount}명</span>}</p>
        {seeded && compatible ? <div className="kcc-pinball-field" ref={fieldRef}>
          <canvas ref={canvasRef} role="img" aria-label={`${count}명의 이름이 적힌 장식이 고정된 코스를 내려가요. ${finishRule}.`} />
        </div> : <div className="kcc-pinball-legacy"><p>{status}</p><span>{compatible ? snapshot.legacyWinners.length ? '이전 추첨에서 저장된 당첨자를 보여드려요.' : '운영자에게 추첨 기록을 확인해 주세요.' : '이 추첨은 현재 화면에서 재생할 수 없어요.'}</span></div>}
        <div className="kcc-pinball-outcome" tabIndex={presentation ? 0 : undefined} role="region" aria-label="추첨 진행과 결과">
          {scene === 'ready' ? <div className="kcc-pinball-start"><p>내 이름이 적힌 공을 찾아보세요</p><button type="button" className="btn btn-primary" onClick={start} disabled={!valid}>{valid ? '추첨 시작하기' : '참여자를 기다리고 있어요'}<span aria-hidden="true">↘</span></button><span>{finishRule}</span></div> : <>
            <div className="kcc-pinball-progress"><p>{status}</p>{seeded && compatible && <><output aria-label="추첨 남은 시간">{remaining}<small>초</small></output><span>{reducedMotion ? '동작을 줄여 도착선을 보여드려요' : '각 공 옆에서 이름을 확인해보세요'}</span><div className="kcc-pinball-progress-track" aria-hidden="true"><i style={{ width: `${Math.min(100, elapsedMs / RACE_DURATION_MS * 100)}%` }} /></div></>}</div>
            {results.length > 0 && <div className="kcc-pinball-winners" role="group" aria-label={seeded ? '추첨 당첨자' : '저장된 당첨자'}>
              {results.map(({ ticket, rank, timeMs }) => (
                <div className="kcc-pinball-winner" key={ticket.id} data-ticket-id={ticket.id}
                  data-finish-rank={seeded ? rank : undefined} data-finish-time={timeMs ?? undefined}>
                  <span className="kcc-pinball-place">당첨</span>
                  <strong>{drawTicketName(ticket)}</strong>
                </div>
              ))}
            </div>}
          </>}
          <details className="kcc-pinball-roster"><summary>참여자 실명 {count}명 보기</summary><ul>{displayTickets.map(ticket => <li key={ticket.id}>{drawTicketName(ticket)}</li>)}</ul></details>
        </div>
      </div>
      <div className="kcc-pinball-live" role="status" aria-live="polite">{scene === 'ready' ? '' : `${status}.${results.length ? ` 당첨자 ${results.map(({ ticket }) => drawTicketName(ticket)).join(', ')}` : ''}`}</div>
      <style>{`
        .kcc-pinball{width:100%;max-width:900px;margin:0 auto;color:var(--text);font-family:inherit;position:relative;min-width:0}
        .kcc-pinball *{box-sizing:border-box}.kcc-pinball-layout{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto 360px auto;gap:12px}
        .kcc-pinball-meta{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;margin:0;padding:0;font-size:12px;line-height:1.5;color:var(--text-secondary);font-variant-numeric:tabular-nums}
        .kcc-pinball-meta>span+span:before{content:'·';padding:0 12px;color:var(--text-muted)}
        .kcc-pinball-legacy{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;padding:24px;color:var(--text)}.kcc-pinball-legacy p{font-size:clamp(20px,3vmin,32px);margin:0}.kcc-pinball-legacy span{font-size:14px;color:var(--text-muted)}.kcc-pinball[data-presentation='true'] .kcc-pinball-legacy{grid-column:1;grid-row:2}
        .kcc-pinball-field{position:relative;width:100%;height:100%;min-height:0;min-width:0;overflow:hidden;background:none}
        .kcc-pinball-field canvas{display:block;width:100%;height:100%;font-family:inherit}
        .kcc-pinball-outcome{border-top:1px solid var(--line);padding:16px 0 0;min-height:0;min-width:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;display:flex;flex-direction:column;gap:16px}
        .kcc-pinball-start{text-align:center}.kcc-pinball-start p{font-size:18px;line-height:1.5;margin:0 0 16px}.kcc-pinball-start>span{display:block;font-size:12px;line-height:1.6;color:var(--text-muted);margin-top:12px}
        .kcc-pinball-start button{justify-content:space-between;gap:20px;max-width:100%;padding:12px 20px;font-size:16px}
        .kcc-pinball-roster summary:focus-visible{outline:2px solid var(--text);outline-offset:4px}
        .kcc-pinball-progress{text-align:center}.kcc-pinball-progress>p{margin:0 0 8px;font-size:16px;line-height:1.5;word-break:keep-all}.kcc-pinball-progress output{display:block;font-size:28px;font-weight:500;line-height:1.2;color:var(--text);font-variant-numeric:tabular-nums}.kcc-pinball-progress output small{font-size:14px;margin-left:6px;font-weight:400}.kcc-pinball-progress>span{display:block;margin-top:8px;font-size:12px;line-height:1.5;color:var(--text-muted)}.kcc-pinball-progress-track{height:2px;width:100%;background:var(--line);margin-top:16px}.kcc-pinball-progress-track i{display:block;height:100%;background:var(--text)}
        .kcc-pinball-winners{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:16px}.kcc-pinball-winner{min-width:0;padding:0 4px;text-align:center}.kcc-pinball-place{display:block;font-size:12px;color:var(--text-secondary);line-height:1.5;margin-bottom:4px}.kcc-pinball-winner strong{display:block;overflow-wrap:anywhere;word-break:keep-all;font-size:20px;font-weight:500;line-height:1.3;color:var(--text)}
        .kcc-pinball-roster{font-size:12px;line-height:1.6;color:var(--text-secondary);margin-top:auto}.kcc-pinball-roster summary{min-height:44px;display:flex;align-items:center;cursor:pointer;list-style:inside}.kcc-pinball-roster ul{padding:0;margin:8px 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:8px;list-style:none}.kcc-pinball-roster li{overflow-wrap:anywhere;color:var(--text)}
        .kcc-pinball-live{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
        .kcc-pinball[data-presentation='true']{container-name:kcc-draw;container-type:size;display:flex;flex:1;align-self:stretch;width:100%;height:100%;max-width:none;max-height:100%;min-width:0;min-height:0}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-layout{flex:1;width:100%;height:100%;min-width:0;min-height:0;grid-template-rows:auto minmax(0,1fr) minmax(0,20%);gap:clamp(8px,min(1.5cqw,1.5cqh),20px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-meta{font-size:clamp(12px,min(1.5cqw,2.6cqh),22px);grid-column:1;grid-row:1}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-field{grid-column:1;grid-row:2}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-outcome{grid-column:1;grid-row:3;padding:clamp(8px,1.5cqh,20px) 0 0;gap:clamp(8px,2cqh,24px)}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-progress{display:grid;grid-template-columns:1fr auto;column-gap:12px;align-items:center;text-align:left}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>p{font-size:clamp(12px,min(1.3cqw,2cqh),18px);margin:0}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress output{font-size:clamp(22px,min(3cqw,4cqh),36px);grid-column:2;grid-row:1/3}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>span{font-size:clamp(11px,min(1.1cqw,1.8cqh),14px);margin:4px 0 0}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress-track{grid-column:1/-1;margin-top:12px}
        .kcc-pinball[data-presentation='true'] .kcc-pinball-winner strong{font-size:clamp(14px,min(1.8cqw,2.8cqh),28px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-place{font-size:clamp(11px,min(1.1cqw,1.8cqh),14px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-roster{font-size:clamp(11px,min(1.1cqw,1.8cqh),14px)}
        .kcc-pinball[data-scene='finished'] .kcc-pinball-progress output,.kcc-pinball[data-scene='finished'] .kcc-pinball-progress>span,.kcc-pinball[data-scene='finished'] .kcc-pinball-progress-track{display:none}
        @container kcc-draw (min-aspect-ratio:5/4){.kcc-pinball[data-presentation='true'] .kcc-pinball-layout{grid-template-columns:minmax(0,4fr) minmax(140px,1fr);grid-template-rows:auto minmax(0,1fr);column-gap:clamp(16px,min(2.2cqw,4cqh),56px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-meta{grid-column:1/-1;justify-content:flex-start}.kcc-pinball[data-presentation='true'] .kcc-pinball-outcome{grid-column:2;grid-row:2;border-top:0;border-left:1px solid var(--line);padding:0 0 0 clamp(12px,min(2cqw,3cqh),40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress{display:block}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>p{margin-bottom:12px}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress output{font-size:clamp(24px,min(3cqw,4cqh),40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-progress>span{margin-top:12px}.kcc-pinball[data-presentation='true'] .kcc-pinball-winners{display:flex;flex-direction:column;gap:clamp(16px,3cqh,40px)}.kcc-pinball[data-presentation='true'] .kcc-pinball-winner{text-align:left;padding:0}.kcc-pinball[data-presentation='true'] .kcc-pinball-roster{margin-top:auto}}
        .kcc-pinball[data-single-result] .kcc-pinball-winner strong {
          font-size: clamp(32px, min(11cqw, 9cqh), 88px);
          font-weight: 700;
          line-height: 1.15;
          text-shadow: 0 2px 8px rgba(0,0,0,.7);
        }
        .kcc-pinball[data-single-result][data-scene='finished'] .kcc-pinball-progress {
          display: none;
        }
        @container kcc-draw (aspect-ratio < 5/4) {
          .kcc-pinball[data-single-result] .kcc-pinball-layout {
            grid-template-rows: auto minmax(0, 1fr) fit-content(60%);
          }
        }
        @container kcc-draw (min-aspect-ratio:5/4) {
          .kcc-pinball[data-single-result] .kcc-pinball-layout {
            grid-template-columns: minmax(0, 2fr) minmax(min(400px, 68%), 1fr);
          }
        }
      `}</style>
    </section>
  );
}
