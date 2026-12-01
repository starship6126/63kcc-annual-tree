'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ArrowLeft, ArrowRight, Expand, Mail, Play, Trophy } from 'lucide-react';
import type { Draw, EventView, Letter } from '../../lib/types';
import { ornamentPosition } from '../../lib/ornament-layout';
import { getPresentationLimits, paginateLetter, shouldAutoPresentDraw } from '../../lib/presentation';
import { api } from '../../components/api';
import { Modal, OrnamentIcon } from '../../components/ui';
import { demoDraw } from '../../components/demo-draw';
import './stage.css';

const Pinball = dynamic(() => import('../../components/Pinball'), { ssr: false });
const expiredEvent = (value: EventView): EventView => ({ ...value, phase: 'expired', writingOpen: false, readingOpen: false, me: null, ornaments: [], draw: null, stats: { letters: 0, participants: 0, eligible: 0 } });
const stageStatus = {
  upcoming: '운영진이 편지 작성을 준비하고 있어요',
  writing: '휴대폰으로 마음을 남겨주세요',
  closed: '편지 작성이 닫혀 있어요 · 열람은 운영진이 열어요',
  revealed: '전체편지 공개 중 · 비밀편지는 각자의 휴대폰으로',
  expired: '행사 자료가 삭제됐어요',
};

export default function StagePage() {
  const [event, setEvent] = useState<EventView | null>(null);
  const [letters, setLetters] = useState<Letter[]>([]);
  const [selectedLetterId, setSelectedLetterId] = useState<string | null>(null);
  const [letterPage, setLetterPage] = useState(0);
  const [drawView, setDrawView] = useState<Draw | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lettersError, setLettersError] = useState('');
  const [presentationLimits, setPresentationLimits] = useState({ maxCharacters: 140, maxNewlines: 3 });
  const [treeFrameSize, setTreeFrameSize] = useState<{ width: number; height: number } | null>(null);
  const sceneRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const expiryRef = useRef<string | null>(null);
  const expiredRef = useRef(false);
  const drawSeenRef = useRef({ hasLoaded: false, previousDrawnAt: null as string | null });
  const presentedDraws = useRef(new Set<string>());
  const visibleLetterIds = useRef(new Set<string>());
  const eventRequest = useRef(0);
  const eventApplied = useRef(0);
  const isExpired = useCallback(() => expiredRef.current || Boolean(expiryRef.current && Date.now() >= Date.parse(expiryRef.current)), []);
  const expire = useCallback(() => {
    expiredRef.current = true;
    visibleLetterIds.current.clear();
    setLetters([]); setDrawView(null); setSelectedLetterId(null); setLetterPage(0); setLettersError('');
    setEvent(previous => previous ? expiredEvent(previous) : previous);
  }, []);

  const load = useCallback(async () => {
    const request = ++eventRequest.current;
    try {
      const next = await api<EventView>('/api/event');
      if (request < eventApplied.current) return;
      eventApplied.current = request;
      expiryRef.current = next.expiresAt ?? expiryRef.current;
      if (next.phase === 'expired' || isExpired()) {
        setEvent(expiredEvent(next)); expire();
      } else {
        setEvent(next);
        const visibleIds = new Set(next.ornaments.map(ornament => ornament.id));
        visibleLetterIds.current = visibleIds;
        setLetters(previous => previous.filter(letter => visibleIds.has(letter.id)));
        setSelectedLetterId(id => id && visibleIds.has(id) ? id : null);
        const drawnAt = next.draw?.drawnAt ?? null;
        const autoPresent = shouldAutoPresentDraw({ ...drawSeenRef.current, currentDrawnAt: drawnAt, expired: false });
        if (drawnAt && next.draw) {
          if (autoPresent && !presentedDraws.current.has(drawnAt)) {
            setSelectedLetterId(null); setLetterPage(0); setDrawView(next.draw);
          }
          presentedDraws.current.add(drawnAt);
        }
        drawSeenRef.current = { hasLoaded: true, previousDrawnAt: drawnAt };
      }
      setError('');
    }
    catch (err) { if (request >= eventApplied.current) setError(err instanceof Error ? err.message : '트리 소식을 불러오지 못했어요.'); }
  }, [expire, isExpired]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 4000);
    const refresh = () => { void load(); };
    window.addEventListener('focus', refresh);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [load]);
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
    if (!event?.readingOpen || (!event.isAdmin && !event.me)) {
      setLetters([]); setSelectedLetterId(null); setLettersError(''); return;
    }
    let active = true;
    const fetchLetters = async () => {
      try {
        const result = await api<{ letters: Letter[] }>('/api/letters?mode=public');
        if (!active) return;
        if (isExpired()) { expire(); return; }
        const visible = result.letters.filter(letter => !letter.recipientId && !letter.hidden && visibleLetterIds.current.has(letter.id));
        setLetters(visible); setLettersError('');
        setSelectedLetterId(id => id && visible.some(letter => letter.id === id) ? id : null);
      } catch (err) {
        if (!active) return;
        if (isExpired()) { expire(); return; }
        setLetters([]); setSelectedLetterId(null);
        setLettersError(err instanceof Error ? err.message : '전체편지를 불러오지 못했어요. 진행자 로그인을 확인해주세요.');
      }
    };
    void fetchLetters(); const timer = setInterval(() => void fetchLetters(), 10000);
    return () => { active = false; clearInterval(timer); };
  }, [event?.readingOpen, event?.isAdmin, Boolean(event?.me), expire, isExpired]);
  useEffect(() => { if (event?.phase === 'expired') expire(); }, [event?.phase, expire]);
  useEffect(() => { if (!selectedLetterId) setLetterPage(0); }, [selectedLetterId]);
  useEffect(() => {
    // This query is an explicit replay link from the operating screen, not automatic resumption.
    if (event?.draw && !isExpired() && new URLSearchParams(window.location.search).get('draw') === '1') {
      setSelectedLetterId(null); setLetterPage(0); setDrawView(event.draw);
      presentedDraws.current.add(event.draw.drawnAt);
      window.history.replaceState(null, '', '/stage');
    }
  }, [event?.draw?.drawnAt, isExpired]);

  async function startDraw() {
    if (isExpired()) { expire(); return; }
    if (event?.draw) { setSelectedLetterId(null); setDrawView(event.draw); return; }
    setBusy(true); setError('');
    try {
      const result = await api<{ draw: Draw }>('/api/admin/draw', { method: 'POST', body: '{}' });
      if (isExpired()) { expire(); return; }
      presentedDraws.current.add(result.draw.drawnAt);
      setSelectedLetterId(null); setLetterPage(0); setDrawView(result.draw); await load();
    }
    catch (err) { setError(err instanceof Error ? err.message : '추첨을 시작하지 못했어요.'); }
    finally { setBusy(false); }
  }

  const fullscreen = useCallback(async () => {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
    catch { setError('브라우저의 전체화면 기능을 사용해주세요.'); }
  }, []);
  const activeLetter = selectedLetterId ? letters.find(letter => letter.id === selectedLetterId) : null;
  const letterIndex = activeLetter ? letters.findIndex(letter => letter.id === activeLetter.id) : -1;
  const pages = useMemo(() => paginateLetter(activeLetter?.body ?? '', presentationLimits.maxCharacters, presentationLimits.maxNewlines), [activeLetter?.body, presentationLimits]);
  const pageIndex = Math.max(0, Math.min(letterPage, pages.length - 1));
  useEffect(() => { setLetterPage(page => Math.max(0, Math.min(page, pages.length - 1))); }, [pages.length]);
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const measure = () => {
      const width = Math.max(1, Math.min(scene.clientWidth, scene.clientHeight * 2 / 3));
      const height = width * 3 / 2;
      setTreeFrameSize(previous => previous && Math.abs(previous.width - width) < .5 && Math.abs(previous.height - height) < .5 ? previous : { width, height });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(scene);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.visualViewport?.removeEventListener('resize', measure); };
  }, []);
  useEffect(() => {
    const body = bodyRef.current;
    if (!activeLetter || drawView || !body) return;
    let active = true;
    let frame = 0;
    const measure = () => {
      if (!active) return;
      const style = window.getComputedStyle(body);
      const fontSize = Number.parseFloat(style.fontSize);
      const measuredLineHeight = Number.parseFloat(style.lineHeight);
      const limits = getPresentationLimits({ width: body.clientWidth, height: body.clientHeight, fontSize, lineHeight: Number.isFinite(measuredLineHeight) ? measuredLineHeight : fontSize * 1.55 });
      setPresentationLimits(previous => previous.maxCharacters === limits.maxCharacters && previous.maxNewlines === limits.maxNewlines ? previous : limits);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    schedule();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(body);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    document.fonts?.addEventListener('loadingdone', schedule);
    void document.fonts?.ready.then(schedule);
    return () => { active = false; cancelAnimationFrame(frame); observer?.disconnect(); window.removeEventListener('resize', schedule); window.visualViewport?.removeEventListener('resize', schedule); document.fonts?.removeEventListener('loadingdone', schedule); };
  }, [activeLetter?.id, Boolean(drawView)]);
  const selectLetter = useCallback((id: string | null, page = 0) => { setSelectedLetterId(id); setLetterPage(page); }, []);
  useEffect(() => {
    function onKeyDown(key: KeyboardEvent) {
      const target = key.target;
      if (key.ctrlKey || key.metaKey || key.altKey || (target instanceof Element && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'))) return;
      if (key.key.toLowerCase() === 'f') {
        if (!key.repeat) { key.preventDefault(); void fullscreen(); }
        return;
      }
      if (!activeLetter || drawView || isExpired() || !['ArrowLeft', 'ArrowRight'].includes(key.key)) return;
      key.preventDefault();
      if (key.key === 'ArrowRight') {
        if (pageIndex < pages.length - 1) setLetterPage(pageIndex + 1);
        else if (letterIndex < letters.length - 1) selectLetter(letters[letterIndex + 1].id);
      } else if (pageIndex > 0) setLetterPage(pageIndex - 1);
      else if (letterIndex > 0) {
        const previous = letters[letterIndex - 1];
        selectLetter(previous.id, paginateLetter(previous.body, presentationLimits.maxCharacters, presentationLimits.maxNewlines).length - 1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeLetter, drawView, fullscreen, isExpired, letterIndex, letters, pageIndex, pages.length, presentationLimits, selectLetter]);

  const guest = Boolean(event && !event.isAdmin && !event.me);
  const expired = event?.phase === 'expired';
  const ornaments = event?.readingOpen ? letters : event?.ornaments ?? [];
  return <main className="stage-page stage-tv">
    <header className="stage-header">
      <Link href="/" className="back-link"><ArrowLeft />편지 트리</Link>
      <p>63대 KCC 본부 애뉴얼파티</p>
      <button className="btn btn-subtle" onClick={() => void fullscreen()} aria-label="전체화면 전환 · F 키"><Expand /><span>전체화면</span></button>
    </header>
    <div className="stage-workarea">
      <aside className="stage-join-panel stage-info-panel" aria-label="KCC 본부 행사 안내">
        <div className="stage-info-copy"><div className="stage-event-brand"><span className="stage-kcc-mark"><img src="/kcc-mark.jpg" alt="KCC 본부 마크" width="404" height="440" /></span><h1>63대 KCC 본부<br />애뉴얼파티</h1></div>
        <p className="stage-letter-total"><strong>{event?.stats.letters ?? 0}</strong><span>장의 편지가 모였어요</span></p>
        <p className="stage-event-time">2026.12.19 · 작성·열람은 운영진이 열어요</p></div>
      </aside>
      <section ref={sceneRef} className="stage-scene" aria-label="함께 채워가는 편지 트리">
        <div className="stage-tree-frame" style={treeFrameSize ?? undefined}>
          <img className="stage-background" src="/winter-tree.webp" alt="서울의 겨울 야경 앞에 서 있는 크리스마스 트리" />
          <div className="stage-shade" />
          <div className="stage-ornaments" aria-label="트리의 전체편지 장식">
            {ornaments.map((letter, index) => <button key={letter.id} className="tree-ornament stage-ornament" style={ornamentPosition(index, ornaments.length)} disabled={!event?.readingOpen} onClick={() => selectLetter(letter.id)} aria-label={event?.readingOpen ? `${index + 1}번째 전체편지 읽기` : '공개를 기다리는 편지 장식'}><OrnamentIcon kind={letter.ornament} /></button>)}
          </div>
        </div>
        <p className="stage-caption">{expired ? '함께여서 따뜻했던 우리의 밤' : '우리의 한 해가, 한 그루의 추억으로'}</p>
      </section>
      <aside className="stage-join-panel stage-qr-panel" aria-label="휴대폰 참여 안내">
        <div className="stage-join-action"><div className="stage-join-qr"><img src="/join-qr.svg" alt="휴대폰으로 참여 사이트 열기 QR 코드" width="256" height="256" /></div>
        <div className="stage-join-copy"><p className="stage-join-title">휴대폰으로 편지 남기기</p>
        <p className="stage-join-url">kcc-annual-tree.vercel.app</p>
        <p className="stage-code-note">운영진에게 받은 개인 참여코드로 입장해주세요.</p></div></div>
      </aside>
    </div>
    <footer className="stage-controls">
      <div className="stage-operation-notes">
        <p className="stage-phase-note">{event ? stageStatus[event.phase] : '트리 소식을 불러오고 있어요'}</p>
        {guest && !expired ? <p className="stage-access-note">편지 열람은 진행자 또는 참여자 로그인 후 가능해요.</p> : <p className="stage-keyboard-note">F 전체화면 · ← → 편지와 페이지 이동</p>}
      </div>
      <div className="admin-actions">
        <button className="btn btn-subtle" disabled={expired} onClick={() => { if (!isExpired()) { setSelectedLetterId(null); setLetterPage(0); setDrawView(demoDraw); } }}>화면 체험</button>
        {guest && !expired ? <Link href="/admin" className="btn btn-subtle">진행자 로그인</Link> : null}
        {letters.length ? <button className="btn btn-subtle" onClick={() => selectLetter(letters[0]?.id ?? null)}><Mail />편지 읽기</button> : null}
        {event?.draw || event?.isAdmin ? <button className="btn btn-primary" disabled={busy || (!event?.draw && (event?.writingOpen || !event?.readingOpen || event.stats.eligible < 3))} onClick={() => void startDraw()}>{event?.draw ? <Play /> : <Trophy />}{busy ? '준비 중…' : event?.draw ? '럭키드로우 재생' : '럭키드로우 시작'}</button> : null}
      </div>
    </footer>
    {error || lettersError ? <p className="error-text stage-error" role="alert">{error || lettersError}</p> : null}
    {activeLetter && !drawView ? <Modal title="우리에게 도착한 마음" className="stage-letter-modal" onClose={() => selectLetter(null)}>
      <div className="stage-letter"><div className="stage-letter-meta"><OrnamentIcon kind={activeLetter.ornament} /><span>익명의 마음으로부터</span></div><p ref={bodyRef} className="stage-paged-body" tabIndex={0} role="region" aria-label="편지 본문 · 내용이 길면 이 영역에서 스크롤할 수 있어요">{pages[pageIndex]}</p></div>
      <div className="stage-letter-navigation">
        {pages.length > 1 ? <div className="stage-page-navigation" aria-label="편지 페이지 이동"><button className="btn btn-subtle" disabled={pageIndex === 0} onClick={() => setLetterPage(page => Math.max(0, page - 1))}><ArrowLeft />이전 쪽</button><span aria-live="polite">{pageIndex + 1} / {pages.length}쪽</span><button className="btn btn-subtle" disabled={pageIndex === pages.length - 1} onClick={() => setLetterPage(page => Math.min(pages.length - 1, page + 1))}>다음 쪽<ArrowRight /></button></div> : <p className="stage-page-single">1 / 1쪽</p>}
        <div className="stage-document-navigation" aria-label="다른 편지 선택"><button className="btn btn-subtle" disabled={letterIndex <= 0} onClick={() => selectLetter(letters[letterIndex - 1]?.id ?? null)}><ArrowLeft />이전 편지</button><span>{letterIndex + 1} / {letters.length}장</span><button className="btn btn-subtle" disabled={letterIndex >= letters.length - 1} onClick={() => selectLetter(letters[letterIndex + 1]?.id ?? null)}>다음 편지<ArrowRight /></button></div>
      </div>
    </Modal> : null}
    {drawView ? <Modal title={drawView.drawnAt === 'demo' ? 'TV 추첨 체험' : '오늘 밤의 럭키드로우'} className="stage-draw-modal" onClose={() => setDrawView(null)} wide>{drawView.drawnAt === 'demo' ? <p className="stage-demo-note">가상 닉네임으로 보는 화면이며, 실제 추첨에는 영향을 주지 않아요.</p> : null}<Pinball entrants={drawView.entrants} winners={drawView.winners} autoStart presentation /></Modal> : null}
  </main>;
}
