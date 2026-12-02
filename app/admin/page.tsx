'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, Check, Download, Eye, EyeOff, KeyRound, LockKeyhole, PenLine, RefreshCw, Trash2, Trophy } from 'lucide-react';
import type { Draw, EventView, Letter } from '../../lib/types';
import { drawTicketName } from '../../lib/draw-identity';
import { api, ApiError } from '../../components/api';
import { POLL_INTERVALS } from '../../components/public-tree-client';
import { Modal, OrnamentIcon } from '../../components/ui';
import DrawScreen from '../../components/DrawScreen';
import { demoDraw } from '../../components/demo-draw';

type AdminEvent = EventView & { writingOpen: boolean; readingOpen: boolean };
interface AdminParticipant { id: string; nickname: string; realName: string; attendsParty: boolean; passwordSet: boolean }
interface LetterDeleteTarget { id: string; isPrivate: boolean; excerpt: string; context: string }
interface AdminView {
  event: AdminEvent;
  letters: Letter[];
  participants: AdminParticipant[];
}
const DELETE_PHRASE = '전체 자료 삭제';
const privateLetterRoute = (letter: Letter) => `${letter.senderName?.trim() || '이름 정보 없음'} → ${letter.recipientName?.trim() || '이름 정보 없음'}`;

export default function AdminPage() {
  const [view, setView] = useState<AdminView | null>(null);
  const [key, setKey] = useState('');
  const [initial, setInitial] = useState(true);
  const [busy, setBusy] = useState('');
  const [pendingAttendance, setPendingAttendance] = useState<{ id: string; attendsParty: boolean } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmReading, setConfirmReading] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState('');
  const [demoOpen, setDemoOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [passwordResetOpen, setPasswordResetOpen] = useState(false);
  const [passwordResetTarget, setPasswordResetTarget] = useState<AdminParticipant | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [passwordResetError, setPasswordResetError] = useState('');
  const passwordResetRef = useRef<AdminParticipant | null>(null);
  const passwordResetRequest = useRef(0);
  const passwordResetPending = useRef(false);
  const [privatePin, setPrivatePin] = useState('');
  const [pinError, setPinError] = useState('');
  const [privateUnlocking, setPrivateUnlocking] = useState(false);
  const [privateOpen, setPrivateOpen] = useState(false);
  const [privateLetters, setPrivateLetters] = useState<Letter[]>([]);
  const [privateLoading, setPrivateLoading] = useState(false);
  const [privateError, setPrivateError] = useState('');
  const [privateExpiresAt, setPrivateExpiresAt] = useState<number | null>(null);
  const [letterToDelete, setLetterToDelete] = useState<LetterDeleteTarget | null>(null);
  const [letterDeleteLoading, setLetterDeleteLoading] = useState(false);
  const [letterDeleteError, setLetterDeleteError] = useState('');
  const letterDeleteRef = useRef<LetterDeleteTarget | null>(null);
  const letterDeleteRequest = useRef(0);
  const letterMutationPending = useRef(false);
  const privateActiveRef = useRef(false);
  const privateOpenRef = useRef(false);
  const privateLettersRef = useRef<Letter[]>([]);
  const privateEpoch = useRef(0);
  const privateListSequence = useRef(0);
  const privateAppliedSequence = useRef(0);
  const privateExpiresRef = useRef<number | null>(null);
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

  const closeLetterDelete = useCallback(() => {
    letterDeleteRequest.current += 1; letterDeleteRef.current = null;
    setLetterToDelete(null); setLetterDeleteLoading(false); setLetterDeleteError('');
  }, []);

  const clearPasswordResetLocal = useCallback(() => {
    passwordResetRequest.current += 1; passwordResetRef.current = null;
    setPasswordResetTarget(null); setPasswordResetOpen(false);
    setResetPassword(''); setResetPasswordConfirm(''); setPasswordResetError('');
  }, []);

  const clearPrivateLocal = useCallback(() => {
    privateEpoch.current += 1; privateActiveRef.current = false; privateOpenRef.current = false;
    privateLettersRef.current = []; privateExpiresRef.current = null;
    setPrivateLetters([]); setPrivateOpen(false); setPinOpen(false); setPrivatePin('');
    setPinError(''); setPrivateError(''); setPrivateUnlocking(false); setPrivateLoading(false); setPrivateExpiresAt(null);
    closePreview(); closeLetterDelete();
  }, [closePreview, closeLetterDelete]);
  const lockPrivate = useCallback(async () => {
    const wasActive = privateActiveRef.current;
    clearPrivateLocal();
    if (!wasActive) return;
    try { await api('/api/admin/private/unlock', { method: 'DELETE' }); }
    catch (err) {
      if (!(err instanceof ApiError && (err.status === 401 || err.status === 403))) setNotice('비밀편지 창을 닫았지만 잠금 요청을 완료하지 못했어요. 연결을 확인해주세요.');
    }
  }, [clearPrivateLocal]);

  const closeParticipantDelete = useCallback(() => {
    participantDeleteRequest.current += 1; participantDeleteRef.current = null;
    setParticipantToDelete(null); setParticipantDeleteError('');
  }, []);

  const clearOnAuthError = useCallback((err: unknown) => {
    if (!(err instanceof ApiError) || (err.status !== 401 && err.status !== 403)) return false;
    generation.current += 1;
    appliedSequence.current = requestSequence.current;
    viewRef.current = null; setView(null); setDemoOpen(false);
    setConfirmReading(false); setConfirmAll(false);
    setDeletePhrase(''); setNotice(''); setKey(''); clearPasswordResetLocal(); void lockPrivate(); closeParticipantDelete();
    setError('관리자 인증을 다시 확인해주세요.');
    return true;
  }, [lockPrivate, closeParticipantDelete, clearPasswordResetLocal]);

  const handlePrivateError = useCallback((err: unknown) => {
    if (!(err instanceof ApiError)) return false;
    if (err.status === 401) return clearOnAuthError(err);
    if (err.status === 403) {
      void lockPrivate(); setNotice('보호된 관리 기능이 잠겼어요. PIN을 다시 입력해주세요.'); return true;
    }
    return false;
  }, [clearOnAuthError, lockPrivate]);
  const loadPrivateLetters = useCallback(async () => {
    if (!privateOpenRef.current || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    if (privateExpiresRef.current !== null && Date.now() >= privateExpiresRef.current) {
      void lockPrivate(); setNotice('관리 권한 확인 시간이 끝났어요. PIN을 다시 입력해주세요.'); return;
    }
    const epoch = privateEpoch.current;
    const currentGeneration = generation.current;
    const request = ++privateListSequence.current;
    setPrivateLoading(true);
    try {
      const result = await api<{ letters: Letter[] }>('/api/admin/private/letters');
      if (epoch !== privateEpoch.current || !privateOpenRef.current || currentGeneration !== generation.current || request < privateAppliedSequence.current) return;
      if (privateExpiresRef.current !== null && Date.now() >= privateExpiresRef.current) { void lockPrivate(); return; }
      privateAppliedSequence.current = request;
      const letters = result.letters.filter(letter => Boolean(letter.recipientId)).map(letter => ({ ...letter, body: '' }));
      privateLettersRef.current = letters; setPrivateLetters(letters); setPrivateError('');
      if (previewRef.current && !letters.some(letter => letter.id === previewRef.current?.id)) closePreview();
      if (letterDeleteRef.current?.isPrivate && !letters.some(letter => letter.id === letterDeleteRef.current?.id)) closeLetterDelete();
    } catch (err) {
      if (epoch !== privateEpoch.current || currentGeneration !== generation.current || !privateOpenRef.current || request < privateAppliedSequence.current) return;
      if (!handlePrivateError(err)) setPrivateError(err instanceof Error ? err.message : '비밀편지 목록을 불러오지 못했어요.');
    } finally { if (epoch === privateEpoch.current && request >= privateAppliedSequence.current) setPrivateLoading(false); }
  }, [closePreview, closeLetterDelete, handlePrivateError, lockPrivate]);

  const load = useCallback(async (reportError = false) => {
    const currentGeneration = generation.current;
    const request = ++requestSequence.current;
    try {
      const next = await api<AdminView>('/api/admin');
      if (currentGeneration !== generation.current || request < appliedSequence.current) return;
      appliedSequence.current = request;
      if (next.event.phase === 'expired') { void lockPrivate(); clearPasswordResetLocal(); }
      const activeLetterDelete = letterDeleteRef.current;
      if (activeLetterDelete && !activeLetterDelete.isPrivate && !next.letters.some(letter => letter.id === activeLetterDelete.id)) closeLetterDelete();
      const activePasswordReset = passwordResetRef.current;
      if (activePasswordReset && !next.participants.some(person => person.id === activePasswordReset.id)) clearPasswordResetLocal();
      const activeParticipantDelete = participantDeleteRef.current;
      if (next.event.phase === 'expired' || (activeParticipantDelete && !next.participants.some(person => person.id === activeParticipantDelete.id))) closeParticipantDelete();
      const sanitized: AdminView = next.event.phase === 'expired'
        ? { ...next, event: { ...next.event, writingOpen: false, readingOpen: false, me: null, inboxCount: 0, passwordSetupRequired: false, draw: null, ornaments: [], stats: { letters: 0, participants: 0, eligible: 0 } }, letters: [], participants: [] }
        : { ...next, letters: next.letters.filter(letter => !letter.recipientId) };
      viewRef.current = sanitized; setView(sanitized);
    } catch (err) {
      if (currentGeneration !== generation.current || request < appliedSequence.current) return;
      if (clearOnAuthError(err)) return;
      if (viewRef.current || reportError) setError(err instanceof Error ? err.message : '운영 정보를 불러오지 못했어요.');
    } finally { setInitial(false); }
  }, [clearOnAuthError, lockPrivate, closeParticipantDelete, closeLetterDelete, clearPasswordResetLocal]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!view) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_INTERVALS.admin);
    const focus = () => { void load(); };
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [Boolean(view), load]);

  useEffect(() => {
    if (!privateOpen) return;
    void loadPrivateLetters();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void loadPrivateLetters(); }, POLL_INTERVALS.admin);
    const focus = () => { void loadPrivateLetters(); };
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [privateOpen, loadPrivateLetters]);
  useEffect(() => {
    if (!privateOpen || privateExpiresAt === null) return;
    const expire = () => {
      if (Date.now() >= privateExpiresAt) { void lockPrivate(); setNotice('관리 권한 확인 시간이 끝났어요. PIN을 다시 입력해주세요.'); }
    };
    const timer = setTimeout(expire, Math.max(0, privateExpiresAt - Date.now()));
    window.addEventListener('focus', expire); document.addEventListener('visibilitychange', expire);
    return () => { clearTimeout(timer); window.removeEventListener('focus', expire); document.removeEventListener('visibilitychange', expire); };
  }, [privateOpen, privateExpiresAt, lockPrivate]);
  useEffect(() => () => {
    passwordResetRequest.current += 1; passwordResetRef.current = null;
    if (!privateActiveRef.current) return;
    privateEpoch.current += 1; privateActiveRef.current = false; privateOpenRef.current = false;
    privateLettersRef.current = []; previewRequest.current += 1; previewRef.current = null;
    letterDeleteRequest.current += 1; letterDeleteRef.current = null;
    void fetch('/api/admin/private/unlock', { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {});
  }, []);

  function openPrivatePin() {
    if (busy || privateUnlocking || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    clearPrivateLocal(); privateActiveRef.current = true; setPinOpen(true);
  }
  async function unlockPrivate(event: FormEvent) {
    event.preventDefault(); if (privateUnlocking) return;
    const epoch = privateEpoch.current;
    const currentGeneration = generation.current;
    const requestedAt = Date.now();
    setPrivateUnlocking(true); setPinError('');
    try {
      const result = await api<{ unlocked: boolean; expiresAt: string }>('/api/admin/private/unlock', { method: 'POST', body: JSON.stringify({ pin: privatePin }) });
      if (epoch !== privateEpoch.current || currentGeneration !== generation.current || !privateActiveRef.current || !viewRef.current || viewRef.current.event.phase === 'expired') {
        clearPrivateLocal();
        void api('/api/admin/private/unlock', { method: 'DELETE' }).catch(() => {}); return;
      }
      const serverExpiry = Date.parse(result.expiresAt);
      const deadline = Number.isFinite(serverExpiry) ? serverExpiry : requestedAt + 15 * 60 * 1000;
      if (!result.unlocked || deadline <= Date.now()) { void lockPrivate(); return; }
      privateExpiresRef.current = deadline; setPrivateExpiresAt(deadline);
      setPinOpen(false); setPrivatePin('');
      privateOpenRef.current = true; setPrivateOpen(true);
    } catch (err) {
      if (epoch !== privateEpoch.current || currentGeneration !== generation.current || !privateActiveRef.current) return;
      if (err instanceof ApiError && err.status === 401) { clearOnAuthError(err); return; }
      setPinError(err instanceof Error ? err.message : 'PIN을 확인해주세요.');
    } finally { if (epoch === privateEpoch.current) setPrivateUnlocking(false); }
  }

  function requestPasswordReset(person: AdminParticipant) {
    if (busy || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    clearPasswordResetLocal();
    passwordResetRef.current = person; setPasswordResetTarget(person); setPasswordResetOpen(true);
  }
  async function resetParticipantPassword(event: FormEvent) {
    event.preventDefault();
    const target = passwordResetRef.current;
    if (!target || busy || passwordResetPending.current || !passwordResetOpen || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    if (!resetPassword.length || !resetPasswordConfirm.length) { setPasswordResetError('새 비밀번호를 두 번 입력해주세요.'); return; }
    if (resetPassword !== resetPasswordConfirm) { setPasswordResetError('비밀번호가 서로 달라요.'); return; }
    const request = ++passwordResetRequest.current;
    const currentGeneration = generation.current;
    const operation = `password:${target.id}`;
    passwordResetPending.current = true; setBusy(operation); setPasswordResetError(''); setNotice('');
    try {
      await api(`/api/admin/participants/${encodeURIComponent(target.id)}/password`, { method: 'POST', body: JSON.stringify({ password: resetPassword, passwordConfirm: resetPasswordConfirm, confirm: target.id }) });
      const currentView = viewRef.current as AdminView | null;
      if (request !== passwordResetRequest.current || passwordResetRef.current?.id !== target.id || currentGeneration !== generation.current || !currentView || currentView.event.phase === 'expired') return;
      generation.current += 1;
      const mutationGeneration = generation.current;
      clearPasswordResetLocal();
      await load(true);
      if (mutationGeneration === generation.current && viewRef.current) setNotice('비밀번호를 재설정했어요. 해당 사용자는 새 비밀번호로 다시 로그인해주세요.');
    } catch (err) {
      if (currentGeneration !== generation.current) return;
      if (clearOnAuthError(err)) return;
      if (request !== passwordResetRequest.current || passwordResetRef.current?.id !== target.id) return;
      setResetPassword(''); setResetPasswordConfirm('');
      setPasswordResetError(err instanceof Error ? err.message : '비밀번호를 재설정하지 못했어요.');
    } finally { passwordResetPending.current = false; setBusy(value => value === operation ? '' : value); }
  }

  async function login(event: FormEvent) {
    event.preventDefault(); setBusy('login'); setError('');
    try { await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ key }) }); generation.current += 1; setKey(''); await load(true); }
    catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '관리자 키를 확인해주세요.'); }
    finally { setBusy(''); }
  }
  async function downloadParticipants() {
    if (!viewRef.current) return;
    const currentGeneration = generation.current;
    setBusy('export'); setError('');
    try {
      const response = await fetch('/api/admin/participants/export.csv', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) { const data = await response.json().catch(() => null); throw new ApiError(data?.error || 'CSV를 내보내지 못했어요.', response.status); }
      const content = await response.blob();
      if (currentGeneration !== generation.current || !viewRef.current) return;
      const url = URL.createObjectURL(content);
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'kcc-participants.csv'; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      if (currentGeneration === generation.current && !clearOnAuthError(err)) setError(err instanceof Error ? err.message : 'CSV를 내보내지 못했어요.');
    } finally { setBusy(value => value === 'export' ? '' : value); }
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
  async function removeAllData(event: FormEvent) {
    event.preventDefault();
    if (deletePhrase !== DELETE_PHRASE) return;
    setBusy('all-data'); setError('');
    try {
      await api('/api/admin/data', { method: 'DELETE', body: JSON.stringify({ confirm: DELETE_PHRASE }) });
      generation.current += 1; clearPasswordResetLocal(); void lockPrivate(); closeParticipantDelete();
      const previous = viewRef.current;
      if (previous) {
        const cleared: AdminView = { event: { ...previous.event, phase: 'expired', writingOpen: false, readingOpen: false, expiresAt: null, me: null, inboxCount: 0, passwordSetupRequired: false, draw: null, ornaments: [], stats: { letters: 0, participants: 0, eligible: 0 } }, letters: [], participants: [] };
        viewRef.current = cleared; setView(cleared);
      }
      setConfirmAll(false); setDeletePhrase(''); setConfirmReading(false);
      setNotice('전체 자료를 삭제하고 행사 운영을 종료했어요.'); await load(true);
    } catch (err) { if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '전체 자료를 삭제하지 못했어요.'); }
    finally { setBusy(''); }
  }
  async function setAttendance(person: AdminParticipant, attendsParty: boolean) {
    if (busy) return;
    const currentGeneration = generation.current;
    const operation = `attendance-${person.id}`;
    setPendingAttendance({ id: person.id, attendsParty });
    setBusy(operation); setError('');
    try {
      await api(`/api/admin/participants/${encodeURIComponent(person.id)}/attendance`, { method: 'PATCH', body: JSON.stringify({ attendsParty }) });
      if (generation.current !== currentGeneration) return;
      generation.current += 1;
      await load(true);
    } catch (err) {
      if (generation.current === currentGeneration && !clearOnAuthError(err))
        setError(err instanceof Error ? err.message : '참가 여부를 저장하지 못했어요.');
    } finally {
      setPendingAttendance(null);
      setBusy(value => value === operation ? '' : value);
    }
  }
  function confirmParticipantDeletion(person: AdminParticipant) {
    if (busy || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    void lockPrivate(); participantDeleteRequest.current += 1;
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
      void lockPrivate();
      await load(true);
      if (stillSelected && mutationGeneration === generation.current && viewRef.current) setNotice('사용자와 관련 편지를 삭제했어요. 완료된 추첨 기록은 유지돼요.');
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
    if (!letter.recipientId || !privateOpenRef.current || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    if (privateExpiresRef.current !== null && Date.now() >= privateExpiresRef.current) { void lockPrivate(); return; }
    const id = letter.id;
    const epoch = privateEpoch.current;
    const request = ++previewRequest.current;
    const currentGeneration = generation.current;
    previewRef.current = { id, request };
    setPreviewId(id); setPreviewLetter(null); setPreviewError(''); setPreviewLoading(true);
    try {
      const result = await api<{ letter: Letter }>(`/api/admin/letters/${encodeURIComponent(id)}`);
      if (epoch !== privateEpoch.current || !privateOpenRef.current || request !== previewRequest.current || previewRef.current?.id !== id || currentGeneration !== generation.current) return;
      if (privateExpiresRef.current !== null && Date.now() >= privateExpiresRef.current) { void lockPrivate(); return; }
      const current = viewRef.current;
      if (!current || current.event.phase === 'expired' || !privateLettersRef.current.some(item => item.id === id)) { closePreview(); return; }
      if (result.letter.id !== id) { setPreviewError('요청한 편지 정보를 확인하지 못했어요.'); return; }
      setPreviewLetter({ id, body: result.letter.body, ornament: result.letter.ornament, recipientId: 'private', createdAt: result.letter.createdAt });
    } catch (err) {
      if (epoch !== privateEpoch.current || request !== previewRequest.current || previewRef.current?.id !== id || currentGeneration !== generation.current) return;
      if (handlePrivateError(err)) return;
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
        closePreview(); setPrivateError('더 이상 확인할 수 없는 편지예요.'); void loadPrivateLetters(); return;
      }
      setPreviewError(err instanceof Error ? err.message : '편지 내용을 불러오지 못했어요.');
    } finally {
      if (epoch === privateEpoch.current && request === previewRequest.current && previewRef.current?.id === id) setPreviewLoading(false);
    }
  }
  async function prepareLetterDeletion(letter: Letter) {
    if (busy || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    const isPrivate = Boolean(letter.recipientId);
    if (isPrivate && (!privateOpenRef.current || (privateExpiresRef.current !== null && Date.now() >= privateExpiresRef.current))) { void lockPrivate(); return; }
    const request = ++letterDeleteRequest.current;
    const epoch = privateEpoch.current;
    const currentGeneration = generation.current;
    const sourceBody = isPrivate && previewLetter?.id === letter.id ? previewLetter.body : letter.body;
    const target: LetterDeleteTarget = { id: letter.id, isPrivate, excerpt: sourceBody.slice(0, 100) + (sourceBody.length > 100 ? '…' : ''), context: isPrivate ? privateLetterRoute(letter) : '' };
    letterDeleteRef.current = target; setLetterToDelete(target); setLetterDeleteError('');
    setLetterDeleteLoading(isPrivate && !sourceBody);
    if (!isPrivate || sourceBody) return;
    try {
      const result = await api<{ letter: Letter }>(`/api/admin/letters/${encodeURIComponent(letter.id)}`);
      if (request !== letterDeleteRequest.current || letterDeleteRef.current?.id !== letter.id || epoch !== privateEpoch.current || !privateOpenRef.current || currentGeneration !== generation.current) return;
      if (privateExpiresRef.current !== null && Date.now() >= privateExpiresRef.current) { void lockPrivate(); return; }
      if (result.letter.id !== letter.id) { setLetterDeleteError('요청한 편지 정보를 확인하지 못했어요.'); return; }
      const body = result.letter.body;
      const loaded = { ...target, excerpt: body.slice(0, 100) + (body.length > 100 ? '…' : '') };
      letterDeleteRef.current = loaded; setLetterToDelete(loaded);
    } catch (err) {
      if (request !== letterDeleteRequest.current || letterDeleteRef.current?.id !== letter.id || epoch !== privateEpoch.current || currentGeneration !== generation.current) return;
      if (!handlePrivateError(err)) setLetterDeleteError(err instanceof Error ? err.message : '삭제할 편지를 확인하지 못했어요.');
    } finally { if (request === letterDeleteRequest.current && letterDeleteRef.current?.id === letter.id) setLetterDeleteLoading(false); }
  }
  async function removeLetter() {
    const target = letterDeleteRef.current;
    if (!target || busy || letterMutationPending.current || letterDeleteLoading || letterDeleteError || !viewRef.current || viewRef.current.event.phase === 'expired') return;
    if (target.isPrivate && !privateOpenRef.current) return;
    const request = ++letterDeleteRequest.current;
    const epoch = privateEpoch.current;
    const currentGeneration = generation.current;
    const operation = `letter:${target.id}`;
    letterMutationPending.current = true;
    setBusy(operation); setError(''); setLetterDeleteError(''); setNotice('');
    try {
      await api(`/api/admin/letters/${encodeURIComponent(target.id)}`, { method: 'DELETE', body: JSON.stringify({ confirm: target.id }) });
      if (currentGeneration !== generation.current || !viewRef.current) return;
      generation.current += 1;
      const mutationGeneration = generation.current;
      const stillSelected = request === letterDeleteRequest.current && letterDeleteRef.current?.id === target.id;
      if (stillSelected) closeLetterDelete();
      if (previewRef.current?.id === target.id) closePreview();
      const next = { ...viewRef.current, letters: viewRef.current.letters.filter(letter => letter.id !== target.id) };
      viewRef.current = next; setView(next);
      if (target.isPrivate && epoch === privateEpoch.current && privateOpenRef.current) {
        const letters = privateLettersRef.current.filter(letter => letter.id !== target.id);
        privateLettersRef.current = letters; setPrivateLetters(letters);
      }
      await load(true);
      if (target.isPrivate && epoch === privateEpoch.current && privateOpenRef.current) await loadPrivateLetters();
      if (stillSelected && mutationGeneration === generation.current && viewRef.current) setNotice('편지를 삭제했어요. 저장된 추첨 기록은 유지돼요.');
    } catch (err) {
      if (currentGeneration !== generation.current || (target.isPrivate && epoch !== privateEpoch.current)) return;
      if (target.isPrivate ? handlePrivateError(err) : clearOnAuthError(err)) return;
      if (request === letterDeleteRequest.current && letterDeleteRef.current?.id === target.id) setLetterDeleteError(err instanceof Error ? err.message : '편지를 삭제하지 못했어요.');
    } finally { letterMutationPending.current = false; setBusy(value => value === operation ? '' : value); }
  }
  async function hide(letter: Letter) {
    const epoch = privateEpoch.current;
    const currentGeneration = generation.current;
    const isPrivate = Boolean(letter.recipientId);
    setBusy(letter.id); setError(''); setPrivateError('');
    try {
      await api(`/api/admin/letters/${encodeURIComponent(letter.id)}`, { method: 'PATCH', body: JSON.stringify({ hidden: !letter.hidden }) });
      if (currentGeneration !== generation.current) return;
      generation.current += 1;
      await load(true);
      if (isPrivate && epoch === privateEpoch.current && privateOpenRef.current) await loadPrivateLetters();
    } catch (err) {
      if (currentGeneration !== generation.current) return;
      if (isPrivate) {
        if (epoch !== privateEpoch.current) return;
        if (!handlePrivateError(err)) setPrivateError(err instanceof Error ? err.message : '편지 상태를 변경하지 못했어요.');
      } else if (!clearOnAuthError(err)) setError(err instanceof Error ? err.message : '편지 상태를 변경하지 못했어요.');
    } finally { setBusy(value => value === letter.id ? '' : value); }
  }

  if (initial) return <main className="admin-page"><div className="admin-wrap"><p className="quiet-copy" role="status">운영 화면을 준비하고 있어요.</p></div></main>;
  if (!view) return <main className="admin-page"><div className="admin-wrap admin-login"><Link href="/" className="back-link"><ArrowLeft />트리로 돌아가기</Link><section className="glass-panel admin-card"><KeyRound className="gold-icon" /><p className="eyebrow">파티 운영</p><h1 className="section-title">파티 운영실</h1><p className="quiet-copy">관리자 키로 운영 화면에 들어갈 수 있어요.</p><form onSubmit={login} className="form-stack"><label htmlFor="admin-key">관리자 키</label><input className="field" id="admin-key" type="password" autoComplete="current-password" required value={key} onChange={event => setKey(event.target.value)} placeholder="관리자 키를 입력해주세요" />{error ? <p className="error-text" role="alert">{error}</p> : null}<button className="btn btn-primary" disabled={Boolean(busy)}>{busy ? '확인하고 있어요…' : '운영 화면 열기'}<ArrowUpRight /></button></form></section></div></main>;

  if (demoOpen) return <DrawScreen draw={demoDraw} demo backLabel="운영 화면으로 돌아가기" onBack={() => setDemoOpen(false)} />;

  const event = view.event;
  const ended = event.phase === 'expired';
  const previewContext = previewId ? privateLetters.find(letter => letter.id === previewId) : null;
  return <main className="admin-page"><div className="admin-wrap">
    <header className="admin-header"><div><Link href="/" className="back-link"><ArrowLeft />편지 트리</Link><p className="eyebrow">63대 KCC 본부 애뉴얼파티</p><h1 className="section-title">파티 운영실</h1><p className="quiet-copy">작성·열람·자료 보관을 직접 관리해요</p></div><div className="admin-actions"><button className="btn btn-subtle" onClick={() => void load(true)} aria-label="운영 정보 새로고침"><RefreshCw /></button><Link href="/stage" className="btn btn-primary" target="_blank">행사장 화면<ArrowUpRight /></Link></div></header>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    {notice ? <p className="notice-text" role="status"><Check />{notice}</p> : null}
    <div className="admin-stats glass-panel"><div><span>운영 상태</span><strong>{ended ? '자료 삭제 완료' : event.readingOpen ? '열람 열림' : event.writingOpen ? '작성 열림' : '작성·열람 닫힘'}</strong></div><div><span>참여한 사람</span><strong>{event.stats.participants}<small>명</small></strong></div><div><span>트리에 달린 편지</span><strong>{event.stats.letters}<small>장</small></strong></div><div><span>추첨 대상</span><strong>{event.stats.eligible}<small>명</small></strong></div></div>
    <div className="admin-grid">
      <section className="glass-panel admin-card"><LockKeyhole className="gold-icon" /><h2>작성·열람 수동 운영</h2><p className="quiet-copy">시간에 관계없이 직접 열고 닫을 수 있어요. 열람을 열면 작성을 마감하고, 전체편지와 수신자별 비밀편지가 열려요.</p><div className="admin-setting-row"><div><strong>편지 작성</strong><span>{event.writingOpen ? '열림' : '닫힘'}</span></div><button className="btn btn-subtle" disabled={Boolean(busy) || ended} onClick={() => void settings('writingOpen', !event.writingOpen)}><PenLine />{event.writingOpen ? '작성 닫기' : '작성 열기'}</button></div><div className="admin-setting-row"><div><strong>편지 열람</strong><span>{event.readingOpen ? '열림' : '닫힘'}</span></div><button className="btn btn-primary" disabled={Boolean(busy) || ended} onClick={() => { if (event.readingOpen) void settings('readingOpen', false); else setConfirmReading(true); }}><Eye />{event.readingOpen ? '열람 닫기' : '열람 열기'}</button></div><p className="small-copy">자료는 직접 삭제하기 전까지 보관돼요.</p></section>
      <section className="glass-panel admin-card"><Trophy className="gold-icon" /><h2>럭키드로우</h2><p className="quiet-copy">파티 참가가 체크되고 전체편지를 1통 이상 쓴 사람마다 공 하나가 참여해요. 결승선을 먼저 통과한 세 명이 2등에 당첨돼요.</p><button type="button" data-draw-trigger className="btn btn-subtle" disabled={Boolean(busy)} onClick={() => { void lockPrivate(); setDemoOpen(true); }}>가상 추첨 체험</button>{event.draw && !ended ? <><div className="winner-names">{event.draw.winners.map(winner => <span key={winner.id}>{drawTicketName(winner)}</span>)}</div>{event.draw.status === 'running' ? <p className="small-copy" role="status">공들이 결승선으로 내려가고 있어요.</p> : null}<Link href="/stage?draw=1" className="btn btn-primary" target="_blank">{event.draw.status === 'running' ? '추첨 화면 보기' : event.draw.seed ? '추첨 다시 보기' : '저장 결과 보기'}<ArrowUpRight /></Link></> : <button className="btn btn-primary" disabled={Boolean(busy) || ended || event.stats.eligible < 3} onClick={() => void draw()}>{busy === 'draw' ? '추첨 중…' : '2등 당첨자 3명 뽑기'}<Trophy /></button>}<p className="small-copy">추첨 대상이 3명 이상이면 추첨을 시작할 수 있어요. 공의 실제 도착 순서로 결과를 저장하며, 다시 봐도 같은 경기예요.</p></section>
      <section className="glass-panel admin-card admin-members-card"><div className="admin-section-heading"><div><h2>참여자 정보</h2><p className="quiet-copy">파티 참가 여부를 체크하거나 해제할 수 있어요. 추첨 명단은 공식 추첨을 시작할 때 확정돼요.</p></div><button type="button" className="btn btn-subtle" disabled={Boolean(busy) || !view.participants.length} onClick={() => void downloadParticipants()}><Download />CSV로 내보내기</button></div>{view.participants.length ? <div className="admin-table-scroll"><table className="admin-data-table admin-member-table"><thead><tr><th scope="col">실명</th><th scope="col">닉네임</th><th scope="col">파티 참가</th><th scope="col">비밀번호</th><th scope="col">관리</th></tr></thead><tbody>{view.participants.map(person => <tr key={person.id}><td>{person.realName}</td><td>{person.nickname}</td>
        <td><label className="party-attendance"><input type="checkbox" checked={pendingAttendance?.id === person.id ? pendingAttendance.attendsParty : person.attendsParty} disabled={Boolean(busy) || ended}
          aria-label={`${person.realName} (${person.nickname}) 애뉴얼 파티 참가`} onChange={e => void setAttendance(person, e.target.checked)} /></label></td>
        <td>{person.passwordSet ? '설정됨' : '설정 필요'}</td><td><div className="admin-member-actions"><button type="button" className="btn btn-subtle" disabled={Boolean(busy) || ended} onClick={() => requestPasswordReset(person)} aria-label={`${person.realName} 비밀번호 재설정`}><KeyRound />비밀번호 재설정</button><button type="button" className="btn btn-danger" disabled={Boolean(busy) || ended} onClick={() => confirmParticipantDeletion(person)} aria-label={`${person.realName} 사용자 삭제`}><Trash2 />삭제</button></div></td></tr>)}</tbody></table></div> : <p className="small-copy">등록된 참여자가 없어요.</p>}<p className="small-copy">비밀번호가 없는 기존 계정은 본인이 로그인한 상태에서 비밀번호를 설정할 수 있어요.</p></section>
    </div>
    <section className="glass-panel admin-card moderation-card"><h2>전체편지 관리</h2><p className="quiet-copy">전체편지 내용을 확인하고 필요한 편지를 숨길 수 있어요.</p>{view.letters.length ? <div className="moderation-list">{view.letters.map(letter => <article className={`letter-item ${letter.hidden ? 'is-hidden' : ''}`} key={letter.id}><OrnamentIcon kind={letter.ornament} /><div><span className="small-copy">전체편지 · {new Date(letter.createdAt).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' })}</span><p>{letter.body}</p><code className="small-copy">{letter.id}</code></div><div className="admin-letter-actions"><button className="btn btn-subtle" disabled={Boolean(busy) || ended} onClick={() => void hide(letter)}>{letter.hidden ? <Eye /> : <EyeOff />}{letter.hidden ? '다시 표시' : '숨기기'}</button><button type="button" className="btn btn-danger" aria-label="전체편지 삭제" disabled={Boolean(busy) || ended} onClick={() => void prepareLetterDeletion(letter)}><Trash2 />편지 삭제</button></div></article>)}</div> : <p className="quiet-copy empty-copy">보관된 전체편지가 없어요.</p>}<button type="button" className="admin-private-lock" aria-label="비밀편지 관리" disabled={Boolean(busy) || ended || privateUnlocking} onClick={openPrivatePin} /></section>
    <section className="glass-panel admin-card admin-delete-section"><div><h2>전체 자료 삭제</h2><p className="quiet-copy">행사 운영이 끝나면 직접 삭제할 수 있어요. 이 작업은 계정의 실명·닉네임·비밀번호 정보와 모든 편지·추첨 자료를 함께 삭제해요.</p></div><button className="btn btn-danger" disabled={Boolean(busy) || ended} onClick={() => { setDeletePhrase(''); setConfirmAll(true); }}><Trash2 />전체 자료 삭제</button></section>
    <p className="small-copy admin-footnote">작성과 열람은 직접 열고 닫고, 공개 후 3일이 지나면 자료를 삭제해주세요.</p>
  </div>
  {letterToDelete && !letterToDelete.isPrivate ? <Modal title="전체편지를 삭제할까요?" onClose={closeLetterDelete}><LetterDeleteConfirmation target={letterToDelete} loading={letterDeleteLoading} error={letterDeleteError} pending={busy === `letter:${letterToDelete.id}`} disabled={Boolean(busy)} onCancel={closeLetterDelete} onDelete={() => void removeLetter()} /></Modal> : null}
  {participantToDelete ? <Modal title="이 사용자를 삭제할까요?" onClose={closeParticipantDelete}>
    <p className="quiet-copy"><strong>{participantToDelete.realName}</strong><br />닉네임: {participantToDelete.nickname}</p>
    <p className="quiet-copy">이 사용자의 계정과 작성한 편지·받은 편지가 함께 삭제돼요. 완료된 추첨 기록은 유지되며, 삭제한 자료는 되돌릴 수 없어요.</p>
    <p className="small-copy">현재 추첨에 참여 중인 사용자는 추첨이 끝난 뒤 삭제할 수 있어요.</p>
    {participantDeleteError ? <p className="error-text" role="alert">{participantDeleteError}</p> : null}
    {busy === `participant:${participantToDelete.id}` ? <p className="small-copy" role="status">삭제 중에는 창을 닫아도 작업이 계속돼요.</p> : null}
    <div className="admin-confirm-actions"><button type="button" className="btn btn-subtle" onClick={closeParticipantDelete}>닫기</button><button type="button" className="btn btn-danger" disabled={Boolean(busy)} onClick={() => void removeParticipant()}><Trash2 />{busy === `participant:${participantToDelete.id}` ? '삭제 중…' : '이 사용자 삭제'}</button></div>
  </Modal> : null}
  {pinOpen ? <Modal title="관리 PIN 확인" hideTitle onClose={() => { void lockPrivate(); }}>
    <form className="form-stack" onSubmit={unlockPrivate}><label className="field"><span>관리 PIN</span><input type="password" inputMode="numeric" autoComplete="off" autoFocus maxLength={4} pattern="[0-9]{4}" required value={privatePin} onChange={event => { setPrivatePin(event.target.value); setPinError(''); }} placeholder="PIN 4자리" /></label>{pinError ? <p className="error-text" role="alert">{pinError}</p> : null}<button className="btn btn-primary" disabled={privateUnlocking}>{privateUnlocking ? '확인 중…' : '확인'}</button></form>
  </Modal> : null}
  {passwordResetOpen && passwordResetTarget ? <Modal title="비밀번호 재설정" onClose={clearPasswordResetLocal}>
    <p className="modal-intro"><strong>{passwordResetTarget.realName}</strong> · {passwordResetTarget.nickname}<br />재설정하면 이 사용자의 기존 로그인 상태가 모두 종료돼요.</p>
    <form className="form-stack" onSubmit={resetParticipantPassword}><label className="field"><span>새 비밀번호</span><input type="password" autoComplete="new-password" autoFocus required minLength={1} maxLength={1024} value={resetPassword} onChange={event => { setResetPassword(event.target.value); setPasswordResetError(''); }} /></label><label className="field"><span>새 비밀번호 확인</span><input type="password" autoComplete="new-password" required minLength={1} maxLength={1024} value={resetPasswordConfirm} onChange={event => { setResetPasswordConfirm(event.target.value); setPasswordResetError(''); }} /></label>{passwordResetError ? <p className="error-text" role="alert">{passwordResetError}</p> : null}{busy === `password:${passwordResetTarget.id}` ? <p className="small-copy" role="status">창을 닫아도 재설정 작업은 계속돼요.</p> : null}<div className="admin-confirm-actions"><button type="button" className="btn btn-subtle" onClick={clearPasswordResetLocal}>취소</button><button className="btn btn-primary" disabled={Boolean(busy) || !resetPassword.length || !resetPasswordConfirm.length || resetPassword !== resetPasswordConfirm}>{busy === `password:${passwordResetTarget.id}` ? '재설정 중…' : '비밀번호 재설정'}</button></div></form>
  </Modal> : null}
  {privateOpen ? <Modal title={letterToDelete?.isPrivate ? '비밀편지를 삭제할까요?' : previewId ? '비밀편지 내용' : '비밀편지 관리'} onClose={() => { void lockPrivate(); }} wide className="admin-private-modal">
    {letterToDelete?.isPrivate ? <LetterDeleteConfirmation target={letterToDelete} loading={letterDeleteLoading} error={letterDeleteError} pending={busy === `letter:${letterToDelete.id}`} disabled={Boolean(busy)} onCancel={closeLetterDelete} onDelete={() => void removeLetter()} /> : previewId ? <>
      <button type="button" className="btn btn-subtle" onClick={closePreview}><ArrowLeft />목록으로</button>
      {previewContext ? <p className="modal-intro admin-private-route">{privateLetterRoute(previewContext)}<span className="admin-private-sender-mode">{previewContext.senderVisibility === 'named' ? '실명' : '익명'}</span></p> : null}
      {previewLoading ? <p className="loading-note" role="status">편지 내용을 불러오고 있어요.</p> : null}
      {previewError ? <p className="error-text" role="alert">{previewError}</p> : null}
      {previewLetter ? <><div className="letter-paper"><OrnamentIcon kind={previewLetter.ornament} /><span className="letter-to">{new Date(previewLetter.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span><p>{previewLetter.body}</p></div>{previewContext ? <button type="button" className="btn btn-danger" aria-label="비밀편지 삭제" disabled={Boolean(busy)} onClick={() => void prepareLetterDeletion({ ...previewContext, body: previewLetter.body })}><Trash2 />편지 삭제</button> : null}</> : null}
    </> : <>
      <p className="modal-intro">발신자와 수신자를 실명으로 확인할 수 있어요. 창을 닫으면 다시 잠겨요.</p>
      {privateError ? <p className="error-text" role="alert">{privateError}</p> : null}
      {privateLoading && !privateLetters.length ? <p className="loading-note" role="status">비밀편지 목록을 불러오고 있어요.</p> : null}
      {privateLetters.length ? <div className="moderation-list">{privateLetters.map(letter => <article className={`letter-item ${letter.hidden ? 'is-hidden' : ''}`} key={letter.id}><OrnamentIcon kind={letter.ornament} /><div><p>{privateLetterRoute(letter)}</p><span className="admin-private-sender-mode">{letter.senderVisibility === 'named' ? '실명' : '익명'}</span><span className="small-copy">{new Date(letter.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></div><div className="admin-letter-actions"><button type="button" className="btn btn-subtle" disabled={Boolean(busy)} onClick={() => void inspectPrivateLetter(letter)}><Eye />내용 확인</button><button type="button" className="btn btn-subtle" disabled={Boolean(busy)} onClick={() => void hide(letter)}>{letter.hidden ? <Eye /> : <EyeOff />}{letter.hidden ? '다시 표시' : '숨기기'}</button><button type="button" className="btn btn-danger" aria-label="비밀편지 삭제" disabled={Boolean(busy)} onClick={() => void prepareLetterDeletion(letter)}><Trash2 />편지 삭제</button></div></article>)}</div> : !privateLoading ? <p className="quiet-copy empty-copy">보관된 비밀편지가 없어요.</p> : null}
    </>}
  </Modal> : null}
  {confirmReading ? <Modal title="편지 열람을 열까요?" onClose={() => setConfirmReading(false)}><p className="quiet-copy">편지 작성을 마감하고 전체편지를 공개해요. 비밀편지는 지정한 수신자에게 열려요.</p><div className="admin-confirm-actions"><button className="btn btn-subtle" onClick={() => setConfirmReading(false)}>돌아가기</button><button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => void settings('readingOpen', true)}>{busy === 'readingOpen' ? '변경 중…' : '열람 열기'}</button></div>{error ? <p className="error-text" role="alert">{error}</p> : null}</Modal> : null}
  {confirmAll ? <Modal title="전체 자료를 영구 삭제할까요?" onClose={() => setConfirmAll(false)}><p className="quiet-copy">실명·닉네임·비밀번호 정보·전체편지·비밀편지·추첨 자료를 모두 지우며 되돌릴 수 없어요.</p><form className="form-stack admin-delete-form" onSubmit={removeAllData}><label className="field"><span>확인하려면 <strong>{DELETE_PHRASE}</strong>를 그대로 입력해주세요</span><input value={deletePhrase} onChange={event => setDeletePhrase(event.target.value)} autoComplete="off" spellCheck={false} placeholder={DELETE_PHRASE} /></label>{error ? <p className="error-text" role="alert">{error}</p> : null}<div className="admin-actions"><button type="button" className="btn btn-subtle" onClick={() => setConfirmAll(false)}>돌아가기</button><button className="btn btn-danger" disabled={Boolean(busy) || deletePhrase !== DELETE_PHRASE}>{busy === 'all-data' ? '삭제 중…' : '전체 자료 영구 삭제'}</button></div></form></Modal> : null}
  </main>;
}

function LetterDeleteConfirmation({ target, loading, error, pending, disabled, onCancel, onDelete }: { target: LetterDeleteTarget; loading: boolean; error: string; pending: boolean; disabled: boolean; onCancel: () => void; onDelete: () => void }) {
  return <>
    <p className="quiet-copy">{target.isPrivate ? '비밀편지' : '전체편지'}{target.context ? ` · ${target.context}` : ''}</p>
    {loading ? <p className="loading-note" role="status">삭제할 편지를 확인하고 있어요.</p> : target.excerpt ? <div className="letter-paper"><p>{target.excerpt}</p></div> : null}
    <p className="quiet-copy">편지를 영구 삭제합니다. 되돌릴 수 없습니다.</p>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    {pending ? <p className="small-copy" role="status">창을 닫아도 삭제 작업은 계속돼요.</p> : null}
    <div className="admin-confirm-actions"><button type="button" className="btn btn-subtle" onClick={onCancel}>취소</button><button type="button" className="btn btn-danger" disabled={disabled || loading || Boolean(error)} onClick={onDelete}><Trash2 />{pending ? '삭제 중…' : '이 편지 영구 삭제'}</button></div>
  </>;
}
