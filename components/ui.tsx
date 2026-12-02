'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { Ornament } from '../lib/types';
import StageOrnament from './StageOrnament';

export function Modal({ title, onClose, children, wide = false, className = '', dismissible = true, hideTitle = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string; dismissible?: boolean; hideTitle?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { dialog?.close(); document.body.style.overflow = original; };
  }, []);
  return <dialog ref={ref} className={['modal', wide && 'modal-wide', className].filter(Boolean).join(' ')} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (dismissible) onClose(); }} onClick={event => { if (dismissible && event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose(); } }}>
    <div className="modal-heading" style={hideTitle ? { justifyContent: 'flex-end' } : undefined}><h2 id={titleId} className={hideTitle ? 'sr-only' : undefined}>{title}</h2>{dismissible ? <button type="button" className="icon-button" onClick={onClose} aria-label="닫기"><X size={21} /></button> : null}</div>
    {children}
  </dialog>;
}

export const ornamentNames: Record<Ornament, string> = { bauble: '루비 볼', star: '골드 텍스처', heart: '레드 글리터', gift: '리본', bell: '골드 드롭', snow: '골드 볼' };
export const ornamentKinds: Ornament[] = ['bauble', 'heart', 'gift', 'bell', 'snow'];

type OrnamentAuthor = { nickname?: string; realName?: string };

export function ornamentAuthorText(author?: OrnamentAuthor) {
  if (!author?.nickname) return undefined;
  return author.realName ? `${author.nickname} (${author.realName})` : author.nickname;
}

export function OrnamentAuthorLabel({ author, className }: { author: OrnamentAuthor; className: string }) {
  if (!author.nickname) return null;
  if (!author.realName) return <span className={className} aria-hidden="true">{author.nickname}</span>;
  return <span className={`${className} ornament-author-pair`} aria-hidden="true">
    <span>{author.nickname}</span>{' '}<span>({author.realName})</span>
  </span>;
}

export function OrnamentIcon({ kind, className = '' }: { kind: Ornament; className?: string }) {
  return <StageOrnament kind={kind} className={`ornament-icon ${className}`} />;
}
