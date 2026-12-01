import { describe, expect, it } from 'vitest';
import { drawWinners, eligibleTickets, eventView, reveal, safeDraw } from '../lib/domain';
import { drawTicketName } from '../lib/draw-identity';
import { simulateDrawRace } from '../lib/draw-race';
import type { Draw, Ticket } from '../lib/types';
import { fixture, write } from './fixtures';

describe('real names for lucky draw tickets', () => {
  it('uses the registered real name without exposing the participant nickname', () => {
    const state = fixture(); write(state, 0); write(state, 0, 1); write(state, 1);
    const tickets = eligibleTickets(state);
    expect(tickets).toHaveLength(4);
    expect(tickets[0]).toMatchObject({ id: state.participants[0].ticketId, realName: state.participants[0].realName, nickname: state.participants[0].realName });
    expect(JSON.stringify(tickets)).not.toContain(state.participants[0].nickname);
  });
});

describe('draw display compatibility and stored results', () => {
  it('prefers the real name, tolerates old local labels, and gives an honest empty fallback', () => {
    expect(drawTicketName({ realName: '  김겨울 ', nickname: '숨긴별명' })).toBe('김겨울');
    expect(drawTicketName({ nickname: '이전 로컬 체험' })).toBe('이전 로컬 체험');
    expect(drawTicketName({ realName: ' ', nickname: ' ' })).toBe('이름 확인 필요');
    expect(drawTicketName({ realName: '', nickname: '호환 표시' })).toBe('호환 표시');
  });

  it('keeps accounts with the same real name as distinct draw entrants', () => {
    const state = fixture(3); state.participants[1].realName = state.participants[0].realName;
    for (let i = 0; i < 3; i++) write(state, i);
    const tickets = eligibleTickets(state);
    expect(tickets).toHaveLength(3); expect(new Set(tickets.map(t => t.id)).size).toBe(3);
    expect(tickets[0].realName).toBe(tickets[1].realName);
    reveal(state); expect(drawWinners(state).entrants).toEqual(tickets);
  });

  it('changes only labels on an existing draw, resolving by ticket ID and preserving the saved draw', () => {
    const state = fixture(4);
    const entrants: Ticket[] = [2, 0, 3, 1].map(index => ({ id: state.participants[index].ticketId, nickname: state.participants[index].nickname, realName: 'STALE OR FORGED', ornament: 'star' }));
    const draw: Draw = { entrants, winners: [entrants[3], entrants[1], entrants[0]], drawnAt: '2026-12-19T13:00:00Z', seed: 'immutable-race', engineVersion: 1, status: 'complete', completedAt: '2026-12-19T13:00:30Z', finishes: [3, 1, 0].map((index, rank) => ({ ticketId: entrants[index].id, timeMs: 28000 + rank * 500, rank: rank + 1 })) };
    const before = structuredClone(draw); const projected = safeDraw(state, draw);
    expect(draw).toEqual(before); expect(projected).not.toBe(draw);
    expect(projected.entrants.map(t => t.id)).toEqual(entrants.map(t => t.id));
    expect(projected.winners.map(t => t.id)).toEqual(draw.winners.map(t => t.id));
    for (const t of [...projected.entrants, ...projected.winners]) {
      const member = state.participants.find(p => p.ticketId === t.id)!;
      expect(t).toEqual({ id: member.ticketId, realName: member.realName, nickname: member.realName, ornament: 'star' });
      expect(t.id).not.toBe(member.id);
    }
    expect(projected.finishes).toEqual(draw.finishes); expect(projected.seed).toBe(draw.seed);
    expect(projected.status).toBe(draw.status); expect(projected.drawnAt).toBe(draw.drawnAt); expect(projected.completedAt).toBe(draw.completedAt); expect(projected.engineVersion).toBe(1);
    for (const member of state.participants) expect(JSON.stringify(projected)).not.toContain(member.nickname);
  });

  it('does not use a participant ID or a nickname to guess an orphan ticket identity', () => {
    const state = fixture();
    const tickets: Ticket[] = [
      { id: state.participants[0].id, nickname: state.participants[0].nickname, ornament: 'heart' },
      { id: 'orphan-saved', realName: '  저장실명 ', nickname: 'OLD-ALIAS', ornament: 'star' },
      { id: 'orphan-empty', realName: ' ', nickname: state.participants[1].nickname, ornament: 'snow' },
    ];
    const projected = safeDraw(state, { entrants: tickets, winners: tickets, drawnAt: 'old' });
    expect(projected.entrants.map(t => drawTicketName(t))).toEqual(['이름 확인 필요', '저장실명', '이름 확인 필요']);
    expect(projected.winners).toEqual(projected.entrants);
    expect(JSON.stringify(projected)).not.toContain('OLD-ALIAS');
  });

  it('keeps other peoples real names out of the event until a draw exists', () => {
    const state = fixture(3); for (let i = 0; i < 3; i++) write(state, i, (i + 1) % 3);
    for (const id of [null, state.participants[0].id]) {
      const view = eventView(state, id, false); expect(view.draw).toBeNull();
      for (const member of state.participants.filter(p => p.id !== id)) expect(JSON.stringify(view)).not.toContain(member.realName);
    }
    reveal(state); drawWinners(state); const view = eventView(state, null, false);
    expect(view.draw!.entrants.map(t => t.realName)).toEqual(state.participants.map(p => p.realName));
    for (const member of state.participants) expect(JSON.stringify(view.draw)).not.toContain(member.nickname);
  });

  it('does not change physical arrivals when only ticket labels change', () => {
    const state = fixture(3); for (let i = 0; i < 3; i++) write(state, i);
    const named = eligibleTickets(state); const labels = named.map((t, index) => ({ ...t, nickname: `옛별명${index}`, realName: undefined }));
    const a = simulateDrawRace(named, 'names-do-not-steer'); const b = simulateDrawRace(labels, 'names-do-not-steer');
    expect(a.finishes).toEqual(b.finishes); expect(a.winners.map(t => t.id)).toEqual(b.winners.map(t => t.id));
  });
});
