# Mobile participation and TV presentation QA

## Centered TV composition update — December 1, 2026

The stage now has equal-width side columns around the main tree: KCC headquarters information on the left, the complete tree in the center, and the participant QR on the right. The three-column layout remains active at 4:3 and square sizes. Narrow portrait screens put the two information panels above the centered tree. CSS container units bound the artwork before hydration as well as after the existing measured-size effect runs.

Actual headless Chromium rendering was checked at 1024×768, 800×600, 935×825, 1920×1080, 1024×1024, 768×1024, 390×844, 2560×720, 640×480 and 800×400. All ten final checks passed: the complete artwork frame and QR remained in the viewport, there was no horizontal page overflow, artwork proportions were preserved, and the tree center differed from the viewport center by at most 0.02 CSS pixels. All non-portrait cases kept the artwork at least 80% of the available work-area height. An initial square-screen clipping finding was corrected and the entire sweep was rerun. The 1024×768 screenshot was also visually inspected.

Fresh presentation-helper tests: 40/40 passed. Source comparison confirmed the existing polling, authorization, pagination, expiry and draw logic was unchanged. This update only changes stage composition and artwork fitting. The browser evidence is for layout rendering, not a new interactive authentication or draw verification. Local screenshots and measured bounds are retained under `.local/stage-*`; the earlier browser-unavailability notes below describe the previous review only.

## Scope and evidence

Baseline: `8bf0e4ea3b8d24dee49de74565d84ea717834f86`. This review covers the dependency-free `lib/presentation.ts`, its measured-layout/pagination/draw-transition tests, and a read-only inspection of the TV integration. The presentation must adapt to the actual available area without assuming any screen aspect ratio. Backend authorization, draw eligibility, retention and the 500-character server policy are unchanged.

Earlier scoped command: `npx vitest run tests/presentation.test.ts` — **23 tests passed**, 339 ms Vitest duration (Node 24 / Vitest 5.1.2). A further 17 measured-geometry regressions have been added for the latest all-aspect-ratio update and have not been separately executed. The implementation coordinator will run the final complete coverage suite and TypeScript check after all UI agents finish; those results are not claimed here yet. The earlier backend mutation evidence remains scoped to the earlier domain/security/store sources and was not rerun for this presentation-only change.

No additional dependency, production state change, Git write or deployment was performed by this QA task.

## Helper contract and tested behavior

`paginateLetter(text, maxCharacters = 140, maxNewlines = 3)` returns one or more pages. Empty text returns `['']`.

- Joining all pages with `''` reproduces the input **exactly**, including leading/trailing spaces, tabs, blank lines and original CR/LF characters.
- Limits count Unicode code points with `Array.from`, so an astral emoji's UTF-16 surrogate pair is never split. No normalization, trimming or character substitution occurs.
- Each nonempty-source page contains at least one code point and at most the character limit. A newline-only input always advances; 500 newlines become bounded pages rather than an infinite loop.
- Newline limits count LF, CRLF and standalone CR. A recent whitespace boundary is preferred when it fits the character budget.
- Finite integers of at least one are accepted as limits. Zero, negative, fractional and nonfinite limits fall back to 140 characters / 3 newlines.
- Regressions include a 500-character Korean letter, a 500-code-point mixed Korean/English/emoji letter, one-code-point emoji pages, exact-full-page boundaries, whitespace preservation and 500-newline input.

`getPresentationLimits({ width, height, fontSize, lineHeight })` derives page budgets from the measured **text content box and computed font metrics**, not from a device name or aspect ratio:

- Full-width glyphs receive conservative horizontal slack. The vertical budget reserves an extra line for font/rounding variation and accounts for explicit line breaks in addition to wrapped text.
- Returned budgets are positive integers capped at 140 code points and 3 newlines. A one-line, zero, negative or nonfinite observation uses the safe minimum `{ maxCharacters: 1, maxNewlines: 1 }`, so pagination always progresses.
- Increasing only available width/height cannot reduce the relevant budget; a very short wide region receives less content than a tall region of the same width. Actual font metrics affect the budget even when the screen shape is unchanged.
- Pure geometry regressions cover 390×844, 1080×1920, 1080×1080, 1024×768, 2560×1080, 3840×1080 and 1280×480 inputs, plus extremely short/tiny/invalid measurements. These are helper inputs, not evidence that a real screen at each resolution was rendered.

`shouldAutoPresentDraw({ hasLoaded, previousDrawnAt, currentDrawnAt, expired })` is a pure transition check:

| Input/state | Automatic presentation |
| --- | --- |
| First successful event load, even with an existing draw | No |
| Later transition from no draw to a timestamp | Yes |
| Repeated polling with the same timestamp | No |
| A different new draw timestamp | Yes |
| Missing/empty timestamp | No |
| Expired state, including a late arriving new draw | No |

The TV caller must remember timestamps already presented to prevent an older response from triggering a second playback. Explicit replay remains a UI action. Per the coordinator's compatibility decision, the existing operator replay button's `/stage?draw=1` navigation is also an explicit replay action; that path remains separate from automatic transition detection and must still obey expiry.

## TV integration review

Read-only inspection of the completed `app/stage/page.tsx`, `app/stage/stage.css`, shared modal, and sample-draw changes confirmed these source-level properties:

- The letter fetch still uses `/api/letters?mode=public` and additionally rejects any letter with a recipient marker or hidden flag. It intersects results with the newest applied event's visible ornament IDs.
- Selection remains by letter ID. A hidden/removed selected ID is cleared, and the rendered body is always derived from the current letters array, so the old page cannot stay open after removal.
- The retained exact-deadline timer and focus/visibility checks call `expire`, which clears letter bodies, the selected ID/page, visible IDs and draw view. Event/letter responses and manual/query replay all check expiry before displaying content.
- Successful event loads use `hasLoaded` and `drawnAt` with the helper, then record timestamps in a `Set`. Normal first-load resumption is suppressed; later new draw timestamps are presented once. The existing operator replay link is a separate explicit action.
- Event responses are ordered against the last **applied** request, so a newer successful response cannot be overwritten by an older one. Merely starting a newer poll does not discard a slow valid response.
- The TV body uses pagination with page and letter navigation. Arrow keys change pages/letters; F requests fullscreen, while input/editable targets and modifier-key shortcuts are ignored. `ResizeObserver`, window/visual-viewport resize events and font-loading events measure the actual body box and computed font metrics before calling `getPresentationLimits`; changed page counts clamp the stored page index. The body retains a focusable inner-scroll fallback for extremely small reading areas.
- The presentation uses the dynamic viewport and reflows its information regions as space changes. The image frame is contained within its measured scene; retaining the source artwork's proportions does not impose any screen aspect ratio.
- The new sample-view button uses static virtual nicknames and local `drawView` state only. It does not call the draw API or change stored winners; the sample is labeled and is also blocked after expiry.

Two review findings were addressed by the frontend owner before this final inspection: an in-flight stale letter response could restore a just-hidden letter, and discarding every response except the latest-started request could starve polling when responses took longer than the interval. The visible-ID intersection and last-applied request ordering above address those paths. These integration findings were checked by source inspection, not by a browser concurrency test.

## Visual verification limit

**No actual TV, casting session or browser rendering was observed.** The environment previously rejected the browser tool with `gaas-browser node_repl sandbox cannot be disabled`. Large-font legibility, content fit across portrait, square, wide and short displays, remote-control operation and pinball rendering therefore remain visual acceptance checks, not completed evidence.

## Final execution by implementation coordinator

- `npm test -- --reporter=default --reporter=junit --outputFile.junit=.essential-qa/runs/tv-regression.xml`: **129 tests in 6 files passed**; the 40 presentation tests include all 17 new measured-geometry cases. Vitest duration 1.03 seconds.
- Fresh executable-lib coverage: statements 270/270, functions 60/60, lines 184/184 (100%); branches 217/218 (99.54%). Presentation helper branch coverage is 97.22%. This measures helper/backend code, not rendered UI coverage.
- `npm run build` passed, including TypeScript. `git diff --check` passed.
- AST comparison confirms pinball hashing, entrant deduplication, starting balls and collision stepping are unchanged. API/domain/security/storage/workflow source has no diff.
- Generated local QR uses the public participant URL only, with error correction Q and a four-module quiet zone. The QR generator is a development-only dependency.
- Mobile horizontal-use styling keeps the participant action reachable. TV layout uses actual scene/body dimensions and container queries, with inner scrolling if space becomes insufficient.
- QA scope is the new presentation behavior. Browser E2E and real-display observation remain blocked; no all-device visual pass is claimed.
