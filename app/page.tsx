'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Check, ChevronRight, Gift, LockKeyhole, LogOut, Mail, PenLine, ShieldCheck, Users } from 'lucide-react';
import type { EventView, Letter, Ornament, Participant, Person } from '../lib/types';
import { api, ApiError } from '../components/api';
import DrawScreen from '../components/DrawScreen';
import { photoOrnamentPosition } from '../components/photo-ornament-layout';
import StageOrnament from '../components/StageOrnament';
import StageAtmosphere from '../components/StageAtmosphere';
import HomeSceneMenu from '../components/HomeSceneMenu';
import { SceneSnow, useSceneSnow } from '../components/SceneSnow';
import { getTreePage } from '../lib/tree-pages';
import './home.css';
import { Modal, OrnamentIcon, ornamentKinds, ornamentNames } from '../components/ui';

type Panel = 'join' | 'compose' | 'mine' | 'inbox' | 'letter' | 'draw' | 'info' | null;
const phaseText = { upcoming: '편지 작성을 준비하고 있어요', writing: '지금 마음을 남길 수 있어요', closed: '편지 작성이 잠시 닫혀 있어요', revealed: '우리의 편지가 열렸어요', expired: '행사 자료가 삭제됐어요' };

export default function Home() {
  const [event, setEvent] = useState<EventView | null>(null);
  const [treeIndex, setTreeIndex] = useState(0);
  const [snow, setSnow] = useSceneSnow();
  const [panel, setPanel] = useState<Panel>(null);
  const [selected, setSelected] = useState<Letter | null>(null);
  const [editing, setEditing] = useState<Letter | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const viewRef = useRef<EventView | null>(null);
  const selectedRef = useRef<Letter | null>(null);
  const selectedOwnRef = useRef(false);
  const authGeneration = useRef(0);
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
    setPanel(null); setSelected(null); setEditing(null); selectedRef.current = null; setTreeIndex(0);
    if (viewRef.current) {
      const expired: EventView = { ...viewRef.current, phase: 'expired', writingOpen: false, readingOpen: false, me: null, inboxCount: 0, ornaments: [], draw: null, stats: { letters: 0, participants: 0, eligible: 0 } };
      viewRef.current = expired; setEvent(expired);
    }
  }, []);
  const refresh = useCallback(async () => {
    const generation = authGeneration.current;
    try {
      const next = await api<EventView>('/api/event');
      if (generation !== authGeneration.current) return;
      const expired = next.phase === 'expired' || viewRef.current?.phase === 'expired' || Boolean(next.expiresAt && Date.now() >= new Date(next.expiresAt).getTime());
      if (viewRef.current?.me?.id !== next.me?.id) {
        setTreeIndex(0); setSelected(null); selectedRef.current = null; setEditing(null);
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
    } catch (err) { if (generation === authGeneration.current) setError(err instanceof Error ? err.message : '연결을 확인해주세요.'); }
  }, [expireView]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 20000);
    const focus = () => { void refresh(); };
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [refresh]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(timer); }, [notice]);
  const open = (target: Panel) => { setEditing(null); setPanel((target === 'compose' || target === 'mine' || target === 'inbox') && !event?.me ? 'join' : target); };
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
  const treePage = getTreePage(event?.ornaments ?? [], treeIndex);
  const selectedNickname = selected?.recipientId === null ? event?.ornaments.find(ornament => ornament.id === selected.id)?.nickname : undefined;
  const writingOpen = event?.writingOpen ?? false;
  const readingOpen = event?.readingOpen ?? false;
  useEffect(() => {
    if (!event || event.me) return;
    setSelected(null); selectedRef.current = null; setEditing(null);
    setPanel(value => value === 'join' ? value : null);
  }, [event?.me?.id, Boolean(event)]);
  async function logout() {
    const generation = ++authGeneration.current;
    try {
      await api('/api/auth', { method: 'DELETE' });
      if (generation !== authGeneration.current) return;
      authGeneration.current += 1;
      setPanel(null); setSelected(null); selectedRef.current = null; setEditing(null); setNotice('');
      if (viewRef.current) {
        const next = { ...viewRef.current, me: null, inboxCount: 0 };
        viewRef.current = next; setEvent(next);
      }
      void refresh();
    } catch (err) { setNotice(err instanceof Error ? err.message : '나가기를 완료하지 못했어요. 다시 시도해주세요.'); }
  }
  const brand = <span>KCC <span className="brand-year">63대 본부</span></span>;
  if (isParticipant && panel === 'draw' && event?.draw) return <DrawScreen draw={event.draw} onBack={() => setPanel(null)} />;
  return <main className={`home-page photo-home ${isParticipant ? 'home-participant' : 'home-entry'}`}>
    {isParticipant ? <a href="#main-content" className="skip-link">본문으로 건너뛰기</a> : null}
    <header className="site-header">
      {isParticipant ? <Link href="/" className="brand" aria-label="KCC 편지 트리 홈">{brand}</Link> : <div className="brand entry-brand">{brand}</div>}
      {isParticipant ? <><nav className="header-nav" aria-label="편지 메뉴">
        <button onClick={() => open('mine')}><Mail size={16} /><span>내 편지</span></button>
        <button className="inbox-nav" onClick={() => open('inbox')} aria-label={`받은 편지 ${inboxCount}개`}><LockKeyhole size={16} /><span>받은 편지</span>{inboxCount > 0 ? <span className="inbox-count" data-inbox-count={inboxCount} aria-hidden="true">{inboxCount}</span> : null}</button>
        <button data-draw-trigger onClick={() => setPanel('draw')} className="draw-nav" disabled={!event?.draw} title={!event?.draw ? '운영진이 실제 추첨을 시작하면 볼 수 있어요.' : '실제 럭키드로우 보기'}><Gift size={16} /><span>럭키드로우</span></button>
      </nav>
      <button className="header-join" aria-label={`${event?.me?.nickname} 계정에서 나가기`} onClick={() => { void logout(); }}><span>{event?.me?.nickname}</span><LogOut size={14} /></button></> : null}
    </header>

    <section className="winter-scene" id="main-content" aria-labelledby="event-title">
      <div className="scene-art" aria-hidden="true"><img src="/winter-tree-stage-photo.webp" alt="" width="2560" height="1440" fetchPriority="high" /></div>
      <StageAtmosphere />
      <div className="scene-shade" aria-hidden="true" />
      <SceneSnow enabled={snow} />
      <div className="hero-heading">
        <p className="event-host">63대 KCC 본부</p>
        <h1 id="event-title">애뉴얼파티</h1>
      </div>
      {isParticipant ? <>
        <div className="photo-tree-frame" aria-label="편지 트리"><div className="photo-tree-ornaments">
          {treePage.items.map((ornament, index) => <button key={ornament.id} className="tree-ornament photo-tree-ornament" style={photoOrnamentPosition(index, treePage.items.length, ornament.id)} title={ornament.nickname} onClick={() => { void read(ornament.id); }} aria-label={`${ornament.nickname ? `${ornament.nickname} 님의 ` : ''}${ornamentNames[ornament.ornament]} 편지 열기`}><StageOrnament kind={ornament.ornament} />{ornament.nickname ? <span className="photo-ornament-label" aria-hidden="true">{ornament.nickname}</span> : null}</button>)}
        </div></div>
        <div className="hero-bottom">
          <div className={`phase-pill ${phase === 'writing' || phase === 'revealed' ? 'phase-live' : ''}`}><span />{phaseText[phase]}</div>
          <div className="heart-count">{event ? <><strong>{event.stats.letters}</strong>개의 장식</> : '편지를 모으고 있어요'}</div>
          <button className="write-button" onClick={() => open('compose')} disabled={phase === 'expired'}><PenLine size={18} />{phase === 'expired' ? '편지함이 닫혔어요' : '편지 쓰기'}<ArrowRight size={18} /></button>
          <p className="reveal-note"><LockKeyhole size={12} />{readingOpen ? '운영진이 편지 열람을 열었어요' : '운영진이 열람을 열면 편지를 읽을 수 있어요'}</p>
          {error ? <p className="connection-note" role="status">{error}<button onClick={() => { void refresh(); }}>다시 연결</button></p> : null}
        </div>
      </> : <div className="entry-action">
        <button className="participate-button" onClick={() => setPanel('join')} disabled={phase === 'expired'}>참여하기<ArrowRight size={18} /></button>
        {phase === 'expired' ? <p className="entry-note">편지 열람이 종료됐어요</p> : null}
        {error ? <p className="entry-note entry-error" role="status">{error}</p> : null}
      </div>}
    </section>

    {isParticipant ? <HomeSceneMenu isAdmin={event?.isAdmin ?? false} snow={snow} onSnowChange={setSnow} onInfo={() => setPanel('info')} treePage={{ index: treePage.index, totalPages: treePage.totalPages, onChange: setTreeIndex }} /> : null}
    {notice ? <div className="toast" role="status">{notice}</div> : null}
    {panel === 'join' ? <JoinModal onClose={() => setPanel(null)} onSuccess={async me => { authGeneration.current += 1; if (viewRef.current && viewRef.current.phase !== 'expired') { const next = { ...viewRef.current, me, inboxCount: 0 }; viewRef.current = next; setEvent(next); } setPanel(null); setNotice('우리의 트리에 오신 걸 환영해요.'); await refresh(); }} /> : null}
    {isParticipant && panel === 'compose' ? <ComposeModal editing={editing} canWrite={writingOpen} onClose={() => setPanel(null)} onSuccess={async secret => { setPanel(null); await refresh(); setNotice(editing ? '편지를 고쳤어요.' : secret ? '비밀편지를 보냈어요.' : '트리에 마음 하나를 걸었어요.'); }} /> : null}
    {isParticipant && (panel === 'mine' || panel === 'inbox') ? <LettersModal mode={panel} phase={phase} writingOpen={writingOpen} readingOpen={readingOpen} expiresAt={event?.expiresAt ?? null} onClose={() => { privateValidationEpoch.current += 1; setPanel(null); }} onRead={letter => { void read(letter.id, panel === 'mine'); }} onEdit={letter => { setEditing(letter); setPanel('compose'); }} onDeleted={() => { void refresh(); }} /> : null}
    {isParticipant && panel === 'letter' && selected ? <Modal title={selected.recipientId ? '비밀편지' : '트리에 도착한 마음'} onClose={() => { privateValidationEpoch.current += 1; selectedRef.current = null; setSelected(null); setPanel(null); }}><div className="letter-paper"><OrnamentIcon kind={selected.ornament} /><span className="letter-to">{selected.recipientId ? '지정한 수신자에게 전하는 편지' : '우리 모두에게'}</span><p>{selected.body}</p><span className="letter-signature">{selected.recipientId && selected.senderVisibility === 'named' && selected.senderName ? `마음을 담아, ${selected.senderName}` : selectedNickname ? `마음을 담아, ${selectedNickname}` : '마음을 담아, 익명의 누군가가'}</span></div></Modal> : null}
    {isParticipant && panel === 'info' ? <InfoModal onClose={() => setPanel(null)} /> : null}
  </main>;
}

function JoinModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: (me: Participant) => void | Promise<void> }) {
  const [register, setRegister] = useState(false);
  const [code, setCode] = useState('');
  const [realName, setRealName] = useState('');
  const [nickname, setNickname] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { const data = await api<{ me: Participant; needsRegistration?: boolean }>('/api/auth', { method: 'POST', body: JSON.stringify({ code: code.trim(), ...(register ? { realName: realName.trim(), nickname: nickname.trim() } : {}) }) }); if (data.needsRegistration) setRegister(true); else await onSuccess(data.me); }
    catch (err) { setError(err instanceof Error ? err.message : '참여코드를 확인해주세요.'); }
    finally { setBusy(false); }
  }
  return <Modal title={register ? '참여 이름 등록' : '트리에 참여하기'} onClose={onClose}>{register ? <p className="modal-intro">전체편지 장식에는 닉네임이, 럭키드로우에는 실명이 표시돼요. 비밀편지는 익명과 이름 공개 중 선택할 수 있어요.</p> : null}<form onSubmit={submit} className="form-stack"><label className="field"><span>개인 참여코드</span><input autoFocus autoComplete="off" value={code} onChange={e => { setCode(e.target.value); setRegister(false); }} required maxLength={100} placeholder="참여코드 입력" spellCheck={false} /></label>{register ? <><label className="field"><span>실명</span><input autoFocus value={realName} onChange={e => setRealName(e.target.value)} autoComplete="name" required minLength={2} maxLength={30} placeholder="비밀편지를 받을 이름" /></label><label className="field"><span>익명 닉네임</span><input value={nickname} onChange={e => setNickname(e.target.value)} autoComplete="off" required minLength={2} maxLength={20} placeholder="트리에 표시될 닉네임" /></label><p className="small-text muted">다른 사람과 같은 닉네임은 사용할 수 없어요.</p></> : null}{error ? <p className="error-text" role="alert">{error}</p> : null}<button className="btn btn-primary full-width" disabled={busy}>{busy ? '확인하고 있어요…' : register ? '함께하기' : '참여코드 확인'}<ArrowRight size={16} /></button></form></Modal>;
}

function ComposeModal({ editing, canWrite, onClose, onSuccess }: { editing: Letter | null; canWrite: boolean; onClose: () => void; onSuccess: (secret: boolean) => void | Promise<void> }) {
  const [body, setBody] = useState(editing?.body || '');
  const [ornament, setOrnament] = useState<Ornament>(editing?.ornament || 'bauble');
  const [secret, setSecret] = useState(Boolean(editing?.recipientId));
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
    event.preventDefault(); if (!canWrite) return;
    if (secret && !recipient) { setError('편지를 받을 사람을 선택해주세요.'); return; }
    setBusy(true); setError('');
    try {
      await api(editing ? `/api/letters/${editing.id}` : '/api/letters', { method: editing ? 'PATCH' : 'POST', body: JSON.stringify({ body: body.trim(), ornament, recipientId: secret ? recipient?.id : null, senderVisibility: secret ? senderVisibility : 'anonymous' }) });
      await onSuccess(secret);
    } catch (err) { setError(err instanceof Error ? err.message : '편지를 저장하지 못했어요. 다시 시도해주세요.'); }
    finally { setBusy(false); }
  }
  return <Modal title={editing ? '편지 수정' : '편지 쓰기'} onClose={onClose}>
    <p className="modal-intro">말하지 못했던 고마움도, 작은 응원도 좋아요.</p>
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
          <label className={`sender-option ${senderVisibility === 'named' ? 'selected' : ''}`}><input type="radio" name="sender-visibility" value="named" checked={senderVisibility === 'named'} onChange={() => setSenderVisibility('named')} aria-describedby="named-sender-description" /><span><strong>이름 공개 비밀편지</strong><span id="named-sender-description">지정한 수신자에게 가입할 때 등록한 내 실명을 표시해요.</span></span></label>
        </fieldset>
      </div> : null}
      <fieldset className="ornament-picker"><legend>마음을 담을 장식</legend><div>{ornamentKinds.map(kind => <button key={kind} type="button" className={ornament === kind ? 'selected' : ''} aria-pressed={ornament === kind} aria-label={ornamentNames[kind]} onClick={() => setOrnament(kind)}><OrnamentIcon kind={kind} />{ornament === kind ? <Check size={12} className="ornament-check" /> : null}</button>)}</div></fieldset>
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
    const interval = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15000);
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
  return <Modal title={mode === 'mine' ? '내가 쓴 편지' : '받은 비밀편지'} onClose={onClose}><p className="modal-intro">{mode === 'mine' ? '여러 장을 써도 추첨 기회는 한 번. 마음은 얼마든지 남겨주세요.' : '나에게 온 비밀편지예요. 이름 공개로 보낸 편지에는 작성자의 실명이 표시돼요.'}</p>{error ? <p className="error-text" role="alert">{error}</p> : null}{loading ? <p className="empty-state">편지함을 열고 있어요.</p> : letters.length ? <div className="letter-list">{letters.map(letter => <article className="letter-item" key={letter.id}><OrnamentIcon kind={letter.ornament} /><div className="letter-item-body"><span className="small-text muted">{letter.recipientId ? <><LockKeyhole size={11} />{mode === 'mine' ? `${letter.recipientName || '한 사람'} 님에게 · ${letter.senderVisibility === 'named' ? '이름 공개 비밀편지' : '익명 비밀편지'}` : letter.senderVisibility === 'named' && letter.senderName ? `${letter.senderName} 님이 보낸 비밀편지` : '익명 비밀편지'}</> : '우리 모두에게'}</span><button className="letter-preview" onClick={() => onRead(letter)}>{letter.body}</button>{mode === 'mine' && writingOpen && !letter.hidden ? <div className="letter-actions"><button onClick={() => onEdit(letter)}>수정</button><button onClick={() => setConfirm(letter.id)}>삭제</button>{confirm === letter.id ? <span className="delete-confirm">정말 삭제할까요?<button onClick={() => { void remove(letter.id); }} disabled={deleting === letter.id}>삭제하기</button><button onClick={() => setConfirm(null)}>취소</button></span> : null}</div> : null}</div></article>)}</div> : <div className="empty-state"><Mail size={27} /><p>{mode === 'inbox' && !readingOpen ? '아직 편지함이 잠겨 있어요.' : mode === 'mine' ? '아직 걸어둔 편지가 없어요.' : '아직 도착한 비밀편지가 없어요.'}</p><span>{mode === 'inbox' && !readingOpen ? '운영진이 열람을 열면 읽을 수 있어요.' : '작은 마음 하나가 따뜻한 밤을 만들어요.'}</span></div>}</Modal>;
}

function InfoModal({ onClose }: { onClose: () => void }) {
  return <Modal title="이용 안내" onClose={onClose}><div className="info-list"><div><PenLine size={19} /><p><strong>운영진이 편지함을 열어요</strong><span>작성이 열려 있을 때 마음을 남기거나 수정할 수 있어요.</span></p></div><div><Mail size={19} /><p><strong>모두에게, 또는 한 사람에게</strong><span>전체편지 장식에는 실명 대신 닉네임이 표시돼요. 비밀편지는 실명으로 수신자를 찾고, 익명으로 보낼지 내 실명을 표시할지 선택해요.</span></p></div><div><Gift size={19} /><p><strong>한 사람, 하나의 행운</strong><span>편지를 한 장 이상 제출하면 실명으로 추첨에 참여해요. 1인 1개의 장식으로 2등 3명을 뽑아요.</span></p></div><div><ShieldCheck size={19} /><p><strong>참여정보와 자료 관리</strong><span>실명·닉네임·참여코드 사용정보는 운영진이 관리해요. 작성·열람을 직접 열고 닫고, 행사 종료 후 자료를 삭제해요.</span></p></div></div><button className="btn btn-primary full-width" onClick={onClose}>알겠어요<Check size={16} /></button></Modal>;
}
