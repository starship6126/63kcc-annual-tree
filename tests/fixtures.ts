import { initialState, register, saveLetter, type State } from '../lib/domain';

export const OPEN = Date.parse('2026-12-19T19:00:00+09:00');
export const CLOSE = Date.parse('2026-12-19T22:00:00+09:00');

export function fixture(count = 4): State {
  const state = initialState();
  for (let index = 0; index < count; index++) {
    const hash = `code-${index}`;
    state.codes.push({ hash, claimedBy: null });
    const attendee = register(state, hash, { realName: `실명${index}`, nickname: `별명${index}` }, OPEN)!;
    attendee.attendsParty = true;
  }
  return state;
}

export function write(state: State, author = 0, recipient: number | null = null, body = '따뜻한 연말 보내세요') {
  return saveLetter(state, state.participants[author].id, {
    body, ornament: 'star', recipientId: recipient === null ? null : state.participants[recipient].id,
  }, undefined, OPEN);
}
