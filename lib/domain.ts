import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isLetterRequestId, type LetterReceipts } from './letter-receipts';
import type { Draw, EventView, Letter, Ornament, Participant, Phase, SenderVisibility, Ticket } from './types';
import { RACE_DURATION_MS, simulateDrawRace } from './draw-race';
import { CURRENT_DRAW_ENGINE, raceWinnerCount } from './draw-rules';

export const OPENS_AT = '2026-12-19T19:00:00+09:00';
export const CLOSES_AT = '2026-12-19T22:00:00+09:00';
export const RETENTION_MS = 72 * 60 * 60 * 1000;
export const ORNAMENTS: Ornament[] = ['bauble', 'star', 'heart', 'gift', 'bell', 'snow'];
export interface Member extends Omit<Participant, 'attendsParty'> {
  attendsParty?: boolean; // Absent on accounts created before attendance was collected.
  codeHash?: string; nicknameKey: string; ticketId: string;
  passwordHash?: string; sessionToken?: string;
  letterReceipts?: LetterReceipts;
}
export interface StoredLetter extends Letter {
  authorId: string;
  /** Order assigned when a letter first becomes public. The slot survives later visibility changes. */
  treeSlot?: number;
  /** Legacy metadata only. This flag never grants operator access. */
  operatorReadable?: boolean;
}
export interface State {
  revision: number; revealedAt: string | null; expired: boolean; writingOpen?: boolean; readingOpen?: boolean;
  codes: { hash: string; claimedBy: string | null; id?: string; encryptedCode?: string; createdAt?: string }[];
  participants: Member[]; letters: StoredLetter[]; draw: Draw | null;
  nextTreeSlot?: number;
  attempts: { key: string; count: number; until: number }[];
}
export class AppError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function initialState(): State {
  return { revision: 0, revealedAt: null, expired: false, writingOpen: true, readingOpen: false, codes: [], participants: [], letters: [], nextTreeSlot: 0, draw: null, attempts: [] };
}
const validTreeSlot = (slot: unknown): slot is number => typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0 && slot < Number.MAX_SAFE_INTEGER;
/** Derive the same legacy positions for GET and the first subsequent write. */
function treeSlots(state: State): { slots: Map<StoredLetter, number>; next: number } {
  const slots = new Map<StoredLetter, number>();
  const occupied = new Set<number>();
  let next = Number.isSafeInteger(state.nextTreeSlot) && state.nextTreeSlot! >= 0 ? state.nextTreeSlot! : 0;
  for (const letter of state.letters) {
    if (!validTreeSlot(letter.treeSlot)) continue;
    next = Math.max(next, letter.treeSlot + 1);
    if (!occupied.has(letter.treeSlot)) { slots.set(letter, letter.treeSlot); occupied.add(letter.treeSlot); }
  }
  // Visible legacy ornaments used this filtered order before slots existed.
  // Hidden records must not displace those already visible on the tree.
  const pending = [
    ...state.letters.filter(letter => letter.recipientId === null && !letter.hidden),
    ...state.letters.filter(letter => letter.recipientId === null && letter.hidden),
    ...state.letters.filter(letter => letter.recipientId !== null && validTreeSlot(letter.treeSlot)),
  ];
  for (const letter of pending) {
    if (slots.has(letter)) continue;
    if (next >= Number.MAX_SAFE_INTEGER) throw new AppError(503, '트리 장식 위치를 확인할 수 없어요.');
    slots.set(letter, next++);
  }
  return { slots, next };
}
/** Persist legacy migration before a write can remove or hide a public record. */
export function ensureTreeSlots(state: State): void {
  const { slots, next } = treeSlots(state);
  for (const letter of state.letters) {
    const slot = slots.get(letter);
    if (slot !== undefined) letter.treeSlot = slot;
    else delete letter.treeSlot;
  }
  state.nextTreeSlot = next;
}
export function expiresAt(_state: State): number | null {
  return null;
}
export function isWritingOpen(state: State): boolean {
  return !state.expired && (state.writingOpen ?? true);
}
export function isReadingOpen(state: State): boolean {
  return !state.expired && (state.readingOpen ?? Boolean(state.revealedAt));
}
export function phase(state: State, _now = Date.now()): Phase {
  if (state.expired) return 'expired';
  if (isReadingOpen(state)) return 'revealed';
  return isWritingOpen(state) ? 'writing' : 'closed';
}
/** Compatibility hook: elapsed time never deletes an event. */
export function purgeExpired(_state: State, _now = Date.now()): boolean {
  return false;
}
export function eraseEvent(state: State) {
  state.participants = []; state.codes = []; state.letters = []; state.nextTreeSlot = 0; state.draw = null; state.attempts = []; state.expired = true;
  state.writingOpen = false; state.readingOpen = false;
}
export function assertAlive(state: State, _now = Date.now()) {
  if (state.expired) throw new AppError(410, '행사가 종료되어 참여정보와 편지를 확인할 수 없어요.');
}
export function assertWriting(state: State, now = Date.now()) {
  assertAlive(state, now);
  if (!isWritingOpen(state)) throw new AppError(403, '현재 편지 작성이 마감되어 있어요. 운영진이 다시 열면 작성할 수 있어요.');
}
export function normalText(value: unknown, name: string, min: number, max: number): string {
  if (typeof value !== 'string') throw new AppError(400, `${name}을 입력해주세요.`);
  const text = value.normalize('NFKC').trim();
  if (text.length < min || text.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))
    throw new AppError(400, `${name}은 ${min}~${max}자로 입력해주세요.`);
  return text;
}
/** Legacy migration and fixture helper. Active account APIs never admit codes. */
export function register(state: State, codeHash: string, input: { realName?: unknown; nickname?: unknown }, now = Date.now()) {
  assertAlive(state, now);
  const code = state.codes.find(c => c.hash === codeHash);
  if (!code) throw new AppError(401, '참여코드를 다시 확인해주세요.');
  const existing = state.participants.find(p => p.id === code.claimedBy);
  if (existing) return existing;
  if (!input.realName || !input.nickname) return null;
  const realName = normalText(input.realName, '실명', 2, 30);
  const nickname = normalText(input.nickname, '닉네임', 2, 20);
  const nicknameKey = nickname.toLocaleLowerCase('ko-KR').replace(/\s+/g, ' ');
  if (state.participants.some(p => p.nicknameKey === nicknameKey)) throw new AppError(409, '이미 사용 중인 닉네임이에요. 다른 닉네임을 골라주세요.');
  const member: Member = { id: randomUUID(), ticketId: randomUUID(), realName, nickname, nicknameKey, codeHash };
  code.claimedBy = member.id; state.participants.push(member);
  return member;
}
export function memberFor(state: State, id: string | null): Member {
  const p = state.participants.find(p => p.id === id);
  if (!p) throw new AppError(401, '닉네임과 비밀번호로 먼저 로그인해주세요.');
  return p;
}
export function memberSessionSubject(member: Member): string {
  if (member.sessionToken) return member.sessionToken;
  if (member.passwordHash) throw new AppError(401, '닉네임과 비밀번호로 다시 로그인해주세요.');
  return member.id;
}
export function resolveMemberSession(state: State, subject: string | null): Member | null {
  if (state.expired || !subject) return null;
  return state.participants.find(member => member.sessionToken !== undefined ? member.sessionToken === subject : !member.passwordHash && member.id === subject) ?? null;
}
export function memberForSession(state: State, subject: string | null): Member {
  assertAlive(state);
  const member = resolveMemberSession(state, subject);
  if (!member) throw new AppError(401, '닉네임과 비밀번호로 먼저 로그인해주세요.');
  return member;
}
export function removeParticipant(state: State, ticketId: string) {
  assertAlive(state);
  const participant = state.participants.find(member => member.ticketId === ticketId);
  if (!participant) throw new AppError(404, '참여자를 찾을 수 없어요.');
  if (state.draw?.status === 'running' && state.draw.entrants.some(ticket => ticket.id === ticketId))
    throw new AppError(409, '추첨에 참여 중인 사용자는 경기가 끝난 뒤 삭제할 수 있어요.');
  ensureTreeSlots(state);
  const lettersBefore = state.letters.length;
  const codesBefore = state.codes.length;
  state.letters = state.letters.filter(letter => letter.authorId !== participant.id && letter.recipientId !== participant.id);
  const legacyHash = typeof participant.codeHash === 'string' && participant.codeHash ? participant.codeHash : undefined;
  state.codes = state.codes.filter(code => code.claimedBy !== participant.id && (legacyHash === undefined || code.hash !== legacyHash));
  state.participants = state.participants.filter(member => member.id !== participant.id);
  return { deleted: true, removedLetters: lettersBefore - state.letters.length, removedCodes: codesBefore - state.codes.length };
}
export function safeMember(member: Member | undefined | null): Participant | null {
  return member ? { id: member.id, realName: member.realName, nickname: member.nickname, attendsParty: member.attendsParty === true } : null;
}
export function letterInput(state: State, input: Record<string, unknown>, requireCurrentRecipient = true) {
  const body = normalText(input.body, '편지', 1, 500);
  if (!ORNAMENTS.includes(input.ornament as Ornament)) throw new AppError(400, '트리 장식을 선택해주세요.');
  const recipientId = input.recipientId === null || input.recipientId === undefined ? null : input.recipientId;
  if (recipientId !== null && (typeof recipientId !== 'string' || (requireCurrentRecipient && !state.participants.some(p => p.id === recipientId))))
    throw new AppError(400, '받는 사람을 다시 선택해주세요.');
  if (input.senderVisibility !== undefined && input.senderVisibility !== 'anonymous' && input.senderVisibility !== 'named')
    throw new AppError(400, '보내는 이름의 공개 여부를 선택해주세요.');
  if (input.showRealNameOnTree !== undefined && typeof input.showRealNameOnTree !== 'boolean')
    throw new AppError(400, '장식에 실명을 표시할지 선택해주세요.');
  const senderVisibility: SenderVisibility | undefined = recipientId !== null ? input.senderVisibility === 'named' ? 'named' : 'anonymous' : undefined;
  const showRealNameOnTree = recipientId === null ? input.showRealNameOnTree : undefined;
  return { body, ornament: input.ornament as Ornament, recipientId: recipientId as string | null, senderVisibility, showRealNameOnTree };
}

// A replay exits the transaction without advancing the revision or writing another snapshot.
export class LetterAlreadySubmitted extends Error {
  constructor(readonly letterId: string) { super('Letter already submitted'); }
}

function appendLetter(state: State, memberId: string, fields: ReturnType<typeof letterInput>, now: number): StoredLetter {
  ensureTreeSlots(state);
  const letter: StoredLetter = { id: randomUUID(), authorId: memberId, ...fields, createdAt: new Date(now).toISOString(), hidden: false };
  state.letters.push(letter);
  if (letter.recipientId === null) ensureTreeSlots(state);
  return letter;
}

export function submitLetter(state: State, member: Member, input: Record<string, unknown>, now = Date.now()): string {
  // Older open clients can finish a submission without a request ID.
  if (input.requestId === undefined) return saveLetter(state, member.id, input, undefined, now).id;
  if (!isLetterRequestId(input.requestId))
    throw new AppError(400, '편지 전송 번호를 확인해주세요.');
  const key = input.requestId.toLowerCase();
  const receipt = member.letterReceipts?.[key];
  if (!receipt) assertWriting(state, now);
  const fields = letterInput(state, input, !receipt);
  const digest = createHash('sha256').update(JSON.stringify([fields.body, fields.ornament, fields.recipientId,
    fields.senderVisibility, fields.showRealNameOnTree === true])).digest('hex');
  if (receipt) {
    if (receipt.digest !== digest) throw new AppError(409, '앞서 보낸 편지가 이미 저장됐어요. 내 편지에서 확인하고 수정해주세요.');
    throw new LetterAlreadySubmitted(receipt.letterId);
  }
  const letter = appendLetter(state, member.id, fields, now);
  (member.letterReceipts ??= {})[key] = { letterId: letter.id, digest };
  return letter.id;
}

export function saveLetter(state: State, memberId: string, input: Record<string, unknown>, id?: string, now = Date.now()): StoredLetter {
  assertWriting(state, now); memberFor(state, memberId);
  const fields = letterInput(state, input);
  if (id) {
    const old = state.letters.find(l => l.id === id && l.authorId === memberId);
    if (!old) throw new AppError(404, '편지를 찾을 수 없어요.');
    if (old.hidden) throw new AppError(403, '운영자가 숨긴 편지는 수정할 수 없어요.');
    ensureTreeSlots(state);
    // A body-only edit keeps this public letter's latest choice, including edits from older clients.
    if (old.recipientId === null && fields.recipientId === null && fields.showRealNameOnTree === undefined)
      fields.showRealNameOnTree = old.showRealNameOnTree === true;
    // Public IDs can already be associated with a nickname. A private edit must
    // not keep that public identifier and expose its anonymous sender later.
    if (old.recipientId === null && fields.recipientId !== null) old.id = randomUUID();
    Object.assign(old, fields);
    if (old.recipientId === null && old.treeSlot === undefined) {
      ensureTreeSlots(state);
    }
    delete old.operatorReadable; delete old.senderName;
    return old;
  }
  return appendLetter(state, memberId, fields, now);
}
export function removeLetter(state: State, memberId: string, id: string, now = Date.now()) {
  assertWriting(state, now); memberFor(state, memberId);
  const index = state.letters.findIndex(l => l.id === id && l.authorId === memberId);
  if (index < 0) throw new AppError(404, '편지를 찾을 수 없어요.');
  ensureTreeSlots(state);
  state.letters.splice(index, 1);
}
export function deleteManagedLetter(state: State, id: string) {
  assertAlive(state);
  const index = state.letters.findIndex(letter => letter.id === id);
  if (index < 0) throw new AppError(404, '편지를 찾을 수 없어요.');
  ensureTreeSlots(state);
  state.letters.splice(index, 1);
  return { deleted: true };
}
export function safeLetter(letter: StoredLetter, state: State, owner: boolean): Letter {
  const value: Letter = { id: letter.id, body: letter.body, ornament: letter.ornament, recipientId: letter.recipientId ? 'private' : null, createdAt: letter.createdAt };
  if (letter.recipientId !== null) {
    value.senderVisibility = letter.senderVisibility === 'named' ? 'named' : 'anonymous';
    if (value.senderVisibility === 'named') {
      const author = state.participants.find(p => p.id === letter.authorId);
      if (author) value.senderName = author.realName;
    }
  }
  if (owner) {
    if (letter.recipientId === null && letter.showRealNameOnTree === true) value.showRealNameOnTree = true;
    value.recipientId = letter.recipientId; value.recipientName = state.participants.find(p => p.id === letter.recipientId)?.realName; value.hidden = letter.hidden;
  }
  return value;
}
export function getLetter(state: State, memberId: string, id: string, now = Date.now()): Letter {
  assertAlive(state, now); memberFor(state, memberId);
  const letter = state.letters.find(l => l.id === id);
  if (!letter || letter.hidden) throw new AppError(404, '편지를 찾을 수 없어요.');
  const own = letter.authorId === memberId;
  if (!own && (phase(state, now) !== 'revealed' || (letter.recipientId !== null && letter.recipientId !== memberId))) throw new AppError(403, '이 편지는 아직 읽을 수 없어요.');
  return safeLetter(letter, state, own);
}
export function listLetters(state: State, memberId: string, mode: string, now = Date.now()): Letter[] {
  assertAlive(state, now); memberFor(state, memberId);
  if (!['mine', 'inbox', 'public'].includes(mode)) throw new AppError(400, '잘못된 편지함이에요.');
  if (mode !== 'mine' && phase(state, now) !== 'revealed') return [];
  return state.letters.filter(l => mode === 'mine' ? l.authorId === memberId : !l.hidden && (mode === 'public' ? l.recipientId === null : l.recipientId === memberId))
    .map(l => safeLetter(l, state, mode === 'mine')).reverse();
}
export function eligibleTickets(state: State): Ticket[] {
  const firstPublicLetter = new Map<string, StoredLetter>();
  for (const letter of state.letters) {
    if (letter.recipientId === null && !letter.hidden && !firstPublicLetter.has(letter.authorId))
      firstPublicLetter.set(letter.authorId, letter);
  }
  return state.participants.flatMap(member => {
    const letter = firstPublicLetter.get(member.id);
    if (member.attendsParty !== true || !letter) return [];
    return [{ id: member.ticketId, realName: member.realName, nickname: member.realName, ornament: letter.ornament }];
  });
}
/** Resolve saved tickets without changing their IDs, race order, or persisted result. */
export function safeDraw(state: State, draw: Draw): Draw {
  const members = new Map(state.participants.map(p => [p.ticketId, p.realName]));
  const display = (ticket: Ticket): Ticket => {
    const realName = members.get(ticket.id)?.trim() || ticket.realName?.trim() || '이름 확인 필요';
    // Old clients read nickname. Returning the same real name preserves them
    // without publishing a nickname-to-real-name association.
    return { id: ticket.id, realName, nickname: realName, ornament: ticket.ornament };
  };
  return { ...draw, entrants: draw.entrants.map(display), winners: draw.winners.map(display) };
}
export function reveal(state: State, now = Date.now()) {
  assertAlive(state, now);
  state.readingOpen = true; state.writingOpen = false;
  if (!state.revealedAt) state.revealedAt = new Date(now).toISOString();
  return { revealedAt: state.revealedAt, expiresAt: null };
}
export function setWritingOpen(state: State, open: boolean, now = Date.now()) {
  assertAlive(state, now); state.writingOpen = open;
  return { writingOpen: isWritingOpen(state), readingOpen: isReadingOpen(state) };
}
export function setReadingOpen(state: State, open: boolean, now = Date.now()) {
  assertAlive(state, now);
  if (open) reveal(state, now); else state.readingOpen = false;
  return { writingOpen: isWritingOpen(state), readingOpen: isReadingOpen(state) };
}
/** A stage click names the round it replaces. A retry against that same round rejoins the new one. */
export function drawWinners(state: State, now = Date.now(), previousDrawnAt?: string | null): Draw {
  assertAlive(state, now);
  const previous = state.draw;
  if (!previous && typeof previousDrawnAt === 'string') throw new AppError(409, '이전 추첨을 찾을 수 없어요. 다시 시도해주세요.');
  if (previous && previous.drawnAt !== previousDrawnAt) return isDrawDue(state, now) ? finishDraw(state, now) : previous;
  const entrants = eligibleTickets(state);
  if (entrants.length === 0) throw new AppError(400, '파티 참가가 체크되고 전체편지를 쓴 사람이 아직 없어요.');
  const lastStart = previous ? Date.parse(previous.drawnAt) : NaN;
  const start = Number.isFinite(lastStart) ? Math.max(now, lastStart + 1) : now;
  state.draw = { entrants, winners: [], drawnAt: new Date(start).toISOString(), seed: randomBytes(16).toString('hex'), engineVersion: CURRENT_DRAW_ENGINE, status: 'running' };
  return state.draw;
}
export function isDrawDue(state: State, now = Date.now()): boolean {
  const draw = state.draw;
  return !state.expired && Boolean(draw?.seed && raceWinnerCount(draw.engineVersion) && draw.status === 'running' && now >= Date.parse(draw.drawnAt) + RACE_DURATION_MS);
}
export function finishDraw(state: State, now = Date.now()): Draw {
  assertAlive(state, now);
  const draw = state.draw;
  if (!draw) throw new AppError(400, '먼저 추첨을 시작해주세요.');
  if (!draw.seed && draw.engineVersion === undefined) return draw;
  const winnerCount = raceWinnerCount(draw.engineVersion);
  if (!draw.seed || !winnerCount) throw new AppError(503, '추첨 엔진 버전을 확인할 수 없어요.');
  if (draw.status === 'complete') return draw;
  const deadline = Date.parse(draw.drawnAt) + RACE_DURATION_MS;
  if (!Number.isFinite(deadline)) throw new AppError(503, '추첨 시작 시각을 확인할 수 없어요.');
  if (now < deadline) throw new AppError(409, '공들이 결승선에 도착하는 중이에요.');
  const { winners, finishes } = simulateDrawRace(draw.entrants, draw.seed, winnerCount);
  state.draw = { ...draw, winners, finishes, status: 'complete', completedAt: new Date(now).toISOString() };
  return state.draw;
}
export function eventView(state: State, memberId: string | null, isAdmin: boolean, now = Date.now()): EventView {
  const currentPhase = phase(state, now);
  const alive = currentPhase !== 'expired';
  const letters = alive ? state.letters.filter(l => !l.hidden && l.recipientId === null) : [];
  const currentMember = alive ? state.participants.find(p => p.id === memberId) : undefined;
  const inboxCount = currentMember ? state.letters.filter(l => !l.hidden && l.recipientId === currentMember.id).length : 0;
  const authors = new Map(state.participants.map(member => [member.id, member]));
  const slots = alive ? treeSlots(state).slots : new Map<StoredLetter, number>();
  return { revision: state.revision, phase: currentPhase, writingOpen: isWritingOpen(state), readingOpen: isReadingOpen(state), opensAt: OPENS_AT, closesAt: CLOSES_AT, revealedAt: state.revealedAt,
    expiresAt: null, inboxCount, passwordSetupRequired: Boolean(currentMember && !currentMember.passwordHash),
    stats: { letters: letters.length, participants: alive ? state.participants.length : 0, eligible: alive ? eligibleTickets(state).length : 0 },
    ornaments: letters.map(l => {
      const author = authors.get(l.authorId);
      return { id: l.id, ornament: l.ornament, slot: slots.get(l)!,
        ...(author?.nickname ? { nickname: author.nickname } : {}),
        ...(l.showRealNameOnTree === true && author?.nickname && author.realName ? { realName: author.realName } : {}) };
    }),
    me: safeMember(currentMember), isAdmin, draw: alive && state.draw ? safeDraw(state, state.draw) : null };
}
export function throttle(state: State, key: string, now = Date.now()): boolean {
  state.attempts = state.attempts.filter(x => x.until > now);
  let record = state.attempts.find(x => x.key === key);
  if (!record) { record = { key, count: 0, until: now + 15 * 60 * 1000 }; state.attempts.push(record); }
  record.count++;
  return record.count <= 10;
}
