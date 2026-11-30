# KCC annual party — interface polish

Baseline: `602d9e6`, https://kcc-annual-tree.vercel.app. Review performed on the application source and stylesheet; no browser screenshot or visual pass is claimed because browser tooling is unavailable.

## Direction

- Product: one shared tree for KCC attendees to leave anonymous public and private letters.
- Character: warm, quiet, wintry.
- World: the Seoul skyline at night and paper correspondence.
- Moments: the painted tree with letter ornaments; the ornament pinball drawing.
- Signature: a fine gold thread attaching each letter ornament.

## Audit

- Important guidance and actions use 9–11px text, especially on phones and in the draw panel.
- The phone header compresses the brand, three menus and account controls into one line.
- The phone scene has a forced 760–790px minimum height, placing the main action below shorter viewports.
- Uppercase English slogans, two added sparkle glyphs and a blurred status capsule compete with the painting.
- Forms, rows and panels use inconsistent spacing, small radii and many near-identical text colors.
- Labels repeat poetic wording where concise actions would be easier to find.
- The draw panel repeats its parent title and grows taller than the modal before results appear.
- Ornament hover rotates and grows by 15%; the interaction can use a quieter response.

## Nine passes

1. Spacing: a 4px rhythm, equal form/list gaps, 44px touch targets and aligned actions.
2. Color: quiet ink surfaces, primary/secondary/muted text roles and one ivory/gold action accent. Material colors stay inside ornaments and the painting.
3. Icons: consistent Lucide stroke and size for interface controls. Ornament illustrations retain their own materials.
4. Copy: short functional labels; the party name, schedule and existing event tone stay intact.
5. Type: retain Noto Sans KR and Gowun Batang, enlarge supporting text, remove small-text tracking and use tabular counts.
6. Layout: a phone header with room for every menu, an accessible writing action and a draw field that leaves room for results.
7. Details: related control/panel radii, quiet statuses, restrained winner results and visible focus states.
8. Visuals: reuse the existing local winter-tree WebP. No new image generation or prompt is required.
9. Motion: keep the meaningful pinball physics and reduced-motion behavior; remove ornamental hover rotation/zoom and unnecessary effects.

## Verification scope

Presentation only. Registration, private-letter access, deadlines, retention, one-person-one-ticket eligibility and the persisted server draw result must be preserved. Validate TypeScript, existing regression tests, production build and the deployed routes. Browser E2E and screenshots remain unavailable; code checks are not a substitute for visual inspection.

## Credit

The polish follows [unslop by Damir Sokolovsky (@heydamir)](https://x.com/heydamir), licensed under CC BY 4.0.

## Executed verification

- Existing regression suite: **89 tests in 5 files passed**, fresh JUnit at `.essential-qa/runs/unslop-regression.xml`. The configured executable lib coverage remains 100%; this does not measure UI coverage.
- Production `npm run build`: passed, including TypeScript. `git diff --check`: passed.
- Independent review and AST comparison confirmed that page logic outside JSX is unchanged; API, domain, storage and workflow source have no diff. Pinball collision, entrant deduplication and starting-ball functions are byte-for-byte unchanged.
- All visible stylesheet text is at least 12px (excluding intentionally hidden text). Solid-surface contrast: panel metadata 6.76:1, primary action 7.72:1, paper body 8.44:1. Paper metadata was darkened after a 4.22:1 finding.
- Level 1 presentation checks selected because the changes affect CSS/copy rather than data processing. Browser tooling is unavailable, so no screenshot comparison, visual approval or browser E2E pass is claimed.
