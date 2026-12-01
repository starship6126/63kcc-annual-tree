'use client';

import Link from 'next/link';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Info, MoreHorizontal, Snowflake, Trophy, Tv, X } from 'lucide-react';
import styles from './HomeSceneMenu.module.css';

export default function HomeSceneMenu({ onActualDraw, snow, onSnowChange, onInfo, treePage }: {
  onActualDraw?: () => void; snow: boolean; onSnowChange: (enabled: boolean) => void; onInfo: () => void;
  treePage: { index: number; totalPages: number; onChange: (index: number) => void };
}) {
  const hasActualDraw = Boolean(onActualDraw);
  const [open, setOpen] = useState(false);
  const [bottom, setBottom] = useState(76);
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const trigger = toggle.current?.getBoundingClientRect(); const menu = panel.current?.getBoundingClientRect();
      if (!trigger || !menu) return;
      let next = window.innerHeight - trigger.top + 12;
      const action = document.querySelector<HTMLElement>('.photo-home .write-button')?.getBoundingClientRect();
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
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { event.preventDefault(); setOpen(false); toggle.current?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  return <div className={styles.menu} ref={container} data-home-scene-menu>
    {open ? <nav ref={panel} id={id} className={styles.panel} aria-label="화면 메뉴" style={{ bottom, maxHeight: `calc(100dvh - ${bottom + 16}px)` }}>
      {treePage.totalPages > 1 ? <div className={styles.pager} role="group" aria-label="트리 페이지">
        <button type="button" aria-label="이전 트리" disabled={treePage.index === 0} onClick={() => treePage.onChange(treePage.index - 1)}><ChevronLeft size={20} /></button>
        <span aria-live="polite">{treePage.index + 1} / {treePage.totalPages}</span>
        <button type="button" aria-label="다음 트리" disabled={treePage.index === treePage.totalPages - 1} onClick={() => treePage.onChange(treePage.index + 1)}><ChevronRight size={20} /></button>
      </div> : null}
      <button type="button" onClick={() => { setOpen(false); toggle.current?.focus(); onInfo(); }}><Info size={18} /><span>이용 안내</span></button>
      <Link href="/stage" onClick={() => setOpen(false)}><Tv size={18} /><span>TV 버전</span></Link>
      {onActualDraw ? <button type="button" onClick={() => { setOpen(false); onActualDraw(); }}><Trophy size={18} /><span>실제 추첨 보기</span></button> : null}
      <button type="button" onClick={() => onSnowChange(!snow)} aria-pressed={snow} data-snow-toggle><Snowflake size={18} /><span>{snow ? '눈 끄기' : '눈 켜기'}</span></button>
    </nav> : null}
    <button ref={toggle} type="button" className={styles.toggle} onClick={() => setOpen(value => !value)} aria-expanded={open} aria-controls={id} aria-label={open ? '화면 메뉴 닫기' : '화면 메뉴 열기'}>
      {open ? <X size={21} /> : <MoreHorizontal size={23} />}
    </button>
  </div>;
}
