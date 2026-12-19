'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Check, ChevronRight, Gift, LockKeyhole, LogOut, Mail, PenLine, ShieldCheck, Users } from 'lucide-react';
import type { Draw, EventView, Letter, Ornament, Participant, Person, Ticket } from '../lib/types';
import { api, ApiError } from '../components/api';
import { fetchPublicTree, isCurrentPublicRead, POLL_INTERVALS, PUBLIC_TREE_HOLD_MS, publicPollAllowed, publicTreeUpdate } from '../components/public-tree-client';
import DrawScreen from '../components/DrawScreen';
import { demoTickets } from '../components/demo-draw';
import { CURRENT_DRAW_ENGINE } from '../lib/draw-rules';
import { photoOrnamentPosition } from '../components/photo-ornament-layout';
import StageOrnament from '../components/StageOrnament';
import StageAtmosphere from '../components/StageAtmosphere';
import HomeSceneMenu, { TreePager } from '../components/HomeSceneMenu';
import ProfileModal from '../components/ProfileModal';
import { SceneEdges, SceneSnow, useSceneSnow } from '../components/SceneSnow';
import SceneMusic from '../components/SceneMusic';
import { arrangeTreeOrnaments, getTreePage, ORNAMENTS_PER_TREE } from '../lib/tree-pages';
import './home.css';
import { Modal, OrnamentAuthorLabel, OrnamentIcon, ornamentAuthorText, ornamentKinds, ornamentNames } from '../components/ui';

type Panel = 'join' | 'compose' | 'mine' | 'inbox' | 'letter' | 'info' | 'profile' | null;

export default function Home() {
  const [event, setEvent] = useState<EventView | null>(null);
  const [treeIndex, setTreeIndex] = useState(0);
  const [snow, setSnow] = useSceneSnow();
  const [panel, setPanel] = useState<Panel>(null);
  const [localDemo, setLocalDemo] = useState<Draw | null>(null);
  const [selected, setSelected] = useState<Letter | null>(null);
  const [editing, setEditing] = useState<Letter | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const viewRef = useRef<EventView | null>(null);
  const selectedRef = useRef<Letter | null>(null);
  const selectedOwnRef = useRef(false);
  const authGeneration = useRef(0);
  const personalSequence = useRef(0);
  const personalApplied = useRef(0);
  const personalPending = useRef(0);
  const publicAuthority = useRef(0);
  const publicSequence = useRef(0);
  const publicApplied = useRef(0);
  const publicHoldUntil = useRef(0);
  const panelRef = useRef<Panel>(null);
  const privateValidationEpoch = useRef(0);
  const privateValidationSequence = useRef(0);
  const privateValidationApplied = useRef(0);
  useEffect(() => {
    if (panelRef.current !== panel) privateValidationEpoch.current += 1;
    panelRef.current = panel;
  }, [panel]);
  useEffect(() => { selectedRef.current = selected; }, [selected]);
  const expireView = useCallback(() => {
    setPanel(null); setLocalDemo(null); setSelected(null); setEditing(null); selectedRef.current = null; setTreeIndex(0);
    if (viewRef.current) {
      const expired: EventView = { ...viewRef.current, phase: 'expired', writingOpen: false, readingOpen: false, me: null, passwordSetupRequired: false, inboxCount: 0, ornaments: [], draw: null, stats: { letters: 0, participants: 0, eligible: 0 } };
      viewRef.current = expired; setEvent(expired);
    }
  }, []);
  const refresh = useCallback(async () => {
    const generation = authGeneration.current;
    const request = ++personalSequence.current;
    personalPending.current += 1;
    publicAuthority.current += 1;
    publicHoldUntil.current = Date.now() + PUBLIC_TREE_HOLD_MS;
    try {
      const next = await api<EventView>('/api/event');
      if (generation !== authGeneration.current || request < personalApplied.current) return;
      personalApplied.current = request;
      publicAuthority.current += 1;
      publicHoldUntil.current = Date.now() + PUBLIC_TREE_HOLD_MS;
      const expired = next.phase === 'expired' || viewRef.current?.phase === 'expired' || Boolean(next.expiresAt && Date.now() >= new Date(next.expiresAt).getTime());
      if (viewRef.current?.me?.id !== next.me?.id) {
        setTreeIndex(0); setLocalDemo(null); setSelected(null); selectedRef.current = null; setEditing(null);
        setPanel(value => !next.me && value === 'join' ? value : null);
      }
      viewRef.current = next;
      if (expired) expireView();
      else {
        setEvent(next);
        setTreeIndex(index => getTreePage(next.ornaments, index).index);
        const current = selectedRef.current;
        const closeCurrent = () => {
          setSelected(null); selectedRef.current = null;
          setPanel(value => value === 'letter' ? null : value);
        };
        if (current && ((!next.readingOpen && !selectedOwnRef.current) || (!current.recipientId && !next.ornaments.some(ornament => ornament.id === current.id)))) {
          closeCurrent();
        } else if (current?.recipientId && panelRef.current === 'letter' && next.me) {
          // Private letters are absent from public ornaments, so validate only the active one directly.
          const id = current.id;
          const readerId = next.me.id;
          const own = selectedOwnRef.current;
          const epoch = privateValidationEpoch.current;
          const request = ++privateValidationSequence.current;
          const stillCurrent = () => generation === authGeneration.current && epoch === privateValidationEpoch.current && request >= privateValidationApplied.current && panelRef.current === 'letter' && selectedRef.current?.id === id && selectedOwnRef.current === own && viewRef.current?.me?.id === readerId && viewRef.current.phase !== 'expired';
          try {
            const data = await api<{ letter: Letter }>(`/api/letters/${encodeURIComponent(id)}`);
            if (!stillCurrent()) return;
            privateValidationApplied.current = request;
            if ((!viewRef.current?.readingOpen && !own) || data.letter.id !== id) closeCurrent();
            else { selectedRef.current = data.letter; setSelected(data.letter); }
          } catch (err) {
            if (!stillCurrent()) return;
            privateValidationApplied.current = request;
            if (err instanceof ApiError && [401, 403, 404, 410].includes(err.status)) closeCurrent();
            else setNotice('편지 상태를 확인하지 못했어요. 연결을 확인해주세요.');
          }
        }
      }
      setError('');
    } catch (err) { if (generation === authGeneration.current && request >= personalApplied.current) setError(err instanceof Error ? err.message : '연결을 확인해주세요.'); }
    finally { personalPending.current -= 1; }
  }, [expireView]);
  const refreshPublic = useCallback(async () => {
    if (!publicPollAllowed(Date.now(), publicHoldUntil.current, personalPending.current)) return;
    const started = { generation: authGeneration.current, authority: publicAuthority.current, sequence: ++publicSequence.current };
    try {
      const incoming = await fetchPublicTree();
      if (!isCurrentPublicRead(started, { generation: authGeneration.current, authority: publicAuthority.current, applied: publicApplied.current })) return;
      publicApplied.current = started.sequence;
      const update = publicTreeUpdate(viewRef.current, incoming, Date.now(), publicHoldUntil.current);
      if (update.kind === 'confirm') { void refresh(); return; }
      if (update.kind !== 'merge') return;
      viewRef.current = update.view; setEvent(update.view);
      setTreeIndex(index => getTreePage(update.view.ornaments, index).index);
      const current = selectedRef.current;
      if (current && !current.recipientId && !update.view.ornaments.some(ornament => ornament.id === current.id)) {
        selectedRef.current = null; setSelected(null); setPanel(value => value === 'letter' ? null : value);
      }
    } catch { /* Personalized refresh and explicit actions report connection failures. */ }
  }, [refresh]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, POLL_INTERVALS.personal);
    const publicTimer = setInterval(() => { if (document.visibilityState === 'visible') void refreshPublic(); }, POLL_INTERVALS.publicTree);
    const focus = () => { void refresh(); };
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); clearInterval(publicTimer); authGeneration.current += 1; publicAuthority.current += 1; window.removeEventListener('focus', focus); };
  }, [refresh, refreshPublic]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(timer); }, [notice]);
  const open = (target: Panel) => { setEditing(null); setPanel((target === 'compose' || target === 'mine' || target === 'inbox') && !event?.me ? 'join' : target); void refresh(); };
  const read = async (id: string, own = false) => {
    const reader = viewRef.current?.me;
    if (!reader) { setPanel('join'); return; }
    const generation = authGeneration.current;
    const epoch = ++privateValidationEpoch.current;
    try {
      const data = await api<{ letter: Letter }>(`/api/letters/${encodeURIComponent(id)}`);
      if (generation !== authGeneration.current || epoch !== privateValidationEpoch.current) return;
      const current = viewRef.current;
      if (!current?.me || current.me.id !== reader.id) return;
      if (current.phase === 'expired' || Boolean(current.expiresAt && Date.now() >= new Date(current.expiresAt).getTime())) { expireView(); return; }
      if (!own && !current.readingOpen) return;
      selectedOwnRef.current = own; selectedRef.current = data.letter; setSelected(data.letter); setPanel('letter');
    } catch (err) { if (generation === authGeneration.current && epoch === privateValidationEpoch.current) setNotice(err instanceof Error ? err.message : '아직 편지를 열 수 없어요.'); }
  };
  useEffect(() => {
    if (!event?.expiresAt || event.phase === 'expired') return;
    const remaining = new Date(event.expiresAt).getTime() - Date.now();
    if (remaining <= 0) { expireView(); return; }
    const timer = setTimeout(expireView, Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [event?.expiresAt, event?.phase, expireView]);
  const phase = event?.phase || 'upcoming';
  const isParticipant = Boolean(event?.me);
  const inboxCount = isParticipant ? Math.max(0, event?.inboxCount ?? 0) : 0;
  const ornaments = useMemo(() => arrangeTreeOrnaments(event?.ornaments ?? []), [event?.ornaments]);
  const treePage = getTreePage(ornaments, treeIndex);
  const treePager = { index: treePage.index, totalPages: treePage.totalPages, onChange: setTreeIndex };
  const selectedAuthor = selected?.recipientId === null
    ? ornamentAuthorText(event?.ornaments.find(ornament => ornament.id === selected.id))
    : selected?.senderVisibility === 'named' ? selected.senderName : undefined;
  const writingOpen = event?.writingOpen ?? false;
  const readingOpen = event?.readingOpen ?? false;
  const passwordSetupRequired = Boolean(isParticipant && event?.passwordSetupRequired && phase !== 'expired');
  const drawActive = Boolean(isParticipant && !passwordSetupRequired && localDemo);
  const previousDrawActive = useRef(false);
  useEffect(() => {
    const returning = previousDrawActive.current && !drawActive;
    previousDrawActive.current = drawActive;
    if (!returning) return;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-home-menu-toggle]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [drawActive]);
  useEffect(() => {
    if (!event || event.me) return;
    setSelected(null); selectedRef.current = null; setEditing(null);
    setPanel(value => value === 'join' ? value : null);
  }, [event?.me?.id, Boolean(event)]);
  function finishSignOut(next: EventView | null, message: string) {
    authGeneration.current += 1;
    setPanel(null); setLocalDemo(null); setSelected(null); selectedRef.current = null; setEditing(null); setNotice(message);
    viewRef.current = next; setEvent(next);
    void refresh();
  }
  function accountDeleted(id: string) {
    if (viewRef.current?.me && viewRef.current.me.id !== id) return;
    setTreeIndex(0);
    finishSignOut(null, '계정을 삭제했어요.');
  }
  async function logout() {
    const generation = ++authGeneration.current;
    try {
      await api('/api/auth', { method: 'DELETE' });
      if (generation !== authGeneration.current) return false;
      const current = viewRef.current;
      finishSignOut(current ? { ...current, me: null, passwordSetupRequired: false, inboxCount: 0 } : null, '');
      return true;
    } catch (err) { setNotice(err instanceof Error ? err.message : '나가기를 완료하지 못했어요. 다시 시도해주세요.'); return false; }
  }
  async function finishAuthentication(me: Participant, mode: 'signup' | 'login') {
    if (viewRef.current?.phase === 'expired') return;
    authGeneration.current += 1;
    if (viewRef.current) {
      const next = { ...viewRef.current, me, passwordSetupRequired: false, inboxCount: 0 };
      viewRef.current = next; setEvent(next);
    }
    setPanel(null); setNotice(mode === 'signup' ? '가입이 완료됐어요.' : '로그인했어요.');
    await refresh();
  }
  async function finishPasswordSetup(id: string) {
    const current = viewRef.current;
    if (!current?.me || current.me.id !== id || current.phase === 'expired') return;
    authGeneration.current += 1;
    const next = { ...current, passwordSetupRequired: false };
    viewRef.current = next; setEvent(next); setNotice('비밀번호를 설정했어요.');
    await refresh();
  }
  function profileSaved(me: Participant) {
    const current = viewRef.current;
    if (!current || current.me?.id !== me.id || current.phase === 'expired') return;
    authGeneration.current += 1;
    const next = { ...current, me };
    viewRef.current = next; setEvent(next);
    void refresh();
  }
  function closeMenuDialog() {
    setPanel(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-home-menu-toggle]')?.focus({ preventScroll: true }));
  }
  function startLocalDemo() {
    const me = event?.me;
    if (!me) return;
    const own: Ticket = { id: me.id, realName: me.realName, nickname: me.realName, ornament: 'bauble' };
    const known = event?.draw?.entrants ?? [];
    const byId = new Map(known.map(ticket => [ticket.id, { ...ticket }]));
    if (byId.size === 0) {
      for (const ticket of [own, ...demoTickets]) {
        if (!byId.has(ticket.id)) byId.set(ticket.id, { ...ticket });
        if (byId.size >= 12) break;
      }
    }
    const seed = crypto.randomUUID();
    setPanel(null);
    setLocalDemo({ entrants: [...byId.values()], winners: [], drawnAt: `local-experience-${seed}`, seed, engineVersion: CURRENT_DRAW_ENGINE, status: 'running' });
  }
  const brand = <img className="home-kcc-logo" src="/kcc-mark-transparent.png" alt="KCC 본부 로고" width="404" height="440" />;
  const demo = isParticipant && !passwordSetupRequired ? localDemo : null;
  return <div className={demo ? undefined : 'tree-viewport'}>
    <SceneMusic snow={snow} home />
    {demo ? <DrawScreen draw={demo} demo backLabel="가상 체험을 마치고 트리로 돌아가기" onBack={() => setLocalDemo(null)} /> : <>
    <SceneEdges shaded />
    <main className={`home-page photo-home ${isParticipant ? 'home-participant' : 'home-entry'}`}>
    {isParticipant ? <a href="#main-content" className="skip-link">본문으로 건너뛰기</a> : null}
    <header className="site-header">
      {isParticipant ? <Link href="/" className="brand" aria-label="KCC 편지 트리 홈">{brand}</Link> : <div className="brand entry-brand">{brand}</div>}
      {isParticipant ? <><nav className="header-nav" aria-label="편지 메뉴">
        <button onClick={() => open('mine')}><Mail size={16} /><span>내 편지</span></button>
        <button className="inbox-nav" onClick={() => open('inbox')} aria-label={`받은 편지 ${inboxCount}개`}><LockKeyhole size={16} /><span>받은 편지</span>{inboxCount > 0 ? <span className="inbox-count" data-inbox-count={inboxCount} aria-hidden="true">{inboxCount}</span> : null}</button>
      </nav>
      <button className="header-join" aria-label={`${event?.me?.nickname} 계정에서 나가기`} onClick={() => { void logout(); }}><span>{event?.me?.nickname}</span><LogOut size={14} /></button></> : null}
      {!isParticipant && treePage.totalPages > 1 ? <div className="entry-tree-pager"><TreePager {...treePager} /></div> : null}
    </header>

    <section className="winter-scene" id="main-content" aria-labelledby="event-title">
      <StageAtmosphere />
      <div className="scene-shade" aria-hidden="true" />
      <SceneSnow enabled={snow} />
      <div className="hero-heading">
        <p className="event-host">63대 KCC 본부</p>
        <h1 id="event-title">애뉴얼파티</h1>
      </div>
      <div className="photo-tree-frame" role="group" aria-label="편지 트리"><div className="photo-tree-ornaments">
        {treePage.items.map(({ ornament, branch }) => {
          const author = ornamentAuthorText(ornament);
          const label = `${author ? `${author} 님의 ` : ''}${ornamentNames[ornament.ornament]} 편지`;
          return <button key={ornament.id} type="button" className="tree-ornament photo-tree-ornament"
            style={photoOrnamentPosition(branch, ORNAMENTS_PER_TREE, ornament.id)}
            title={author} aria-label={`${label} ${isParticipant ? '열기' : '가입 또는 로그인 후 열기'}`}
            onClick={() => { void read(ornament.id); }}>
            <StageOrnament kind={ornament.ornament} />
            <OrnamentAuthorLabel author={ornament} className="photo-ornament-label" />
          </button>;
        })}
      </div></div>
      {isParticipant ? <div className="hero-bottom">
        <div className="heart-count">{event ? <><strong>{event.stats.letters}</strong>개의 장식</> : '편지를 모으고 있어요'}</div>
        <button className="write-button" onClick={() => open('compose')} disabled={phase === 'expired'}><PenLine size={18} />{phase === 'expired' ? '편지함이 닫혔어요' : '편지 쓰기'}<ArrowRight size={18} /></button>
        {error ? <p className="connection-note" role="status">{error}<button onClick={() => { void refresh(); }}>다시 연결</button></p> : null}
      </div> : <div className="entry-action">
        <button className="participate-button" onClick={() => setPanel('join')} disabled={phase === 'expired'}>참여하기<ArrowRight size={18} /></button>
        {phase === 'expired' ? <p className="entry-note">편지 열람이 종료됐어요</p> : null}
        {error ? <p className="entry-note entry-error" role="status">{error}</p> : null}
      </div>}
    </section>

    {isParticipant ? <HomeSceneMenu onLocalDraw={startLocalDemo} onNotice={setNotice} snow={snow} onSnowChange={setSnow} onInfo={() => setPanel('info')} onProfile={() => open('profile')} treePage={treePager} /> : null}
    {notice ? <div className="toast" role="status">{notice}</div> : null}
    {passwordSetupRequired && event?.me ? <PasswordSetupModal key={event.me.id} onSuccess={() => finishPasswordSetup(event.me!.id)} onLogout={logout} /> : null}
    {!passwordSetupRequired && panel === 'join' ? <JoinModal onClose={() => setPanel(null)} onSuccess={finishAuthentication} /> : null}
    {event?.me && !passwordSetupRequired && panel === 'compose' ? <ComposeModal me={event.me} editing={editing} canWrite={writingOpen} onClose={() => setPanel(null)} onSuccess={async secret => { setPanel(null); await refresh(); setNotice(editing ? '편지를 고쳤어요.' : secret ? '비밀편지를 보냈어요.' : '편지를 저장했어요.'); }} /> : null}
    {isParticipant && !passwordSetupRequired && (panel === 'mine' || panel === 'inbox') ? <LettersModal mode={panel} phase={phase} writingOpen={writingOpen} readingOpen={readingOpen} expiresAt={event?.expiresAt ?? null} onClose={() => { privateValidationEpoch.current += 1; setPanel(null); }} onRead={letter => { void read(letter.id, panel === 'mine'); }} onEdit={letter => { setEditing(letter); setPanel('compose'); }} onDeleted={() => { void refresh(); }} /> : null}
    {isParticipant && !passwordSetupRequired && panel === 'letter' && selected ? <Modal title={selected.recipientId ? '비밀편지' : '전체편지'} onClose={() => { privateValidationEpoch.current += 1; selectedRef.current = null; setSelected(null); setPanel(null); }}><div className="letter-paper"><OrnamentIcon kind={selected.ornament} /><span className="letter-to">{selected.recipientId ? '지정한 수신자에게 전하는 편지' : '우리 모두에게'}</span><p>{selected.body}</p><span className="letter-signature">마음을 담아, {selectedAuthor || '익명의 누군가가'}</span></div></Modal> : null}
    {isParticipant && !passwordSetupRequired && panel === 'info' ? <InfoModal onClose={closeMenuDialog} /> : null}
    {event?.me && !passwordSetupRequired && panel === 'profile' ? <ProfileModal key={event.me.id} me={event.me} drawStarted={Boolean(event.draw)} onClose={closeMenuDialog} onSaved={profileSaved} onDeleted={accountDeleted} onRefresh={refresh} /> : null}
  </main></>}</div>;
}

function JoinModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: (me: Participant, mode: 'signup' | 'login') => void | Promise<void> }) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [realName, setRealName] = useState('');
  const [attendsParty, setAttendsParty] = useState(false);
  const [nickname, setNickname] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const request = useRef(0);
  const pending = useRef(false);
  const firstField = useRef<HTMLInputElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current += 1; }; }, []);
  useEffect(() => { firstField.current?.focus(); }, [mode]);
  function close() { if (pending.current) return; request.current += 1; onClose(); }
  function switchMode() {
    if (pending.current) return;
    request.current += 1; setMode(value => value === 'signup' ? 'login' : 'signup');
    setPassword(''); setPasswordConfirm(''); setError('');
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (pending.current) return;
    if (mode === 'signup' && password !== passwordConfirm) { setError('비밀번호가 서로 달라요. 다시 확인해주세요.'); return; }
    pending.current = true; setBusy(true); setError('');
    const attempt = ++request.current;
    const current = () => mounted.current && attempt === request.current;
    try {
      const data = await api<{ me: Participant }>(mode === 'signup' ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify({ nickname: nickname.trim(), password, ...(mode === 'signup' ? { realName: realName.trim(), passwordConfirm, attendsParty } : {}) }) });
      if (current()) await onSuccess(data.me, mode);
    } catch (err) { if (current()) setError(err instanceof Error ? err.message : '가입 정보를 확인해주세요.'); }
    finally { pending.current = false; if (current()) setBusy(false); }
  }
  return <Modal title={mode === 'signup' ? '가입하기' : '로그인'} onClose={close} dismissible={!busy} className="home-auth-modal">
    {mode === 'signup' ? <p className="modal-intro">전체편지 장식에는 기본으로 닉네임이 표시돼요. 럭키드로우에는 실명이 표시돼요.</p> : null}
    <form onSubmit={submit} className="form-stack home-auth-form">
      {mode === 'signup' ? <label className="field"><span>실명</span><input ref={firstField} name="realName" value={realName} onChange={e => setRealName(e.target.value)} autoComplete="name" required maxLength={30} placeholder="비밀편지를 받을 이름" /></label> : null}
      <label className="field"><span>닉네임</span><input ref={mode === 'login' ? firstField : undefined} name="nickname" value={nickname} onChange={e => setNickname(e.target.value)} autoComplete="username" required maxLength={20} placeholder="트리에 표시될 닉네임" spellCheck={false} autoCapitalize="none" /></label>
      <label className="field"><span>비밀번호</span><input key={mode} name="password" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required /></label>
      {mode === 'signup' ? <label className="field"><span>비밀번호 확인</span><input name="passwordConfirm" type="password" value={passwordConfirm} onChange={e => setPasswordConfirm(e.target.value)} autoComplete="new-password" required /></label> : null}
      {mode === 'signup' ? <div>
        <label className="party-attendance"><input type="checkbox" name="attendsParty" checked={attendsParty} onChange={e => setAttendsParty(e.target.checked)} aria-describedby="party-draw-rule" />애뉴얼 파티에 참가해요</label>
        <p id="party-draw-rule" className="home-auth-help">파티 참가자 중 전체편지를 1통 이상 쓴 분이 공식 추첨에 참여해요.</p>
      </div> : null}
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <button className="btn btn-primary full-width" disabled={busy}>{busy ? '확인하고 있어요…' : mode === 'signup' ? '가입하기' : '로그인'}<ArrowRight size={16} /></button>
    </form>
    {mode === 'login' ? <p className="home-auth-help">비밀번호를 아직 설정하지 않은 기존 계정은 운영진에게 문의해주세요.</p> : <p className="home-auth-help">다른 사람과 같은 닉네임은 사용할 수 없어요.</p>}
    <button type="button" className="home-auth-switch" onClick={switchMode} disabled={busy}>{mode === 'signup' ? '이미 가입했다면 로그인' : '처음이라면 가입하기'}</button>
  </Modal>;
}

function PasswordSetupModal({ onSuccess, onLogout }: { onSuccess: () => void | Promise<void>; onLogout: () => Promise<boolean> }) {
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const request = useRef(0);
  const pending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current += 1; }; }, []);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (pending.current) return;
    if (password !== passwordConfirm) { setError('비밀번호가 서로 달라요. 다시 확인해주세요.'); return; }
    pending.current = true; setBusy(true); setError('');
    const attempt = ++request.current;
    const current = () => mounted.current && attempt === request.current;
    try {
      await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ password, passwordConfirm }) });
      if (current()) await onSuccess();
    } catch (err) { if (current()) setError(err instanceof Error ? err.message : '비밀번호를 설정하지 못했어요. 다시 시도해주세요.'); }
    finally { pending.current = false; if (current()) setBusy(false); }
  }
  async function leave() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    const attempt = ++request.current;
    const success = await onLogout();
    pending.current = false;
    if (mounted.current && attempt === request.current) { setBusy(false); if (!success) setError('나가기를 완료하지 못했어요. 다시 시도해주세요.'); }
  }
  return <Modal title="비밀번호 설정" onClose={() => {}} dismissible={false} className="home-auth-modal password-setup-modal">
    <p className="modal-intro">기존 계정에 사용할 비밀번호를 설정해주세요. 작성한 편지와 닉네임은 그대로 유지돼요.</p>
    <form onSubmit={submit} className="form-stack home-auth-form">
      <label className="field"><span>비밀번호</span><input name="password" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" required autoFocus /></label>
      <label className="field"><span>비밀번호 확인</span><input name="passwordConfirm" type="password" value={passwordConfirm} onChange={e => setPasswordConfirm(e.target.value)} autoComplete="new-password" required /></label>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <button className="btn btn-primary full-width" disabled={busy}>{busy ? '확인하고 있어요…' : '비밀번호 설정'}<ArrowRight size={16} /></button>
    </form>
    <button type="button" className="home-auth-switch" disabled={busy} onClick={() => { void leave(); }}>나가기</button>
  </Modal>;
}

function ComposeModal({ me, editing, canWrite, onClose, onSuccess }: { me: Participant; editing: Letter | null; canWrite: boolean; onClose: () => void; onSuccess: (secret: boolean) => void | Promise<void> }) {
  const submissionId = useRef<string | null>(null);
  const [body, setBody] = useState(editing?.body || '');
  const [ornament, setOrnament] = useState<Ornament>(editing?.ornament || 'bauble');
  const [secret, setSecret] = useState(Boolean(editing?.recipientId));
  const initiallyShowsRealName = editing?.recipientId === null && editing.showRealNameOnTree === true;
  const [showRealNameOnTree, setShowRealNameOnTree] = useState(initiallyShowsRealName);
  const [senderVisibility, setSenderVisibility] = useState<'anonymous' | 'named'>(editing?.senderVisibility === 'named' ? 'named' : 'anonymous');
  const [recipient, setRecipient] = useState<Person | null>(editing?.recipientId ? { id: editing.recipientId, name: editing.recipientName || '선택된 수신자' } : null);
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!secret || query.trim().length < 1 || recipient) { setPeople([]); return; }
    let ignore = false;
    const timer = setTimeout(() => { setSearching(true); void api<{ people: Person[] }>(`/api/people?q=${encodeURIComponent(query.trim())}`).then(data => { if (!ignore) setPeople(data.people); }).catch(err => { if (!ignore) setError(err.message); }).finally(() => { if (!ignore) setSearching(false); }); }, 250);
    return () => { ignore = true; clearTimeout(timer); };
  }, [query, secret, recipient]);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!canWrite || busy) return;
    if (secret && !recipient) { setError('편지를 받을 사람을 선택해주세요.'); return; }
    setBusy(true); setError('');
    try {
      const audience = secret ? { recipientId: recipient!.id, senderVisibility } : {
        recipientId: null, showRealNameOnTree: showRealNameOnTree !== initiallyShowsRealName ? showRealNameOnTree : undefined,
      };
      const requestId = editing ? undefined : (submissionId.current ??= crypto.randomUUID());
      await api(editing ? `/api/letters/${editing.id}` : '/api/letters', { method: editing ? 'PATCH' : 'POST', body: JSON.stringify({ requestId, body: body.trim(), ornament, ...audience }) });
      await onSuccess(secret);
    } catch (err) { setError(err instanceof Error ? err.message : '편지를 저장하지 못했어요. 다시 시도해주세요.'); }
    finally { setBusy(false); }
  }
  return <Modal title={editing ? '편지 수정' : '편지 쓰기'} onClose={onClose}>
    {!canWrite ? <div className="inline-notice"><LockKeyhole size={17} /><p>지금은 편지 작성이 닫혀 있어요.<br /><span>운영진이 작성을 열면 새 편지를 남기거나 수정할 수 있어요.</span></p></div> : null}
    <form onSubmit={submit} className="form-stack">
      <fieldset className="recipient-toggle"><legend className="sr-only">편지 받는 대상</legend><button type="button" aria-pressed={!secret} className={!secret ? 'selected' : ''} onClick={() => setSecret(false)}><Users size={15} />우리 모두에게</button><button type="button" aria-pressed={secret} className={secret ? 'selected' : ''} onClick={() => setSecret(true)}><LockKeyhole size={14} />한 사람에게</button></fieldset>
      {secret ? <div className="recipient-search">
        {recipient ? <div className="selected-person"><span><Check size={15} />{recipient.name} 님에게</span><button type="button" onClick={() => { setRecipient(null); setQuery(''); }}>다시 선택</button></div> : <>
          <label className="field"><span>받는 사람 찾기</span><input placeholder="실명으로 검색해주세요" value={query} onChange={e => { setQuery(e.target.value); setError(''); }} autoComplete="off" maxLength={30} /></label>
          {query.trim() ? <div className="people-results">{searching ? <p>찾고 있어요…</p> : people.length ? people.map(person => <button type="button" key={person.id} onClick={() => setRecipient(person)}>{person.name}<ChevronRight size={15} /></button>) : <p>등록된 이름이 없어요. 상대가 먼저 참여했는지 확인해주세요.</p>}</div> : null}
        </>}
        <fieldset className="sender-visibility"><legend>받는 사람에게 보일 이름</legend>
          <label className={`sender-option ${senderVisibility === 'anonymous' ? 'selected' : ''}`}><input type="radio" name="sender-visibility" value="anonymous" checked={senderVisibility === 'anonymous'} onChange={() => setSenderVisibility('anonymous')} aria-describedby="anonymous-sender-description" /><span><strong>익명 비밀편지</strong><span id="anonymous-sender-description">받는 사람에게 내 이름을 표시하지 않아요.</span></span></label>
          <label className={`sender-option ${senderVisibility === 'named' ? 'selected' : ''}`}><input type="radio" name="sender-visibility" value="named" checked={senderVisibility === 'named'} onChange={() => setSenderVisibility('named')} aria-describedby="named-sender-description" /><span><strong>이름 공개 비밀편지</strong><span id="named-sender-description">지정한 수신자에게 내 실명을 표시해요.</span></span></label>
        </fieldset>
      </div> : <label className={`sender-option${showRealNameOnTree ? ' selected' : ''}`}>
        <input type="checkbox" name="showRealNameOnTree" checked={showRealNameOnTree} disabled={!canWrite || busy}
          onChange={change => setShowRealNameOnTree(change.target.checked)} aria-labelledby="public-name-label" aria-describedby="public-name-preview" />
        <span><strong id="public-name-label">공개 장식에 실명도 표시</strong>
          <span id="public-name-preview" aria-live="polite">트리에 보일 이름 · {showRealNameOnTree ? ornamentAuthorText(me) : me.nickname}</span></span>
      </label>}
      <fieldset className="ornament-picker"><legend>장식 선택</legend><div>{ornamentKinds.map(kind => <button key={kind} type="button" className={ornament === kind ? 'selected' : ''} aria-pressed={ornament === kind} aria-label={ornamentNames[kind]} onClick={() => setOrnament(kind)}><OrnamentIcon kind={kind} /><span className="ornament-picker-label">{ornamentNames[kind]}</span>{ornament === kind ? <Check size={12} className="ornament-check" /> : null}</button>)}</div></fieldset>
      <label className="field letter-field"><span className="sr-only">편지 내용</span><textarea placeholder="전하고 싶은 말을 적어주세요" value={body} onChange={e => setBody(e.target.value)} required maxLength={500} rows={6} disabled={!canWrite} /><span className="character-count">{body.length} / 500</span></label>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <button className="btn btn-primary full-width" disabled={busy || !canWrite || !body.trim() || (secret && !recipient)}>{busy ? secret ? '비밀편지를 보내고 있어요…' : '트리에 걸고 있어요…' : editing ? '수정한 편지 저장' : secret ? '비밀편지 보내기' : '트리에 편지 걸기'}<ArrowRight size={16} /></button>
    </form>
  </Modal>;
}

function LettersModal({ mode, phase, writingOpen, readingOpen, expiresAt, onClose, onRead, onEdit, onDeleted }: { mode: 'mine' | 'inbox'; phase: EventView['phase']; writingOpen: boolean; readingOpen: boolean; expiresAt: string | null; onClose: () => void; onRead: (letter: Letter) => void; onEdit: (letter: Letter) => void; onDeleted: () => void }) {
  const [letters, setLetters] = useState<Letter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const deadline = expiresAt ? new Date(expiresAt).getTime() : null;
    const expired = () => deadline !== null && Date.now() >= deadline;
    const load = async () => {
      if (expired() || phase === 'expired' || (mode === 'inbox' && !readingOpen)) { setLetters([]); setLoading(false); return; }
      try {
        const data = await api<{ letters: Letter[] }>(`/api/letters?mode=${mode}`);
        if (active) { setLetters(expired() ? [] : data.letters); setError(''); }
      } catch (err) {
        if (active) { setLetters([]); setError(err instanceof Error ? err.message : '편지함을 열지 못했어요.'); }
      } finally { if (active) setLoading(false); }
    };
    void load();
    const interval = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_INTERVALS.letters);
    const focus = () => { void load(); };
    window.addEventListener('focus', focus);
    const expiryTimer = deadline === null ? null : setTimeout(() => { if (active) setLetters([]); }, Math.max(0, deadline - Date.now()));
    return () => { active = false; clearInterval(interval); if (expiryTimer) clearTimeout(expiryTimer); window.removeEventListener('focus', focus); };
  }, [mode, phase, readingOpen, expiresAt]);
  async function remove(id: string) {
    setDeleting(id); setError('');
    try { await api(`/api/letters/${id}`, { method: 'DELETE' }); setLetters(current => current.filter(letter => letter.id !== id)); setConfirm(null); onDeleted(); }
    catch (err) { setError(err instanceof Error ? err.message : '삭제하지 못했어요.'); }
    finally { setDeleting(null); }
  }
  return <Modal title={mode === 'mine' ? '내가 쓴 편지' : '받은 비밀편지'} onClose={onClose}><p className="modal-intro">{mode === 'mine' ? '내가 보낸 편지를 확인할 수 있어요. 작성이 열려 있는 동안 수정하거나 삭제할 수 있어요.' : '나에게 온 비밀편지예요. 이름 공개로 보낸 편지에는 작성자의 실명이 표시돼요.'}</p>{error ? <p className="error-text" role="alert">{error}</p> : null}{loading ? <p className="empty-state">편지함을 열고 있어요.</p> : letters.length ? <div className="letter-list">{letters.map(letter => <article className="letter-item" key={letter.id}><OrnamentIcon kind={letter.ornament} /><div className="letter-item-body"><span className="small-text muted">{letter.recipientId ? <><LockKeyhole size={11} />{mode === 'mine' ? `${letter.recipientName || '한 사람'} 님에게 · ${letter.senderVisibility === 'named' ? '이름 공개 비밀편지' : '익명 비밀편지'}` : letter.senderVisibility === 'named' && letter.senderName ? `${letter.senderName} 님이 보낸 비밀편지` : '익명 비밀편지'}</> : '우리 모두에게'}</span><button className="letter-preview" onClick={() => onRead(letter)}>{letter.body}</button>{mode === 'mine' && writingOpen && !letter.hidden ? <div className="letter-actions"><button onClick={() => onEdit(letter)}>수정</button><button onClick={() => setConfirm(letter.id)}>삭제</button>{confirm === letter.id ? <span className="delete-confirm">정말 삭제할까요?<button onClick={() => { void remove(letter.id); }} disabled={deleting === letter.id}>삭제하기</button><button onClick={() => setConfirm(null)}>취소</button></span> : null}</div> : null}</div></article>)}</div> : <div className="empty-state"><Mail size={27} /><p>{mode === 'inbox' && !readingOpen ? '아직 편지함이 잠겨 있어요.' : mode === 'mine' ? '아직 걸어둔 편지가 없어요.' : '아직 도착한 비밀편지가 없어요.'}</p><span>{mode === 'inbox' && !readingOpen ? '운영진이 열람을 열면 읽을 수 있어요.' : mode === 'mine' ? '편지 쓰기에서 새 편지를 작성할 수 있어요.' : '새 편지가 도착하면 여기에서 확인할 수 있어요.'}</span></div>}</Modal>;
}

function InfoModal({ onClose }: { onClose: () => void }) {
  return <Modal title="편지를 남기는 법" onClose={onClose}><div className="info-list">
    <div><PenLine size={19} /><p><strong>편지를 작성해서 장식을 달아요</strong><span>실명과 닉네임, 비밀번호로 가입한 뒤 편지를 작성해주세요. 작성이 열려 있는 동안 수정하거나 삭제할 수 있어요.</span></p></div>
    <div><Mail size={19} /><p><strong>전체편지와 비밀편지</strong><span>전체편지 장식에는 닉네임이 표시되고, 편지마다 실명을 함께 표시할 수 있어요. 비밀편지는 실명으로 수신자를 찾고, 익명으로 보낼지 내 실명을 표시할지 선택해요.</span></p></div>
    <div><Gift size={19} /><p><strong>럭키드로우 참여 방법</strong><span>파티 참가가 체크되고 전체편지가 1통 이상 트리에 남아 있으면 매번 공 하나로 참여해요. 한 번에 한 명을 뽑고, 당첨된 분도 다음 추첨에 다시 참여해요. 가상 추첨은 가입자 누구나 체험할 수 있어요.</span></p></div>
    <div><ShieldCheck size={19} /><p><strong>자료 보관</strong><span>편지는 공개 후 3일간 보관하며 이후 운영진이 삭제해요.</span></p></div>
  </div><button className="btn btn-primary full-width" onClick={onClose}>알겠어요<Check size={16} /></button></Modal>;
}
