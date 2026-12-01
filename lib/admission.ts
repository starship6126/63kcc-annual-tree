import { AppError, assertAlive, register, throttle, type State } from './domain';

export type AdmissionResult =
  | { kind: 'admitted'; member: ReturnType<typeof register> }
  | { kind: 'invalid' }
  | { kind: 'throttled' }
  | { kind: 'rejected'; status: number; message: string };

function takeBurstSlot(state: State, failureKey: string, now: number): boolean {
  state.attempts = state.attempts.filter(record => record.until > now);
  const key = `${failureKey}:burst`;
  let record = state.attempts.find(record => record.key === key);
  if (!record) {
    record = { key, count: 0, until: now + 60 * 1000 };
    state.attempts.push(record);
  }
  if (record.count >= 300) return false;
  record.count++;
  return true;
}

/**
 * Run inside the same state transaction as code claiming. Every request spends
 * a burst slot; only unknown codes spend the shared-IP failed-guess budget.
 * Expected registration errors return values so the burst counter still commits.
 */
export function attemptAdmission(state: State, codeHash: string | null, input: Parameters<typeof register>[2], failureKey: string, now = Date.now()): AdmissionResult {
  assertAlive(state, now);
  if (!takeBurstSlot(state, failureKey, now)) return { kind: 'throttled' };
  if (codeHash && state.codes.some(code => code.hash === codeHash)) {
    try {
      return { kind: 'admitted', member: register(state, codeHash, input, now) };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { kind: 'rejected', status: error.status, message: error.message };
    }
  }
  return { kind: throttle(state, failureKey, now) ? 'invalid' : 'throttled' };
}
