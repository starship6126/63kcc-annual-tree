import { randomUUID } from 'node:crypto';
import { AppError, assertAlive, finishDraw, isDrawDue, normalText, removeParticipant, type Member, type State } from './domain';

export interface PasswordSnapshot { id: string; nicknameKey: string; passwordHash: string; sessionToken?: string }

/** Nicknames have canonical keys; passwords deliberately never pass through this. */
export function normalizeLoginNickname(value: unknown): string {
  if (typeof value !== 'string') return '';
  const nickname = value.normalize('NFKC').trim();
  if (nickname.length > 20) return '';
  return nickname.toLocaleLowerCase('ko-KR').replace(/\s+/g, ' ');
}

export function passwordInput(input: Record<string, unknown>): string {
  const password = input.password;
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024)
    throw new AppError(400, '비밀번호를 입력해주세요.');
  if (input.passwordConfirm !== password) throw new AppError(400, '비밀번호 확인이 일치하지 않아요.');
  return password;
}

function preparedHash(value: string) {
  if (typeof value !== 'string' || !value) throw new AppError(500, '비밀번호를 저장할 수 없어요.');
}

function matchesNickname(member: Member, key: string) {
  return member.nicknameKey === key || normalizeLoginNickname(member.nickname) === key;
}

function availableNickname(state: State, value: unknown, ownerId?: string) {
  const nickname = normalText(value, '닉네임', 2, 20);
  const nicknameKey = normalizeLoginNickname(nickname);
  if (state.participants.some(member => member.id !== ownerId && matchesNickname(member, nicknameKey)))
    throw new AppError(409, '이미 사용 중인 닉네임이에요. 다른 닉네임을 골라주세요.');
  return { nickname, nicknameKey };
}

/** The caller prepares scrypt outside CAS; uniqueness is decided inside CAS. */
export function signupAccount(state: State, input: Record<string, unknown>, passwordHash: string): Member {
  assertAlive(state); passwordInput(input); preparedHash(passwordHash);
  const realName = normalText(input.realName, '실명', 2, 30);
  const { nickname, nicknameKey } = availableNickname(state, input.nickname);
  if (input.attendsParty !== undefined && typeof input.attendsParty !== 'boolean')
    throw new AppError(400, '파티 참가 여부를 확인해주세요.');
  const member: Member = { attendsParty: input.attendsParty === true, id: randomUUID(), ticketId: randomUUID(), realName, nickname, nicknameKey, passwordHash, sessionToken: randomUUID() };
  state.participants.push(member);
  return member;
}

export function updateAccountName(state: State, member: Member, field: 'nickname' | 'realName', value: unknown): Member {
  assertAlive(state);
  if (!member.passwordHash) throw new AppError(409, '먼저 비밀번호를 설정해주세요.');
  if (field === 'realName') {
    if (state.draw) throw new AppError(409, '공식 추첨이 시작되어 실명을 변경할 수 없어요.');
    member.realName = normalText(value, '실명', 2, 30);
  } else {
    Object.assign(member, availableNickname(state, value, member.id));
  }
  return member;
}

export function deleteOwnAccount(state: State, account: Member) {
  if (isDrawDue(state)) finishDraw(state);
  const result = removeParticipant(state, account.ticketId);
  if (state.draw) {
    for (const ticket of [...state.draw.entrants, ...state.draw.winners]) {
      if (ticket.id === account.ticketId) {
        ticket.realName = '탈퇴한 참가자';
        ticket.nickname = '탈퇴한 참가자';
      }
    }
  }
  return result;
}

export function passwordSnapshot(state: State, nickname: unknown): PasswordSnapshot | null {
  assertAlive(state);
  const key = normalizeLoginNickname(nickname);
  const member = key ? state.participants.find(member => matchesNickname(member, key)) : undefined;
  return member?.passwordHash ? { id: member.id, nicknameKey: key, passwordHash: member.passwordHash, sessionToken: member.sessionToken } : null;
}

/** Call only after successful async verification of this exact snapshot. */
export function completeLogin(state: State, snapshot: PasswordSnapshot): Member | null {
  assertAlive(state);
  const member = state.participants.find(member => member.id === snapshot.id);
  if (!member || !matchesNickname(member, snapshot.nicknameKey) || !member.passwordHash || member.passwordHash !== snapshot.passwordHash || member.sessionToken !== snapshot.sessionToken) return null;
  if (!member.sessionToken) member.sessionToken = randomUUID();
  return member;
}

/** Reset/setup may commit only against the account version read before hashing. */
export function setAccountPassword(state: State, memberId: string, expectedHash: string | undefined, newHash: string, expectedSessionToken: string | undefined): Member {
  assertAlive(state); preparedHash(newHash);
  const member = state.participants.find(member => member.id === memberId);
  if (!member) throw new AppError(404, '참여자를 찾을 수 없어요.');
  if (member.passwordHash !== expectedHash || member.sessionToken !== expectedSessionToken)
    throw new AppError(409, '계정 정보가 변경되었어요. 다시 시도해주세요.');
  member.passwordHash = newHash; member.sessionToken = randomUUID();
  return member;
}
