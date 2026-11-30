import { describe, expect, it } from 'vitest';
import {
  AppError, CLOSES_AT, OPENS_AT, RETENTION_MS, assertAlive, assertWriting, drawWinners,
  eligibleTickets, eventView, expiresAt, getLetter, initialState, letterInput,
  listLetters, memberFor, normalText, phase, purgeExpired, register, removeLetter,
  reveal, safeLetter, safeMember, saveLetter, throttle,
} from '../lib/domain';
import { CLOSE, OPEN, fixture, write } from './fixtures';

function status(fn: () => unknown, code: number) {
  try { fn(); throw new Error('Expected an AppError'); }
  catch (error) { expect(error).toBeInstanceOf(AppError); expect((error as AppError).status).toBe(code); }
}

describe('KST event schedule and retention contract', () => {
  it('opens at 19:00 KST and closes at exactly 22:00 KST', () => {
    const state = initialState();
    expect(OPENS_AT).toBe('2026-12-19T19:00:00+09:00');
    expect(CLOSES_AT).toBe('2026-12-19T22:00:00+09:00');
    expect(phase(state, OPEN - 1)).toBe('upcoming');
    expect(phase(state, OPEN)).toBe('writing');
    expect(phase(state, CLOSE - 1)).toBe('writing');
    expect(phase(state, CLOSE)).toBe('closed');
    expect(expiresAt(state)).toBeNull();
    status(() => assertWriting(state, OPEN - 1), 403);
    status(() => assertWriting(state, CLOSE), 403);
    expect(() => assertWriting(state, OPEN)).not.toThrow();
  });

  it('never reveals early and does not extend retention on repeat reveals', () => {
    const state = fixture();
    status(() => reveal(state, CLOSE - 1), 403);
    const first = reveal(state, CLOSE);
    expect(first).toEqual({ revealedAt: new Date(CLOSE).toISOString(), expiresAt: new Date(CLOSE + 72 * 60 * 60 * 1000).toISOString() });
    expect(reveal(state, CLOSE + 1000)).toEqual(first);
    expect(phase(state, CLOSE + RETENTION_MS - 1)).toBe('revealed');
    expect(phase(state, CLOSE + RETENTION_MS)).toBe('expired');
    status(() => assertAlive(state, CLOSE + RETENTION_MS), 410);
  });

  it('purges all personal and letter state at the exact 72-hour boundary, once', () => {
    const state = fixture();
    for (let i = 0; i < 3; i++) write(state, i);
    reveal(state, CLOSE); drawWinners(state, CLOSE); throttle(state, 'test-ip', CLOSE);
    expect(purgeExpired(state, CLOSE + RETENTION_MS - 1)).toBe(false);
    expect(purgeExpired(state, CLOSE + RETENTION_MS)).toBe(true);
    expect(state).toMatchObject({ expired: true, participants: [], codes: [], letters: [], draw: null, attempts: [] });
    expect(purgeExpired(state, CLOSE + RETENTION_MS + 1)).toBe(false);
    expect(phase(state, OPEN)).toBe('expired');
  });

  it('does not purge an unrevealed event or a live event', () => {
    const state = fixture(); write(state);
    expect(purgeExpired(state, OPEN)).toBe(false);
    expect(purgeExpired(state, CLOSE + RETENTION_MS)).toBe(false);
    expect(state.participants).toHaveLength(4);
  });
});

describe('registration and untrusted inputs', () => {
  it('claims exactly one account per code and resumes that account without renaming it', () => {
    const state = fixture();
    const existing = state.participants[0];
    expect(register(state, 'code-0', { realName: '다른이름', nickname: '다른별명' }, OPEN)).toBe(existing);
    expect(state.participants).toHaveLength(4);
    expect(state.codes[0].claimedBy).toBe(existing.id);
    expect(memberFor(state, existing.id)).toBe(existing);
    status(() => memberFor(state, null), 401);
    status(() => memberFor(state, 'unknown'), 401);
    status(() => register(state, 'unknown', { realName: '이름', nickname: '닉네임' }, OPEN), 401);
  });

  it('does not consume an unclaimed code until both names are supplied', () => {
    const state = initialState(); state.codes.push({ hash: 'fresh', claimedBy: null });
    expect(register(state, 'fresh', {}, OPEN)).toBeNull();
    expect(register(state, 'fresh', { realName: '이름' }, OPEN)).toBeNull();
    expect(state.codes[0].claimedBy).toBeNull();
    expect(state.participants).toEqual([]);
  });

  it('normalizes compatibility characters, case and repeated whitespace for unique nicknames', () => {
    const state = initialState();
    state.codes.push({ hash: 'one', claimedBy: null }, { hash: 'two', claimedBy: null });
    const first = register(state, 'one', { realName: '  김실명  ', nickname: 'ＡＢ  C' }, OPEN)!;
    expect(first.realName).toBe('김실명');
    expect(first.nickname).toBe('AB  C');
    status(() => register(state, 'two', { realName: '이실명', nickname: 'ab c' }, OPEN), 409);
    expect(state.codes[1].claimedBy).toBeNull();
  });

  it.each([undefined, null, 42, {}, '', ' ', 'a'.repeat(501), 'a\u0000b', 'a\u000bb', 'a\u001fb'])('rejects invalid text %j', value => {
    status(() => normalText(value, '편지', 1, 500), 400);
  });

  it('accepts meaningful whitespace and exact text length boundaries', () => {
    expect(normalText(' x ', '편지', 1, 500)).toBe('x');
    expect(normalText('가'.repeat(500), '편지', 1, 500)).toHaveLength(500);
    expect(normalText('한 줄\n다음 줄\t끝', '편지', 1, 500)).toContain('\n');
    status(() => normalText('a', '닉네임', 2, 20), 400);
  });

  it('accepts known recipients only and validates ornament choices', () => {
    const state = fixture();
    expect(letterInput(state, { body: '안녕', ornament: 'heart' }).recipientId).toBeNull();
    expect(letterInput(state, { body: '안녕', ornament: 'bell', recipientId: state.participants[1].id }).recipientId).toBe(state.participants[1].id);
    for (const recipientId of ['missing', 12, {}, '']) status(() => letterInput(state, { body: '안녕', ornament: 'star', recipientId }), 400);
    status(() => letterInput(state, { body: '안녕', ornament: 'unknown' }), 400);
  });

  it('never returns private registration fields in a safe member', () => {
    const state = fixture();
    expect(safeMember(state.participants[0])).toEqual({ id: state.participants[0].id, realName: '실명0', nickname: '별명0' });
    expect(safeMember(null)).toBeNull();
    expect(safeMember(undefined)).toBeNull();
  });
});

describe('letter ownership and publication authorization', () => {
  it('lets an author preview before release while recipient, third party and public inbox stay blocked', () => {
    const state = fixture();
    const personal = write(state, 0, 1, '수신자에게만 보일 비밀');
    const publicLetter = write(state, 0);
    const [author, recipient, outsider] = state.participants;
    expect(getLetter(state, author.id, personal.id, OPEN).body).toBe('수신자에게만 보일 비밀');
    expect(listLetters(state, author.id, 'mine', OPEN)).toHaveLength(2);
    expect(listLetters(state, recipient.id, 'inbox', OPEN)).toEqual([]);
    expect(listLetters(state, recipient.id, 'public', OPEN)).toEqual([]);
    for (const member of [recipient, outsider]) {
      status(() => getLetter(state, member.id, personal.id, OPEN), 403);
      status(() => getLetter(state, member.id, publicLetter.id, OPEN), 403);
    }
    status(() => getLetter(state, 'intruder', personal.id, OPEN), 401);
    status(() => getLetter(state, author.id, 'missing', OPEN), 404);
    status(() => listLetters(state, author.id, 'invalid', OPEN), 400);
  });

  it('releases public letters to participants and private letters only to recipient and author', () => {
    const state = fixture();
    const personal = write(state, 0, 1, '비밀본문');
    const publicLetter = write(state, 0, null, '전체본문');
    const [author, recipient, outsider] = state.participants;
    reveal(state, CLOSE);
    expect(listLetters(state, recipient.id, 'inbox', CLOSE).map(l => l.body)).toEqual(['비밀본문']);
    expect(listLetters(state, outsider.id, 'inbox', CLOSE)).toEqual([]);
    expect(listLetters(state, outsider.id, 'public', CLOSE).map(l => l.body)).toEqual(['전체본문']);
    expect(getLetter(state, recipient.id, personal.id, CLOSE)).toEqual({ id: personal.id, body: '비밀본문', ornament: 'star', recipientId: 'private', createdAt: new Date(OPEN).toISOString() });
    expect(getLetter(state, outsider.id, publicLetter.id, CLOSE).body).toBe('전체본문');
    expect(getLetter(state, author.id, personal.id, CLOSE).recipientName).toBe('실명1');
    status(() => getLetter(state, outsider.id, personal.id, CLOSE), 403);
  });

  it('removes author IDs and recipient identity from letters read by someone else', () => {
    const state = fixture(); const letter = write(state, 0, 1);
    expect(safeLetter(letter, state, false)).not.toHaveProperty('authorId');
    expect(safeLetter(letter, state, false)).not.toHaveProperty('recipientName');
    expect(safeLetter(letter, state, false)).not.toHaveProperty('hidden');
    expect(safeLetter(letter, state, false).recipientId).toBe('private');
    expect(safeLetter(letter, state, false).recipientId).not.toBe(state.participants[1].id);
    expect(safeLetter(letter, state, true).recipientId).toBe(state.participants[1].id);
  });

  it('limits edits/deletions to the author and before the exact closing time', () => {
    const state = fixture(); const letter = write(state); const [author, outsider] = state.participants;
    const changed = saveLetter(state, author.id, { body: '수정본문', ornament: 'gift' }, letter.id, CLOSE - 1);
    expect(changed.id).toBe(letter.id);
    expect(changed.createdAt).toBe(new Date(OPEN).toISOString());
    expect(changed.body).toBe('수정본문');
    status(() => saveLetter(state, outsider.id, { body: '가로채기', ornament: 'star' }, letter.id, OPEN), 404);
    status(() => removeLetter(state, outsider.id, letter.id, OPEN), 404);
    status(() => saveLetter(state, author.id, { body: '늦은수정', ornament: 'star' }, letter.id, CLOSE), 403);
    status(() => removeLetter(state, author.id, letter.id, CLOSE), 403);
    status(() => saveLetter(state, 'missing', { body: '무단작성', ornament: 'star' }, undefined, OPEN), 401);
    removeLetter(state, author.id, letter.id, CLOSE - 1);
    expect(state.letters).toEqual([]);
  });

  it('hides moderated letters from others and blocks editing a hidden letter', () => {
    const state = fixture(); const letter = write(state, 0, 1); letter.hidden = true;
    const [author, recipient] = state.participants;
    status(() => saveLetter(state, author.id, { body: '우회수정', ornament: 'star' }, letter.id, OPEN), 403);
    reveal(state, CLOSE);
    status(() => getLetter(state, recipient.id, letter.id, CLOSE), 404);
    status(() => getLetter(state, author.id, letter.id, CLOSE), 404);
    expect(listLetters(state, recipient.id, 'inbox', CLOSE)).toEqual([]);
    expect(listLetters(state, author.id, 'mine', CLOSE)[0].hidden).toBe(true);
    expect(eventView(state, recipient.id, false, CLOSE).ornaments).toEqual([]);
  });

  it('closes all read and signup access at expiration without waiting for a purge job', () => {
    const state = fixture(); const letter = write(state, 0, 1); reveal(state, CLOSE);
    const now = CLOSE + RETENTION_MS;
    status(() => getLetter(state, state.participants[0].id, letter.id, now), 410);
    status(() => listLetters(state, state.participants[1].id, 'inbox', now), 410);
    status(() => register(state, 'code-0', {}, now), 410);
    const view = eventView(state, state.participants[0].id, true, now);
    expect(view).toMatchObject({ phase: 'expired', stats: { letters: 0, participants: 0, eligible: 0 }, ornaments: [], me: null, draw: null });
  });
});

describe('one-person-one-ball lucky draw', () => {
  it('counts each valid author once regardless of letter count and public/private mix', () => {
    const state = fixture(5);
    write(state, 0); write(state, 0, 1); write(state, 0, 2);
    write(state, 1, 2); write(state, 2);
    write(state, 3).hidden = true;
    const tickets = eligibleTickets(state);
    expect(tickets.map(t => t.id)).toEqual(state.participants.slice(0, 3).map(p => p.ticketId));
    expect(tickets.every(t => !state.participants.some(p => p.id === t.id))).toBe(true);
    expect(tickets).toHaveLength(3);
    expect(tickets.every(t => !('realName' in t) && !('codeHash' in t) && !('body' in t))).toBe(true);
  });

  it('requires manual release and three eligible people', () => {
    const state = fixture(); write(state, 0); write(state, 1);
    status(() => drawWinners(state, OPEN), 403);
    status(() => drawWinners(state, CLOSE), 403);
    reveal(state, CLOSE);
    status(() => drawWinners(state, CLOSE), 400);
    expect(state.draw).toBeNull();
  });

  it('persists exactly three distinct winners and never rerolls an existing result', () => {
    const state = fixture(8);
    for (let i = 0; i < 8; i++) { write(state, i); write(state, i); }
    reveal(state, CLOSE);
    const first = drawWinners(state, CLOSE);
    expect(first.entrants).toHaveLength(8);
    expect(first.winners).toHaveLength(3);
    expect(new Set(first.winners.map(t => t.id)).size).toBe(3);
    expect(first.winners.every(w => first.entrants.some(t => t.id === w.id))).toBe(true);
    expect(drawWinners(state, CLOSE + 1000)).toBe(first);
    expect(first.drawnAt).toBe(new Date(CLOSE).toISOString());
    status(() => drawWinners(state, CLOSE + RETENTION_MS), 410);
  });
});

describe('public event metadata and throttle windows', () => {
  it('shows only ornament IDs/styles before publication, with no private message or identity fields', () => {
    const state = fixture(); write(state, 0, 1, '절대누출금지'); write(state, 2).hidden = true;
    const view = eventView(state, null, false, OPEN);
    expect(view.stats).toEqual({ letters: 1, participants: 4, eligible: 1 });
    expect(view.ornaments).toEqual([{ id: state.letters[0].id, ornament: 'star' }]);
    expect(view.me).toBeNull(); expect(view.isAdmin).toBe(false);
    expect(view.revealedAt).toBeNull(); expect(view.expiresAt).toBeNull();
    for (const value of ['절대누출금지', '실명0', '실명1', '별명0', 'code-0', 'authorId', 'recipientId', 'codeHash', 'nicknameKey']) expect(JSON.stringify(view)).not.toContain(value);
    expect(eventView(state, state.participants[0].id, false, OPEN).me).toEqual(safeMember(state.participants[0]));
  });

  it('allows ten attempts per key and resets at the exact window boundary', () => {
    const state = initialState();
    for (let i = 0; i < 10; i++) expect(throttle(state, 'ip-a', OPEN)).toBe(true);
    expect(throttle(state, 'ip-a', OPEN + 1)).toBe(false);
    expect(throttle(state, 'ip-b', OPEN + 1)).toBe(true);
    expect(throttle(state, 'ip-a', OPEN + 15 * 60 * 1000 - 1)).toBe(false);
    expect(throttle(state, 'ip-a', OPEN + 15 * 60 * 1000)).toBe(true);
    expect(state.attempts.find(a => a.key === 'ip-a')?.count).toBe(1);
  });
});
