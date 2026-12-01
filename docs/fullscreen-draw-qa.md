# Full-screen thirty-second draw

The draw now replaces the tree view instead of opening a dialog. Both the participant demo and the stage draw use `DrawScreen`, filling the viewport with a return control and fullscreen support. The field uses its actual available dimensions rather than shrinking a fixed portrait canvas. Every distinct participant has one ornament with an upright, full nickname label and a contrasting background. A separate participant list provides another way to read the names.

The normal presentation lasts 30 seconds: gathering, mixing/collisions, rallying and individual winner reveals at 24, 27 and 30 seconds. The server-selected winners and their order remain unchanged. Motion reduction uses a static labeled field with the same countdown and reveal boundaries. Replay repeats the saved result.

## Fresh evidence

- `npm test -- --reporter=default --reporter=junit --outputFile.junit=.essential-qa/runs/fullscreen-draw.xml`: **264 tests in 11 files passed**. The new draw helper has 100% statements, lines and functions and 93.54% branches. Thirty new cases cover reveal boundaries, deduplication, unchanged server winners and complete Unicode nickname wrapping.
- Actual Chromium/React component verification, using a virtual RAF clock, confirmed normal and reduced-motion timing at 23,999/24,000/27,000/29,999/30,000 ms. Equivalent prop refreshes did not restart the clock. `onComplete` fired once, including after a later 60,000 ms frame; removing a running component left no pending RAF and did not call completion.
- A separate real-time browser run used 50 distinct participants with twenty-character Korean nicknames and one duplicate ID, with fixed API fixtures. Canvas calls confirmed all 50 name prefixes were drawn upright with a minimum physical CSS font size of 12.00 px at DPR 2. Result counts were 0 at 23.51 seconds, 1 at 24.71, 2 at 27.71 and 3 at 30.81. The final IDs/order matched the supplied server result. Nineteen event polls across the full run and subsequent viewport checks did not alter results.
- Visual inspection of the dense nickname stress case found bottom crowding. The final refinement uses height-aware recirculation and an empty-space label fallback. A new eight-second browser sample measured all 50 label rectangles with **zero pairwise overlap** and 12 of 50 ornaments in the upper half of the arena. The five additional viewport checks passed again. The virtual-clock completion/cleanup checks were also rerun on this final source.
- The full-screen scene contained no dialog and no hidden tree view. Additional 1920×1080, 1024×1024, 390×844, 2560×720 and 800×600 viewport checks passed for canvas bounds and horizontal overflow. Button return and Escape restored the tree. The primary real-time run was at 1024×768.
- These browser checks used explicitly intercepted synthetic API fixtures. No production draw, participant, letter or control setting was changed by the test.

Local artifacts: `.local/draw-screen-evidence.json`, `.local/draw-component-evidence.json`, `.local/draw-readability-evidence.json`, `.local/draw-readability-50-8s.png`, `.local/draw-fullscreen-result-4x3.png`, and `.local/draw-fullscreen-mobile.png`.

The behavior reference was the user's [marble roulette](https://lazygyu.github.io/roulette/): a whole-screen playing field, labels beside each ball and spectator-friendly movement. Its code and assets were not copied.
