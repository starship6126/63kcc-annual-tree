import { NextRequest, NextResponse } from 'next/server';
import { readState, transact } from '@/lib/store';
import { isLoginBlocked, recordLoginFailure, takeAccountAuthBurst } from '@/lib/admission';
import { completeLogin, deleteOwnAccount, normalizeLoginNickname, passwordInput, passwordSnapshot, setAccountPassword, signupAccount, updateAccountName } from '@/lib/account-auth';
import { hashPassword, verifyPassword } from '@/lib/passwords';
import { participantCsv } from '@/lib/participant-csv';
import { AppError, LetterAlreadySubmitted, assertAlive, deleteManagedLetter, drawWinners, eraseEvent, eventView, finishDraw, getLetter, isDrawDue, isReadingOpen, listLetters, memberForSession, memberSessionSubject, resolveMemberSession, removeLetter, removeParticipant, reveal, safeDraw, safeLetter, safeMember, saveLetter, setReadingOpen, setWritingOpen, submitLetter, throttle, type Member, type State } from '@/lib/domain';
import { digest, equal, PRIVATE_ADMIN_SESSION_MS, readSession, signSession } from '@/lib/security';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
const MEMBER_COOKIE = 'kcc_member';
const ADMIN_COOKIE = 'kcc_admin';
const PRIVATE_ADMIN_COOKIE = 'kcc_private_admin';
const readRoutes = new Set(['tree', 'event', 'admin', 'admin/participants/export.csv', 'admin/private/letters', 'people', 'letters']);
type Context = { params: Promise<{ path: string[] }> };
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0', 'Vary': 'Cookie' } });
}
function identities(req: NextRequest) {
  return { memberSubject: readSession(req.cookies.get(MEMBER_COOKIE)?.value, 'member'),
    isAdmin: readSession(req.cookies.get(ADMIN_COOKIE)?.value, 'admin') === 'operator' };
}
function admin(req: NextRequest) { if (!identities(req).isAdmin) throw new AppError(401, '운영자 로그인이 필요해요.'); }
function privateAdmin(req: NextRequest) {
  admin(req);
  if (readSession(req.cookies.get(PRIVATE_ADMIN_COOKIE)?.value, 'private-admin') !== 'operator') throw new AppError(403, '비밀편지 관리 잠금을 먼저 해제해주세요.');
}
function member(req: NextRequest, state: State) { return memberForSession(state, identities(req).memberSubject); }
function memberResponse(value: Member) {
  return setCookie(json({ me: safeMember(value) }), MEMBER_COOKIE, signSession(memberSessionSubject(value), 'member'), 30 * 24 * 3600);
}
function resolvedMemberId(state: State, req: NextRequest) { return resolveMemberSession(state, identities(req).memberSubject)?.id ?? null; }
function removedCodeAdmission(): never { throw new AppError(410, '참여코드 입장은 종료됐어요. 닉네임과 비밀번호로 로그인하거나 새로 가입해주세요.'); }
function setCookie(response: NextResponse, key: string, value: string, seconds: number, path = '/') {
  response.cookies.set(key, value, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path, maxAge: seconds });
  return response;
}
async function body(req: NextRequest): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 16000) throw new AppError(413, '입력 내용이 너무 길어요.');
  try { const value = JSON.parse(text || '{}'); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value; }
  catch { throw new AppError(400, '입력 형식을 확인해주세요.'); }
}
function enforceOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (!origin || origin !== new URL(req.url).origin) throw new AppError(403, '사이트에서 다시 시도해주세요.');
}
function limitKey(req: NextRequest, namespace: string) {
  const ip = (req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
  return digest(`${namespace}:${ip}`);
}
async function limit(req: NextRequest, namespace: string, requireAlive = false) {
  const allowed = await transact(state => { if (requireAlive) assertAlive(state); return throttle(state, limitKey(req, namespace)); });
  if (!allowed) throw new AppError(429, '잠시 후 다시 시도해주세요.');
}
async function limitAccountBurst(req: NextRequest) {
  const allowed = await transact(state => { assertAlive(state); return takeAccountAuthBurst(state, limitKey(req, 'account-auth')); });
  if (!allowed) throw new AppError(429, '잠시 후 다시 시도해주세요.');
}
async function verifyCurrentPassword(req: NextRequest, value: unknown) {
  const current = await readState();
  const account = member(req, current);
  if (!account.passwordHash) throw new AppError(409, '먼저 비밀번호를 설정해주세요.');
  if (typeof value !== 'string' || !value.length || value.length > 1024) throw new AppError(400, '현재 비밀번호를 입력해주세요.');
  const attemptKey = limitKey(req, 'change-password');
  if (isLoginBlocked(current, attemptKey, account.id)) throw new AppError(429, '잠시 후 다시 시도해주세요.');
  await limitAccountBurst(req);
  if (!await verifyPassword(value, account.passwordHash)) {
    const failure = await transact(state => recordLoginFailure(state, attemptKey, member(req, state).id));
    if (failure === 'throttled') throw new AppError(429, '잠시 후 다시 시도해주세요.');
    throw new AppError(403, '현재 비밀번호가 맞지 않아요.');
  }
  return { account, attemptKey };
}
function verifiedMember(req: NextRequest, state: State, proof: Awaited<ReturnType<typeof verifyCurrentPassword>>) {
  const current = member(req, state);
  if (current.id !== proof.account.id || current.passwordHash !== proof.account.passwordHash || current.sessionToken !== proof.account.sessionToken)
    throw new AppError(409, '계정 정보가 변경되었어요. 다시 시도해주세요.');
  if (isLoginBlocked(state, proof.attemptKey, current.id)) throw new AppError(429, '잠시 후 다시 시도해주세요.');
  return current;
}
async function handleGet(req: NextRequest, path: string[]) {
  const joined = path.join('/');
  if (joined === 'cron/cleanup') {
    const key = process.env.CRON_SECRET;
    if (!key || !equal(req.headers.get('authorization') || '', `Bearer ${key}`)) throw new AppError(401, '인증이 필요해요.');
    return json({ ok: true, automaticCleanup: false });
  }
  const isAdminPreview = path.length === 3 && path[0] === 'admin' && path[1] === 'letters';
  if (path[0] === 'admin') admin(req);
  if (path[0] === 'admin' && path[1] === 'codes') removedCodeAdmission();
  if (joined === 'admin/private/letters') privateAdmin(req);
  const isLetter = path[0] === 'letters' && path.length === 2;
  if (!readRoutes.has(joined) && !isLetter && !isAdminPreview) throw new AppError(404, '페이지를 찾을 수 없어요.');
  let state = await readState();
  if ((joined === 'tree' || joined === 'event' || joined === 'admin') && isDrawDue(state)) {
    state = await transact(latest => {
      // A concurrent erase or another finisher must win over this stale read.
      if (!latest.expired && isDrawDue(latest)) finishDraw(latest);
      return latest;
    });
  }
  if (joined === 'tree') {
    // Only the anonymous visual projection may be shared between attendees.
    // Account state and all letter bodies continue through uncached endpoints.
    return NextResponse.json(eventView(state, null, false), { headers: {
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'Vercel-CDN-Cache-Control': 'public, s-maxage=10',
    } });
  }
  const identity = identities(req);
  if (joined === 'event') return json(eventView(state, resolvedMemberId(state, req), identity.isAdmin));
  if (joined === 'admin/participants/export.csv') return new NextResponse(participantCsv(state.expired ? [] : state.participants.map(participant => ({
    realName: participant.realName, nickname: participant.nickname, passwordSet: Boolean(participant.passwordHash),
  }))), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="kcc-participants.csv"',
      'Cache-Control': 'private, no-store, max-age=0', 'Vary': 'Cookie' },
  });
  if (joined === 'admin') {
    const alive = !state.expired;
    return json({ event: eventView(state, resolvedMemberId(state, req), true),
      letters: alive ? state.letters.filter(l => l.recipientId === null).map(l => ({ id: l.id, body: l.body, ornament: l.ornament,
        recipientId: null, createdAt: l.createdAt, hidden: l.hidden })) : [],
      participants: alive ? state.participants.map(p => ({ id: p.ticketId, nickname: p.nickname, realName: p.realName, attendsParty: p.attendsParty === true, passwordSet: Boolean(p.passwordHash) })) : [] });
  }
  assertAlive(state);
  if (joined === 'admin/private/letters') return json({ letters: state.letters.filter(l => l.recipientId !== null).map(l => ({
    id: l.id, body: '', ornament: l.ornament, recipientId: 'private', createdAt: l.createdAt, hidden: l.hidden,
    senderVisibility: l.senderVisibility === 'named' ? 'named' : 'anonymous',
    senderName: state.participants.find(p => p.id === l.authorId)?.realName,
    recipientName: state.participants.find(p => p.id === l.recipientId)?.realName,
  })) });
  if (isAdminPreview) {
    const letter = state.letters.find(letter => letter.id === path[2]);
    if (!letter) throw new AppError(404, '편지를 찾을 수 없어요.');
    if (letter.recipientId !== null) privateAdmin(req);
    return json({ letter: { id: letter.id, body: letter.body, ornament: letter.ornament,
      recipientId: letter.recipientId === null ? null : 'private', createdAt: letter.createdAt, hidden: letter.hidden,
      ...(letter.recipientId !== null ? { senderVisibility: letter.senderVisibility === 'named' ? 'named' : 'anonymous' } : {}) } });
  }
  if (joined === 'people') {
    member(req, state);
    const query = (req.nextUrl.searchParams.get('q') || '').normalize('NFKC').trim();
    if (query.length < 1) return json({ people: [] });
    return json({ people: state.participants.filter(p => p.realName.includes(query)).slice(0, 20).map(p => ({ id: p.id, name: p.realName })) });
  }
  if (joined === 'letters') {
    const mode = req.nextUrl.searchParams.get('mode') || 'public';
    if (identity.isAdmin && mode === 'public') return json({ letters: isReadingOpen(state) ? state.letters.filter(l => !l.hidden && l.recipientId === null).map(l => safeLetter(l, state, false)).reverse() : [] });
    return json({ letters: listLetters(state, member(req, state).id, mode) });
  }
  if (isLetter) return json({ letter: getLetter(state, member(req, state).id, path[1]) });
  throw new AppError(404, '페이지를 찾을 수 없어요.');
}
async function handleWrite(req: NextRequest, path: string[]) {
  enforceOrigin(req);
  const joined = path.join('/');
  if (req.method === 'DELETE' && (joined === 'auth' || joined === 'admin/login')) {
    const response = setCookie(json({ ok: true }), joined === 'auth' ? MEMBER_COOKIE : ADMIN_COOKIE, '', 0);
    return joined === 'admin/login' ? setCookie(response, PRIVATE_ADMIN_COOKIE, '', 0, '/api/admin') : response;
  }
  const input = await body(req);
  if (req.method === 'POST' && joined === 'auth') removedCodeAdmission();
  if (req.method === 'POST' && joined === 'auth/register') {
    const password = passwordInput(input);
    await limitAccountBurst(req);
    const passwordHash = await hashPassword(password);
    const registered = await transact(state => signupAccount(state, input, passwordHash));
    return memberResponse(registered);
  }
  if (req.method === 'POST' && joined === 'auth/login') {
    const nickname = normalizeLoginNickname(input.nickname);
    if (typeof input.password !== 'string' || !input.password.length || input.password.length > 1024)
      throw new AppError(400, '비밀번호를 입력해주세요.');
    await limitAccountBurst(req);
    const state = await readState(); assertAlive(state);
    const loginKey = limitKey(req, 'account-login');
    if (isLoginBlocked(state, loginKey, nickname)) throw new AppError(429, '잠시 후 다시 시도해주세요.');
    const snapshot = passwordSnapshot(state, input.nickname);
    const verified = await verifyPassword(input.password, snapshot?.passwordHash ?? '');
    const result = await transact(latest => {
      assertAlive(latest);
      if (isLoginBlocked(latest, loginKey, nickname)) return { account: null, throttled: true };
      const account = verified && snapshot ? completeLogin(latest, snapshot) : null;
      if (account) return { account, throttled: false };
      return { account: null, throttled: recordLoginFailure(latest, loginKey, nickname) === 'throttled' };
    });
    if (result.throttled) throw new AppError(429, '잠시 후 다시 시도해주세요.');
    if (!result.account) throw new AppError(401, '닉네임과 비밀번호를 다시 확인해주세요.');
    return memberResponse(result.account);
  }
  if (req.method === 'PATCH' && (joined === 'auth/nickname' || joined === 'auth/real-name')) {
    const field = joined === 'auth/nickname' ? 'nickname' : 'realName';
    const updated = await transact(state => updateAccountName(state, member(req, state), field, input[field]));
    return json({ me: safeMember(updated) });
  }
  if (req.method === 'DELETE' && joined === 'auth/account') {
    const proof = await verifyCurrentPassword(req, input.currentPassword);
    const deleted = await transact(state => deleteOwnAccount(state, verifiedMember(req, state, proof)));
    return setCookie(json(deleted), MEMBER_COOKIE, '', 0);
  }
  if (req.method === 'PATCH' && joined === 'auth/password') {
    const password = passwordInput(input);
    const proof = await verifyCurrentPassword(req, input.currentPassword);
    const hash = await hashPassword(password);
    const updated = await transact(state => {
      const account = verifiedMember(req, state, proof);
      return setAccountPassword(state, account.id, proof.account.passwordHash, hash, proof.account.sessionToken);
    });
    return memberResponse(updated);
  }
  if (req.method === 'POST' && joined === 'auth/password') {
    const password = passwordInput(input);
    const account = member(req, await readState());
    if (account.passwordHash) throw new AppError(409, '이미 비밀번호가 설정되어 있어요.');
    await limitAccountBurst(req);
    const passwordHash = await hashPassword(password);
    const updated = await transact(state => {
      const latest = member(req, state);
      return setAccountPassword(state, latest.id, account.passwordHash, passwordHash, account.sessionToken);
    });
    return memberResponse(updated);
  }
  if (req.method === 'POST' && joined === 'admin/login') {
    await limit(req, 'operator');
    const key = process.env.ADMIN_KEY;
    if (!key || typeof input.key !== 'string' || !equal(input.key, key)) throw new AppError(401, '운영자 키를 확인해주세요.');
    return setCookie(setCookie(json({ ok: true }), ADMIN_COOKIE, signSession('operator', 'admin'), 24 * 3600), PRIVATE_ADMIN_COOKIE, '', 0, '/api/admin');
  }
  if (path[0] === 'admin') {
    admin(req);
    if (path[1] === 'codes') removedCodeAdmission();
    if (req.method === 'POST' && path.length === 4 && path[1] === 'participants' && path[3] === 'password') {
      if (input.confirm !== path[2]) throw new AppError(400, '비밀번호를 초기화할 참여자를 다시 확인해주세요.');
      const password = passwordInput(input);
      const current = await readState(); assertAlive(current);
      const target = current.participants.find(participant => participant.ticketId === path[2]);
      if (!target) throw new AppError(404, '참여자를 찾을 수 없어요.');
      const expectedHash = target.passwordHash; const expectedSessionToken = target.sessionToken;
      const passwordHash = await hashPassword(password);
      await transact(state => {
        admin(req); assertAlive(state);
        const latest = state.participants.find(participant => participant.ticketId === path[2]);
        if (!latest) throw new AppError(404, '참여자를 찾을 수 없어요.');
        setAccountPassword(state, latest.id, expectedHash, passwordHash, expectedSessionToken);
      });
      return json({ reset: true });
    }
    if (joined === 'admin/private/unlock' && req.method === 'POST') {
      await limit(req, 'private', true);
      if (typeof input.pin !== 'string' || !equal(input.pin, '1040')) throw new AppError(403, '비밀편지 관리 비밀번호를 확인해주세요.');
      const now = Date.now();
      return setCookie(json({ unlocked: true, expiresAt: new Date(now + PRIVATE_ADMIN_SESSION_MS).toISOString() }),
        PRIVATE_ADMIN_COOKIE, signSession('operator', 'private-admin', now), PRIVATE_ADMIN_SESSION_MS / 1000, '/api/admin');
    }
    if (joined === 'admin/private/unlock' && req.method === 'DELETE') return setCookie(json({ unlocked: false }), PRIVATE_ADMIN_COOKIE, '', 0, '/api/admin');
    if (req.method === 'DELETE' && path.length === 3 && path[1] === 'letters') {
      if (input.confirm !== path[2]) throw new AppError(400, '삭제할 편지를 다시 확인해주세요.');
      return json(await transact(state => {
        assertAlive(state);
        const letter = state.letters.find(letter => letter.id === path[2]);
        if (!letter) throw new AppError(404, '편지를 찾을 수 없어요.');
        if (letter.recipientId !== null) privateAdmin(req);
        return deleteManagedLetter(state, path[2]);
      }));
    }
    if (req.method === 'PATCH' && path.length === 4 && path[1] === 'participants' && path[3] === 'attendance') {
      const { attendsParty } = input;
      if (typeof attendsParty !== 'boolean') throw new AppError(400, '파티 참가 여부를 확인해주세요.');
      return json(await transact(state => {
        assertAlive(state);
        const participant = state.participants.find(person => person.ticketId === path[2]);
        if (!participant) throw new AppError(404, '참여자를 찾을 수 없어요.');
        participant.attendsParty = attendsParty;
        return { attendsParty };
      }));
    }
    if (req.method === 'DELETE' && path.length === 3 && path[1] === 'participants') {
      if (input.confirm !== path[2]) throw new AppError(400, '삭제할 참여자를 다시 확인해주세요.');
      return json(await transact(state => removeParticipant(state, path[2])));
    }
    if (req.method === 'PATCH' && joined === 'admin/settings') {
      const writing = Object.hasOwn(input, 'writingOpen');
      const reading = Object.hasOwn(input, 'readingOpen');
      if ((!writing && !reading) || (writing && typeof input.writingOpen !== 'boolean') || (reading && typeof input.readingOpen !== 'boolean')) throw new AppError(400, '열기·닫기 상태를 확인해주세요.');
      const event = await transact(state => {
        assertAlive(state);
        if (reading) setReadingOpen(state, input.readingOpen as boolean);
        if (writing) setWritingOpen(state, input.writingOpen as boolean);
        return eventView(state, resolvedMemberId(state, req), true);
      });
      return json({ event });
    }
    if (req.method === 'DELETE' && joined === 'admin/data') {
      if (input.confirm !== '전체 자료 삭제') throw new AppError(400, '확인란에 ‘전체 자료 삭제’를 입력해주세요.');
      await transact(state => eraseEvent(state));
      return setCookie(json({ ok: true }), PRIVATE_ADMIN_COOKIE, '', 0, '/api/admin');
    }
    if (req.method === 'POST' && joined === 'admin/reveal') {
      const result = await transact(state => reveal(state));
      return json(result);
    }
    if (req.method === 'POST' && joined === 'admin/draw') {
      const previous = input.previousDrawnAt;
      if (previous !== undefined && previous !== null && typeof previous !== 'string') throw new AppError(400, '추첨 정보를 다시 확인해주세요.');
      const draw = await transact(state => safeDraw(state, drawWinners(state, Date.now(), previous)));
      return json({ draw });
    }
    if (req.method === 'POST' && joined === 'admin/draw/finish') return json({ draw: await transact(state => safeDraw(state, finishDraw(state))) });
    if (req.method === 'PATCH' && path.length === 3 && path[1] === 'letters') {
      if (typeof input.hidden !== 'boolean') throw new AppError(400, '숨김 상태를 확인해주세요.');
      await transact(state => {
        assertAlive(state);
        const letter = state.letters.find(l => l.id === path[2]);
        if (!letter) throw new AppError(404, '편지를 찾을 수 없어요.');
        if (letter.recipientId !== null) privateAdmin(req);
        letter.hidden = input.hidden as boolean;
      });
      return json({ ok: true });
    }
  }
  if (path[0] === 'letters') {
    const { memberSubject } = identities(req);
    if (!memberSubject) throw new AppError(401, '로그인 후 이용해주세요.');
    if (req.method === 'POST' && path.length === 1) {
      const id = await transact(state => submitLetter(state, member(req, state), input)).catch(error => {
        if (error instanceof LetterAlreadySubmitted) return error.letterId;
        throw error;
      });
      return json({ letter: { id } }, 201);
    }
    if (req.method === 'PATCH' && path.length === 2) {
      await transact(state => saveLetter(state, member(req, state).id, input, path[1])); return json({ ok: true });
    }
    if (req.method === 'DELETE' && path.length === 2) {
      await transact(state => removeLetter(state, member(req, state).id, path[1])); return json({ ok: true });
    }
  }
  throw new AppError(404, '요청을 찾을 수 없어요.');
}
async function route(req: NextRequest, context: Context) {
  try { const { path } = await context.params; return req.method === 'GET' ? await handleGet(req, path) : await handleWrite(req, path); }
  catch (error) {
    if (error instanceof AppError) return json({ error: error.message }, error.status);
    console.error('Event request failed', error instanceof Error ? error.name : 'UnknownError');
    return json({ error: '연결이 잠시 원활하지 않아요. 다시 시도해주세요.' }, 503);
  }
}
export const GET = route;
export const POST = route;
export const PATCH = route;
export const DELETE = route;
