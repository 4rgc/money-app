# Frontend rewrite verification

## Separately approved real-data preview activation

The identified preview at **http://127.0.0.1:43119** now serves the frozen
reconciliation release at schema 13 after the user's explicit backup/activation
request. Fresh verified backup, staged migration and post-start comparisons
preserved all prior stored columns/rows and actual/prorated contributions.
No private import, reprocessing or reconciliation was performed.
See `docs/paypal-reconciliation-verification.md` for recovery details.
Refresh old tabs: their earlier workspace identity is invalidated.
Default cutover and final user acceptance remain open.

## Latest reconciliation checkpoint

The temporary categorized-bank PayPal reconciliation page passes its separate
section-7 gate: 466 Python/nine JavaScript, 212 frontend units, 240 production
browser and 37 legacy browser journeys, plus lint/typecheck/build, strict
OpenSpec, syntax and whitespace. Final fictional keyboard/44px/contrast/
phone/tablet/desktop/zoom/theme evidence and recovery boundaries:
`docs/paypal-reconciliation-verification.md`.

That automated gate did not itself authorize private activation; the subsequent
separate activation is recorded above. It does not close final user acceptance,
source qualification or default cutover.

## Latest follow-up checkpoint: 2026-11-26

Rules deletion/transaction inspection and PayPal detection, role interpretation
and retained-evidence reprocessing pass their section-6 gate. Final counts:
447 Python/nine JavaScript, 204 frontend units, 224 production-asset browser
journeys and 37 legacy browser journeys. Lint/typecheck/build, strict OpenSpec,
legacy syntax and whitespace checks pass. Final frozen v4 assets and measured
keyboard/44px/contrast/phone/zoom/theme evidence are recorded in
`docs/rules-paypal-followup-verification.md`.

At this historical checkpoint schema 13 was not privately activated; the preview
still ran its earlier schema-11 release. Tasks 0.12/0.13 and source,
accuracy and remaining ingestion gates are still open; the earlier counts below
are historical checkpoints, not claims that those gates were closed.

## Status — 2026-11-24

All six replacement destinations are connected to the local Python API: Overview, Review, Transactions, Imports, Rules, and Developer tools → Merchant identity evaluation. OpenSpec implementation tasks 0.1–0.11, the Review purchase drill-down (0.14) and individual category corrections (0.15) are complete. Bounded long-list implementation and its final fictional-screenshot sizing review are complete. Task 0.12 remains open for final user usability acceptance and remaining manual checks; task 0.13's default cutover and legacy removal have not been performed.

### Final transfer verification update

Transfer support is implemented in schema 8 and passed its final fictional-data checks. This update is newer than the checkpoint counts below; those earlier counts are retained as history.

| Final check | Result |
|---|---|
| Frontend unit tests | 148 passed |
| Frontend production-asset browser tests | 140 passed |
| Python tests | 285 passed |
| Legacy JavaScript tests | 9 passed |
| Legacy browser journeys | 37 passed |
| Frontend lint, typecheck and build | Passed |
| Tested production assets | `/tmp/opencode/money-transfers-delivery-dist` |

Transfer logs: `/tmp/opencode/money-transfers-delivery-{browser,unit,backend,legacy-browser}.log`. The populated fictional schema 7 migration test preserves old records and totals, reopens the upgraded database, restores its backup, and verifies injected-failure rollback and retry. The transfer verification note records the detailed scope and checks.

OpenSpec progress is 45/65. Task 4.6 is complete; task 4.2 remains open for TFSA contribution identification, although its Transfer portion is delivered. See [transfer verification](transfers-verification.md).

Scoped transfer screenshot review passed on the captured fictional states; actual OS zoom, screen-reader review and whole-app usability acceptance remain pending. This does not close task 0.12 or authorize default cutover. With explicit authorization, the preview at `http://127.0.0.1:43119/` was upgraded from schema 7 to schema 8 on 2026-11-24. The default-ledger server was left untouched. No other private database was upgraded. Any further private-ledger upgrade requires a private backup and separate authorization. Earlier preview/deployment notes below are historical and do not describe the current operational state.

Tests and screenshots use fictional data. The owned preview at `http://127.0.0.1:43119/` was later populated with production data. The server restarted against its existing private database without restoring or copying it; per-table fingerprints matched before and after. On 2026-11-24, `/tmp/opencode/money-bounded-fixed-dist` was published by atomic index swap while retaining the old entry and assets. The live index and assets byte-match that tested build, the API read returned 200, and table fingerprints remained equal. The preview is not a test fixture. The verified full-height build at `/tmp/opencode/money-fullheight-final-dist` is being published with atomic rollback. No financial data is in git. The original-evidence API reads already-retained source cells and mapping without a database migration. No financial decision was changed to perform the rewrite.

## Verification results

| Check | Result |
|---|---|
| Frontend unit/contracts/session checks | 130 passed |
| Frontend production-asset Chromium journeys | 130 passed |
| Python regression/HTTP/security checks | 257 passed, rerun 2026-11-24 |
| Retained legacy JavaScript checks | 9 passed, rerun 2026-11-24 |
| Retained legacy Chromium journeys | 37 passed, rerun 2026-11-24 |
| Frontend lint, strict TypeScript and production build | Passed |
| Legacy JavaScript syntax and strict OpenSpec validation | Passed |
| Project-source whitespace, excluding vendored skills | Passed |

The build reports a non-blocking JavaScript chunk-size warning. Python regression runs may report existing unclosed-SQLite `ResourceWarning`s; these did not fail tests.

### Bounded long lists

The shared `ScrollRegion` is a focusable native overflow region. Long lists use the actual remaining viewport below the region's top edge, less the supplied reserve. Offscreen regions receive a small fallback; short lists keep natural height. A logical-viewport minimum clamp supports browser zoom without imposing a proportional or fixed maximum-height cap. It bounds long collections in all six destinations and retained raw-source/mapping disclosures. Headings, filters, pagination and actions stay outside the collection region. The implementation does not virtualize or discard rows, and does not clip the document body. Existing selection and drafts remain in their owning screens; collection scroll position is managed by normal native scrolling. The previous 55%-of-viewport / 512px cap was the cause of overly short lists and has been removed.

Automated coverage includes root CSS zoom at 200% and guards against follow-up observer writes after measurements settle. Red tests against the former cap reproduce the short-list issue, then pass with the cap removed. The shared region's own resize, mutation and scroll feedback is guarded so measurement updates do not clamp the available height. The scoped visual review follows the approved calm green direction and ENERGY 1 / RHYTHM 1 / MOTION 1, with native keyboard focus/End navigation and wheel scrolling, both OS themes, height checks at 800/900/1080/1200/1600px, a 768px width with 200% CSS zoom, and the existing 320/768/1440px matrix. All four final fictional screenshots were inspected: Transactions at 1600px fills to 32px above the bottom; Imports at 800px keeps Back and Continue outside the list; Overview shows five category rows; Merchant review shows five groups with pagination outside. The prior 3px Transactions shift and hidden Imports last row are resolved. Run evidence is `/tmp/opencode/money-fullheight-final-full.log` and `/tmp/opencode/money-fullheight-final-unit.log`; built assets are in `/tmp/opencode/money-fullheight-final-dist`. Actual OS zoom, screen-reader review, whole-app usability acceptance and default-cutover approval remain pending.

### Persistent import accounts

The Rules search verification checkpoint is recorded in [rule search verification](rule-search-verification.md). Four search unit tests and four browser journeys cover filtering, Unicode/case handling, no matches, draft/preview retention, source-isolated query memory and accessible controls. At that checkpoint, the complete frontend suite passed 124 unit tests and 121 browser journeys; current combined totals are listed above.

This separately requested feature adds persistent account storage and a database migration; the frontend rewrite alone still does not require a migration. Account creation saves immediately and remains available without an import. Existing history keeps its account text for provenance, scoped-rule compatibility and name-derived exact replay protection.

Verification uses isolated fictional workspaces. During implementation, the production-data preview stayed on its existing server/database/assets. The final account test build is `/tmp/opencode/money-accounts-final-dist`; browser fixtures accept `MONEY_TEST_WEB_ROOT` so production-like tests do not overwrite the preview's `frontend/dist`. The user subsequently authorized a backed-up v7 upgrade of the port-43119 preview on 2026-11-23; deployment evidence is recorded in the account verification note.

At the persistent-account feature checkpoint, 119 frontend unit tests, 116 replacement browser journeys, 257 Python tests, 9 legacy JavaScript tests and 37 legacy browser journeys passed. Migration, API, UI, exact-receipt recovery, keyboard, contrast, useful narrow-layout width and 200% CSS zoom evidence are recorded in [persistent import accounts verification](import-accounts-verification.md), including the scoped antislop delivery gate. Final whole-app usability acceptance and default cutover remain separate from the authorized preview upgrade.

### Local model availability follow-up

The stub-backed browser suite did not exercise llama-swap's on-demand model loading. Actual local inference reproduced `model_unavailable`: the categorization adapter's two-second deadline canceled requests during cold startup. Categorization now permits 30 seconds per attempt, configurable with `--category-timeout` up to 60 seconds, retaining the hard transport deadline and two-attempt bound. A delayed loopback HTTP regression fails under the old default and passes with the fix; invalid CLI deadlines are rejected before database creation. The connected Review screen was also exercised successfully against the actual local model, not a stub. No shared model service was restarted or forcibly unloaded for verification.

Review progress now distinguishes processed transactions/sample rows from review groups, including completed jobs. A fictional production-asset regression checks 130 processed transactions represented by 80 groups, with occurrence counts covering every transaction. Grouping does not confirm proposals or discard repeated purchases.

### Individual purchases in Review

The selected ledger group offers **View N transactions**, loaded only when opened. It shows 20 immutable purchase summaries per page (newest imported date then ID first), signed CAD amounts, dates and accounts. Original cells/mapping are disclosed per purchase through the shared original-row component, so retained time fields are inspectable without guessing timestamps. Confirmations remain whole-group actions.

The paginated `GET /api/categorization/transactions` endpoint binds reads to ledger proposal membership and revision, not a loose description/category match. It does not change the schema, decisions or raw imports, return whole statements, invoke inference, or accept a sample source. Frontend guards bind results to group/revision/page and ignore unmounted or prior-source reads.

Evidence: six new Python service/HTTP regressions, four frontend contract tests, and six production-asset browser scenarios in `review-transactions.spec.ts`. Checks cover repeated purchases, complete pagination, retained time/HTML-like source cells, failures/retry/reload, page identity/stale revisions, delayed group/source responses, sample isolation, untouched drafts/transactions, no inspection writes, and expanded 320px light/dark layouts. Existing Transactions original-row journeys also pass after moving disclosure into `components/shared/`.

### Individual category corrections in Review

Each expanded ledger purchase has a native labeled Category selector and explicit Save category button. A save checks proposal revision, membership and transaction review version, then atomically writes a manual category decision and removes that purchase from the remaining proposal. The proposal revision advances, or the empty proposal is removed. Type, immutable fields, regularity, group label, merchant evidence and existing rules are preserved. Group learning consent cannot broaden an individual save.

An operation marker in existing category-provenance JSON supports exact lost-reply verification without a migration. In-memory drafts and shared ledger write locks survive pagination/group/source/route changes. Conflicting or unknown saves block group confirmation. Successful saves clear stale group selection and require a verified queue refresh; existing group drafts need explicit rebase. Individual drafts also protect other groups from learned cascades.

Evidence: 14 Python category service/HTTP regressions in `test_review_category.py`; seven purchase-session and three additional client-contract tests; nine browser scenarios in `review-category.spec.ts` and four in `review-category-craft.spec.ts`. The latter measure enabled text contrast of at least 4.5:1, category-select boundary contrast of at least 3:1, 44px control targets and no overflow at 320/768/1440px in both OS themes. Keyboard selection, Enter save and focus restoration are exercised with reduced motion enabled. Fictional light/dark screenshots were inspected. This is scoped evidence, not full-app accessibility certification.

An earlier browser run encountered a temporary development-port conflict; the subsequent complete 101-test run passed without stopping another service.

#### Delivery gate: changed purchase controls

Scope: this feature and its shared source disclosure, not a claim that the pending whole-app usability gate is complete. Design direction is the existing calm green-accented ledger workspace, ENERGY 1 / RHYTHM 1 / MOTION 1. No new visual assets or navigation structure were created. Performance field metrics were not measured.

| Gate item | Result and evidence |
|---|---|
| R-02 copy | PASS: new UI copy uses direct action labels and contains no em dash. |
| R-03 mobile | PASS: expanded controls have measured 44px targets and no overflow at three widths in light/dark browser tests. |
| R-17 numbers | PASS: displayed money, dates and counts come from validated local responses; screenshots use explicit fictional fixtures. |
| R-18 testimonials | PASS: none introduced. |
| R-23 assets | PASS: no logo, avatar, illustration or new navigation assets introduced. |
| R-24 navigation | PASS: Edit in Transactions was clicked and opens the existing Transactions screen. |
| R-25 contrast | PASS: enabled text and category-select boundaries are measured against composited backgrounds in both themes. |
| R-26 controls | PASS: selection, save, discard, pagination, state loading, conflict discard, queue retry and rebase have exercised behavior below. |
| R-27 states | PASS: loading/failure/retry, empty remaining group, pending, conflict, uncertain and acknowledged states have tests. |
| R-28 FAQ | PASS: none introduced. |
| R-32 keyboard | PASS: native selection, Tab, Enter save, visible outline and post-refresh focus restoration are browser-tested. |
| R-33 source edits | PASS: implementation was edited directly, without source-rewriting scripts. |
| R-34 themes | PASS: OS light and dark modes both pass the feature checks; no toggle was added. |
| R-35 verification | PASS: production build, full browser suite and recorded feature actions below; fictional screenshots inspected. |
| R-36 claims | PASS: no new security, compliance, speed or accuracy claims. |
| R-37 direction | PASS: approved compact Review layout retained; purpose and dials recorded in the change design before UI changes. |
| R-38 content | PASS: real operation data or explicitly fictional test fixtures; no invented product claims. |
| R-39 affordances | PASS: native labeled select/buttons, base pointer/disabled cursors, hover/active states, reduced-motion styles and visible focus; no new document or ARIA role. |
| R-40 mechanisms | PASS: no media/embeds/third-party scripts added; field performance metrics are explicitly unmeasured. |
| R-01 color purpose | PASS: existing green tokens retained; no new gradient or glow. |
| R-04 icons | PASS: no icons added. |
| R-06 typography | PASS: inherited ledger typography and tabular money support comparison; no display type treatment added. |
| R-07 background | PASS: no background pattern added. |
| R-08 arrows | PASS: no decorative button arrows added. |
| R-09 badges | PASS: no badges added; existing proposal status stays separate from individual save. |
| R-10 glass | PASS: no blur or glass added. |
| R-12 shadows | PASS: no elevation or shadow added. |
| R-13 glow | PASS: no glow added. |
| R-14 cards | PASS: repeated purchase rows represent repeated records; the selector sits beside its supporting date/amount evidence. |
| R-19 animation | PASS: no animation added; existing reduced-motion override remains active. |
| R-22 illustrations | PASS: none added. |
| Liveliness: dials | PASS: ENERGY 1 / RHYTHM 1 / MOTION 1 match the existing review task and inspected screenshots. |
| Liveliness: focus | PASS: the selected group's purchase evidence stays together; group confirmation retains its separate broader scope. |
| Liveliness: spacing | PASS: field labels, purchase boundaries and correction actions have distinct spacing in inspected screenshots. |
| Liveliness: accent | PASS: existing green accent remains for primary group action/focus; purchase saves use secondary outlines. |
| Liveliness: identity | PASS: signed CAD, account/import evidence and explicit one-off correction language remain ledger-specific. |
| Liveliness: design read | PASS: direction and purpose recorded in the change design before implementation; no new aesthetic inferred. |
| C-1 intentionality / R-31 reasons | PASS: control location, secondary emphasis, inherited type and spacing reasons are recorded in the design. |
| C-2 completeness | PASS: rendered feature controls have real handlers; recovery state transitions also have store regressions. |
| C-3 content | PASS: every new row control belongs to a represented purchase; no template sections added. |
| C-4 resilience | PASS: guarded drafts, failure/recovery states, both themes, keyboard and narrow layouts are tested. |
| C-5 evidence | PASS: claims limited to the recorded tests and scoped inspection. |
| R-05 layout | PASS: existing queue/detail and occurrence list preserved, without a new template layout. |
| R-11 radius | PASS: existing field/button radius tokens retained; no pill treatment added. |
| R-15 actions | PASS: Save category, Discard category choice and Load saved category state name their actual operations. |
| R-16 language | PASS: no marketing vocabulary added. |
| R-20 identity | PASS: correction controls are bound to actual ledger evidence, not a generic dashboard section. |
| R-21 theme choice | PASS: existing approved OS-driven theme choice retained and both modes verified. |
| R-29 palette | PASS: existing neutral/green tokens reused; no additional palette. |
| R-30 originality | PASS: no external product visual language copied. |

Recorded click-throughs in fictional persisted workspaces:

- View transactions opens purchases; Original source row opens retained cells.
- Category selection enables Save category; Enter saves only that purchase and returns meaningful focus after refresh.
- Discard category choice removes the draft without writing.
- Next/Previous transactions traverse 23 purchases and retain choices across pages/routes.
- Group confirmation refuses unresolved purchase drafts; other-group learning excludes those edited groups.
- Saving two different categories followed by group confirmation preserves both individual corrections.
- Load saved category state keeps a mismatched marker blocked and acknowledges the matching persisted operation without replay.
- Cross-tab conflict comparison preserves the choice; Edit in Transactions navigates there, returning retains the lock, and explicit conflict discard resumes review.
- Reload remaining group recovers a failed post-save refresh before confirmations unlock.
- Explicit rebase retains a group-category draft after membership changes and permits confirming only the remaining group.

## Parity evidence

The numbered historical journeys are recorded in `frontend-rewrite-inventory.md`. Their replacement behavior is exercised by these feature-owned suites rather than preserved legacy DOM selectors:

| Historical journeys | Replacement suites and behavior |
|---|---|
| 1–7 | `imports.spec.ts`, `transactions.spec.ts`, `overview.spec.ts`: guided commit, overlap/replay/account scope, corrected uploads, TSV/BOM/sign mapping, CAS and exact totals |
| 8–12 | `overview.spec.ts`, `transactions.spec.ts`: month/regular-all, non-expense exclusions, pending shortcut, retained drafts, stale/failed reports and incomplete coverage |
| 13–18 | `transactions.spec.ts`: separate transaction Save, exact/merchant knowledge, identity-only/category/always-review choices, explicit consent and existing-identity reuse |
| 19–30 | `review.spec.ts`, `review-recovery.spec.ts`, `rules.spec.ts`: queue/detail, single/bulk confirmation, cross-page selection/cascade and page normalization, source isolation, manual protection, revision-bound corrections and stale/double/in-flight races |
| 31–37 | `merchant-review.spec.ts`: lazy local candidates and name search, known-name versus gold, conflict draft retention, pending controls, differing aliases, replacement acknowledgment and CSV export |
| Additional rewrite gates | `shell.spec.ts`, `accessibility.spec.ts`, session/contract tests: Python-served assets, explicit development proxy, static-preview guidance, CSP/origin/path safeguards, original evidence, uncertain outcomes and adaptive interaction |

Uncertain writes are never automatically replayed. Existing APIs cannot conclusively verify every reusable-merchant-rule save or lost exact-identity confirmation; those cases retain a visible unresolved lock rather than claiming success from an effective rule resolution or status alone. Import recovery distinguishes a finalized file from proof of the original tab's exact selected rows.

## Adaptive and visual review

The browser suite captures 30 fictional screenshot artifacts under ignored `frontend/test-results/`: all six destinations at desktop/narrow widths in OS light/dark, plus a reproducible desktop CSS-zoom 200% check. It also checks reduced-motion preference, long mixed-script evidence and HTML-like text rendering, single main headings, unique IDs, keyboard navigation, mobile sidebar trapping/Escape/focus restoration, and Review/Transactions keyboard actions.

Representative desktop, narrow dark, original-row disclosure and corrected zoom screenshots were inspected during implementation. The zoom review caught and fixed a Rules split-layout overflow; configured merchant review also received a narrow candidate-fieldset fix. These artifacts are review evidence, **not user-approved golden baselines**.

Remaining manual gates: user usability acceptance of the connected application; actual browser/OS 200% zoom confirmation rather than CSS-zoom simulation; screen-reader and contrast review where required. Passing automation does not establish full accessibility compliance.

## Development handoff

Use the README's explicit scratch-database/Python-served frontend commands. Vite `preview` is static-only and has no connected backend; API requests receive a clear unavailable response. Vite development requires an explicit literal-loopback `MONEY_API_ORIGIN`.

The implementation session refreshed its owned Python preview at `http://127.0.0.1:43119/`, preserving the existing private database after the preview was populated with production data. This temporary URL is not a deployment configuration. Tests and screenshots use fictional fixtures, and no financial data is in git.

Keep the legacy default and source until the acceptance/cutover gate is explicitly satisfied. An asset rollback must not restore or overwrite financial databases or confirmed decisions.
