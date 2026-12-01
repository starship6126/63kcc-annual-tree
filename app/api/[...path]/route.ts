import { NextRequest, NextResponse } from 'next/server';
import { readState, transact } from '@/lib/store';
import { attemptAdmission } from '@/lib/admission';
import { deleteUnusedParticipationCodes, issueParticipationCodes, participationCodeInventory } from '@/lib/participation-codes';
import { participationCodeCsv } from '@/lib/participation-code-csv';
import { AppError, assertAlive, deleteManagedLetter, drawWinners, eraseEvent, eventView, finishDraw, getLetter, isDrawDue, isReadingOpen, listLetters, memberFor, removeLetter, removeParticipant, reveal, safeDraw, safeLetter, safeMember, saveLetter, setReadingOpen, setWritingOpen, throttle, type State } from '@/lib/domain';
import { digest, equal, isParticipationCode, normalizeCode, PRIVATE_ADMIN_SESSION_MS, readSession, signSession } from '@/lib/security';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
const MEMBER_COOKIE = 'kcc_member';
const ADMIN_COOKIE = 'kcc_admin';
const PRIVATE_ADMIN_COOKIE = 'kcc_private_admin';
type Context = { params: Promise<{ path: string[] }> };
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0', 'Vary': 'Cookie' } });
}
function identities(req: NextRequest) {
  return { memberId: readSession(req.cookies.get(MEMBER_COOKIE)?.value, 'member'),
    isAdmin: readSession(req.cookies.get(ADMIN_COOKIE)?.value, 'admin') === 'operator' };
}
function admin(req: NextRequest) { if (!identities(req).isAdmin) throw new AppError(401, '운영자 로그인이 필요해요.'); }
function privateAdmin(req: NextRequest) {
  admin(req);
  if (readSession(req.cookies.get(PRIVATE_ADMIN_COOKIE)?.value, 'private-admin') !== 'operator') throw new AppError(403, '비밀편지 관리 잠금을 먼저 해제해주세요.');
}
function member(req: NextRequest, state: State) { return memberFor(state, identities(req).memberId); }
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
async function handleGet(req: NextRequest, path: string[]) {
  const joined = path.join('/');
  if (joined === 'cron/cleanup') {
    const key = process.env.CRON_SECRET;
    if (!key || !equal(req.headers.get('authorization') || '', `Bearer ${key}`)) throw new AppError(401, '인증이 필요해요.');
    return json({ ok: true, automaticCleanup: false });
  }
  const isAdminPreview = path.length === 3 && path[0] === 'admin' && path[1] === 'letters';
  if (path[0] === 'admin') admin(req);
  if (joined === 'admin/private/letters') privateAdmin(req);
  let state = await readState();
  if ((joined === 'event' || joined === 'admin') && isDrawDue(state)) {
    state = await transact(latest => {
      // A concurrent erase or another finisher must win over this stale read.
      if (!latest.expired && isDrawDue(latest)) finishDraw(latest);
      return latest;
    });
  }
  const identity = identities(req);
  if (joined === 'event') return json(eventView(state, identity.memberId, identity.isAdmin));
  if (joined === 'admin/codes/export.csv') return new NextResponse(participationCodeCsv(participationCodeInventory(state)), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="kcc-participation-codes.csv"',
      'Cache-Control': 'private, no-store, max-age=0', 'Vary': 'Cookie' },
  });
  if (joined === 'admin') {
    const alive = !state.expired;
    const total = alive ? state.codes.length : 0;
    const claimed = alive ? state.codes.filter(code => code.claimedBy !== null).length : 0;
    return json({ event: eventView(state, identity.memberId, true), codeStats: { total, claimed, available: total - claimed },
      participationCodes: participationCodeInventory(state),
      letters: alive ? state.letters.filter(l => l.recipientId === null).map(l => ({ id: l.id, body: l.body, ornament: l.ornament,
        recipientId: null, createdAt: l.createdAt, hidden: l.hidden })) : [],
      participants: alive ? state.participants.map(p => ({ id: p.ticketId, nickname: p.nickname, realName: p.realName })) : [] });
  }
  assertAlive(state);
  if (joined === 'admin/private/letters') return json({ letters: state.letters.filter(l => l.recipientId !== null).map(l => ({
    id: l.id, body: '', ornament: l.ornament, recipientId: 'private', createdAt: l.createdAt, hidden: l.hidden,
    senderName: state.participants.find(p => p.id === l.authorId)?.realName,
    recipientName: state.participants.find(p => p.id === l.recipientId)?.realName,
  })) });
  if (isAdminPreview) {
    const letter = state.letters.find(letter => letter.id === path[2]);
    if (!letter) throw new AppError(404, '편지를 찾을 수 없어요.');
    if (letter.recipientId !== null) privateAdmin(req);
    return json({ letter: { id: letter.id, body: letter.body, ornament: letter.ornament,
      recipientId: letter.recipientId === null ? null : 'private', createdAt: letter.createdAt, hidden: letter.hidden } });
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
  if (path[0] === 'letters' && path.length === 2) return json({ letter: getLetter(state, member(req, state).id, path[1]) });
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
  if (req.method === 'POST' && joined === 'auth') {
    const code = normalizeCode(input.code);
    const codeHash = isParticipationCode(code) ? digest(code) : null;
    const result = await transact(state => attemptAdmission(state, codeHash, input, limitKey(req, 'join')));
    if (result.kind === 'throttled') throw new AppError(429, '잠시 후 다시 시도해주세요.');
    if (result.kind === 'invalid') throw new AppError(401, '참여코드를 다시 확인해주세요.');
    if (result.kind === 'rejected') throw new AppError(result.status, result.message);
    if (!result.member) return json({ needsRegistration: true });
    return setCookie(json({ me: safeMember(result.member) }), MEMBER_COOKIE, signSession(result.member.id, 'member'), 30 * 24 * 3600);
  }
  if (req.method === 'POST' && joined === 'admin/login') {
    await limit(req, 'operator');
    const key = process.env.ADMIN_KEY;
    if (!key || typeof input.key !== 'string' || !equal(input.key, key)) throw new AppError(401, '운영자 키를 확인해주세요.');
    return setCookie(setCookie(json({ ok: true }), ADMIN_COOKIE, signSession('operator', 'admin'), 24 * 3600), PRIVATE_ADMIN_COOKIE, '', 0, '/api/admin');
  }
  if (path[0] === 'admin') {
    admin(req);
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
    if (req.method === 'DELETE' && path.length === 3 && path[1] === 'participants') {
      if (input.confirm !== path[2]) throw new AppError(400, '삭제할 참여자를 다시 확인해주세요.');
      return json(await transact(state => removeParticipant(state, path[2])));
    }
    if (req.method === 'POST' && joined === 'admin/codes') {
      const codes = await transact(state => issueParticipationCodes(state, input.count));
      return json({ codes });
    }
    if (req.method === 'DELETE' && joined === 'admin/codes') return json(await transact(state => deleteUnusedParticipationCodes(state)));
    if (req.method === 'PATCH' && joined === 'admin/settings') {
      const writing = Object.hasOwn(input, 'writingOpen');
      const reading = Object.hasOwn(input, 'readingOpen');
      if ((!writing && !reading) || (writing && typeof input.writingOpen !== 'boolean') || (reading && typeof input.readingOpen !== 'boolean')) throw new AppError(400, '열기·닫기 상태를 확인해주세요.');
      const event = await transact(state => {
        assertAlive(state);
        if (reading) setReadingOpen(state, input.readingOpen as boolean);
        if (writing) setWritingOpen(state, input.writingOpen as boolean);
        return eventView(state, identities(req).memberId, true);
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
    if (req.method === 'POST' && joined === 'admin/draw') return json({ draw: await transact(state => safeDraw(state, drawWinners(state))) });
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
    const { memberId } = identities(req);
    if (!memberId) throw new AppError(401, '참여코드로 먼저 입장해주세요.');
    if (req.method === 'POST' && path.length === 1) {
      const letter = await transact(state => { const p = memberFor(state, memberId); return saveLetter(state, p.id, input); });
      return json({ letter: { id: letter.id } }, 201);
    }
    if (req.method === 'PATCH' && path.length === 2) {
      await transact(state => saveLetter(state, memberId, input, path[1])); return json({ ok: true });
    }
    if (req.method === 'DELETE' && path.length === 2) {
      await transact(state => removeLetter(state, memberId, path[1])); return json({ ok: true });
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
