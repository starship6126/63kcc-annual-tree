'use client';

import Link from 'next/link';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Expand, Gift, Info, Minimize, MoreHorizontal, Snowflake, Trophy, Tv, UserRound, X } from 'lucide-react';
import styles from './HomeSceneMenu.module.css';

type TreePagerProps = { index: number; totalPages: number; onChange: (index: number) => void };

export function TreePager({ index, totalPages, onChange }: TreePagerProps) {
  if (totalPages <= 1) return null;
  return <div className={styles.pager} role="group" aria-label="트리 페이지">
    <button type="button" aria-label="이전 트리" disabled={index === 0} onClick={() => onChange(index - 1)}><ChevronLeft size={20} /></button>
    <span aria-live="polite">{index + 1} / {totalPages}</span>
    <button type="button" aria-label="다음 트리" disabled={index === totalPages - 1} onClick={() => onChange(index + 1)}><ChevronRight size={20} /></button>
  </div>;
}

export default function HomeSceneMenu({ onLocalDraw, onActualDraw, onNotice, snow, onSnowChange, onInfo, onProfile, treePage }: {
  onLocalDraw: () => void; onActualDraw?: () => void; onNotice: (message: string) => void;
  snow: boolean; onSnowChange: (enabled: boolean) => void; onInfo: () => void; onProfile: () => void;
  treePage: TreePagerProps;
}) {
  const hasActualDraw = Boolean(onActualDraw);
  const [open, setOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [bottom, setBottom] = useState(76);
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement));
    sync();
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  function toggleFullscreen() {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
    const exiting = Boolean(document.fullscreenElement);
    if (exiting ? typeof document.exitFullscreen !== 'function' : typeof document.documentElement.requestFullscreen !== 'function' || document.fullscreenEnabled === false) {
      onNotice('이 브라우저에서는 전체 화면을 지원하지 않아요.');
      return;
    }
    try {
      // Call directly in the click gesture, before any asynchronous work.
      const transition = exiting ? document.exitFullscreen() : document.documentElement.requestFullscreen();
      void transition.catch(() => onNotice(exiting ? '전체 화면을 해제하지 못했어요. 다시 시도해주세요.' : '전체 화면으로 전환하지 못했어요. 브라우저 설정을 확인해주세요.'));
    } catch {
      onNotice('전체 화면을 전환하지 못했어요. 다시 시도해주세요.');
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const trigger = toggle.current?.getBoundingClientRect(); const menu = panel.current?.getBoundingClientRect();
      if (!trigger || !menu) return;
      let next = window.innerHeight - trigger.top + 12;
      const action = document.querySelector<HTMLElement>('.photo-home .hero-bottom')?.getBoundingClientRect();
      if (action && menu.left < action.right && menu.right > action.left) next = Math.max(next, window.innerHeight - action.top + 12);
      setBottom(next);
    };
    position();
    panel.current?.querySelector<HTMLElement>('button:not(:disabled), a')?.focus();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [open, hasActualDraw]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { event.preventDefault(); event.stopPropagation(); setOpen(false); toggle.current?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  function openDialog(show: () => void) {
    setOpen(false); toggle.current?.focus(); show();
  }
  return <div className={styles.menu} ref={container} data-home-scene-menu>
    {open ? <nav ref={panel} id={id} className={styles.panel} aria-label="화면 메뉴" style={{ bottom, maxHeight: `calc(100dvh - ${bottom + 16}px)` }}>
      <TreePager {...treePage} />
      <button type="button" onClick={() => openDialog(onProfile)}><UserRound size={18} /><span>내 정보</span></button>
      <button type="button" onClick={() => openDialog(onInfo)}><Info size={18} /><span>이용 안내</span></button>
      <Link href="/stage" onClick={() => setOpen(false)}><Tv size={18} /><span>TV 버전</span></Link>
      <button type="button" data-draw-trigger title="가상 럭키드로우 체험" onClick={() => { setOpen(false); onLocalDraw(); }}><Gift size={18} /><span>럭키드로우</span></button>
      {onActualDraw ? <button type="button" onClick={() => { setOpen(false); onActualDraw(); }}><Trophy size={18} /><span>실제 추첨 보기</span></button> : null}
      <button type="button" onClick={toggleFullscreen}>{fullscreen ? <Minimize size={18} /> : <Expand size={18} />}<span>{fullscreen ? '전체 화면 해제' : '전체 화면'}</span></button>
      <button type="button" onClick={() => onSnowChange(!snow)} aria-pressed={snow} data-snow-toggle><Snowflake size={18} /><span>{snow ? '눈 끄기' : '눈 켜기'}</span></button>
    </nav> : null}
    <button ref={toggle} type="button" className={styles.toggle} data-home-menu-toggle onClick={() => setOpen(value => !value)} aria-expanded={open} aria-controls={id} aria-label={open ? '화면 메뉴 닫기' : '화면 메뉴 열기'}>
      {open ? <X size={21} /> : <MoreHorizontal size={23} />}
    </button>
  </div>;
}
