'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Expand, Minimize } from 'lucide-react';
import type { Draw } from '../lib/types';

const Pinball = dynamic(() => import('./Pinball'), { ssr: false, loading: () => <p className="draw-screen-loading" role="status">추첨 화면을 준비하고 있어요.</p> });

export default function DrawScreen({ draw, demo = false, onBack, backLabel = '트리로 돌아가기' }: { draw: Draw; demo?: boolean; onBack: () => void; backLabel?: string }) {
  const backRef = useRef<HTMLButtonElement>(null);
  const backCallback = useRef(onBack);
  const closing = useRef(false);
  const ownsFullscreen = useRef(false);
  const deliberateExit = useRef(false);
  const mounted = useRef(false);
  const pendingFullscreen = useRef(false);
  const [fullscreen, setFullscreen] = useState(false);
  backCallback.current = onBack;

  const leave = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    backCallback.current();
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-draw-trigger]')?.focus({ preventScroll: true }));
  }, []);
  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        deliberateExit.current = true;
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
        ownsFullscreen.current = true;
      }
    } catch { deliberateExit.current = false; /* The viewport layout works without browser fullscreen. */ }
  }, []);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    backRef.current?.focus({ preventScroll: true });
    mounted.current = true;
    let wasFullscreen = Boolean(document.fullscreenElement);
    setFullscreen(wasFullscreen);
    const onFullscreenChange = () => {
      const next = Boolean(document.fullscreenElement);
      setFullscreen(next);
      const intentionalExit = deliberateExit.current;
      if (!next) deliberateExit.current = false;
      if (wasFullscreen && !next && !intentionalExit && !closing.current) leave();
      wasFullscreen = next;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'))) return;
      if (event.key === 'Escape') { event.preventDefault(); leave(); }
      else if (event.key.toLowerCase() === 'f' && !event.repeat) { event.preventDefault(); void toggleFullscreen(); }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKey);
    // Only direct user gestures can request browser fullscreen. Live TV updates use the same full-viewport layout.
    if (!document.fullscreenElement && !pendingFullscreen.current && typeof document.documentElement.requestFullscreen === 'function' && navigator.userActivation?.isActive) {
      pendingFullscreen.current = true;
      void document.documentElement.requestFullscreen().then(() => {
        // Strict Mode can replay this effect while the request is pending.
        // Read the current mount, rather than the first effect's closed-over flag.
        if (mounted.current) ownsFullscreen.current = true;
        else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      }).catch(() => {}).finally(() => { pendingFullscreen.current = false; });
    }
    return () => {
      mounted.current = false;
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKey);
      if (ownsFullscreen.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [leave, toggleFullscreen]);

  return <main className="draw-screen" aria-labelledby="draw-screen-title">
    <div className="draw-screen-background" aria-hidden="true"><img src="/winter-tree-stage-photo.webp" alt="" width="2560" height="1440" /></div>
    <header className="draw-screen-header">
      <button ref={backRef} type="button" className="draw-screen-control draw-screen-back" onClick={leave} aria-label={backLabel}><ArrowLeft /><span>{backLabel}</span></button>
      <h1 id="draw-screen-title">{demo ? '럭키드로우 체험' : '오늘 밤의 럭키드로우'}</h1>
      <button type="button" className="draw-screen-control draw-screen-expand" onClick={() => { void toggleFullscreen(); }} aria-label={fullscreen ? '전체화면 해제 · F 키' : '전체화면 확대 · F 키'}>{fullscreen ? <Minimize /> : <Expand />}<span>{fullscreen ? '확대 해제' : '화면 확대'}</span></button>
    </header>
    {demo ? <p className="draw-screen-note">가상 실명 체험 · 실제 추첨에는 영향이 없어요</p> : null}
    <section className="draw-screen-content" aria-label="참여자 장식 핀볼 추첨"><Pinball key={draw.drawnAt} entrants={draw.entrants} winners={draw.winners} seed={draw.seed} engineVersion={draw.engineVersion} autoStart presentation /></section>
  </main>;
}
