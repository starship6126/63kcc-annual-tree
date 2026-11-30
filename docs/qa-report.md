# QA evidence — 2026-11-30

**Result: PARTIAL at hard-qa level 3.** The executed functional, security, concurrency, scoped coverage and directed mutation checks pass. Full browser E2E and the skill's pinned CRAP/DRY/architecture/mutation engines were unavailable; this report does not certify an overall STRICT pass or production readiness.

Level 3 was selected for this implementation and is appropriate for real-name registration, private messages, authorization, concurrent state updates, irreversible retention cleanup and deployment. This independent QA task changed only tests, Vitest configuration and this report; production fixes were made by the implementation agent.

## Scope and baseline

- Production baseline: `a18bb893d9d55b4f7895fcca067d9d10d3c0fbba` (`Document event operations and private storage`). The earlier implementation baseline was `4b812a8`. The latest 89-test run additionally covers the API correction that returns an empty expired operator view rather than HTTP 410 and the new shared ornament geometry helper.
- Source reviewed: `lib/domain.ts`, `lib/security.ts`, `lib/store.ts`, `lib/ornament-layout.ts`, `app/api/[...path]/route.ts`, and `workflows/retire-event.ts`.
- Coverage scope: **all executable `lib/**/*.ts`**, not the complete UI or route source. `lib/types.ts` has no executable statements.
- Tests were new, initially untracked files during baseline selection. Tests and configuration were copied into a disposable linked worktree for mutation; no `.env` files or production state were copied.
- Runtime: Node `v24.22.3`, npm `11.19.1`, Vitest `5.1.2`.

## Executed checks

| Check | Evidence | Result |
| --- | --- | --- |
| Functional/regression suite | `npx vitest run --coverage`: **89 tests in 5 files**, 660 ms Vitest duration / 1.519 s shell elapsed | PASS |
| TypeScript | `npm run typecheck`: exit 0, 2.204 s shell elapsed | PASS |
| Fresh lib coverage | Statements **228/228**, branches **182/182**, functions **55/55**, lines **147/147**: all **100%** across 4 executable files | PASS |
| API acceptance/security | 17 tests instantiate real `NextRequest` objects and invoke actual route handlers; storage and workflow scheduling are isolated mocks | PASS |
| Ornament geometry regression | Empty/single/50/100-letter layouts: finite bounded coordinates, distinct positions, one ornament at the tip, wider lower rows, and bounded CSS sizes | PASS |
| CAS concurrency | Five simultaneous independent updates; simultaneous nickname/code claims; four simultaneous draws; retry exhaustion and storage failures | PASS with injectable adapter |
| Real private Blob CAS | Implementation agent independently reports two writes against the same ETag returned `[rejected, fulfilled]`, exactly one committed; temporary object deleted | PASS, reported by implementation agent |
| Directed source mutation | Disposable linked worktree; **17 executed / 17 killed / 0 survivors / 0 infrastructure failures**, each killed by failing test assertions | PASS for selected mutations |

Fresh coverage is written to `coverage/coverage-summary.json` and `coverage/lcov.info` (ignored generated artifacts). The coverage test command enforces at least 85% lines/statements/functions and 80% branches across the configured lib scope.

## Acceptance behavior verified

- The writing window is 2026-12-19 **19:00 inclusive to 22:00 exclusive, Asia/Seoul**. Boundary tests use fixed times and check one millisecond before and at each transition.
- Participation codes claim one account. Unicode compatibility characters, case and repeated whitespace cannot create the same normalized nickname twice, including concurrent claims.
- Authors can preview their own letters before release. Recipients cannot read private letters until release. After release, only the author and designated recipient can retrieve private bodies; unrelated participants are denied.
- Only an owner can edit/delete their letter, and only during the writing window. Hidden letters cannot be edited and are excluded from recipient/public reading, visible tree ornaments and draw eligibility.
- Anonymous event metadata contains ornament IDs/styles and counts, without bodies, recipient identity, author IDs, real names, nickname mappings or participation-code hashes.
- Operator views always return blank private bodies, return blank public bodies before release, and expose nickname/ticket IDs without real names or member IDs. Recipient search requires membership and does not return nicknames or draw ticket IDs.
- Mutating routes reject missing/foreign origins, unauthorized roles, malformed/oversized input and forged identity claims. Authentication cookies are HttpOnly and same-site strict. Repeated failed code attempts are throttled.
- Sessions enforce signed identity, role, secret rotation and exact expiry. A parser hardening issue found during review—acceptance of extra empty token segments—was fixed by the implementation agent and is covered by regression tests.
- Public and private letters contribute **one ticket per eligible person**, regardless of letter count. Participants with no valid visible letter do not enter. Draw results contain three distinct eligible winners and remain identical across retries/concurrent requests. Draw ticket IDs differ from recipient/member IDs.
- Reveal cannot occur before 22:00. Repeated reveal or a failed scheduler followed by a retry does not extend the retention deadline or expose internal error details.
- At reveal + **72 hours exactly**, letter reads and registration are denied even before cleanup is run. Cleanup durably removes names, nicknames, codes, letters, draw state and attempt data. An authenticated operator instead receives HTTP 200 with `event.phase: expired` and empty letter/participant arrays, allowing a previously displayed view to clear; anonymous operator access remains HTTP 401. The exact-boundary regression uses a current operator session so the independent 24-hour session expiry cannot mask retention behavior.
- The shared tree geometry handles an empty/single-letter tree without nonfinite CSS. For 50 and 100 letters, positions stay inside the tree envelope, the top row contains one centered ornament, no two ornaments occupy the same coordinate, and lower rows spread wider. CSS size limits remain usable and bounded as density grows; these are geometry checks rather than a browser rendering claim.

## Mutation evidence

Exact baseline and per-mutation test command: `npx vitest run --reporter=json`.

The mutation baseline passed all **83** tests. `node tests/mutation-check.mjs /workspace/kcc-qa-mutation` then applied one source change at a time, executed the same command and restored the file in `finally`. The script rejects non-linked worktrees and removes production credential variables from the child environment. No compiler-only failure or timeout was counted as a kill. Subsequent tests cover the API retention-view correction and a new presentation geometry helper, bringing the fresh suite to 89; the three mutated lib sources are unchanged, so the mutation sweep was not repeated. The new geometry helper is covered by regression tests and coverage, not by the earlier mutation evidence.

| Mutated behavior | Failing tests |
| --- | ---: |
| Opening boundary | 24 |
| Closing boundary | 2 |
| Retention boundary | 7 |
| Private recipient guard | 2 |
| Hidden letter read guard | 1 |
| Edit ownership | 2 |
| Eligible writer requirement | 8 |
| Hidden draw exclusion | 3 |
| Three-winner limit | 2 |
| Draw idempotency | 3 |
| Ornament body leakage | 3 |
| Session role | 3 |
| Session expiry boundary | 2 |
| Session signature | 2 |
| Blob ETag forwarding | 1 |
| CAS retry | 5 |
| Transaction expiration purge | 2 |

Raw execution logs and JSON remain in the disposable worktree at `/workspace/kcc-qa-mutation/.local/mutation-evidence/`. This focused, reproducible mutation audit is **not** the pinned upstream all-sites mutator and does not prove exhaustive mutation adequacy.

## Unavailable gates and practical limits

- **Browser E2E: BLOCKED.** The implementation agent observed the browser tool error `gaas-browser node_repl sandbox cannot be disabled`. No UI/browser inspection or full browser suite pass is claimed. Pinball appearance, responsive rendering and the complete real-browser journey remain unverified by this report.
- **Pinned CRAP, structural DRY, automated architecture and upstream mutation gates: BLOCKED.** Their engines were not installed in this Linux environment; additional tool installation was prohibited for this QA task. No threshold was lowered or gate silently waived.
- The dependency direction was reviewed manually: domain/security depend on Node primitives; store depends on domain and the Blob provider; API routes orchestrate those modules. This is not a substitute for the unavailable automated architecture gate.
- Next production build success and real Blob compare-and-swap evidence were supplied by the implementation agent, not re-executed here. Provider tests in this suite mock SDK I/O; API tests mock persistence/scheduling, so deployed Workflow execution and deadline deletion still require deployment-level verification.
- No external dependency vulnerability scan or complete UI-source coverage was executed. Overall level-3 release verification remains **PARTIAL**, despite passing all executed checks.

## Deployment smoke check

Vercel production deployment `dpl_DRmen78eiF4gVypJS3b9chBfipQ6` reached READY. The implementation agent verified HTTP 200 for the home page, local WebP and event API, and HTTP 401 for an unauthenticated operator request. A further 14 production API requests passed: operator login, one-time code issuance, real-name/nickname registration, session identity, protected real-name lookup, event-before-opening write/reveal/draw denial, origin denial and logout. The temporary test account and code were removed with a conditional Blob write; no test participant, letter or code remains. Raw evidence is ignored at `.local/live-smoke-evidence.json`. Browser rendering remains unverified.
