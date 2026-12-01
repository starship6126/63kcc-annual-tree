# Descending course and compact nickname markers

The fixed arena was replaced by a course six viewport heights long. Corridors, slopes, peg rooms and the finish line are drawn in world coordinates and translated by the downward-moving camera. A minimap shows the whole course and the current viewport. The camera reaches the finish view at 24 seconds, then holds it for the existing 24/27/30-second individual reveals.

Ball labels now use 11–13 CSS pixels, with no large backplates, detached grid or leader-line layout. Long names use a grapheme-safe shortened marker; their original names remain in the roster. All twelve demo nicknames are five Korean characters. Real participant nickname limits and existing names were not changed.

- Fresh full suite: **278 tests in 12 files passed**. Fourteen new map tests and the existing thirty draw tests cover long-course dimensions, camera monotonicity/clamping, resized normalized progress, distinct course sections, compact Unicode labels, fixed winners and reveal timing. The new map helper has 100% lines/statements/functions and 94.11% branches.
- Actual Chromium run: 50 five-character names plus a duplicate ID. Camera offsets were **429 → 1,823 → 3,216 px** at approximately **3 → 13 → 23 seconds**, against a 669px-high viewport. Visible nickname counts were 50, 18 and 30; all measured labels were about 11 CSS pixels. Screenshots show different course geometry and the minimap viewport moving down.
- The final three supplied winner IDs/order were unchanged and finished at 30.81 seconds. Nineteen event polls did not restart the draw. Five additional viewport checks (wide, square, portrait, ultrawide and 4:3) passed for bounds, map length and return/Escape behavior.
- An independent Chromium component harness checked normal/reduced motion, camera progress, resize at twelve seconds, duplicate ID handling, individual reveals, single completion and RAF cleanup. Independent visual review of the thirteen- and twenty-three-second captures confirmed the requested scrolling-map behavior and compact markers.

Browser checks used intercepted synthetic API data and did not modify production records. Evidence is retained in `.local/draw-camera-evidence.json`, `.local/draw-component-evidence.json` and `.local/draw-camera-{3s,13s,23s}.png`. The older full-screen draw QA report describes the earlier fixed-arena prototype.
