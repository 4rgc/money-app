# Persistent import accounts: verification

## Scope and results

Tasks 2.6–2.9 add stable account identities, immediate creation during import setup, migration of historical names and exact-operation recovery. Implementation tests did not upgrade or restart production databases or the running preview.

| Check | Result |
|---|---|
| Python service, migration, HTTP and security tests | 257 passed, including 18 new account tests |
| Legacy JavaScript tests | 9 passed |
| Replacement frontend unit/contracts/session/focus tests | 119 passed |
| Replacement production-asset Chromium tests | 116 passed, including 15 account journeys |
| Legacy Chromium tests | 37 passed |
| Frontend lint, TypeScript and production build | Passed |
| Legacy syntax, strict OpenSpec and project-source whitespace (excluding vendored skills) | Passed |

The build retains the non-blocking chunk-size warning. The Python suite can emit existing unclosed-SQLite ResourceWarnings. Field performance metrics and whole-app manual accessibility certification were not measured or completed.

## Data and recovery evidence

- `tests/test_accounts.py`: populated v6→v7 migration, exact case/spelling/whitespace variants, long legacy names, ledger-only rule scopes, unchanged historical columns/provenance/digests/totals, reopen, backup restoration and injected-failure rollback/retry.
- Service tests: immediate empty-account persistence, duplicate-name and duplicate-operation races, bounded receipts, rejected orphan/mismatched links, read-only legacy preview and atomic commit linking.
- Categorization tests: name-to-ID compatibility remains bijective; separate accounts do not share context/cache incorrectly. Confirmed decisions and sample isolation remain protected.
- `tests/test_accounts_http.py`: strict IDs/tokens/request shapes, account listing without transaction history, exact receipt recovery, same-origin and loopback checks.
- `frontend/tests/accounts.test.ts`: stale list/creation/preview guards, preserved setup, duplicate explicit selection, frozen name/token, failed/mismatched/name-only recovery and explicit retry after receipt absence.
- Focus tests: removed-control and settled-recovery focus restoration yields to newer keyboard/pointer intent, window blur and unmount.

Creation receipts retain the latest 1,000 operations. An absent or evicted receipt does not acknowledge creation by name. Explicit retry still obeys exact-name uniqueness and offers an existing account for explicit selection.

## UI inspection and recorded actions

Direction: retain the calm green ledger workspace, ENERGY 1 / RHYTHM 1 / MOTION 1. Native account selection sits with file setup because it determines the import destination. Creation is a separate explicit action because it persists without an import. Secondary outline actions distinguish creation/recovery from continuing the import. Existing typography, palette, radius and spacing are retained.

`accounts.spec.ts` and `accounts-craft.spec.ts` exercise:

1. Account selection sends a stable ID; Preview and Final check display the destination.
2. Create new account reveals the named field; Create account saves/selects immediately. Leaving, restarting the isolated backend and reusing the empty account creates no transactions until import.
3. Concurrent exact duplicates create one identity; Select existing account explicitly chooses it.
4. Retry loading accounts recovers failure without losing the selected file/mapping.
5. Loaded and in-flight previews cannot survive destination changes; a late creation cannot replace a newer choice.
6. Check saved account creation verifies the exact receipt after a lost reply across routes, without another POST.
7. Failed or mismatched recovery stays locked. Receipt absence enables only explicit Retry account creation with the frozen operation.
8. Keyboard traversal operates every new action. Successful create/select/recovery restores Account focus without stealing newer intent.
9. At 320/768/1440px, enabled text is measured at least 4.5:1; new field boundaries and keyboard outlines at least 3:1; new controls at least 44px in both dimensions.
10. At 768px with 200% CSS document zoom, the form retains useful content width, not merely zero horizontal overflow. Navigation uses the existing drawer below 1024px; Enter opens it and Escape closes it and restores focus.

The parent inspected fictional light/dark 200% zoom screenshots. An earlier no-overflow result still produced an unusably skinny column; that result was rejected, navigation was made responsive earlier, and minimum-content-width assertions were added. This evidence uses CSS document zoom, not a claim about manual browser-chrome zoom testing. Whole-app manual checks remain task 0.12.

Final isolated build: `/tmp/opencode/money-accounts-final-dist`. Browser fixtures use `MONEY_TEST_WEB_ROOT` to avoid overwriting the production-data preview assets. Final browser evidence: `/tmp/opencode/money-accounts-delivery-browser`.

## Scoped antislop delivery gate: PASS

Scope: changed account/import controls and supporting navigation reflow, not final whole-app usability acceptance.

| Item | Evidence |
|---|---|
| R-01 | PASS: existing green accent reused; no gradients or glow added. |
| R-02 | PASS: added account copy contains no em dash. |
| R-03 | PASS: three widths, useful-content-width assertions, 44px targets and zoom checks pass. |
| R-04 | PASS: no icons introduced; existing navigation trigger retained. |
| R-05 | PASS: guided stages retained; navigation collapses before consuming form width. |
| R-06 | PASS: inherited ledger typography supports names/evidence; no display treatment added. |
| R-07 | PASS: no background pattern added. |
| R-08 | PASS: no decorative arrows added. |
| R-09 | PASS: no badge introduced; existing workspace label wraps. |
| R-10 | PASS: no glass or blur added. |
| R-11 | PASS: existing field/button radius retained. |
| R-12 | PASS: no new elevation or shadows added. |
| R-13 | PASS: no glow added. |
| R-14 | PASS: no feature-card grid; recovery section represents a real unresolved operation. |
| R-15 | PASS: labels name selection, creation, checking and retry behavior. |
| R-16 | PASS: no promotional copy added. |
| R-17 | PASS: validated local IDs/names; explicitly fictional fixtures/screenshots. |
| R-18 | PASS: no testimonials added. |
| R-19 | PASS: no new animation; reduced-motion checks pass. |
| R-20 | PASS: destination and frozen-operation evidence remain import-specific. |
| R-21 | PASS: existing approved OS-driven theme choice retained. |
| R-22 | PASS: no illustration added. |
| R-23 | PASS: no visual asset or navigation destination introduced. |
| R-24 | PASS: drawer opens existing navigation; Imports destination exercised. |
| R-25 | PASS: enabled text, fields and painted keyboard outlines meet measured thresholds. |
| R-26 | PASS: all new actions have exercised behavior in the recorded list. |
| R-27 | PASS: loading, empty, failed/retry, duplicate, pending, uncertain, absent-receipt and saved states tested. |
| R-28 | PASS: no FAQ added. |
| R-29 | PASS: existing neutral/green tokens reused. |
| R-30 | PASS: existing direction retained; no external product cloned. |
| R-31 | PASS: placement, secondary emphasis and earlier navigation collapse reasons recorded above. |
| R-32 | PASS: Tab/Enter, painted focus, recovery focus and drawer Escape/return tested. |
| R-33 | PASS: direct patches, not source-rewriting scripts. |
| R-34 | PASS: light/dark measured states and screenshots verified. |
| R-35 | PASS: built assets exercised by 116 passing journeys; actions/inspection recorded. |
| R-36 | PASS: no new security, compliance, accuracy or performance claims. |
| R-37 | PASS: approved existing direction and 1/1/1 dials retained. |
| R-38 | PASS: actual operation content or explicitly fictional fixtures only. |
| R-39 | PASS: native named controls, visible labels, pointer/disabled states, keyboard outlines and reduced motion checked. |
| R-40 | PASS: no media/third-party scripts introduced; field metrics explicitly unmeasured. |
| Liveliness | PASS: green primary continuation, secondary creation/recovery, grouped fields and ledger-specific evidence preserve 1/1/1 direction. |
| C-1 | PASS: interaction hierarchy and reflow serve destination selection/recovery. |
| C-2 | PASS: all new controls perform the recorded actions. |
| C-3 | PASS: sections correspond to setup or an actual unresolved operation. |
| C-4 | PASS: failure/race/theme/keyboard/narrow/zoom tests pass; screenshots checked for readability beyond overflow. |
| C-5 | PASS: claims limited to recorded automation and scoped inspection. |

## Deployment boundary

Implementation verification alone did not authorize live migration or default frontend cutover. Before deployment, coordinate a stop, take a fresh private pre-upgrade backup, and start updated Python code against the intended database. Startup migrates it to v7. Asset rollback does not reverse this migration; database rollback requires stopping the app, preserving the newer database and restoring the compatible pre-upgrade backup. See the README's persistent-account upgrade instructions.

On 2026-11-23 the user separately authorized activation in the existing port-43119 preview. A fresh private backup was verified, only the owned preview server was stopped, and its database was migrated from v6 to v7. Every pre-existing table value matched the stopped-server backup both immediately after migration and after restart/read-only UI verification. The server now serves the tested release from a separate private release directory. Account controls loaded without writes, screenshots, external requests or financial logs. The separate default ledger server was not changed. Private backup/release paths and process metadata are retained outside git in the deployment manifest. This preview activation is not default frontend cutover approval.

## Import completion follow-up: 2026-11-23

Reported symptom: after importing, Final check remained visible with only Back. A deterministic unit regression reproduced step 3 after both acknowledged commit and finalized uncertain-write recovery. Both paths cleared the preview without resetting the workflow step.

The fix returns to File and account, clears the finalized file/source and retains the destination and mapping. Completion still requires an acknowledged save or successful reconciliation; uncertain writes remain locked. The existing stage-heading focus behavior now returns focus to File and account.

Verification: 120 frontend unit tests, 26 focused import/account/craft browser journeys, 257 Python tests and 9 legacy JavaScript tests pass, as do lint, TypeScript/build, legacy syntax, strict OpenSpec and whitespace checks. The new persisted browser regression imports one file, verifies fresh setup/focus and no replay, then imports a second file into the retained account.

Scoped delivery gate: PASS. The R-01–R-40, liveliness and C-1–C-5 evidence above remains applicable to unchanged visual controls; this follow-up changes only completion state. R-26/R-27/R-32/R-35 have additional evidence from the new completion/next-file journey and the repeated 26-test import/account/craft run, including both themes, narrow widths, useful zoom width, keyboard, targets and contrast. No new control, copy, style, asset, navigation destination or performance claim was introduced.

Published to the authorized preview by atomically replacing the release entry point after copying its new hashed script. The previous entry point and hashed assets were retained privately for rollback. A read-only live check verified the corrected build without POST requests, financial logs, database access for deployment or a server restart. Refreshing the page loads the correction; already-imported files must not be reimported.
