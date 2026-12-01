'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, Check, Download, Eye, EyeOff, KeyRound, LockKeyhole, PenLine, RefreshCw, Ticket, Trash2, Trophy } from 'lucide-react';
import type { Draw, EventView, Letter } from '../../lib/types';
import { drawTicketName } from '../../lib/draw-identity';
import { api, ApiError } from '../../components/api';
import { Modal, OrnamentIcon } from '../../components/ui';
import DrawScreen from '../../components/DrawScreen';
import { demoDraw } from '../../components/demo-draw';

type AdminEvent = EventView & { writingOpen: boolean; readingOpen: boolean };
interface CodeRecord { id: string; code: string | null; used: boolean; realName: string | null; nickname: string | null; createdAt: string | null; legacy: boolean }
interface AdminParticipant { id: string; nickname: string; realName: string }
interface AdminView {
  event: AdminEvent;
  letters: Letter[];
  participants: AdminParticipant[];
  codeStats: { total: number; claimed: number; available: number };
  participationCodes: CodeRecord[];
}
const DELETE_PHRASE = '전체 자료 삭제';
const emptyStats = { total: 0, claimed: 0, available: 0 };
const privateLetterRoute = (letter: Letter) => `${letter.senderName?.trim() || '이름 정보 없음'} → ${letter.recipientName?.trim() || '이름 정보 없음'}`;

export default function AdminPage() {
  const [view, setView] = useState<AdminView | null>(null);
  const [key, setKey] = useState('');
  const [initial, setInitial] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [count, setCount] = useState(50);
  const [confirmReading, setConfirmReading] = useState(false);
  const [confirmUnused, setConfirmUnused] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState('');
  const [demoOpen, setDemoOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewLetter, setPreviewLetter] = useState<Letter | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [participantToDelete, setParticipantToDelete] = useState<AdminParticipant | null>(null);
  const [participantDeleteError, setParticipantDeleteError] = useState('');
  const participantDeleteRef = useRef<AdminParticipant | null>(null);
  const participantDeleteRequest = useRef(0);
  const previewRequest = useRef(0);
  const previewRef = useRef<{ id: string; request: number } | null>(null);
  const viewRef = useRef<AdminView | null>(null);
  const generation = useRef(0);
  const requestSequence = useRef(0);
  const appliedSequence = useRef(0);

  const closePreview = useCallback(() => {
    previewRequest.current += 1; previewRef.current = null;
    setPreviewId(null); setPreviewLetter(null); setPreviewLoading(false); setPreviewError('');
  }, []);

  const closeParticipantDelete = useCallback(() => {
    participantDeleteRequest.current += 1; participantDeleteRef.current = null;
    setParticipantToDelete(null); setParticipantDeleteError('');
  }, []);

  const clearOnAuthError = useCallback((err: unknown) => {
    if (!(err instanceof ApiError) || (err.status !== 401 && err.status !== 403)) return false;
    generation.current += 1;
    appliedSequence.current = requestSequence.current;
    viewRef.current = null; setView(null); setDemoOpen(false);
    setConfirmReading(false); setConfirmUnused(false); setConfirmAll(false);
    setDeletePhrase(''); setNotice(''); setKey(''); closePreview(); closeParticipantDelete();
    setError('관리자 인증을 다시 확인해주세요.');
    return true;
  }, [closePreview, closeParticipantDelete]);

  const load = useCallback(async (reportError = false) => {
    const currentGeneration = generation.current;
    const request = ++requestSequence.current;
    try {
      const next = await api<AdminView>('/api/admin');
      if (currentGeneration !== generation.current || request < appliedSequence.current) return;
      appliedSequence.current = request;
      const activePreview = previewRef.current;
      if (next.event.phase === 'expired' || (activePreview && !next.letters.some(letter => letter.id === activePreview.id))) closePreview();
      const activeParticipantDelete = participantDeleteRef.current;
      if (next.event.phase === 'expired' || (activeParticipantDelete && !next.participants.some(person => person.id === activeParticipantDelete.id))) closeParticipantDelete();
      const sanitized: AdminView = next.event.phase === 'expired'
        ? { ...next, event: { ...next.event, writingOpen: false, readingOpen: false, me: null, inboxCount: 0, draw: null, ornaments: [], stats: { letters: 0, participants: 0, eligible: 0 } }, letters: [], participants: [], participationCodes: [], codeStats: emptyStats }
        : next;
      viewRef.current = sanitized; setView(sanitized);
    } catch (err) {
      if (currentGeneration !== generation.current || request < appliedSequence.current) return;
      if (clearOnAuthError(err)) return;
      if (viewRef.current || reportError) setError(err instanceof Error ? err.message : '운영 정보를 불러오지 못했어요.');
    } finally { setInitial(false); }
  }, [clearOnAuthError, closePreview, closeParticipantDelete]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!view) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15000);
    const focus = () => { void load(); };
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [Boolean(view), load]);

  async function login(event: FormEvent) {
    event.preventDefault(); setBusy('login'); setError('');
    try { await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ key }) }); generation.current += 1; setKey(''); await load(true); }
    catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '관리자 키를 확인해주세요.'); }
    finally { setBusy(''); }
  }
  async function issueCodes() {
    setBusy('codes'); setError(''); setNotice('');
    try {
      const result = await api<{ codes: string[] }>('/api/admin/codes', { method: 'POST', body: JSON.stringify({ count }) });
      generation.current += 1;
      setNotice(`${result.codes.length}개 코드를 등록했어요. 새로고침 후에도 아래 전체 목록에서 다시 확인할 수 있어요.`);
      await load(true);
    } catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '참여코드를 등록하지 못했어요.'); }
    finally { setBusy(''); }
  }
  function downloadCodes() {
    if (!view) return;
    const rows = view.participationCodes.map((record, index) => {
      const code = record.code ?? '이전 코드 · 원문 없음';
      const owner = record.used ? `${record.realName ?? '실명 정보 없음'} / ${record.nickname ?? '닉네임 정보 없음'}` : '미사용';
      return `${String(index + 1).padStart(2, '0')}. ${code} · ${record.used ? '사용 중' : '미사용'} · ${owner}`;
    });
    const content = ['63대 KCC 본부 애뉴얼파티 참여코드 현황', '한 사람에게 코드 하나씩 전달해주세요. 코드는 재입장에도 사용합니다.', '이전 방식으로 저장한 코드는 원문을 복원할 수 없습니다.', '', ...rows].join('\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'KCC-참여코드-전체현황.txt'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function settings(field: 'writingOpen' | 'readingOpen', value: boolean) {
    setBusy(field); setError('');
    try {
      await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ [field]: value }) });
      generation.current += 1; setConfirmReading(false);
      setNotice(field === 'writingOpen' ? (value ? '편지 작성을 열었어요.' : '편지 작성을 닫았어요.') : (value ? '편지 작성을 마감하고 열람을 열었어요.' : '편지 열람을 닫았어요.'));
      await load(true);
    } catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '운영 상태를 변경하지 못했어요.'); }
    finally { setBusy(''); }
  }
  async function removeUnusedCodes() {
    setBusy('unused'); setError('');
    try {
      const result = await api<{ deleted: number; protected: number }>('/api/admin/codes', { method: 'DELETE', body: '{}' });
      generation.current += 1; setConfirmUnused(false);
      setNotice(`미사용 코드 ${result.deleted}개를 삭제했어요. 사용 중인 ${result.protected}개는 보존했어요.`);
      await load(true);
    } catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '미사용 코드를 삭제하지 못했어요.'); }
    finally { setBusy(''); }
  }
  async function removeAllData(event: FormEvent) {
    event.preventDefault();
    if (deletePhrase !== DELETE_PHRASE) return;
    setBusy('all-data'); setError('');
    try {
      await api('/api/admin/data', { method: 'DELETE', body: JSON.stringify({ confirm: DELETE_PHRASE }) });
      generation.current += 1; closePreview(); closeParticipantDelete();
      const previous = viewRef.current;
      if (previous) {
        const cleared: AdminView = { event: { ...previous.event, phase: 'expired', writingOpen: false, readingOpen: false, expiresAt: null, me: null, inboxCount: 0, draw: null, ornaments: [], stats: { letters: 0, participants: 0, eligible: 0 } }, letters: [], participants: [], participationCodes: [], codeStats: emptyStats };
        viewRef.current = cleared; setView(cleared);
      }
      setConfirmAll(false); setDeletePhrase(''); setConfirmReading(false); setConfirmUnused(false);
      setNotice('전체 자료를 삭제하고 행사 운영을 종료했어요.'); await load(true);
    } catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '전체 자료를 삭제하지 못했어요.'); }
    finally { setBusy(''); }
  }
  function confirmParticipantDeletion(person: AdminParticipant) {
    if (busy || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    closePreview(); participantDeleteRequest.current += 1;
    participantDeleteRef.current = person; setParticipantToDelete(person); setParticipantDeleteError('');
  }
  async function removeParticipant() {
    const person = participantDeleteRef.current;
    if (!person || busy || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    const request = ++participantDeleteRequest.current;
    const currentGeneration = generation.current;
    const operation = `participant:${person.id}`;
    setBusy(operation); setError(''); setParticipantDeleteError(''); setNotice('');
    try {
      await api(`/api/admin/participants/${encodeURIComponent(person.id)}`, { method: 'DELETE', body: JSON.stringify({ confirm: person.id }) });
      if (currentGeneration !== generation.current || !viewRef.current) return;
      generation.current += 1;
      const mutationGeneration = generation.current;
      const stillSelected = request === participantDeleteRequest.current && participantDeleteRef.current?.id === person.id;
      if (stillSelected) closeParticipantDelete();
      closePreview();
      await load(true);
      if (stillSelected && mutationGeneration === generation.current && viewRef.current) setNotice('사용자와 관련 편지·개인 참여코드를 삭제했어요. 완료된 추첨 기록은 유지돼요.');
    } catch (err) {
      if (currentGeneration !== generation.current) return;
      if (clearOnAuthError(err)) return;
      const message = err instanceof Error ? err.message : '사용자를 삭제하지 못했어요.';
      if (request === participantDeleteRequest.current && participantDeleteRef.current?.id === person.id) setParticipantDeleteError(message);
    } finally { setBusy(value => value === operation ? '' : value); }
  }
  async function draw() {
    setBusy('draw'); setError('');
    try { await api<{ draw: Draw }>('/api/admin/draw', { method: 'POST', body: '{}' }); generation.current += 1; await load(true); if (!viewRef.current) return; setNotice('추첨을 시작했어요. 행사장 화면에서 결승선을 먼저 통과한 세 명이 당첨돼요.'); }
    catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '추첨을 진행하지 못했어요.'); }
    finally { setBusy(''); }
  }
  async function inspectPrivateLetter(letter: Letter) {
    if (!letter.recipientId || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    const id = letter.id;
    const request = ++previewRequest.current;
    const currentGeneration = generation.current;
    previewRef.current = { id, request };
    setPreviewId(id); setPreviewLetter(null); setPreviewError(''); setPreviewLoading(true);
    try {
      const result = await api<{ letter: Letter }>(`/api/admin/letters/${encodeURIComponent(id)}`);
      if (request !== previewRequest.current || previewRef.current?.id !== id || currentGeneration !== generation.current) return;
      const current = viewRef.current;
      if (!current || current.event.phase === 'expired' || !current.letters.some(item => item.id === id)) { closePreview(); return; }
      if (result.letter.id !== id) { setPreviewError('요청한 편지 정보를 확인하지 못했어요.'); return; }
      setPreviewLetter({ id, body: result.letter.body, ornament: result.letter.ornament, recipientId: 'private', createdAt: result.letter.createdAt });
    } catch (err) {
      if (request !== previewRequest.current || previewRef.current?.id !== id || currentGeneration !== generation.current) return;
      if (clearOnAuthError(err)) return;
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
        closePreview(); setError('더 이상 확인할 수 없는 편지예요. 운영 정보를 새로고침해주세요.'); return;
      }
      setPreviewError(err instanceof Error ? err.message : '편지 내용을 불러오지 못했어요.');
    } finally {
      if (request === previewRequest.current && previewRef.current?.id === id) setPreviewLoading(false);
    }
  }
  async function hide(letter: Letter) {
    setBusy(letter.id); setError('');
    try { await api(`/api/admin/letters/${letter.id}`, { method: 'PATCH', body: JSON.stringify({ hidden: !letter.hidden }) }); generation.current += 1; await load(true); }
    catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '편지 상태를 변경하지 못했어요.'); }
    finally { setBusy(''); }
  }

  if (initial) return <main className="admin-page"><div className="admin-wrap"><p className="quiet-copy" role="status">운영 화면을 준비하고 있어요.</p></div></main>;
  if (!view) return <main className="admin-page"><div className="admin-wrap admin-login"><Link href="/" className="back-link"><ArrowLeft />트리로 돌아가기</Link><section className="glass-panel admin-card"><KeyRound className="gold-icon" /><p className="eyebrow">파티 운영</p><h1 className="section-title">파티 운영실</h1><p className="quiet-copy">관리자 키로 운영 화면에 들어갈 수 있어요.</p><form onSubmit={login} className="form-stack"><label htmlFor="admin-key">관리자 키</label><input className="field" id="admin-key" type="password" autoComplete="current-password" required value={key} onChange={event => setKey(event.target.value)} placeholder="관리자 키를 입력해주세요" />{error ? <p className="error-text" role="alert">{error}</p> : null}<button className="btn btn-primary" disabled={Boolean(busy)}>{busy ? '확인하고 있어요…' : '운영 화면 열기'}<ArrowUpRight /></button></form></section></div></main>;

  if (demoOpen) return <DrawScreen draw={demoDraw} demo backLabel="운영 화면으로 돌아가기" onBack={() => setDemoOpen(false)} />;

  const event = view.event;
  const ended = event.phase === 'expired';
  const inventory = view.participationCodes;
  const previewContext = previewId ? view.letters.find(letter => letter.id === previewId) : null;
  return <main className="admin-page"><div className="admin-wrap">
    <header className="admin-header"><div><Link href="/" className="back-link"><ArrowLeft />편지 트리</Link><p className="eyebrow">63대 KCC 본부 애뉴얼파티</p><h1 className="section-title">파티 운영실</h1><p className="quiet-copy">작성·열람·자료 보관을 직접 관리해요</p></div><div className="admin-actions"><button className="btn btn-subtle" onClick={() => void load(true)} aria-label="운영 정보 새로고침"><RefreshCw /></button><Link href="/stage" className="btn btn-primary" target="_blank">행사장 화면<ArrowUpRight /></Link></div></header>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    {notice ? <p className="notice-text" role="status"><Check />{notice}</p> : null}
    <div className="admin-stats glass-panel"><div><span>운영 상태</span><strong>{ended ? '자료 삭제 완료' : event.readingOpen ? '열람 열림' : event.writingOpen ? '작성 열림' : '작성·열람 닫힘'}</strong></div><div><span>참여한 사람</span><strong>{event.stats.participants}<small>명</small></strong></div><div><span>트리에 달린 편지</span><strong>{event.stats.letters}<small>장</small></strong></div><div><span>추첨 대상</span><strong>{event.stats.eligible}<small>명</small></strong></div></div>
    <div className="admin-grid">
      <section className="glass-panel admin-card"><Ticket className="gold-icon" /><h2>참여코드 준비</h2><p className="quiet-copy">영문·숫자 5자리 코드를 등록해 한 사람에게 하나씩 전달해주세요. 등록한 코드는 새로고침 후에도 다시 확인할 수 있어요.</p><dl className="admin-code-stats" aria-label="참여코드 현황"><div><dt>전체</dt><dd>{view.codeStats.total}<span>개</span></dd></div><div><dt>사용 중</dt><dd>{view.codeStats.claimed}<span>개</span></dd></div><div><dt>미사용</dt><dd>{view.codeStats.available}<span>개</span></dd></div></dl><label className="small-copy" htmlFor="code-count">새로 등록할 개수</label><div className="admin-actions"><input className="field count-field" id="code-count" type="number" min={1} max={100} value={count} onChange={event => setCount(Number(event.target.value))} /><button className="btn btn-primary" disabled={Boolean(busy) || ended || count < 1 || count > 100 || !Number.isInteger(count)} onClick={() => void issueCodes()}>{busy === 'codes' ? '등록 중…' : '랜덤 코드 등록'}</button></div><p className="small-copy">실명과 닉네임은 첫 입장 때 등록해요. 코드는 재입장에도 사용하니 개인별로 보관해주세요.</p></section>
      <section className="glass-panel admin-card"><LockKeyhole className="gold-icon" /><h2>작성·열람 수동 운영</h2><p className="quiet-copy">시간에 관계없이 직접 열고 닫을 수 있어요. 열람을 열면 작성을 마감하고, 전체편지와 수신자별 비밀편지가 열려요.</p><div className="admin-setting-row"><div><strong>편지 작성</strong><span>{event.writingOpen ? '열림' : '닫힘'}</span></div><button className="btn btn-subtle" disabled={Boolean(busy) || ended} onClick={() => void settings('writingOpen', !event.writingOpen)}><PenLine />{event.writingOpen ? '작성 닫기' : '작성 열기'}</button></div><div className="admin-setting-row"><div><strong>편지 열람</strong><span>{event.readingOpen ? '열림' : '닫힘'}</span></div><button className="btn btn-primary" disabled={Boolean(busy) || ended} onClick={() => { if (event.readingOpen) void settings('readingOpen', false); else setConfirmReading(true); }}><Eye />{event.readingOpen ? '열람 닫기' : '열람 열기'}</button></div><p className="small-copy">자료는 직접 삭제하기 전까지 보관돼요.</p></section>
      <section className="glass-panel admin-card"><Trophy className="gold-icon" /><h2>럭키드로우</h2><p className="quiet-copy">편지를 쓴 사람마다 장식 하나가 참여해요. 결승선을 먼저 통과한 세 명이 2등에 당첨돼요.</p><button type="button" data-draw-trigger className="btn btn-subtle" disabled={Boolean(busy)} onClick={() => { closePreview(); setDemoOpen(true); }}>가상 추첨 체험</button>{event.draw && !ended ? <><div className="winner-names">{event.draw.winners.map(winner => <span key={winner.id}>{drawTicketName(winner)}</span>)}</div>{event.draw.status === 'running' ? <p className="small-copy" role="status">공들이 결승선으로 내려가고 있어요.</p> : null}<Link href="/stage?draw=1" className="btn btn-primary" target="_blank">{event.draw.status === 'running' ? '추첨 화면 보기' : event.draw.seed ? '추첨 다시 보기' : '저장 결과 보기'}<ArrowUpRight /></Link></> : <button className="btn btn-primary" disabled={Boolean(busy) || ended || !event.readingOpen || event.writingOpen || event.stats.eligible < 3} onClick={() => void draw()}>{busy === 'draw' ? '추첨 중…' : '2등 당첨자 3명 뽑기'}<Trophy /></button>}<p className="small-copy">작성을 닫고 열람을 연 뒤 시작할 수 있어요. 공의 실제 도착 순서로 결과를 저장하며, 다시 봐도 같은 경기예요.</p></section>
      <section className="glass-panel admin-card"><h2>참여자 정보</h2><p className="quiet-copy">등록한 실명과 익명 닉네임을 함께 확인할 수 있어요.</p>{view.participants.length ? <div className="admin-table-scroll"><table className="admin-data-table"><thead><tr><th scope="col">실명</th><th scope="col">닉네임</th><th scope="col">관리</th></tr></thead><tbody>{view.participants.map(person => <tr key={person.id}><td>{person.realName}</td><td>{person.nickname}</td><td><button type="button" className="btn btn-danger" disabled={Boolean(busy) || ended} onClick={() => confirmParticipantDeletion(person)} aria-label={`${person.realName} 사용자 삭제`}><Trash2 />삭제</button></td></tr>)}</tbody></table></div> : <p className="small-copy">등록된 참여자가 없어요.</p>}</section>
    </div>
    <section className="glass-panel admin-card admin-inventory"><div className="admin-section-heading"><div><h2>전체 참여코드 목록</h2><p className="quiet-copy">사용 중인 코드와 미사용 코드를 모두 보여줘요. 사용 중인 코드는 일괄 삭제에서 보호돼요.</p></div><div className="admin-actions"><button className="btn btn-subtle" disabled={!inventory.length} onClick={downloadCodes}><Download />전체 목록 내려받기</button><button className="btn btn-subtle" disabled={Boolean(busy) || ended || !view.codeStats.available} onClick={() => setConfirmUnused(true)}><Trash2 />미사용 코드 모두 삭제</button></div></div>{inventory.length ? <div className="admin-table-scroll"><table className="admin-data-table admin-code-table"><thead><tr><th scope="col">참여코드</th><th scope="col">상태</th><th scope="col">사용자</th><th scope="col">등록 시각</th></tr></thead><tbody>{inventory.map(record => <tr key={record.id}><td>{record.code ? <code className="admin-plain-code">{record.code}</code> : <span className="small-copy">이전 코드 · 원문 없음</span>}</td><td><span className={`admin-code-status ${record.used ? 'code-used' : ''}`}>{record.used ? '사용 중' : '미사용'}</span></td><td>{record.used ? <><span>{record.realName ?? '실명 정보 없음'}</span><span className="admin-owner-nickname">{record.nickname ?? '닉네임 정보 없음'}</span></> : <span className="small-copy">아직 입장하지 않았어요</span>}</td><td className="small-copy">{record.createdAt ? new Date(record.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '이전 등록분'}</td></tr>)}</tbody></table></div> : <p className="quiet-copy empty-copy">등록된 참여코드가 없어요.</p>}</section>
    <section className="glass-panel admin-card moderation-card"><h2>편지 관리</h2><p className="quiet-copy">비밀편지의 보낸 사람과 받는 사람을 실명으로 확인할 수 있어요. 본문은 내용 확인을 누른 편지만 개별적으로 불러와요.</p>{view.letters.length ? <div className="moderation-list">{view.letters.map(letter => <article className={`letter-item ${letter.hidden ? 'is-hidden' : ''}`} key={letter.id}><OrnamentIcon kind={letter.ornament} /><div><span className="small-copy">{letter.recipientId ? '비밀편지' : '전체편지'} · {new Date(letter.createdAt).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' })}</span>{letter.recipientId ? <p className="small-copy" aria-label="비밀편지 발신자와 수신자">{privateLetterRoute(letter)}</p> : null}<p>{letter.recipientId ? '내용 확인을 누르면 이 비밀편지를 볼 수 있어요.' : letter.body || '전체편지를 공개하면 내용을 확인할 수 있어요.'}</p><code className="small-copy">{letter.id}</code></div><div className="admin-letter-actions">{letter.recipientId ? <button className="btn btn-subtle" disabled={Boolean(busy) || ended} onClick={() => void inspectPrivateLetter(letter)}><Eye />내용 확인</button> : null}<button className="btn btn-subtle" disabled={Boolean(busy) || ended} onClick={() => void hide(letter)}>{letter.hidden ? <Eye /> : <EyeOff />}{letter.hidden ? '다시 표시' : '숨기기'}</button></div></article>)}</div> : <p className="quiet-copy empty-copy">보관된 편지가 없어요.</p>}</section>
    <section className="glass-panel admin-card admin-delete-section"><div><h2>전체 자료 삭제</h2><p className="quiet-copy">행사 운영이 끝나면 직접 삭제할 수 있어요. 이 작업은 사용 중인 코드를 포함해 참여자 정보·모든 편지·추첨 결과를 함께 삭제해요.</p></div><button className="btn btn-danger" disabled={Boolean(busy) || ended} onClick={() => { setDeletePhrase(''); setConfirmAll(true); }}><Trash2 />전체 자료 삭제</button></section>
    <p className="small-copy admin-footnote">작성과 열람은 직접 열고 닫으며, 자료는 직접 삭제하기 전까지 보관돼요.</p>
  </div>
  {participantToDelete ? <Modal title="이 사용자를 삭제할까요?" onClose={closeParticipantDelete}>
    <p className="quiet-copy"><strong>{participantToDelete.realName}</strong><br />닉네임: {participantToDelete.nickname}</p>
    <p className="quiet-copy">이 사용자가 작성한 편지와 받은 편지, 개인 참여코드가 함께 삭제돼요. 완료된 추첨 기록은 유지되며, 삭제한 자료는 되돌릴 수 없어요.</p>
    <p className="small-copy">현재 추첨에 참여 중인 사용자는 추첨이 끝난 뒤 삭제할 수 있어요.</p>
    {participantDeleteError ? <p className="error-text" role="alert">{participantDeleteError}</p> : null}
    {busy === `participant:${participantToDelete.id}` ? <p className="small-copy" role="status">삭제 중에는 창을 닫아도 작업이 계속돼요.</p> : null}
    <div className="admin-confirm-actions"><button type="button" className="btn btn-subtle" onClick={closeParticipantDelete}>닫기</button><button type="button" className="btn btn-danger" disabled={Boolean(busy)} onClick={() => void removeParticipant()}><Trash2 />{busy === `participant:${participantToDelete.id}` ? '삭제 중…' : '이 사용자 삭제'}</button></div>
  </Modal> : null}
  {previewId ? <Modal title="비밀편지 내용" onClose={closePreview}>
    {previewContext?.recipientId ? <p className="modal-intro" aria-label="비밀편지 발신자와 수신자">{privateLetterRoute(previewContext)}</p> : null}
    {previewLoading ? <p className="loading-note" role="status">편지 내용을 불러오고 있어요.</p> : null}
    {previewError ? <p className="error-text" role="alert">{previewError}</p> : null}
    {previewLetter ? <div className="letter-paper"><OrnamentIcon kind={previewLetter.ornament} /><span className="letter-to">{new Date(previewLetter.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span><p>{previewLetter.body}</p></div> : null}
  </Modal> : null}
  {confirmReading ? <Modal title="편지 열람을 열까요?" onClose={() => setConfirmReading(false)}><p className="quiet-copy">편지 작성을 마감하고 전체편지를 공개해요. 비밀편지는 지정한 수신자에게 열리고, 운영진은 편지 관리에서 개별 내용을 확인할 수 있어요.</p><div className="admin-confirm-actions"><button className="btn btn-subtle" onClick={() => setConfirmReading(false)}>돌아가기</button><button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => void settings('readingOpen', true)}>{busy === 'readingOpen' ? '변경 중…' : '열람 열기'}</button></div>{error ? <p className="error-text" role="alert">{error}</p> : null}</Modal> : null}
  {confirmUnused ? <Modal title="미사용 코드를 모두 삭제할까요?" onClose={() => setConfirmUnused(false)}><p className="quiet-copy">현재 미사용 코드 <strong>{view.codeStats.available}개</strong>를 삭제해요. 사용 중인 <strong>{view.codeStats.claimed}개</strong>와 참여자·편지는 보존돼요. 삭제 시점에 사용 중인 코드도 보호돼요.</p><div className="admin-confirm-actions"><button className="btn btn-subtle" onClick={() => setConfirmUnused(false)}>돌아가기</button><button className="btn btn-danger" disabled={Boolean(busy)} onClick={() => void removeUnusedCodes()}>{busy === 'unused' ? '삭제 중…' : '미사용 코드 삭제'}</button></div>{error ? <p className="error-text" role="alert">{error}</p> : null}</Modal> : null}
  {confirmAll ? <Modal title="전체 자료를 영구 삭제할까요?" onClose={() => setConfirmAll(false)}><p className="quiet-copy">사용 중인 코드까지 전부 삭제하는 별도 작업이에요. 실명·닉네임·전체편지·비밀편지·추첨 결과를 지우며 되돌릴 수 없어요.</p><form className="form-stack admin-delete-form" onSubmit={removeAllData}><label className="field"><span>확인하려면 <strong>{DELETE_PHRASE}</strong>를 그대로 입력해주세요</span><input value={deletePhrase} onChange={event => setDeletePhrase(event.target.value)} autoComplete="off" spellCheck={false} placeholder={DELETE_PHRASE} /></label>{error ? <p className="error-text" role="alert">{error}</p> : null}<div className="admin-actions"><button type="button" className="btn btn-subtle" onClick={() => setConfirmAll(false)}>돌아가기</button><button className="btn btn-danger" disabled={Boolean(busy) || deletePhrase !== DELETE_PHRASE}>{busy === 'all-data' ? '삭제 중…' : '전체 자료 영구 삭제'}</button></div></form></Modal> : null}
  </main>;
}
