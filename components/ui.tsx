'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { Ornament } from '../lib/types';

export function Modal({ title, onClose, children, wide = false, className = '' }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { dialog?.close(); document.body.style.overflow = original; };
  }, []);
  return <dialog ref={ref} className={['modal', wide && 'modal-wide', className].filter(Boolean).join(' ')} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose(); } }}>
    <div className="modal-heading"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" onClick={onClose} aria-label="닫기"><X size={21} /></button></div>
    {children}
  </dialog>;
}

export const ornamentNames: Record<Ornament, string> = { bauble: '루비 볼', star: '금빛 별', heart: '작은 마음', gift: '선물 상자', bell: '은은한 종', snow: '눈꽃' };
export const ornamentKinds: Ornament[] = ['bauble', 'star', 'heart', 'gift', 'bell', 'snow'];

export function OrnamentIcon({ kind, className = '' }: { kind: Ornament; className?: string }) {
  const id = useId().replace(/:/g, '');
  return <svg className={`ornament-icon ${className}`} viewBox="0 0 64 76" aria-hidden="true" focusable="false">
    <defs><radialGradient id={`${id}-red`} cx=".3" cy=".2" r=".8"><stop stopColor="#f1a096" /><stop offset=".35" stopColor="#c6534e" /><stop offset="1" stopColor="#752a32" /></radialGradient><linearGradient id={`${id}-gold`} x1="0" x2="1" y1="0" y2="1"><stop stopColor="#fff0bb" /><stop offset=".5" stopColor="#d9b46b" /><stop offset="1" stopColor="#92703c" /></linearGradient><linearGradient id={`${id}-green`} x1="0" x2="1" y1="0" y2="1"><stop stopColor="#aac1a0" /><stop offset="1" stopColor="#426a57" /></linearGradient></defs>
    <path d="M32 0v13" stroke="#c4ab76" strokeWidth="1.3" /><path d="M28 16v-3a4 4 0 0 1 8 0v3" fill="none" stroke="#e3c787" strokeWidth="1.7" />
    {kind === 'bauble' ? <><rect x="25" y="16" width="14" height="7" rx="2" fill={`url(#${id}-gold)`} /><circle cx="32" cy="44" r="22" fill={`url(#${id}-red)`} /><path d="M15 49c12 8 24 8 35-1" fill="none" stroke="#e2ba7d" strokeWidth="2" opacity=".75" /><ellipse cx="23" cy="32" rx="4" ry="6" fill="#fff2dc" opacity=".28" transform="rotate(30 23 32)" /></> : null}
    {kind === 'star' ? <path d="m32 19 7.2 14.6 16.1 2.3-11.6 11.4 2.7 16-14.4-7.6-14.4 7.6 2.7-16L8.7 35.9l16.1-2.3Z" fill={`url(#${id}-gold)`} stroke="#f1d99c" strokeWidth=".8" /> : null}
    {kind === 'heart' ? <path d="M32 63C24 57 9 46 9 34c0-15 17-21 23-9 7-12 23-6 23 9 0 12-15 23-23 29Z" fill={`url(#${id}-red)`} stroke="#db8c84" strokeWidth=".8" /> : null}
    {kind === 'gift' ? <><rect x="11" y="31" width="42" height="32" rx="3" fill={`url(#${id}-green)`} /><rect x="8" y="26" width="48" height="10" rx="2" fill="#7d9a80" /><path d="M29 27v36h6V27" fill={`url(#${id}-gold)`} /><path d="M32 26c-18-1-20-16-10-13 6 1 10 13 10 13Zm0 0c18-1 20-16 10-13-6 1-10 13-10 13Z" fill="none" stroke="#dfc286" strokeWidth="3" /></> : null}
    {kind === 'bell' ? <><path d="M14 56c7-7 5-14 7-25 1-7 5-12 11-12s10 5 11 12c2 11 0 18 7 25Z" fill={`url(#${id}-gold)`} /><ellipse cx="32" cy="56" rx="19" ry="5" fill="#ac8446" /><circle cx="32" cy="61" r="5" fill="#e3c487" /><path d="M25 29c-2 7-1 15-4 21" stroke="#fff0c9" strokeWidth="3" strokeLinecap="round" opacity=".5" /></> : null}
    {kind === 'snow' ? <g stroke="#d9e4dd" strokeWidth="2" strokeLinecap="round"><path d="M32 20v44M13 31l38 22M13 53l38-22M26 25l6 6 6-6M26 59l6-6 6 6M15 38l8-2 2-8M49 46l-8 2-2 8M15 46l8 2 2 8M49 38l-8-2-2-8" /></g> : null}
  </svg>;
}
