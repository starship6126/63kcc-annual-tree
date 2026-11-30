'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ArrowLeft, ArrowRight, Expand, Mail, Play, Trophy } from 'lucide-react';
import type { Draw, EventView, Letter } from '../../lib/types';
import { ornamentPosition } from '../../lib/ornament-layout';
import { api } from '../../components/api';
import { Modal, OrnamentIcon } from '../../components/ui';

const Pinball = dynamic(() => import('../../components/Pinball'), { ssr: false });
const expiredEvent = (value: EventView): EventView => ({ ...value, phase: 'expired', me: null, ornaments: [], draw: null, stats: { letters: 0, participants: 0, eligible: 0 } });

export default function StagePage() {
  const [event, setEvent] = useState<EventView | null>(null);
  const [letters, setLetters] = useState<Letter[]>([]);
  const [selectedLetterId, setSelectedLetterId] = useState<string | null>(null);
  const [drawView, setDrawView] = useState<Draw | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const expiryRef = useRef<string | null>(null);
  const expiredRef = useRef(false);
  const isExpired = useCallback(() => expiredRef.current || Boolean(expiryRef.current && Date.now() >= Date.parse(expiryRef.current)), []);
  const expire = useCallback(() => {
    expiredRef.current = true;
    setLetters([]); setDrawView(null); setSelectedLetterId(null);
    setEvent(previous => previous ? expiredEvent(previous) : previous);
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api<EventView>('/api/event');
      expiryRef.current = next.expiresAt ?? expiryRef.current;
      if (next.phase === 'expired' || isExpired()) {
        setEvent(expiredEvent(next)); expire();
      } else {
        setEvent(next);
        const visibleIds = new Set(next.ornaments.map(ornament => ornament.id));
        setLetters(previous => previous.filter(letter => visibleIds.has(letter.id)));
        setSelectedLetterId(id => id && visibleIds.has(id) ? id : null);
      }
      setError('');
    }
    catch (err) { setError(err instanceof Error ? err.message : '트리 소식을 불러오지 못했어요.'); }
  }, [expire, isExpired]);
  useEffect(() => { void load(); const timer = setInterval(() => void load(), 7000); return () => clearInterval(timer); }, [load]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function checkExpiry() {
      if (isExpired()) { expire(); return; }
      if (expiryRef.current) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(checkExpiry, Math.min(2147483647, Math.max(0, Date.parse(expiryRef.current) - Date.now())));
      }
    }
    checkExpiry();
    window.addEventListener('focus', checkExpiry);
    document.addEventListener('visibilitychange', checkExpiry);
    return () => { if (timer) clearTimeout(timer); window.removeEventListener('focus', checkExpiry); document.removeEventListener('visibilitychange', checkExpiry); };
  }, [event?.expiresAt, expire, isExpired]);
  useEffect(() => {
    if (event?.phase !== 'revealed') { setLetters([]); return; }
    let active = true;
    const fetchLetters = async () => {
      try {
        const result = await api<{ letters: Letter[] }>('/api/letters?mode=public');
        if (!active) return;
        if (isExpired()) { expire(); return; }
        const visible = result.letters.filter(letter => !letter.recipientId && !letter.hidden);
        setLetters(visible);
        setSelectedLetterId(id => id && visible.some(letter => letter.id === id) ? id : null);
      } catch { if (active && isExpired()) expire(); }
    };
    void fetchLetters(); const timer = setInterval(() => void fetchLetters(), 15000);
    return () => { active = false; clearInterval(timer); };
  }, [event?.phase, expire, isExpired]);
  useEffect(() => { if (event?.phase === 'expired') expire(); }, [event?.phase, expire]);
  useEffect(() => {
    if (event?.draw && !isExpired() && new URLSearchParams(window.location.search).get('draw') === '1') { setDrawView(event.draw); window.history.replaceState(null, '', '/stage'); }
  }, [event?.draw, isExpired]);

  async function startDraw() {
    if (isExpired()) { expire(); return; }
    if (event?.draw) { setDrawView(event.draw); return; }
    setBusy(true); setError('');
    try { const result = await api<{ draw: Draw }>('/api/admin/draw', { method: 'POST', body: '{}' }); if (isExpired()) { expire(); return; } setDrawView(result.draw); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : '추첨을 시작하지 못했어요.'); }
    finally { setBusy(false); }
  }

  async function fullscreen() {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
    catch { setError('브라우저의 전체화면 기능을 사용해주세요.'); }
  }

  const activeLetter = selectedLetterId ? letters.find(letter => letter.id === selectedLetterId) : null;
  const letterIndex = activeLetter ? letters.findIndex(letter => letter.id === activeLetter.id) : -1;
  return <main className="stage-page">
    <header className="stage-header"><Link href="/" className="back-link"><ArrowLeft size={17} /> 편지 트리</Link><p>63대 KCC 본부 애뉴얼파티</p><button className="btn btn-subtle" onClick={() => void fullscreen()} aria-label="전체화면 전환"><Expand size={19} /></button></header>
    <section className="stage-scene">
      <img className="stage-background" src="/winter-tree.webp" alt="서울의 겨울 야경 앞에 서 있는 크리스마스 트리" />
      <div className="stage-shade" />
      <div className="stage-intro"><p className="eyebrow">함께 채워가는 우리의 겨울</p><h1>{event?.phase === 'revealed' ? '마음을 열어볼 시간.' : event?.phase === 'expired' ? '따뜻했던 밤을 기억하며.' : '오늘의 마음이 모이는 곳.'}</h1><p>{event?.phase === 'revealed' ? '트리에 도착한 마음을 함께 읽어봐요.' : event?.phase === 'expired' ? '편지 열람이 종료됐어요.' : '한 해의 끝, 전하고 싶은 말을 트리에 걸어주세요.'}</p></div>
      <div className="stage-ornaments" aria-label="트리의 편지 장식">{(event?.phase === 'revealed' ? letters : event?.ornaments ?? []).map((letter, index) => {
        return <button key={letter.id} className="tree-ornament stage-ornament" style={ornamentPosition(index, event?.phase === 'revealed' ? letters.length : event?.ornaments.length ?? 0)} disabled={event?.phase !== 'revealed'} onClick={() => setSelectedLetterId(letter.id)} aria-label={event?.phase === 'revealed' ? `${index + 1}번째 전체편지 읽기` : '공개를 기다리는 편지 장식'}><OrnamentIcon kind={letter.ornament} /></button>;
      })}</div>
      <div className="stage-caption"><span className="status-dot" />{event?.stats.letters ?? 0}개의 마음이 트리를 밝혔어요</div>
    </section>
    <footer className="stage-controls"><div><span className="eyebrow">2026. 12. 19.</span><p>{event?.phase === 'revealed' ? '공개된 편지 · 비밀편지는 각자의 휴대폰으로' : '19:00 편지 작성 · 22:00 마감'}</p></div><div className="admin-actions">{letters.length ? <button className="btn btn-subtle" onClick={() => setSelectedLetterId(letters[0]?.id ?? null)}><Mail size={17} />편지 읽기</button> : null}{event?.draw || event?.isAdmin ? <button className="btn btn-primary" disabled={busy || (!event?.draw && (event?.phase !== 'revealed' || event.stats.eligible < 3))} onClick={() => void startDraw()}>{event?.draw ? <Play size={17} /> : <Trophy size={17} />}{busy ? '준비 중…' : event?.draw ? '럭키드로우 재생' : '럭키드로우 시작'}</button> : null}</div></footer>
    {error ? <p className="error-text stage-error" role="alert">{error}</p> : null}
    {activeLetter ? <Modal title="우리에게 도착한 마음" onClose={() => setSelectedLetterId(null)}><div className="stage-letter"><OrnamentIcon kind={activeLetter.ornament} /><p>{activeLetter.body}</p><span className="small-copy">익명의 마음으로부터</span></div><div className="admin-actions letter-navigation"><button className="btn btn-subtle" disabled={letterIndex === 0} onClick={() => setSelectedLetterId(letters[Math.max(0, letterIndex - 1)]?.id ?? null)}><ArrowLeft size={16} />이전</button><span className="small-copy">{letterIndex + 1} / {letters.length}</span><button className="btn btn-subtle" disabled={letterIndex === letters.length - 1} onClick={() => setSelectedLetterId(letters[Math.min(letters.length - 1, letterIndex + 1)]?.id ?? null)}>다음<ArrowRight size={16} /></button></div></Modal> : null}
    {drawView ? <Modal title="오늘 밤의 행운" onClose={() => setDrawView(null)} wide><Pinball entrants={drawView.entrants} winners={drawView.winners} autoStart /></Modal> : null}
  </main>;
}
