'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, Expand, Snowflake } from 'lucide-react';
import type { Draw, EventView, Letter } from '../../lib/types';
import { ornamentPosition } from '../../lib/ornament-layout';
import { getOrnamentTreePage, getOrnamentTreePageIndex, ORNAMENTS_PER_TREE } from '../../lib/tree-pages';
import { getPresentationLimits, paginateLetter, shouldAutoPresentDraw } from '../../lib/presentation';
import { api, ApiError } from '../../components/api';
import { fetchPublicTree, isCurrentPublicRead, POLL_INTERVALS, PUBLIC_TREE_HOLD_MS, publicPollAllowed, publicTreeUpdate } from '../../components/public-tree-client';
import { Modal, OrnamentIcon } from '../../components/ui';
import DrawScreen from '../../components/DrawScreen';
import StageAtmosphere from '../../components/StageAtmosphere';
import StageOrnament from '../../components/StageOrnament';
import StageMusic from '../../components/StageMusic';
import { SceneSnow, useSceneSnow } from '../../components/SceneSnow';
import './stage.css';

const expiredEvent = (value: EventView): EventView => ({ ...value, phase: 'expired', writingOpen: false, readingOpen: false, passwordSetupRequired: false, inboxCount: 0, me: null, ornaments: [], draw: null, stats: { letters: 0, participants: 0, eligible: 0 } });

type StageOrnamentStyle = CSSProperties & { '--stage-ornament-scale': number; '--stage-label-space': string };
function stageOrnamentPosition(index: number, total: number, id: string): StageOrnamentStyle {
  const base = ornamentPosition(index, total);
  let hash = 2166136261;
  for (let position = 0; position < id.length; position++) hash = Math.imul(hash ^ id.charCodeAt(position), 16777619);
  const horizontal = ((hash >>> 0) & 1023) / 1023 - .5;
  const vertical = ((hash >>> 10) & 1023) / 1023 - .5;
  const variation = ((hash >>> 20) & 1023) / 1023;
  const row = Math.floor((Math.sqrt(8 * index + 1) - 1) / 2);
  const first = row * (row + 1) / 2;
  const occupied = Math.min(row + 1, total - first);
  const neighbor = occupied > 1 ? ornamentPosition(index === first ? index + 1 : index - 1, total) : null;
  // Reserve both neighbors' possible horizontal jitter, plus a six-pixel text gap.
  const safeGap = neighbor ? Math.max(0, Math.abs(parseFloat(base.left) - parseFloat(neighbor.left)) - 1.4) : null;
  const labelSpace = safeGap === null ? '102px' : `calc(var(--stage-art-height) * ${safeGap / 150})`;
  // Small stable offsets loosen the rows without moving ornaments beyond the branches.
  return { ...base, left: `${parseFloat(base.left) + horizontal * 1.4}%`, top: `${parseFloat(base.top) + vertical}%`, '--stage-ornament-scale': .85 + variation * .15, '--stage-label-space': labelSpace };
}

export default function StagePage() {
  const [snow, setSnow] = useSceneSnow();
  const [treePageIndex, setTreePageIndex] = useState(0);
  const [event, setEvent] = useState<EventView | null>(null);
  const [letters, setLetters] = useState<Letter[]>([]);
  const [selectedLetterId, setSelectedLetterId] = useState<string | null>(null);
  const [letterPage, setLetterPage] = useState(0);
  const [drawView, setDrawView] = useState<Draw | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drawError, setDrawError] = useState('');
  const [adminLoginOpen, setAdminLoginOpen] = useState(false);
  const [adminKey, setAdminKey] = useState('');
  const [adminLoginError, setAdminLoginError] = useState('');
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
  const personalPending = useRef(0);
  const publicAuthority = useRef(0);
  const publicRequest = useRef(0);
  const publicApplied = useRef(0);
  const publicHoldUntil = useRef(0);
  const mounted = useRef(false);
  const viewRef = useRef<EventView | null>(null);
  const authGeneration = useRef(0);
  const drawRequest = useRef(0);
  const busyRef = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; authGeneration.current += 1; drawRequest.current += 1; };
  }, []);
  const isExpired = useCallback(() => expiredRef.current || Boolean(expiryRef.current && Date.now() >= Date.parse(expiryRef.current)), []);
  const expire = useCallback(() => {
    expiredRef.current = true;
    authGeneration.current += 1; drawRequest.current += 1; busyRef.current = false;
    setBusy(false); setAdminLoginOpen(false); setAdminKey(''); setAdminLoginError(''); setDrawError('');
    visibleLetterIds.current.clear();
    setLetters([]); setDrawView(null); setSelectedLetterId(null); setLetterPage(0); setLettersError('');
    if (viewRef.current) viewRef.current = expiredEvent(viewRef.current);
    setEvent(previous => previous ? expiredEvent(previous) : previous);
  }, []);

  const load = useCallback(async function loadView(publicOnly = false): Promise<EventView | null> {
    if (publicOnly && !publicPollAllowed(Date.now(), publicHoldUntil.current, personalPending.current)) return null;
    const request = publicOnly ? ++publicRequest.current : ++eventRequest.current;
    const generation = authGeneration.current;
    if (!publicOnly) { personalPending.current += 1; publicAuthority.current += 1; publicHoldUntil.current = Date.now() + PUBLIC_TREE_HOLD_MS; }
    const started = { generation, authority: publicAuthority.current, sequence: request };
    try {
      let next = publicOnly ? await fetchPublicTree() : await api<EventView>('/api/event');
      if (!mounted.current || generation !== authGeneration.current) return null;
      if (publicOnly) {
        if (!isCurrentPublicRead(started, { generation: authGeneration.current, authority: publicAuthority.current, applied: publicApplied.current })) return null;
        publicApplied.current = request;
        const update = publicTreeUpdate(viewRef.current, next, Date.now(), publicHoldUntil.current);
        if (update.kind === 'confirm') { void loadView(); return null; }
        if (update.kind !== 'merge') return null;
        next = update.view;
      } else {
        if (request < eventApplied.current) return null;
        eventApplied.current = request;
        publicAuthority.current += 1; publicHoldUntil.current = Date.now() + PUBLIC_TREE_HOLD_MS;
      }
      expiryRef.current = next.expiresAt ?? expiryRef.current;
      if (next.phase === 'expired' || isExpired()) {
        viewRef.current = expiredEvent(next); setEvent(expiredEvent(next)); expire(); return null;
      } else {
        const previous = viewRef.current;
        if (previous && ((previous.isAdmin && !next.isAdmin) || previous.me?.id !== next.me?.id)) {
          authGeneration.current += 1; drawRequest.current += 1; busyRef.current = false;
          setBusy(false); setAdminLoginOpen(false); setAdminKey(''); setAdminLoginError('');
        }
        viewRef.current = next;
        setEvent(next);
        const visibleIds = new Set(next.ornaments.map(ornament => ornament.id));
        visibleLetterIds.current = visibleIds;
        setLetters(previous => previous.filter(letter => visibleIds.has(letter.id)));
        setSelectedLetterId(id => id && visibleIds.has(id) ? id : null);
        const drawnAt = next.draw?.drawnAt ?? null;
        const autoPresent = shouldAutoPresentDraw({ ...drawSeenRef.current, currentDrawnAt: drawnAt, expired: false });
        if (drawnAt && next.draw) {
          const latestDraw = next.draw;
          setDrawView(previous => previous?.drawnAt === latestDraw.drawnAt ? latestDraw : previous);
          if (autoPresent && !presentedDraws.current.has(drawnAt)) {
            drawRequest.current += 1; busyRef.current = false;
            setBusy(false); setAdminLoginOpen(false); setAdminKey(''); setAdminLoginError('');
            setSelectedLetterId(null); setLetterPage(0); setDrawView(next.draw);
          }
          presentedDraws.current.add(drawnAt);
        }
        drawSeenRef.current = { hasLoaded: true, previousDrawnAt: drawnAt };
      }
      if (!publicOnly) setError('');
      return next;
    }
    catch (err) { if (!publicOnly && mounted.current && generation === authGeneration.current && request >= eventApplied.current) setError(err instanceof Error ? err.message : '트리 소식을 불러오지 못했어요.'); return null; }
    finally { if (!publicOnly) personalPending.current -= 1; }
  }, [expire, isExpired]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_INTERVALS.personal);
    const publicTimer = setInterval(() => { if (document.visibilityState === 'visible') void load(true); }, POLL_INTERVALS.publicTree);
    const refresh = () => { void load(); };
    window.addEventListener('focus', refresh);
    return () => { clearInterval(timer); clearInterval(publicTimer); window.removeEventListener('focus', refresh); };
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
    void fetchLetters(); const timer = setInterval(() => { if (document.visibilityState === 'visible') void fetchLetters(); }, POLL_INTERVALS.stageLetters);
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

  function presentDraw(draw: Draw) {
    presentedDraws.current.add(draw.drawnAt);
    setAdminLoginOpen(false); setAdminKey(''); setAdminLoginError(''); setDrawError('');
    setSelectedLetterId(null); setLetterPage(0); setDrawView(draw);
  }
  function currentDrawRequest(request: number, generation: number) {
    return mounted.current && request === drawRequest.current && generation === authGeneration.current && !isExpired();
  }
  function requireAdmin(message = '') {
    setSelectedLetterId(null); setAdminKey(''); setAdminLoginError(message); setAdminLoginOpen(true);
  }
  function enoughParticipants(view: EventView) {
    if (view.stats.eligible >= 3) return true;
    setDrawError(`추첨에는 편지를 남긴 참여자가 3명 이상 필요해요. 현재 ${view.stats.eligible}명이 참여할 수 있어요.`);
    return false;
  }
  async function createOfficialDraw(request: number, generation: number) {
    if (!currentDrawRequest(request, generation)) return;
    const latest = viewRef.current;
    if (!latest) { setDrawError('참여자 정보를 불러온 뒤 다시 시도해주세요.'); return; }
    if (latest.draw) { presentDraw(latest.draw); return; }
    if (!enoughParticipants(latest)) return;
    try {
      const result = await api<{ draw: Draw }>('/api/admin/draw', { method: 'POST', body: '{}' });
      if (!currentDrawRequest(request, generation)) { if (mounted.current && isExpired()) expire(); return; }
      if (viewRef.current) { const next = { ...viewRef.current, draw: result.draw }; viewRef.current = next; setEvent(next); }
      presentDraw(result.draw); await load();
    }
    catch (err) {
      if (!currentDrawRequest(request, generation)) return;
      if (err instanceof ApiError && err.status === 410) { expire(); return; }
      if (err instanceof ApiError && err.status === 401) {
        authGeneration.current += 1;
        if (viewRef.current) { const next = { ...viewRef.current, isAdmin: false }; viewRef.current = next; setEvent(next); }
        requireAdmin('운영자 인증 후 실제 추첨을 시작할 수 있어요.');
      } else setDrawError(err instanceof Error ? err.message : '추첨을 시작하지 못했어요.');
    }
  }
  async function startDraw() {
    if (busyRef.current) return;
    if (isExpired()) { expire(); return; }
    const latest = viewRef.current;
    if (!latest) { setDrawError('참여자 정보를 불러오고 있어요. 잠시 후 다시 시도해주세요.'); return; }
    setDrawError('');
    if (latest.draw) { presentDraw(latest.draw); return; }
    if (!enoughParticipants(latest)) return;
    if (!latest.isAdmin) { requireAdmin(); return; }
    const request = ++drawRequest.current;
    const generation = authGeneration.current;
    busyRef.current = true; setBusy(true);
    try { await createOfficialDraw(request, generation); }
    finally { if (mounted.current && request === drawRequest.current) { busyRef.current = false; setBusy(false); } }
  }
  function closeAdminLogin() {
    if (busyRef.current) return;
    drawRequest.current += 1;
    setAdminLoginOpen(false); setAdminKey(''); setAdminLoginError('');
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-draw-trigger]')?.focus({ preventScroll: true }));
  }
  async function loginAndStartDraw(form: FormEvent) {
    form.preventDefault();
    if (busyRef.current) return;
    if (isExpired()) { expire(); return; }
    const request = ++drawRequest.current;
    let generation = authGeneration.current;
    busyRef.current = true; setBusy(true); setAdminLoginError(''); setDrawError('');
    try {
      await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ key: adminKey }) });
      if (!currentDrawRequest(request, generation)) return;
      generation = ++authGeneration.current;
      setAdminKey('');
      await load();
      if (!currentDrawRequest(request, generation)) return;
      setAdminLoginOpen(false);
      await createOfficialDraw(request, generation);
    } catch (err) {
      if (!currentDrawRequest(request, generation)) return;
      if (err instanceof ApiError && err.status === 410) expire();
      else setAdminLoginError(err instanceof Error ? err.message : '운영자 인증을 확인하지 못했어요.');
    }
    finally { if (mounted.current && request === drawRequest.current) { busyRef.current = false; setBusy(false); } }
  }

  const fullscreen = useCallback(async () => {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
    catch { setError('브라우저의 전체화면 기능을 사용해주세요.'); }
  }, []);
  const tree = getOrnamentTreePage(event?.ornaments ?? [], treePageIndex);
  useEffect(() => { setTreePageIndex(tree.index); }, [tree.index]);
  const publicLetters = useMemo(() => new Map(letters.map(letter => [letter.id, letter])), [letters]);
  const ornamentNicknames = useMemo(() => new Map((event?.ornaments ?? []).flatMap(ornament => ornament.nickname ? [[ornament.id, ornament.nickname] as const] : [])), [event?.ornaments]);
  const activeLetter = selectedLetterId ? letters.find(letter => letter.id === selectedLetterId) : null;
  const activeNickname = activeLetter ? ornamentNicknames.get(activeLetter.id) : undefined;
  const letterIndex = activeLetter ? letters.findIndex(letter => letter.id === activeLetter.id) : -1;
  const pages = useMemo(() => paginateLetter(activeLetter?.body ?? '', presentationLimits.maxCharacters, presentationLimits.maxNewlines), [activeLetter?.body, presentationLimits]);
  const pageIndex = Math.max(0, Math.min(letterPage, pages.length - 1));
  useEffect(() => { setLetterPage(page => Math.max(0, Math.min(page, pages.length - 1))); }, [pages.length]);
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const measure = () => {
      const height = Math.max(1, scene.clientHeight, scene.clientWidth * 9 / 16);
      const width = height * 2 / 3;
      setTreeFrameSize(previous => previous && Math.abs(previous.width - width) < .5 && Math.abs(previous.height - height) < .5 ? previous : { width, height });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(scene);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.visualViewport?.removeEventListener('resize', measure); };
  }, [Boolean(drawView)]);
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
  const selectLetter = useCallback((id: string | null, page = 0) => {
    setSelectedLetterId(id); setLetterPage(page);
    if (id) {
      const ornament = event?.ornaments.find(ornament => ornament.id === id);
      if (ornament) setTreePageIndex(getOrnamentTreePageIndex(event?.ornaments ?? [], ornament.slot));
    }
  }, [event?.ornaments]);
  useEffect(() => {
    function onKeyDown(key: KeyboardEvent) {
      const target = key.target;
      if (key.ctrlKey || key.metaKey || key.altKey || (target instanceof Element && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'))) return;
      if (drawView || adminLoginOpen || document.querySelector('dialog.creator-letter-modal[open]')) return;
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
  }, [activeLetter, adminLoginOpen, drawView, fullscreen, isExpired, letterIndex, letters, pageIndex, pages.length, presentationLimits, selectLetter]);

  const expired = event?.phase === 'expired';
  const ornaments = tree.items;
  const changeTree = (index: number) => { setSelectedLetterId(null); setLetterPage(0); setTreePageIndex(index); };
  return <><StageMusic>{!drawView ? <>
      {tree.totalPages > 1 ? <div className="stage-tree-pager" role="group" aria-label="트리 넘기기"><button type="button" disabled={tree.index === 0} onClick={() => changeTree(tree.index - 1)} aria-label="이전 트리"><ArrowLeft /></button><span aria-live="polite">{tree.index + 1} / {tree.totalPages}</span><button type="button" disabled={tree.index === tree.totalPages - 1} onClick={() => changeTree(tree.index + 1)} aria-label="다음 트리"><ArrowRight /></button></div> : null}
      <button type="button" aria-pressed={snow} onClick={() => setSnow(value => !value)}><Snowflake /><span>{snow ? '눈 끄기' : '눈 켜기'}</span></button>
      <button data-draw-trigger className="stage-plain-button" aria-busy={busy} disabled={busy || expired || !event} title={!event ? '참여자 정보를 불러오고 있어요.' : undefined} onClick={() => void startDraw()}>{busy ? '추첨 준비 중…' : !event ? '추첨 정보 불러오는 중…' : '럭키드로우'}</button>
      <button type="button" data-stage-fullscreen onClick={() => void fullscreen()} aria-label="전체화면 전환"><Expand /><span>전체화면</span></button>
    </> : null}</StageMusic>{drawView ? <DrawScreen draw={drawView} onBack={() => setDrawView(null)} /> : <main className="stage-page stage-tv">
    <div className="stage-panorama" aria-hidden="true">
      <img className="stage-panorama-image" src="/winter-tree-stage-photo.webp" alt="" width="1920" height="1080" />
    </div>
    <StageAtmosphere />
    <SceneSnow enabled={snow} />
      <section ref={sceneRef} className="stage-scene" aria-label="함께 채워가는 편지 트리">
        <div className="stage-tree-frame" style={treeFrameSize ?? undefined}>
          <div className="stage-ornaments" aria-label="트리에 걸린 편지 장식">
            {ornaments.map((letter, index) => {
              const nickname = ornamentNicknames.get(letter.id);
              const slot = letter.slot ?? tree.slotPage * ORNAMENTS_PER_TREE + index;
              const canRead = Boolean(event?.readingOpen && publicLetters.has(letter.id));
              return <button key={letter.id} data-ornament-id={letter.id} className="tree-ornament stage-ornament" style={stageOrnamentPosition(slot % ORNAMENTS_PER_TREE, ORNAMENTS_PER_TREE, letter.id)} disabled={!canRead} onClick={() => { if (canRead) selectLetter(letter.id); }} title={nickname} aria-label={canRead ? nickname ? `${nickname} 닉네임의 전체편지 읽기` : `${slot + 1}번째 전체편지 읽기` : nickname ? `${nickname} 닉네임의 편지 장식` : '트리에 걸린 편지 장식'}><StageOrnament kind={letter.ornament} />{nickname ? <span className="stage-ornament-label">{nickname}</span> : null}</button>;
            })}
          </div>
        </div>
      </section>
    <div className="stage-floating-tools">
      <Link href="/" className="stage-floating-icon" aria-label="편지 트리로 돌아가기"><ArrowLeft /></Link>
    </div>
    <div className="stage-workarea">
      <aside className="stage-join-panel stage-info-panel" aria-label="KCC 본부 행사 안내">
        <div className="stage-info-copy"><img className="stage-event-logo" src="/kcc-mark-transparent.png" alt="KCC 본부 로고" width="1202" height="1309" /><div className="stage-event-brand"><div className="stage-event-kicker">63대 KCC 본부</div><h1>애뉴얼파티</h1></div>
        <p className="stage-letter-total"><strong>{event?.stats.letters ?? 0}</strong><span>개의 장식</span></p></div>
      </aside>

      <aside className="stage-join-panel stage-qr-panel" aria-label="휴대폰 참여 안내">
        <div className="stage-join-action"><div className="stage-join-qr"><img src="/join-qr.svg" alt="휴대폰으로 참여 사이트 열기 QR 코드" width="256" height="256" /></div>
        <div className="stage-join-copy"><p className="stage-join-title">휴대폰으로 편지 남기기</p>
        <p className="stage-join-url">kcc-annual-tree.vercel.app</p></div></div>
      </aside>
    </div>

    {drawError || error || lettersError ? <p className="error-text stage-error" role="alert">{drawError || error || lettersError}</p> : null}
    {adminLoginOpen && !drawView ? <Modal title="운영자 인증" className="stage-admin-auth" dismissible={!busy} onClose={closeAdminLogin}>
      <p className="modal-intro">운영자 키를 확인한 뒤 편지를 남긴 참여자를 대상으로 실제 추첨을 시작해요.</p>
      <form className="form-stack" onSubmit={loginAndStartDraw}>
        <label className="field"><span>운영자 키</span><input name="key" type="password" autoComplete="current-password" autoFocus required value={adminKey} onChange={change => setAdminKey(change.target.value)} disabled={busy} /></label>
        {adminLoginError ? <p className="error-text" role="alert">{adminLoginError}</p> : null}
        <button type="submit" className="btn btn-primary full-width" disabled={busy}>{busy ? '확인하고 있어요…' : '인증하고 추첨 시작'}<ArrowRight /></button>
      </form>
    </Modal> : null}
    {activeLetter && !drawView ? <Modal title="전체편지" className="stage-letter-modal" onClose={() => selectLetter(null)}>
      <div className="stage-letter"><div className="stage-letter-meta"><OrnamentIcon kind={activeLetter.ornament} /><span>{activeNickname ? `${activeNickname} 닉네임의 편지` : '익명 편지'}</span></div><p ref={bodyRef} className="stage-paged-body" tabIndex={0} role="region" aria-label="편지 본문 · 내용이 길면 이 영역에서 스크롤할 수 있어요">{pages[pageIndex]}</p></div>
      <div className="stage-letter-navigation">
        {pages.length > 1 ? <div className="stage-page-navigation" aria-label="편지 페이지 이동"><button className="btn btn-subtle" disabled={pageIndex === 0} onClick={() => setLetterPage(page => Math.max(0, page - 1))}><ArrowLeft />이전 쪽</button><span aria-live="polite">{pageIndex + 1} / {pages.length}쪽</span><button className="btn btn-subtle" disabled={pageIndex === pages.length - 1} onClick={() => setLetterPage(page => Math.min(pages.length - 1, page + 1))}>다음 쪽<ArrowRight /></button></div> : <p className="stage-page-single">1 / 1쪽</p>}
        <div className="stage-document-navigation" aria-label="다른 편지 선택"><button className="btn btn-subtle" disabled={letterIndex <= 0} onClick={() => selectLetter(letters[letterIndex - 1]?.id ?? null)}><ArrowLeft />이전 편지</button><span>{letterIndex + 1} / {letters.length}장</span><button className="btn btn-subtle" disabled={letterIndex >= letters.length - 1} onClick={() => selectLetter(letters[letterIndex + 1]?.id ?? null)}>다음 편지<ArrowRight /></button></div>
      </div>
    </Modal> : null}
  </main>}</>;
}
