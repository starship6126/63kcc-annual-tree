'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, Check, Download, Eye, EyeOff, KeyRound, LockKeyhole, RefreshCw, Ticket, Trophy } from 'lucide-react';
import type { Draw, EventView, Letter } from '../../lib/types';
import { api } from '../../components/api';
import { Modal, OrnamentIcon } from '../../components/ui';

interface AdminView { event: EventView; letters: Letter[]; participants: { id: string; nickname: string }[]; codeStats: { total: number; claimed: number; available: number } }
const emptyCodeStats = { total: 0, claimed: 0, available: 0 };
const expiredEvent = (value: EventView): EventView => ({ ...value, phase: 'expired', me: null, ornaments: [], draw: null, stats: { letters: 0, participants: 0, eligible: 0 } });
const phases = { upcoming: '작성 전', writing: '편지 작성 중', closed: '작성 마감', revealed: '편지 공개 중', expired: '열람 종료' };

export default function AdminPage() {
  const [view, setView] = useState<AdminView | null>(null);
  const [key, setKey] = useState('');
  const [initial, setInitial] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [count, setCount] = useState(50);
  const [codes, setCodes] = useState<string[]>([]);
  const [confirmReveal, setConfirmReveal] = useState(false);
  const expiryRef = useRef<string | null>(null);
  const expiredRef = useRef(false);
  const isExpired = useCallback(() => expiredRef.current || Boolean(expiryRef.current && Date.now() >= Date.parse(expiryRef.current)), []);
  const expire = useCallback(() => {
    expiredRef.current = true;
    setCodes([]); setConfirmReveal(false); setNotice('편지 열람이 종료됐어요.');
    setView(previous => previous ? { event: expiredEvent(previous.event), letters: [], participants: [], codeStats: emptyCodeStats } : previous);
  }, []);

  const load = useCallback(async (reportError = false) => {
    try {
      const next = await api<AdminView>('/api/admin');
      expiryRef.current = next.event.expiresAt ?? expiryRef.current;
      if (next.event.phase === 'expired' || isExpired()) {
        setView({ event: expiredEvent(next.event), letters: [], participants: [], codeStats: emptyCodeStats }); expire();
      } else setView(next);
    }
    catch (err) { if (view || reportError) setError(err instanceof Error ? err.message : '운영 정보를 불러오지 못했어요.'); }
    finally { setInitial(false); }
  }, [Boolean(view), expire, isExpired]);

  useEffect(() => { void load(); }, [load]);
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
  }, [view?.event.expiresAt, expire, isExpired]);
  useEffect(() => { if (view?.event.phase === 'expired') expire(); }, [view?.event.phase, expire]);
  useEffect(() => {
    if (!view) return;
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, [Boolean(view), load]);

  async function login(event: FormEvent) {
    event.preventDefault(); setBusy('login'); setError('');
    try { await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ key }) }); setKey(''); await load(true); }
    catch (err) { setError(err instanceof Error ? err.message : '관리자 키를 확인해주세요.'); }
    finally { setBusy(''); }
  }

  async function issueCodes() {
    if (isExpired()) { expire(); return; }
    setBusy('codes'); setError(''); setNotice('');
    try {
      const result = await api<{ codes: string[] }>('/api/admin/codes', { method: 'POST', body: JSON.stringify({ count }) });
      if (isExpired()) { expire(); return; }
      setCodes(previous => [...previous, ...result.codes]); setNotice(`${result.codes.length}개 코드를 미리 등록했어요. 이 화면을 닫기 전에 목록을 내려받아 주세요.`); await load();
    } catch (err) { setError(err instanceof Error ? err.message : '참여코드를 등록하지 못했어요.'); }
    finally { setBusy(''); }
  }

  function downloadCodes() {
    if (isExpired()) { expire(); return; }
    const content = ['63대 KCC 본부 애뉴얼파티 참여코드', '한 사람에게 하나씩 전달해주세요. 참여코드는 다시 표시되지 않습니다.', '', ...codes.map((code, index) => `${String(index + 1).padStart(2, '0')}. ${code}`)].join('\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'KCC-애뉴얼파티-참여코드.txt'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function reveal() {
    if (isExpired()) { expire(); return; }
    setBusy('reveal'); setError('');
    try { await api('/api/admin/reveal', { method: 'POST', body: '{}' }); if (isExpired()) { expire(); return; } setConfirmReveal(false); setNotice('편지가 공개됐어요. 지금부터 72시간 동안 읽을 수 있어요.'); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : '편지를 공개하지 못했어요.'); }
    finally { setBusy(''); }
  }

  async function draw() {
    if (isExpired()) { expire(); return; }
    setBusy('draw'); setError('');
    try {
      await api<{ draw: Draw }>('/api/admin/draw', { method: 'POST', body: '{}' });
      if (isExpired()) { expire(); return; }
      await load(); if (isExpired()) return; setNotice('추첨 결과를 저장했어요. 행사장 화면에서 장식이 내려오는 장면을 재생해주세요.');
    } catch (err) { setError(err instanceof Error ? err.message : '추첨을 진행하지 못했어요.'); }
    finally { setBusy(''); }
  }

  async function hide(letter: Letter) {
    if (isExpired()) { expire(); return; }
    setBusy(letter.id); setError('');
    try { await api(`/api/admin/letters/${letter.id}`, { method: 'PATCH', body: JSON.stringify({ hidden: !letter.hidden }) }); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : '편지 상태를 변경하지 못했어요.'); }
    finally { setBusy(''); }
  }

  if (initial) return <main className="admin-page"><div className="admin-wrap"><p className="quiet-copy" role="status">운영 화면을 준비하고 있어요.</p></div></main>;

  if (!view) return <main className="admin-page"><div className="admin-wrap admin-login">
    <Link href="/" className="back-link"><ArrowLeft size={17} /> 트리로 돌아가기</Link>
    <section className="glass-panel admin-card">
      <KeyRound size={26} className="gold-icon" />
      <p className="eyebrow">파티 운영</p><h1 className="section-title">파티 운영실</h1>
      <p className="quiet-copy">관리자 키로 운영 화면에 들어갈 수 있어요.</p>
      <form onSubmit={login} className="form-stack">
        <label htmlFor="admin-key">관리자 키</label>
        <input className="field" id="admin-key" type="password" autoComplete="current-password" required value={key} onChange={e => setKey(e.target.value)} placeholder="관리자 키를 입력해주세요" />
        {error ? <p className="error-text" role="alert">{error}</p> : null}
        <button className="btn btn-primary" disabled={Boolean(busy)}>{busy ? '확인하고 있어요…' : '운영 화면 열기'}<ArrowUpRight size={16} /></button>
      </form>
    </section>
  </div></main>;

  const event = view.event;
  return <main className="admin-page"><div className="admin-wrap">
    <header className="admin-header">
      <div><Link href="/" className="back-link"><ArrowLeft size={16} /> 편지 트리</Link><p className="eyebrow">63대 KCC 본부 애뉴얼파티</p><h1 className="section-title">파티 운영실</h1><p className="quiet-copy">2026. 12. 19. · 한국시간</p></div>
      <div className="admin-actions"><button className="btn btn-subtle" onClick={() => void load()} aria-label="운영 정보 새로고침"><RefreshCw size={16} /></button><Link href="/stage" className="btn btn-primary" target="_blank">행사장 화면<ArrowUpRight size={16} /></Link></div>
    </header>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    {notice ? <p className="notice-text" role="status"><Check size={15} />{notice}</p> : null}
    <div className="admin-stats glass-panel">
      <div><span>진행 상태</span><strong>{phases[event.phase]}</strong></div><div><span>참여한 사람</span><strong>{event.stats.participants}<small>명</small></strong></div><div><span>트리에 달린 편지</span><strong>{event.stats.letters}<small>장</small></strong></div><div><span>추첨 대상</span><strong>{event.stats.eligible}<small>명</small></strong></div>
    </div>
    <div className="admin-grid">
      <section className="glass-panel admin-card">
        <Ticket className="gold-icon" size={24} /><h2>참여코드 미리 준비</h2><p className="quiet-copy">행사 전에 필요한 개수만큼 랜덤 코드를 등록하고, 목록을 내려받아 한 사람에게 하나씩 전달해주세요. 등록된 코드로만 입장할 수 있어요.</p>
        <dl className="admin-code-stats" aria-label="참여코드 등록 현황"><div><dt>등록</dt><dd>{view.codeStats.total}<span>개</span></dd></div><div><dt>사용 중</dt><dd>{view.codeStats.claimed}<span>개</span></dd></div><div><dt>미사용</dt><dd>{view.codeStats.available}<span>개</span></dd></div></dl>
        <label className="small-copy" htmlFor="code-count">새로 등록할 개수</label><div className="admin-actions"><input className="field count-field" id="code-count" type="number" min={1} max={100} value={count} onChange={e => setCount(Number(e.target.value))} /><button className="btn btn-primary" disabled={Boolean(busy) || event.phase === 'expired' || count < 1 || count > 100 || !Number.isInteger(count)} onClick={() => void issueCodes()}>{busy === 'codes' ? '등록 중…' : '랜덤 코드 등록'}</button></div>
        <p className="small-copy">생성과 동시에 저장돼요. 실명과 익명 닉네임은 참여자가 처음 입장할 때 등록해요. 이 코드는 재입장에도 사용하니 개인별로 보관해주세요.</p>
        {codes.length ? <div className="issued-codes"><div className="admin-actions"><strong>이번 화면에서 등록한 코드 {codes.length}개</strong><button className="btn btn-subtle" onClick={downloadCodes}><Download size={15} />목록 내려받기</button></div><div className="code-list">{codes.map(code => <code key={code}>{code}</code>)}</div><p className="small-copy">이 화면을 닫거나 새로고침하면 원문 목록을 다시 볼 수 없어요. 먼저 내려받아 안전하게 보관해주세요.</p></div> : null}
      </section>
      <section className="glass-panel admin-card">
        <LockKeyhole className="gold-icon" size={24} /><h2>편지 공개</h2><p className="quiet-copy">22시에 작성이 마감돼요. 공개하면 전체편지는 모두에게, 비밀편지는 받는 사람에게만 열려요.</p>
        {event.revealedAt ? <p className="small-copy">공개 시각 {new Date(event.revealedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}<br />열람 종료 {event.expiresAt ? new Date(event.expiresAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '—'}</p> : null}
        <button className="btn btn-primary" disabled={Boolean(busy) || event.phase !== 'closed'} onClick={() => setConfirmReveal(true)}><Eye size={17} />{event.revealedAt ? '공개 완료' : '편지 함께 열기'}</button>
      </section>
      <section className="glass-panel admin-card">
        <Trophy className="gold-icon" size={24} /><h2>럭키드로우</h2><p className="quiet-copy">편지를 쓴 사람마다 장식 하나가 참여해요. 2등 당첨자 3명을 중복 없이 뽑아요.</p>
        {event.draw ? <><div className="winner-names">{event.draw.winners.map(winner => <span key={winner.id}>{winner.nickname}</span>)}</div><Link href="/stage?draw=1" className="btn btn-primary" target="_blank">추첨 장면 재생<ArrowUpRight size={16} /></Link></> : <button className="btn btn-primary" disabled={Boolean(busy) || event.phase !== 'revealed' || event.stats.eligible < 3} onClick={() => void draw()}>{busy === 'draw' ? '추첨하고 있어요…' : '2등 당첨자 3명 뽑기'}<Trophy size={16} /></button>}
        <p className="small-copy">결과는 한 번 저장되며, 장면을 다시 재생해도 당첨자는 같아요.</p>
      </section>
      <section className="glass-panel admin-card"><h2>참여 닉네임</h2><p className="quiet-copy">실명과 편지 작성자의 연결정보는 표시하지 않아요.</p><div className="nickname-list">{view.participants.length ? view.participants.map(person => <span key={person.id}>{person.nickname}</span>) : <p className="small-copy">{event.phase === 'expired' ? '열람 종료로 참여정보가 삭제됐어요.' : '첫 참여자를 기다리고 있어요.'}</p>}</div></section>
    </div>
    <section className="glass-panel admin-card moderation-card"><div className="admin-actions"><div><h2>편지 관리</h2><p className="quiet-copy">현장 요청이 있으면 해당 편지를 숨길 수 있어요. 비밀편지 본문은 표시하지 않아요.</p></div></div>
      {view.letters.length ? <div className="moderation-list">{view.letters.map(letter => <article className={`letter-item ${letter.hidden ? 'is-hidden' : ''}`} key={letter.id}><OrnamentIcon kind={letter.ornament} /><div><span className="small-copy">{letter.recipientId ? '비밀편지' : '전체편지'} · {new Date(letter.createdAt).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' })}</span><p>{letter.recipientId ? '받는 사람만 읽을 수 있는 편지예요.' : letter.body || '편지가 공개되면 내용을 확인할 수 있어요.'}</p><code className="small-copy">{letter.id}</code></div><button className="btn btn-subtle" disabled={Boolean(busy)} onClick={() => void hide(letter)}>{letter.hidden ? <Eye size={16} /> : <EyeOff size={16} />}{letter.hidden ? '다시 표시' : '숨기기'}</button></article>)}</div> : <p className="quiet-copy empty-copy">{event.phase === 'expired' ? '열람 종료로 편지가 삭제됐어요.' : '아직 도착한 편지가 없어요.'}</p>}
    </section>
    <p className="small-copy admin-footnote">공개 후 72시간이 지나면 열람을 닫고 편지와 참여정보를 삭제해요.</p>
  </div>
  {confirmReveal ? <Modal title="모두의 편지를 열까요?" onClose={() => setConfirmReveal(false)}><p className="quiet-copy">지금부터 전체편지를 함께 읽을 수 있어요. 비밀편지는 지정한 수신자에게만 공개돼요.</p><div className="admin-actions"><button className="btn btn-subtle" onClick={() => setConfirmReveal(false)}>돌아가기</button><button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => void reveal()}>{busy === 'reveal' ? '공개 중…' : '지금 공개하기'}</button></div></Modal> : null}
  </main>;
}
