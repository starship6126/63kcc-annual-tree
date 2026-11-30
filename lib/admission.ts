import { assertAlive, register, throttle, type State } from './domain';

export type AdmissionResult =
  | { kind: 'admitted'; member: ReturnType<typeof register> }
  | { kind: 'invalid' }
  | { kind: 'throttled' };

/**
 * Run inside the same state transaction as code claiming. Invalid outcomes are
 * values, not throws, so the failed-attempt counter commits before the API error.
 * A valid code never spends or resets the venue's shared-IP failure budget.
 */
export function attemptAdmission(state: State, codeHash: string | null, input: Parameters<typeof register>[2], failureKey: string, now = Date.now()): AdmissionResult {
  assertAlive(state, now);
  if (codeHash && state.codes.some(code => code.hash === codeHash)) {
    return { kind: 'admitted', member: register(state, codeHash, input, now) };
  }
  return { kind: throttle(state, failureKey, now) ? 'invalid' : 'throttled' };
}
