import { NextRequest, NextResponse } from 'next/server';
import { start } from 'workflow/api';
import { retireEvent } from '@/workflows/retire-event';
import { readState, transact } from '@/lib/store';
import { attemptAdmission } from '@/lib/admission';
import { AppError, assertAlive, drawWinners, eventView, getLetter, listLetters, memberFor, phase, removeLetter, reveal, safeLetter, safeMember, saveLetter, throttle, type State } from '@/lib/domain';
import { digest, equal, newCode, normalizeCode, readSession, signSession } from '@/lib/security';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
const MEMBER_COOKIE = 'kcc_member';
const ADMIN_COOKIE = 'kcc_admin';
type Context = { params: Promise<{ path: string[] }> };
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0', 'Vary': 'Cookie' } });
}
function identities(req: NextRequest) {
  return { memberId: readSession(req.cookies.get(MEMBER_COOKIE)?.value, 'member'),
    isAdmin: readSession(req.cookies.get(ADMIN_COOKIE)?.value, 'admin') === 'operator' };
}
function admin(req: NextRequest) { if (!identities(req).isAdmin) throw new AppError(401, '운영자 로그인이 필요해요.'); }
function member(req: NextRequest, state: State) { return memberFor(state, identities(req).memberId); }
function setCookie(response: NextResponse, key: string, value: string, seconds: number) {
  response.cookies.set(key, value, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: seconds });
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
async function limit(req: NextRequest, namespace: string) {
  const allowed = await transact(state => throttle(state, limitKey(req, namespace)));
  if (!allowed) throw new AppError(429, '잠시 후 다시 시도해주세요.');
}
async function handleGet(req: NextRequest, path: string[]) {
  const joined = path.join('/');
  if (joined === 'cron/cleanup') {
    const key = process.env.CRON_SECRET;
    if (!key || !equal(req.headers.get('authorization') || '', `Bearer ${key}`)) throw new AppError(401, '인증이 필요해요.');
    await readState(); return json({ ok: true });
  }
  const state = await readState();
  const identity = identities(req);
  if (joined === 'event') return json(eventView(state, identity.memberId, identity.isAdmin));
  if (joined === 'admin') {
    admin(req);
    const currentPhase = phase(state);
    const visible = currentPhase === 'revealed';
    const total = currentPhase === 'expired' ? 0 : state.codes.length;
    const claimed = currentPhase === 'expired' ? 0 : state.codes.filter(code => code.claimedBy !== null).length;
    return json({ event: eventView(state, identity.memberId, true), codeStats: { total, claimed, available: total - claimed },
      letters: state.letters.map(l => ({ id: l.id, body: visible && l.recipientId === null ? l.body : '', ornament: l.ornament,
        recipientId: l.recipientId ? 'private' : null, createdAt: l.createdAt, hidden: l.hidden })),
      participants: state.participants.map(p => ({ id: p.ticketId, nickname: p.nickname })) });
  }
  assertAlive(state);
  if (joined === 'people') {
    member(req, state);
    const query = (req.nextUrl.searchParams.get('q') || '').normalize('NFKC').trim();
    if (query.length < 1) return json({ people: [] });
    return json({ people: state.participants.filter(p => p.realName.includes(query)).slice(0, 20).map(p => ({ id: p.id, name: p.realName })) });
  }
  if (joined === 'letters') {
    const mode = req.nextUrl.searchParams.get('mode') || 'public';
    if (identity.isAdmin && mode === 'public') return json({ letters: phase(state) === 'revealed' ? state.letters.filter(l => !l.hidden && l.recipientId === null).map(l => safeLetter(l, state, false)).reverse() : [] });
    return json({ letters: listLetters(state, member(req, state).id, mode) });
  }
  if (path[0] === 'letters' && path.length === 2) return json({ letter: getLetter(state, member(req, state).id, path[1]) });
  throw new AppError(404, '페이지를 찾을 수 없어요.');
}
async function handleWrite(req: NextRequest, path: string[]) {
  enforceOrigin(req);
  const joined = path.join('/');
  if (req.method === 'DELETE' && (joined === 'auth' || joined === 'admin/login')) return setCookie(json({ ok: true }), joined === 'auth' ? MEMBER_COOKIE : ADMIN_COOKIE, '', 0);
  const input = await body(req);
  if (req.method === 'POST' && joined === 'auth') {
    const code = normalizeCode(input.code);
    const codeHash = /^[A-F0-9]{16}$/.test(code) ? digest(code) : null;
    const result = await transact(state => attemptAdmission(state, codeHash, input, limitKey(req, 'join')));
    if (result.kind === 'throttled') throw new AppError(429, '잠시 후 다시 시도해주세요.');
    if (result.kind === 'invalid') throw new AppError(401, '참여코드를 다시 확인해주세요.');
    if (!result.member) return json({ needsRegistration: true });
    return setCookie(json({ me: safeMember(result.member) }), MEMBER_COOKIE, signSession(result.member.id, 'member'), 30 * 24 * 3600);
  }
  if (req.method === 'POST' && joined === 'admin/login') {
    await limit(req, 'operator');
    const key = process.env.ADMIN_KEY;
    if (!key || typeof input.key !== 'string' || !equal(input.key, key)) throw new AppError(401, '운영자 키를 확인해주세요.');
    return setCookie(json({ ok: true }), ADMIN_COOKIE, signSession('operator', 'admin'), 24 * 3600);
  }
  if (path[0] === 'admin') {
    admin(req);
    if (req.method === 'POST' && joined === 'admin/codes') {
      const count = input.count;
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100) throw new AppError(400, '참여코드는 1~100개씩 만들 수 있어요.');
      const codes = await transact(state => {
        assertAlive(state);
        const hashes = new Set(state.codes.map(code => code.hash));
        const fresh: string[] = [];
        const pending: State['codes'] = [];
        for (let attempt = 0; fresh.length < count && attempt < count * 16; attempt++) {
          const code = newCode();
          const hash = digest(normalizeCode(code));
          if (hashes.has(hash)) continue;
          hashes.add(hash); fresh.push(code); pending.push({ hash, claimedBy: null });
        }
        if (fresh.length !== count) throw new AppError(503, '참여코드를 만들지 못했어요. 잠시 후 다시 시도해주세요.');
        state.codes.push(...pending);
        return fresh;
      });
      return json({ codes });
    }
    if (req.method === 'POST' && joined === 'admin/reveal') {
      const result = await transact(state => reveal(state));
      await start(retireEvent, [result.expiresAt]);
      return json(result);
    }
    if (req.method === 'POST' && joined === 'admin/draw') return json({ draw: await transact(state => drawWinners(state)) });
    if (req.method === 'PATCH' && path.length === 3 && path[1] === 'letters') {
      if (typeof input.hidden !== 'boolean') throw new AppError(400, '숨김 상태를 확인해주세요.');
      await transact(state => {
        assertAlive(state);
        const letter = state.letters.find(l => l.id === path[2]);
        if (!letter) throw new AppError(404, '편지를 찾을 수 없어요.');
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
