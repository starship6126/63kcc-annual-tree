import { describe, expect, it } from 'vitest';
import { drawWinners, eventView, memberFor, register, removeParticipant, reveal } from '../lib/domain';
import { fixture, OPEN, write } from './fixtures';

describe('removing one participant from an event', () => {
  it('removes authored and received mail plus every linked code while preserving unrelated event data', () => {
    const state = fixture(); const target = state.participants[0];
    const outgoing = write(state, 0); const sent = write(state, 0, 1); const self = write(state, 0, 0);
    const incoming = write(state, 1, 0); incoming.hidden = true;
    const retained = [write(state, 1), write(state, 2, 3)];
    state.codes[0].claimedBy = null;
    state.codes.push({ hash: 'alias-code', claimedBy: target.id }, { hash: 'unused-code', claimedBy: null });
    state.attempts.push({ key: 'shared-admission-budget', count: 4, until: OPEN + 1000 });
    const before = structuredClone(state);
    expect(removeParticipant(state, target.ticketId)).toEqual({ deleted: true, removedLetters: 4, removedCodes: 2 });
    expect(state.participants).toEqual(before.participants.slice(1)); expect(state.letters).toEqual(retained);
    expect(state.codes).toEqual(before.codes.filter(code => code.hash !== target.codeHash && code.claimedBy !== target.id));
    expect(state.attempts).toEqual(before.attempts);
    expect(state.revision).toBe(before.revision); expect(state.expired).toBe(false);
    expect(state.writingOpen).toBe(before.writingOpen); expect(state.readingOpen).toBe(before.readingOpen);
    for (const id of [outgoing.id, sent.id, self.id, incoming.id]) expect(eventView(state, null, false).ornaments.map(ornament => ornament.id)).not.toContain(id);
    expect(eventView(state, target.id, false).me).toBeNull();
    expect(() => memberFor(state, target.id)).toThrow(expect.objectContaining({ status: 401 }));
    expect(() => register(state, target.codeHash!, { realName: '재등록', nickname: '다시등록' }, OPEN)).toThrow(expect.objectContaining({ status: 401 }));
    expect(register(state, before.participants[1].codeHash!, {}, OPEN)?.id).toBe(before.participants[1].id);
  });

  it('blocks removing a running entrant before any account, mail or code mutation', () => {
    const state = fixture(); for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, OPEN); drawWinners(state, OPEN); const before = structuredClone(state);
    expect(() => removeParticipant(state, state.participants[0].ticketId)).toThrow(expect.objectContaining({ status: 409 }));
    expect(state).toEqual(before);
  });

  it('allows removing a non-entrant during a running race and leaves the race snapshot unchanged', () => {
    const state = fixture(); for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, OPEN); drawWinners(state, OPEN); const before = structuredClone(state.draw);
    state.codes.push({ hash: 'late-code', claimedBy: null });
    const late = register(state, 'late-code', { realName: '늦은참여자', nickname: '새로온별' }, OPEN + 1000)!;
    expect(removeParticipant(state, late.ticketId)).toEqual({ deleted: true, removedLetters: 0, removedCodes: 1 });
    expect(state.draw).toEqual(before); expect(state.participants).toHaveLength(4);
  });

  it.each(['complete', 'legacy'] as const)('preserves all saved %s draw fields when a former entrant is removed', mode => {
    const state = fixture(); for (let index = 0; index < 3; index++) write(state, index);
    reveal(state, OPEN); const running = drawWinners(state, OPEN); const target = state.participants[0];
    state.draw = mode === 'complete' ? { ...running, winners: [...running.entrants].reverse(), status: 'complete', completedAt: new Date(OPEN + 30_000).toISOString(), finishes: running.entrants.map((ticket, index) => ({ ticketId: ticket.id, rank: index + 1, timeMs: 28_000 + index })) } : { entrants: running.entrants, winners: running.entrants, drawnAt: running.drawnAt };
    const before = structuredClone(state.draw);
    removeParticipant(state, target.ticketId);
    expect(state.draw).toEqual(before);
    const visible = eventView(state, null, false).draw!;
    expect(visible.entrants.map(ticket => ticket.id)).toEqual(before.entrants.map(ticket => ticket.id));
    expect(visible.winners.map(ticket => ticket.id)).toEqual(before.winners.map(ticket => ticket.id));
    expect(visible.entrants.find(ticket => ticket.id === target.ticketId)?.realName).toBe(target.realName);
  });

  it('finds accounts only by ticket ID and leaves unknown, already deleted or expired requests untouched', () => {
    const state = fixture(); const target = state.participants[0];
    for (const id of [target.id, 'unknown-ticket']) {
      const before = structuredClone(state);
      expect(() => removeParticipant(state, id)).toThrow(expect.objectContaining({ status: 404 })); expect(state).toEqual(before);
    }
    removeParticipant(state, target.ticketId); let before = structuredClone(state);
    expect(() => removeParticipant(state, target.ticketId)).toThrow(expect.objectContaining({ status: 404 })); expect(state).toEqual(before);
    state.expired = true; before = structuredClone(state);
    expect(() => removeParticipant(state, state.participants[0].ticketId)).toThrow(expect.objectContaining({ status: 410 })); expect(state).toEqual(before);
  });
});
