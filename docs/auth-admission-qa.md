# Shared venue WiFi admission regression

The previous `/api/auth` consumed the shared IP's 10-attempt budget on **every** request, including correct code checks, signup and repeat login. Fifty attendees using the same WiFi could therefore block one another. Four new regressions reproduced the issue before the production change: valid requests returned HTTP 429, duplicate-nickname corrections exhausted the budget, and an expired login recreated failure data after cleanup.

## Resulting behavior

`lib/admission.ts` now checks code validity and claims the account inside one state transaction. Only missing, malformed or unknown participation codes count as failed guesses. Invalid outcomes are returned from the transaction; the API sends HTTP 401 or 429 **after the counter has committed**, avoiding rollback of the rate-limit state.

- Correct code verification, signup and repeat login neither consume nor reset the shared IP's failure budget.
- A valid code remains usable even after someone else on that WiFi has exhausted the invalid-guess budget.
- The first ten invalid guesses return HTTP 401; subsequent invalid guesses return HTTP 429 until the existing 15-minute window expires.
- A malformed registration name or duplicate nickname on a valid code remains a normal HTTP 400/409 correction and does not charge the IP failure budget.
- Expired admission returns HTTP 410 before a new failure record can be created.
- Existing operator-login throttling is unchanged. This change does not expose code hashes or add another public participant identifier.

## Executed evidence

- Red-first command: `npx vitest run tests/api.test.ts -t 'venue WiFi|same IP|registration names|login failure data'` — all four new regressions failed with behavior-specific assertions before the fix, then all four passed afterward.
- Focused helper/API command: `npx vitest run tests/admission.test.ts tests/api.test.ts` — **26 tests passed**. The helper tests use the real `transact` implementation with a clone/ETag memory adapter, checking durable failure counters and atomic registration while requests conflict.
- Full suite after the fix: `npx vitest run --coverage` — **157 tests in 8 files passed**, 1.34 seconds Vitest duration. At that execution the lib scope reported 100% lines/statements/functions and 99.55% branches. Coverage scope may subsequently be broadened by the coordinator; the current artifact confirms **`lib/admission.ts`: 100% lines/statements/functions/branches (7/7 branches)**.
- `npm run typecheck` passed after splitting invalid/throttled result variants into distinct discriminated-union members.
- The shared-WiFi test performs all 50 attendees' code checks, registrations and resumed logins (**150 sequential requests from one IP**) with 50 distinct accounts and no failed-attempt records. This demonstrates the shared-IP policy; it does not claim a 50-way real-provider load test.

## Focused mutation proof

A disposable linked worktree at `/workspace/kcc-auth-qa` was based on `0925f7c` plus copies of the current tested source and tests. No `.env` files were copied. Child test processes used only a minimal PATH/CI/color environment; the tests supply disposable signing keys themselves.

Runner: `node tests/admission-mutation.mjs /workspace/kcc-auth-qa`.

Exact baseline and per-mutation command: `npx vitest run tests/admission.test.ts tests/api.test.ts --reporter=json`.

The baseline passed all 26 tests. **Five mutations executed, five were killed by test assertion failures, zero survived and zero had infrastructure/compile-only failures**:

| Mutated admission rule | Failing tests |
| --- | ---: |
| Valid code is always denied | 6 |
| Invalid guesses bypass the failure counter | 5 |
| A successful login resets shared failures | 3 |
| Expiry check is removed | 2 |
| Unknown but well-formatted codes bypass failure accounting | 3 |

The mutated helper was restored and compared byte-for-byte with the main source. Raw logs and the JSON summary remain at `/workspace/kcc-auth-qa/.local/admission-mutation/`. The older 17-mutation audit was not rerun or represented as evidence for this new helper.

No production account, storage object, Git commit or deployment was changed by this QA task. The real browser onboarding and a fully simultaneous 50-attendee provider load test were not executed here.
