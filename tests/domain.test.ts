import { describe, expect, it } from 'vitest';
import {
  AppError, CLOSES_AT, OPENS_AT, RETENTION_MS, assertAlive, assertWriting, drawWinners,
  eligibleTickets, eraseEvent, eventView, expiresAt, finishDraw, getLetter, initialState, isDrawDue, isReadingOpen, isWritingOpen, letterInput,
  listLetters, memberFor, normalText, phase, purgeExpired, register, removeLetter,
  reveal, safeLetter, safeMember, saveLetter, setReadingOpen, setWritingOpen, throttle,
} from '../lib/domain';
import { CLOSE, OPEN, fixture, write } from './fixtures';
import { simulateDrawRace } from '../lib/draw-race';

function status(fn: () => unknown, code: number) {
  try { fn(); throw new Error('Expected an AppError'); }
  catch (error) { expect(error).toBeInstanceOf(AppError); expect((error as AppError).status).toBe(code); }
}

describe('manual event lifecycle without calendar gates or automatic deletion', () => {
  it('starts open for writing and never changes merely because a date passes', () => {
    const state = initialState();
    expect(OPENS_AT).toBe('2026-12-19T19:00:00+09:00');
    expect(CLOSES_AT).toBe('2026-12-19T22:00:00+09:00');
    expect(state).toMatchObject({ writingOpen: true, readingOpen: false, expired: false });
    for (const time of [OPEN - 365 * 86400000, OPEN, CLOSE, CLOSE + 365 * 86400000]) {
      expect(phase(state, time)).toBe('writing');
      expect(() => assertWriting(state, time)).not.toThrow();
    }
    expect(expiresAt(state)).toBeNull();
  });

  it('reveals at an operator-chosen time and preserves the first timestamp without a deadline', () => {
    const state = fixture();
    const first = reveal(state, OPEN - 1);
    expect(first).toEqual({ revealedAt: new Date(OPEN - 1).toISOString(), expiresAt: null });
    expect(isReadingOpen(state)).toBe(true); expect(isWritingOpen(state)).toBe(false);
    expect(reveal(state, CLOSE + 1000)).toEqual(first);
    expect(phase(state, CLOSE + RETENTION_MS)).toBe('revealed');
    expect(() => assertAlive(state, CLOSE + 365 * 86400000)).not.toThrow();
    expect(expiresAt(state)).toBeNull();
  });

  it('closes and reopens writing independently from reading and the calendar', () => {
    const state = fixture(); const letter = write(state, 0, 1);
    setWritingOpen(state, false);
    expect(phase(state)).toBe('closed'); status(() => assertWriting(state, OPEN), 403);
    setReadingOpen(state, true, OPEN); const firstReveal = state.revealedAt;
    expect(phase(state)).toBe('revealed');
    setWritingOpen(state, true);
    expect(isWritingOpen(state)).toBe(true); expect(isReadingOpen(state)).toBe(true);
    expect(phase(state)).toBe('revealed');
    expect(() => assertWriting(state, CLOSE + 365 * 86400000)).not.toThrow();
    expect(getLetter(state, state.participants[1].id, letter.id).body).toBe(letter.body);
    setReadingOpen(state, false);
    expect(phase(state)).toBe('writing'); expect(state.revealedAt).toBe(firstReveal);
    status(() => getLetter(state, state.participants[1].id, letter.id), 403);
    setReadingOpen(state, true, CLOSE);
    expect(isWritingOpen(state)).toBe(false); expect(state.revealedAt).toBe(firstReveal);
  });

  it('handles legacy states while respecting explicitly closed flags', () => {
    const state = fixture(); delete state.writingOpen; delete state.readingOpen;
    expect(isWritingOpen(state)).toBe(true); expect(isReadingOpen(state)).toBe(false);
    expect(phase(state, OPEN - 1)).toBe('writing');
    state.revealedAt = new Date(OPEN - 365 * 86400000).toISOString();
    expect(isReadingOpen(state)).toBe(true); expect(phase(state, CLOSE)).toBe('revealed');
    state.readingOpen = false; state.writingOpen = false;
    expect(phase(state)).toBe('closed');
    state.expired = true; state.writingOpen = true; state.readingOpen = true;
    expect(isWritingOpen(state)).toBe(false); expect(isReadingOpen(state)).toBe(false);
    expect(phase(state)).toBe('expired');
  });

  it('erases all personal and letter state only through an explicit operator action', () => {
    const state = fixture(); for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, CLOSE); drawWinners(state, CLOSE); throttle(state, 'test-ip', CLOSE);
    eraseEvent(state);
    expect(state).toMatchObject({ expired: true, writingOpen: false, readingOpen: false, participants: [], codes: [], letters: [], draw: null, attempts: [] });
    expect(phase(state, OPEN)).toBe('expired');
    status(() => setWritingOpen(state, true), 410); status(() => setReadingOpen(state, true), 410);
    status(() => setReadingOpen(state, false), 410); status(() => assertWriting(state), 410);
    const erased = structuredClone(state); eraseEvent(state); expect(state).toEqual(erased);
  });

  it('keeps the compatibility purge hook a no-op even long after a reveal', () => {
    const state = fixture(); write(state);
    expect(purgeExpired(state, OPEN)).toBe(false);
    reveal(state, CLOSE); const before = structuredClone(state);
    expect(purgeExpired(state, CLOSE + 365 * 86400000)).toBe(false); expect(state).toEqual(before);
    state.expired = true; const flagged = structuredClone(state);
    expect(purgeExpired(state)).toBe(false); expect(state).toEqual(flagged);
  });

  it('exposes explicit lifecycle flags with no automatic expiration deadline', () => {
    const state = fixture();
    expect(eventView(state, null, false)).toMatchObject({ phase: 'writing', writingOpen: true, readingOpen: false, expiresAt: null });
    reveal(state, OPEN); setWritingOpen(state, true);
    expect(eventView(state, null, false)).toMatchObject({ phase: 'revealed', writingOpen: true, readingOpen: true, expiresAt: null });
    setReadingOpen(state, false); setWritingOpen(state, false);
    expect(eventView(state, null, false)).toMatchObject({ phase: 'closed', writingOpen: false, readingOpen: false });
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
    expect(letterInput(state, { body: '안녕', ornament: 'bell', recipientId: state.participants[1].id, operatorConsent: true }).recipientId).toBe(state.participants[1].id);
    for (const recipientId of ['missing', 12, {}, '']) status(() => letterInput(state, { body: '안녕', ornament: 'star', recipientId }), 400);
    status(() => letterInput(state, { body: '안녕', ornament: 'unknown' }), 400);
  });

  it('never returns private registration fields in a safe member', () => {
    const state = fixture();
    expect(safeMember(state.participants[0])).toEqual({ id: state.participants[0].id, realName: '실명0', nickname: '별명0', attendsParty: true });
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
    expect(getLetter(state, recipient.id, personal.id, CLOSE)).toEqual({ id: personal.id, body: '비밀본문', ornament: 'star', recipientId: 'private', createdAt: new Date(OPEN).toISOString(), senderVisibility: 'anonymous' });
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

  it('limits edits/deletions to the author while writing is manually open', () => {
    const state = fixture(); const letter = write(state); const [author, outsider] = state.participants;
    const changed = saveLetter(state, author.id, { body: '수정본문', ornament: 'gift' }, letter.id, CLOSE - 1);
    expect(changed.id).toBe(letter.id);
    expect(changed.createdAt).toBe(new Date(OPEN).toISOString());
    expect(changed.body).toBe('수정본문');
    status(() => saveLetter(state, outsider.id, { body: '가로채기', ornament: 'star' }, letter.id, OPEN), 404);
    status(() => removeLetter(state, outsider.id, letter.id, OPEN), 404);
    setWritingOpen(state, false);
    status(() => saveLetter(state, author.id, { body: '늦은수정', ornament: 'star' }, letter.id, CLOSE), 403);
    status(() => removeLetter(state, author.id, letter.id, CLOSE), 403);
    setWritingOpen(state, true);
    status(() => saveLetter(state, 'missing', { body: '무단작성', ornament: 'star' }, undefined, OPEN), 401);
    removeLetter(state, author.id, letter.id, CLOSE + 365 * 86400000);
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

  it('keeps reading past the former deadline until an operator explicitly erases the event', () => {
    const state = fixture(); const letter = write(state, 0, 1); const authorId = state.participants[0].id;
    reveal(state, CLOSE); const now = CLOSE + RETENTION_MS;
    expect(getLetter(state, state.participants[1].id, letter.id, now).body).toBe(letter.body);
    expect(register(state, 'code-0', {}, now)?.id).toBe(authorId);
    eraseEvent(state);
    status(() => getLetter(state, authorId, letter.id, now), 410);
    status(() => listLetters(state, authorId, 'inbox', now), 410);
    status(() => register(state, 'code-0', {}, now), 410);
    expect(eventView(state, authorId, true, now)).toMatchObject({ phase: 'expired', writingOpen: false, readingOpen: false, stats: { letters: 0, participants: 0, eligible: 0 }, ornaments: [], me: null, draw: null });
  });
});

describe('one-person-one-ball lucky draw', () => {
  it.each([[true, false, 'writing'], [false, false, 'closed'], [true, true, 'revealed'], [false, true, 'revealed']] as const)(
    'starts an eligible-writer race with writingOpen=%s readingOpen=%s without changing phase %s', (writingOpen, readingOpen, expectedPhase) => {
      const state = fixture(4); write(state, 0); write(state, 1); write(state, 2); state.writingOpen = writingOpen; state.readingOpen = readingOpen;
      const before = structuredClone(state);
      const draw = drawWinners(state, OPEN);
      expect(draw).toMatchObject({ status: 'running', winners: [], engineVersion: 2 });
      expect(draw.entrants.map(ticket => ticket.id)).toEqual(state.participants.slice(0, 3).map(member => member.ticketId));
      expect(draw.entrants.every(ticket => ticket.ornament === 'star')).toBe(true);
      expect(phase(state, OPEN)).toBe(expectedPhase);
      expect(state).toEqual({ ...before, draw });
      expect(drawWinners(state, OPEN + 1000)).toBe(draw);
      expect(state.writingOpen).toBe(writingOpen); expect(state.readingOpen).toBe(readingOpen); expect(state.revealedAt).toBe(before.revealedAt);
    },
  );
  it('includes attending public authors once and excludes hidden-only, private-only, recipient-only and absent authors', () => {
    const state = fixture(8);
    state.participants[5].attendsParty = false; write(state, 5);
    delete state.participants[6].attendsParty; write(state, 6);
    write(state, 7, 4);
    write(state, 0); write(state, 0); write(state, 0, 1); write(state, 0, 2);
    write(state, 1); write(state, 2);
    write(state, 3).hidden = true;
    write(state, 0, 4);
    state.letters.push({ id: 'orphan-letter', authorId: 'missing-account', body: '이전 개인 편지', ornament: 'heart', recipientId: state.participants[4].id, createdAt: new Date(OPEN).toISOString(), hidden: false });
    const tickets = eligibleTickets(state);
    expect(tickets.map(t => t.id)).toEqual(state.participants.slice(0, 3).map(p => p.ticketId));
    expect(tickets.every(t => !state.participants.some(p => p.id === t.id))).toBe(true);
    expect(tickets).toHaveLength(3);
    expect(tickets.map(t => t.realName)).toEqual(state.participants.slice(0, 3).map(p => p.realName));
    expect(tickets.map(t => t.ornament)).toEqual(['star', 'star', 'star']);
    expect(tickets.every(t => !('codeHash' in t) && !('body' in t) && t.nickname === t.realName)).toBe(true);
  });

  it('requires at least one eligible author even when five accounts are registered', () => {
    const state = fixture(5); const before = structuredClone(state);
    expect(eventView(state, null, false, OPEN).stats).toMatchObject({ participants: 5, eligible: 0 });
    status(() => drawWinners(state, OPEN), 400);
    status(() => drawWinners(state, CLOSE), 400);
    expect(state).toEqual(before);
  });

  it('rejects an expired event even when enough accounts exist and reading has not opened', () => {
    const state = fixture(3); for (let index = 0; index < 3; index++) write(state, index); state.expired = true; const before = structuredClone(state);
    status(() => drawWinners(state, OPEN), 410); expect(state).toEqual(before);
  });

  it('excludes admitted participants who have never submitted a letter', () => {
    const state = fixture(3);
    expect(eventView(state, null, false).stats).toMatchObject({ letters: 0, participants: 3, eligible: 0 });
    expect(eligibleTickets(state)).toEqual([]); status(() => drawWinners(state, CLOSE), 400);
  });

  it('excludes private-only writers from the race and the tree', () => {
    const state = fixture(4); for (let index = 0; index < 3; index++) write(state, index, 3); write(state, 0, 3);
    expect(eventView(state, null, false)).toMatchObject({ ornaments: [], stats: { letters: 0, participants: 4, eligible: 0 } });
    status(() => drawWinners(state, OPEN), 400);
  });

  it('uses the first visible public ornament', () => {
    const state = fixture(3); const author = state.participants[0].id;
    const hidden = saveLetter(state, author, { body: '숨긴 편지', ornament: 'heart' }); hidden.hidden = true;
    saveLetter(state, author, { body: '개인 편지', ornament: 'bell', recipientId: state.participants[1].id });
    saveLetter(state, author, { body: '공개 편지', ornament: 'gift' });
    expect(eligibleTickets(state).map(ticket => ticket.ornament)).toEqual(['gift']);
    hidden.hidden = false; expect(eligibleTickets(state).map(ticket => ticket.ornament)).toEqual(['heart']);
  });

  it('removes an author after the final letter is hidden or deleted and restores eligibility after unhide or a new letter', () => {
    const state = fixture(3); const letter = write(state, 0); write(state, 1);
    expect(eligibleTickets(state).map(ticket => ticket.id)).toEqual(state.participants.slice(0, 2).map(member => member.ticketId));
    letter.hidden = true;
    expect(eligibleTickets(state).map(ticket => ticket.id)).toEqual([state.participants[1].ticketId]);
    letter.hidden = false; expect(eligibleTickets(state)).toHaveLength(2);
    removeLetter(state, state.participants[0].id, letter.id);
    expect(eligibleTickets(state).map(ticket => ticket.id)).toEqual([state.participants[1].ticketId]);
    write(state, 0); expect(eligibleTickets(state)).toHaveLength(2);
    expect(eventView(state, null, false)).toMatchObject({ stats: { letters: 2, eligible: 2 } });
  });

  it('preserves running and completed snapshots when current author eligibility changes after the race starts', () => {
    const state = fixture(4); const first = write(state, 0); const second = write(state, 1); const third = write(state, 2);
    const running = drawWinners(state, OPEN); const before = structuredClone(running);
    first.hidden = true; removeLetter(state, state.participants[1].id, second.id, OPEN); write(state, 3);
    expect(eligibleTickets(state).map(ticket => ticket.id)).toEqual(state.participants.slice(2).map(member => member.ticketId));
    expect(eventView(state, null, false, OPEN).stats.eligible).toBe(2); expect(state.draw).toEqual(before);
    expect(drawWinners(state, OPEN + 1000)).toBe(running);
    const complete = finishDraw(state, OPEN + 30_000); const completedBefore = structuredClone(complete);
    expect(complete.entrants).toEqual(before.entrants); expect(complete.seed).toBe(before.seed);
    removeLetter(state, state.participants[2].id, third.id, OPEN);
    expect(eventView(state, null, false, OPEN).stats.eligible).toBe(1);
    expect(drawWinners(state, OPEN + 31_000)).toBe(complete); expect(state.draw).toEqual(completedBefore);
  });

  it('starts an immutable race without picking winners, then persists only its first arrival', () => {
    const state = fixture(8);
    for (let i = 0; i < 8; i++) { write(state, i); write(state, i); }
    reveal(state, CLOSE);
    const first = drawWinners(state, CLOSE);
    expect(first.entrants).toHaveLength(8);
    expect(first).toMatchObject({ winners: [], status: 'running', engineVersion: 2 });
    expect(first.seed).toMatch(/^[a-f0-9]{32}$/);
    expect(drawWinners(state, CLOSE + 1000)).toBe(first);
    expect(first.drawnAt).toBe(new Date(CLOSE).toISOString());
    const inputs = structuredClone(first);
    expect(isDrawDue(state, CLOSE + 29999)).toBe(false);
    status(() => finishDraw(state, CLOSE + 29999), 409);
    expect(state.draw).toEqual(inputs);
    expect(isDrawDue(state, CLOSE + 30000)).toBe(true);
    const final = finishDraw(state, CLOSE + 30000);
    const simulated = simulateDrawRace(inputs.entrants, inputs.seed!);
    expect(final.winners).toEqual(simulated.winners);
    expect(final.finishes).toEqual(simulated.finishes);
    expect(final.winners).toHaveLength(1);
    expect(final.finishes).toHaveLength(1);
    expect(final.winners.every(w => final.entrants.some(t => t.id === w.id))).toBe(true);
    expect(final).toMatchObject({ seed: inputs.seed, entrants: inputs.entrants, drawnAt: inputs.drawnAt, status: 'complete' });
    expect(isDrawDue(state, CLOSE + 30000)).toBe(false);
    expect(finishDraw(state, CLOSE + RETENTION_MS)).toBe(final);
    setWritingOpen(state, true); setReadingOpen(state, false);
    expect(drawWinners(state, CLOSE + RETENTION_MS)).toBe(final);
    eraseEvent(state); status(() => drawWinners(state, CLOSE + RETENTION_MS), 410);
  });

  it('resumes the same pending race and can settle it through a later start request', () => {
    const state = fixture(3); for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, CLOSE); const started = structuredClone(drawWinners(state, CLOSE));
    state.letters.forEach(letter => { letter.hidden = true; });
    const settled = drawWinners(state, CLOSE + 31000);
    expect(settled).toMatchObject({ seed: started.seed, entrants: started.entrants, status: 'complete' });
    expect(settled.winners).toHaveLength(1);
  });

  it('finishes a running version-one race under its original rules, then starts a single-winner round with the full roster', () => {
    const state = fixture(4);
    for (let index = 0; index < 4; index++) write(state, index);
    const entrants = eligibleTickets(state);
    state.draw = { entrants, drawnAt: new Date(OPEN).toISOString(), winners: [], engineVersion: 1, seed: 'saved-v1-round', status: 'running' };
    const due = OPEN + 30_000;
    expect(isDrawDue(state, due)).toBe(true);
    const old = finishDraw(state, due);
    expect(old.winners).toHaveLength(3);
    expect(old.finishes?.map(item => item.ticketId)).toEqual(old.winners.map(ticket => ticket.id));
    expect(finishDraw(state, due)).toBe(old);
    const next = drawWinners(state, due, old.drawnAt);
    expect(next).toMatchObject({ entrants, engineVersion: 2, winners: [] });
    expect(finishDraw(state, due + 30_000).winners).toHaveLength(1);
  });

  it('rejects a missing, deleted or unsupported race and preserves legacy saved results', () => {
    const state = fixture(3); status(() => finishDraw(state, CLOSE), 400);
    for (let index = 0; index < 3; index++) write(state, index);
    const entrants = eligibleTickets(state);
    const legacy = { entrants, winners: [...entrants].reverse(), drawnAt: new Date(CLOSE).toISOString() };
    state.draw = legacy;
    state.letters = [];
    expect(eligibleTickets(state)).toEqual([]);
    expect(finishDraw(state, CLOSE + 30000)).toBe(legacy);
    expect(drawWinners(state, CLOSE + 30000)).toBe(legacy);
    state.draw = { ...legacy, winners: [], seed: 'broken', engineVersion: 99 as 1, status: 'running' };
    expect(isDrawDue(state, CLOSE + 30000)).toBe(false);
    status(() => finishDraw(state, CLOSE + 30000), 503);
    eraseEvent(state); status(() => finishDraw(state, CLOSE + 30000), 410);
  });
});

describe('private-letter sender choice', () => {
  it('defaults to anonymous and never honors forged sender or operator fields', () => {
    const state = fixture(); const author = state.participants[0].id;
    const letter = saveLetter(state, author, { body: '익명본문', ornament: 'heart', recipientId: state.participants[1].id,
      operatorConsent: true, operatorReadable: true, senderName: '가짜이름', authorId: state.participants[2].id });
    expect(letter.authorId).toBe(author);
    expect(letter.senderVisibility).toBe('anonymous');
    expect(letter).not.toHaveProperty('operatorReadable');
    expect(letter).not.toHaveProperty('senderName');
    reveal(state);
    const received = getLetter(state, state.participants[1].id, letter.id);
    expect(received.body).toBe('익명본문');
    expect(received.senderVisibility).toBe('anonymous');
    for (const key of ['authorId', 'senderName', 'operatorReadable', 'recipientName']) expect(received).not.toHaveProperty(key);
    expect(JSON.stringify(received)).not.toContain('실명0');
  });

  it('rejects invalid sender choices rather than coercing them', () => {
    const state = fixture();
    for (const senderVisibility of [null, true, false, 'realname', 'named ', 1, {}, ['named']]) {
      status(() => saveLetter(state, state.participants[0].id, { body: '본문', ornament: 'star', recipientId: state.participants[1].id, senderVisibility }), 400);
    }
    expect(state.letters).toEqual([]);
  });

  it('discloses only the server account real name when the author opts in', () => {
    const state = fixture(); const author = state.participants[0]; const recipient = state.participants[1];
    const letter = saveLetter(state, author.id, { body: '실명본문', ornament: 'bell', recipientId: recipient.id,
      senderVisibility: 'named', senderName: '위조한 이름', authorId: state.participants[2].id });
    expect(listLetters(state, author.id, 'mine')[0]).toMatchObject({ senderVisibility: 'named', senderName: author.realName, recipientName: recipient.realName });
    status(() => getLetter(state, recipient.id, letter.id), 403);
    reveal(state);
    const received = getLetter(state, recipient.id, letter.id);
    expect(received).toMatchObject({ senderVisibility: 'named', senderName: author.realName, recipientId: 'private' });
    for (const key of ['authorId', 'operatorReadable', 'recipientName']) expect(received).not.toHaveProperty(key);
    expect(listLetters(state, recipient.id, 'inbox')[0]).toEqual(received);
    expect(listLetters(state, state.participants[2].id, 'inbox')).toEqual([]);
    expect(listLetters(state, state.participants[2].id, 'public')).toEqual([]);
    status(() => getLetter(state, state.participants[2].id, letter.id), 403);
    expect(JSON.stringify(eventView(state, null, true))).not.toContain(author.realName);
  });

  it('keeps every legacy private letter anonymous regardless of old consent', () => {
    for (const operatorReadable of [undefined, false, true]) {
      const state = fixture(); const legacy = write(state, 0, 1, '기존비공개본문');
      delete legacy.senderVisibility; legacy.operatorReadable = operatorReadable;
      setReadingOpen(state, true);
      for (const received of [safeLetter(legacy, state, true), getLetter(state, state.participants[1].id, legacy.id), listLetters(state, state.participants[1].id, 'inbox')[0]]) {
        expect(received.senderVisibility).toBe('anonymous');
        expect(received).not.toHaveProperty('senderName'); expect(received).not.toHaveProperty('operatorReadable');
      }
    }
  });

  it('applies each explicit choice on edit and clears identity when changing to public', () => {
    const state = fixture(); const author = state.participants[0].id; const letter = write(state, 0, 1);
    const fields = { body: '수정한본문', ornament: 'gift', recipientId: state.participants[1].id };
    saveLetter(state, author, { ...fields, senderVisibility: 'named' }, letter.id);
    expect(safeLetter(letter, state, true).senderName).toBe('실명0');
    saveLetter(state, author, { ...fields, senderVisibility: 'anonymous' }, letter.id);
    expect(safeLetter(letter, state, true)).not.toHaveProperty('senderName');
    letter.operatorReadable = true;
    saveLetter(state, author, { ...fields, senderVisibility: 'named' }, letter.id);
    expect(letter).not.toHaveProperty('operatorReadable');
    saveLetter(state, author, { ...fields, recipientId: null, senderVisibility: 'named' }, letter.id);
    expect(letter.senderVisibility).toBeUndefined();
    expect(safeLetter(letter, state, true)).not.toHaveProperty('senderName');
    expect(safeLetter(letter, state, false)).not.toHaveProperty('senderVisibility');
    saveLetter(state, author, fields, letter.id);
    expect(letter.senderVisibility).toBe('anonymous');
  });

  it('never serializes stored sender fields on public letters or unknown legacy choice values', () => {
    const state = fixture(); const letter = write(state, 0, 1);
    Object.assign(letter, { senderVisibility: 'unexpected', senderName: '실명누출', operatorReadable: true });
    expect(safeLetter(letter, state, false)).toMatchObject({ senderVisibility: 'anonymous' });
    expect(safeLetter(letter, state, false)).not.toHaveProperty('senderName');
    letter.recipientId = null; letter.senderVisibility = 'named';
    for (const owner of [false, true]) {
      const value = safeLetter(letter, state, owner);
      for (const key of ['senderVisibility', 'senderName', 'authorId', 'operatorReadable']) expect(value).not.toHaveProperty(key);
    }
    letter.recipientId = state.participants[1].id; letter.authorId = 'missing';
    expect(safeLetter(letter, state, false)).not.toHaveProperty('senderName');
  });
});

describe('public event metadata and throttle windows', () => {
  it('omits private letters entirely from public metadata and from draw eligibility', () => {
    const state = fixture(); write(state, 0, 1, '절대누출금지'); write(state, 2).hidden = true;
    const view = eventView(state, null, false, OPEN);
    expect(view.stats).toEqual({ letters: 0, participants: 4, eligible: 0 });
    expect(view.ornaments).toEqual([]); expect(view.inboxCount).toBe(0);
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
