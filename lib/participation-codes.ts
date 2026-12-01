import { randomUUID } from 'node:crypto';
import { AppError, assertAlive, phase, type State } from './domain';
import { decryptCode, digest, encryptCode, newCode, normalizeCode } from './security';

export interface ParticipationCodeInventoryItem {
  id: string;
  code: string | null;
  used: boolean;
  realName: string | null;
  nickname: string | null;
  createdAt: string | null;
  legacy: boolean;
}

export function issueParticipationCodes(state: State, count: unknown, now = Date.now()): string[] {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100)
    throw new AppError(400, '참여코드는 1~100개씩 만들 수 있어요.');
  assertAlive(state, now);
  const hashes = new Set(state.codes.map(code => code.hash));
  const pending: State['codes'] = [];
  const fresh: string[] = [];
  const createdAt = new Date(now).toISOString();
  for (let attempt = 0; fresh.length < count && attempt < count * 16; attempt++) {
    const code = normalizeCode(newCode());
    const hash = digest(code);
    if (hashes.has(hash)) continue;
    hashes.add(hash);
    pending.push({ id: randomUUID(), hash, claimedBy: null, encryptedCode: encryptCode(code), createdAt });
    fresh.push(code);
  }
  if (fresh.length !== count) throw new AppError(503, '참여코드를 만들지 못했어요. 잠시 후 다시 시도해주세요.');
  state.codes.push(...pending);
  return fresh;
}

// This decrypted view is for authenticated organizers only; public event payloads must not include it.
export function participationCodeInventory(state: State, now = Date.now()): ParticipationCodeInventoryItem[] {
  if (phase(state, now) === 'expired') return [];
  const participants = new Map(state.participants.map(participant => [participant.id, participant]));
  return state.codes.map(record => {
    const participant = record.claimedBy === null ? undefined : participants.get(record.claimedBy);
    const legacy = record.encryptedCode === undefined;
    return {
      id: record.id ?? record.hash,
      code: legacy ? null : decryptCode(record.encryptedCode!),
      used: record.claimedBy !== null,
      realName: participant?.realName ?? null,
      nickname: participant?.nickname ?? null,
      createdAt: record.createdAt ?? null,
      legacy,
    };
  });
}

export function deleteUnusedParticipationCodes(state: State, now = Date.now()): { deleted: number; protected: number } {
  assertAlive(state, now);
  const before = state.codes.length;
  state.codes = state.codes.filter(code => code.claimedBy !== null);
  return { deleted: before - state.codes.length, protected: state.codes.length };
}
