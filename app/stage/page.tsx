'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ArrowLeft, ArrowRight, Expand, Mail, Play, Trophy } from 'lucide-react';
import type { Draw, EventView, Letter } from '../../lib/types';
import { api } from '../../components/api';
import { Modal, OrnamentIcon } from '../../components/ui';

const Pinball = dynamic(() => import('../../components/Pinball'), { ssr: false });

export default function StagePage() {
  const [event, setEvent] = useState<EventView | null>(null);
  const [letters, setLetters] = useState<Letter[]>([]);
  const [letterIndex, setLetterIndex] = useState<number | null>(null);
  const [drawView, setDrawView] = useState<Draw | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setEvent(await api<EventView>('/api/event')); setError(''); }
    catch (err) { setError(err instanceof Error ? err.message : '트리 소식을 불러오지 못했어요.'); }
  }, []);
  useEffect(() => { void load(); const timer = setInterval(() => void load(), 7000); return () => clearInterval(timer); }, [load]);
  useEffect(() => {
    if (event?.phase !== 'revealed') { setLetters([]); return; }
    let active = true;
    const fetchLetters = async () => { try { const result = await api<{ letters: Letter[] }>('/api/letters?mode=public'); if (active) setLetters(result.letters.filter(letter => !letter.recipientId)); } catch { /* Event polling communicates network status. */ } };
    void fetchLetters(); const timer = setInterval(() => void fetchLetters(), 15000);
    return () => { active = false; clearInterval(timer); };
  }, [event?.phase]);
  useEffect(() => { if (event?.phase === 'expired') { setLetterIndex(null); setDrawView(null); } }, [event?.phase]);
  useEffect(() => {
    if (event?.draw && new URLSearchParams(window.location.search).get('draw') === '1') { setDrawView(event.draw); window.history.replaceState(null, '', '/stage'); }
  }, [event?.draw]);

  async function startDraw() {
    if (event?.draw) { setDrawView(event.draw); return; }
    setBusy(true); setError('');
    try { const result = await api<{ draw: Draw }>('/api/admin/draw', { method: 'POST', body: '{}' }); setDrawView(result.draw); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : '추첨을 시작하지 못했어요.'); }
    finally { setBusy(false); }
  }

  async function fullscreen() {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
    catch { setError('브라우저의 전체화면 기능을 사용해주세요.'); }
  }

  const activeLetter = letterIndex === null ? null : letters[letterIndex];
  return <main className="stage-page">
    <header className="stage-header"><Link href="/" className="back-link"><ArrowLeft size={17} /> 편지 트리</Link><p>63대 KCC 본부 애뉴얼파티</p><button className="btn btn-subtle" onClick={() => void fullscreen()} aria-label="전체화면 전환"><Expand size={19} /></button></header>
    <section className="stage-scene">
      <img className="stage-background" src="/winter-tree.webp" alt="서울의 겨울 야경 앞에 서 있는 크리스마스 트리" />
      <div className="stage-shade" />
      <div className="stage-intro"><p className="eyebrow">함께 채워가는 우리의 겨울</p><h1>{event?.phase === 'revealed' ? '마음을 열어볼 시간.' : event?.phase === 'expired' ? '따뜻했던 밤을 기억하며.' : '오늘의 마음이 모이는 곳.'}</h1><p>{event?.phase === 'revealed' ? '트리에 도착한 마음을 함께 읽어봐요.' : event?.phase === 'expired' ? '편지 열람이 종료됐어요.' : '한 해의 끝, 전하고 싶은 말을 트리에 걸어주세요.'}</p></div>
      <div className="stage-ornaments" aria-label="트리의 편지 장식">{(event?.phase === 'revealed' ? letters : event?.ornaments ?? []).map((letter, index) => {
        const row = Math.floor(Math.sqrt(index + 1)); const spread = 8 + row * 5;
        const left = 50 + Math.sin(index * 2.399) * Math.min(34, spread); const top = 29 + (index / Math.max(1, (event?.phase === 'revealed' ? letters.length : event?.ornaments.length ?? 1))) * 47;
        return <button key={letter.id} className="tree-ornament stage-ornament" style={{ left: `${left}%`, top: `${top}%` }} disabled={event?.phase !== 'revealed'} onClick={() => setLetterIndex(index)} aria-label={event?.phase === 'revealed' ? `${index + 1}번째 전체편지 읽기` : '공개를 기다리는 편지 장식'}><OrnamentIcon kind={letter.ornament} /></button>;
      })}</div>
      <div className="stage-caption"><span className="status-dot" />{event?.stats.letters ?? 0}개의 마음이 트리를 밝혔어요</div>
    </section>
    <footer className="stage-controls"><div><span className="eyebrow">2026. 12. 19.</span><p>{event?.phase === 'revealed' ? '공개된 편지 · 비밀편지는 각자의 휴대폰으로' : '19:00 편지 작성 · 22:00 마감'}</p></div><div className="admin-actions">{letters.length ? <button className="btn btn-subtle" onClick={() => setLetterIndex(0)}><Mail size={17} />편지 읽기</button> : null}{event?.draw || event?.isAdmin ? <button className="btn btn-primary" disabled={busy || (!event?.draw && (event?.phase !== 'revealed' || event.stats.eligible < 3))} onClick={() => void startDraw()}>{event?.draw ? <Play size={17} /> : <Trophy size={17} />}{busy ? '준비 중…' : event?.draw ? '럭키드로우 재생' : '럭키드로우 시작'}</button> : null}</div></footer>
    {error ? <p className="error-text stage-error" role="alert">{error}</p> : null}
    {activeLetter ? <Modal title="우리에게 도착한 마음" onClose={() => setLetterIndex(null)}><div className="stage-letter"><OrnamentIcon kind={activeLetter.ornament} /><p>{activeLetter.body}</p><span className="small-copy">익명의 마음으로부터</span></div><div className="admin-actions letter-navigation"><button className="btn btn-subtle" disabled={letterIndex === 0} onClick={() => setLetterIndex(index => Math.max(0, (index ?? 0) - 1))}><ArrowLeft size={16} />이전</button><span className="small-copy">{(letterIndex ?? 0) + 1} / {letters.length}</span><button className="btn btn-subtle" disabled={letterIndex === letters.length - 1} onClick={() => setLetterIndex(index => Math.min(letters.length - 1, (index ?? 0) + 1))}>다음<ArrowRight size={16} /></button></div></Modal> : null}
    {drawView ? <Modal title="오늘 밤의 행운" onClose={() => setDrawView(null)} wide><Pinball entrants={drawView.entrants} winners={drawView.winners} autoStart /></Modal> : null}
  </main>;
}
