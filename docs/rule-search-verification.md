# Rule search verification

## Behavior and evidence

Search covers all loaded rules in the selected source. Matching is case-insensitive, Unicode NFKC-normalized and requires every query word in the combined saved fields: merchant core, alias descriptions/cores, category, account/institution/country/direction/type scope, active/paused status and exact/branches scope. It does not modify matching authority.

Queries stay in app memory per ledger/sample-fingerprint workspace across route changes and saved-rule reloads, not browser reloads. Filtering preserves drafts, correction previews and selection. A selected rule outside results stays open with an explanation. Search is disabled during pending updates. Post-write focus falls back to search if its selected list button is filtered out.

Checks on 2026-11-23: 124 frontend unit tests, 121 production-asset Chromium journeys, 257 Python tests and nine legacy JavaScript tests pass. TypeScript/build, lint, legacy syntax and strict OpenSpec pass. Project-source whitespace checks, excluding vendored skills, pass. Existing chunk-size and SQLite ResourceWarnings remain non-blocking.

Recorded fictional-workspace browser actions:

1. Merchant/category text with full-width/case variants filters matching saved rules.
2. Account text finds scoped rules.
3. Unmatched text shows zero results and recovery text, retaining the selected editor/draft/preview.
4. Route navigation preserves query and unsaved category.
5. Clear search via Enter restores results and input focus.
6. Ledger/sample switching restores each workspace's own query.
7. A pending correction disables search; completion restores focus even with the selected rule filtered out.
8. At 320/768/1440px, new targets measure at least 44px in both dimensions. Enabled text measures at least 4.5:1; field borders and painted keyboard outlines at least 3:1, in both themes.
9. At 768px/200% CSS document zoom, search fits without horizontal overflow. Fictional light/dark screenshots were inspected.

Build: `/tmp/opencode/money-rule-search-dist`; evidence: `/tmp/opencode/money-rule-search-delivery`. Tests use `MONEY_TEST_WEB_ROOT`, isolated fictional databases and local stubs. Published by atomic entry-point swap in the existing authorized preview, retaining old assets for rollback. Live read-only search/clear passed without POSTs, screenshots or financial logs. No database migration or server restart.

## Scoped antislop delivery gate: PASS

Direction: approved calm green ledger, ENERGY 1 / RHYTHM 1 / MOTION 1. Search sits above the list it filters, not the selected editor. Secondary Clear search provides explicit recovery without competing with Apply change. Existing type/spacing/radius remain; higher-contrast borders and solid outlines identify the new controls. No assets or navigation destinations added. Field performance metrics were not measured; whole-app manual acceptance remains open.

| Item | Evidence |
|---|---|
| R-01 | PASS: existing neutral/green tokens; no gradient. |
| R-02 | PASS: added copy has no em dash. |
| R-03 | PASS: three widths, 44px targets and CSS zoom checked. |
| R-04 | PASS: no new icons. |
| R-05 | PASS: existing list/detail composition; search above affected list. |
| R-06 | PASS: inherited ledger type supports saved-evidence comparison. |
| R-07 | PASS: no background decoration. |
| R-08 | PASS: no decorative arrows. |
| R-09 | PASS: no new badges. |
| R-10 | PASS: no glass/blur. |
| R-11 | PASS: existing field/button radii. |
| R-12 | PASS: no new shadows. |
| R-13 | PASS: no glow. |
| R-14 | PASS: records stay list buttons, no feature-card grid. |
| R-15 | PASS: Search rules/Clear search describe actual actions. |
| R-16 | PASS: direct operational copy, no promotional language. |
| R-17 | PASS: counts derive from validated rules; fictional fixtures identified. |
| R-18 | PASS: no testimonials. |
| R-19 | PASS: no new animation; reduced-motion tests run. |
| R-20 | PASS: saved scopes and protected drafts remain visible. |
| R-21 | PASS: approved OS-driven theme choice retained. |
| R-22 | PASS: no illustration. |
| R-23 | PASS: no new asset/navigation destination. |
| R-24 | PASS: existing Rules/Transactions navigation exercised. |
| R-25 | PASS: text/borders/painted outlines meet measured thresholds above. |
| R-26 | PASS: typing filters, clearing restores results/focus. |
| R-27 | PASS: no-match state added; empty/loading/stale/error states retained. |
| R-28 | PASS: no FAQ. |
| R-29 | PASS: existing palette only. |
| R-30 | PASS: existing app direction, no external clone. |
| R-31 | PASS: placement/emphasis/contrast reasons recorded above. |
| R-32 | PASS: labeled searchbox, Tab/Enter clear, post-write focus tested. |
| R-33 | PASS: direct patches, no source-rewriting scripts. |
| R-34 | PASS: both themes measured; fictional screenshots inspected. |
| R-35 | PASS: build, 121 journeys, action list and live read-only smoke recorded. |
| R-36 | PASS: no security/compliance/speed/accuracy claims added. |
| R-37 | PASS: existing direction and 1/1/1 dials retained. |
| R-38 | PASS: actual loaded records or explicitly fictional fixtures. |
| R-39 | PASS: native labeled controls, described helper, live counts and disabled/focus states checked. |
| R-40 | PASS: no media/third-party scripts; field metrics unmeasured. |
| Liveliness | PASS: ledger scopes, list/editor hierarchy and secondary clear retain calm 1/1/1 direction. |
| C-1 | PASS: hierarchy/contrast serve finding saved rules. |
| C-2 | PASS: search, clear and focus exercised. |
| C-3 | PASS: controls serve existing saved records. |
| C-4 | PASS: no matches, source isolation, drafts, pending writes, keyboard, widths/themes/zoom tested. |
| C-5 | PASS: evidence/limitations stated; no whole-app certification claim. |
