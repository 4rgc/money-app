# PayPal verification

**Status: the separately approved preview now runs schema 13 with sections 6 and 7.**
After the earlier schema 8→11 activation, the user explicitly authorized a fresh
backup and the schema 11→13 reconciliation-release upgrade. Staging and post-start
comparisons preserved every prior stored field and actual/prorated contribution.
No private import, reprocessing or reconciliation was performed by the agent.
Activation evidence and recovery boundaries:
`docs/paypal-reconciliation-verification.md`. Manual acceptance and default
frontend cutover remain pending.

The separately authorized temporary page now reconciles existing categorized bank
expenses with imported PayPal purchases, preserving known categories and explicitly
consented narrow future knowledge. Its independent 466-Python/212-unit/240-browser
gate and limits are in `docs/paypal-reconciliation-verification.md`. The earlier
interpretation/detection checks below did not establish that migration interaction.

Requirements and implementation tasks are in `openspec/changes/build-budget-tracker/`, tasks 2.10–2.16 and section 6. This note records verification, not a separate product specification.

## Confirmed policies

- Purchases use the PayPal purchase date; refunds use the PayPal refund date. Bank posting dates remain retained evidence.
- Funding matches use exact opposite CAD cents across different owned accounts, within seven calendar days either side of the PayPal funding date. Choose the uniquely closest eligible match; equal-distance ties remain unresolved.
- Consistent PayPal source date/time/timezone groups resolve automatically. Ordinary category review and understood movements awaiting absent bank counterparts do not create processing-error notifications.

## Verification work

All development databases, fixtures, screenshots and browser traces use fictional records. The private sample is not a committed fixture and is not reproduced here.

| Area | Evidence and current status |
| --- | --- |
| Frontend contracts and state | 166 unit tests passed, with frontend typecheck, lint and production build. Verified asset build: `/tmp/opencode/money-paypal-final-fixes-dist`. |
| Backend | PayPal baseline: 333 Python and nine legacy JavaScript tests passed. Subsequent integration, including the corrected coverage regressions, passed 398 Python and nine JavaScript tests: `/tmp/opencode/money-planning-current-backend.log`. |
| Persisted PayPal browser journeys | Eight API and four UI journeys passed in the full frontend run: atomic import, source retention, nearest/tied funding, date boundaries, refunds, overlapping exports, notifications and uncertain-write recovery. |
| Visual and accessibility review | Automated keyboard/focus, 44px controls, narrow layouts, viewport bounds and 200% CSS zoom checks passed. Parent inspected fictional desktop/phone preview and tall/zoomed 50-problem notification screenshots. Actual OS zoom and screen-reader acceptance are not established by these checks. |
| Historical migration preservation | Schema 9 includes populated migration and rollback/retry tests. The later approved schema-11 preview activation is complete; subsequent private migrations still require separate authorization. |
| Existing workflows | All 152 frontend browser journeys passed against the verified asset build: `/tmp/opencode/money-paypal-delivery-browser.log`. All 37 legacy browser journeys passed: `/tmp/opencode/money-paypal-verification-legacy-browser.log`. |

## Independent regression findings

These were reproduced through local Python APIs using disposable fictional databases, fixed and independently rechecked:

1. A completed purchase with pending bank-deposit funding and a matching posted bank charge must reconcile without counting both charges.
2. Conversion evidence supplied in a separate later export must resolve an earlier foreign purchase, even when physical row numbers collide between imports.
3. Overlapping exports must not manufacture ambiguous authorization history by counting retained copies as separate lifecycle events.
4. PayPal merchant events must enter the existing local categorization and confirmed-rule workflow without missing generic-mapping fields.

The first browser pass also exposed a preview-contract validation error (event counts can overlap within one group), notification clipping at 200% CSS zoom, false uncertain-save handling after the PayPal type's default category changed, and import-list measurement feedback. Unit regressions and the final full browser run cover those fixes.

Final screenshot review exposed another report-coverage defect: an atomic PayPal
import recorded its groups as omitted rows despite retaining every source row.
This is fixed for new imports. The regressions
`test_full_file_retention_is_not_reported_as_skipped_source_rows` and
`test_later_conversion_resolves_without_false_skipped_coverage` pass in the
398-test Python integration. An independent public-API check confirms zero omitted
rows for a fully retained resolved import; unresolved interpretation keeps its
separate count. Generic partial-import omissions remain distinct.

All twelve PayPal API/UI browser journeys also passed against the first dashboard
build in `/tmp/opencode/money-planning-paypal-browser.log`, then again in the final
193-browser suite against `/tmp/opencode/money-dashboard-final-dist`.
Final backend integration passed 400 Python and nine JavaScript tests, alongside
192 frontend units, lint/typecheck/build and 37 legacy browser journeys. See
`docs/planning-verification.md` for final evidence and retained acceptance limits.

## Scoped interaction evidence

- Import format and dedicated-account creation select the PayPal interpretation path without changing generic-account labels.
- Preview groups retain source disclosures and all-group atomic commit; category review remains a separate workflow.
- Choosing PayPal transfer sets its visible default category before submission, so exact acknowledged-save checks remain intact.
- Notifications open and inspect retained groups without writes; missing conversion evidence resolves after a later export rather than a dismiss action.
- Fifty-problem notification lists fill available tall-screen space, support keyboard End, and keep header/footer and inspection actions within the visual viewport in the tested narrow/zoom/theme matrix.
- Lost import acknowledgments reconcile exact file status without submitting a second commit.

## Deployment boundary

The earlier production hold was subsequently lifted for the identified preview
when the user explicitly requested backup and execution on real data. That
verified activation is complete; it does not authorize unrelated deployment or
default frontend cutover. Before any later private upgrade, stop only the
explicitly identified owner, verify a private backup outside version control, and
compare existing stored values and reports. A database rollback requires
preserving newer data and restoring the backup with compatible Python code;
restoring frontend assets alone cannot reverse a schema migration.

## Bank-side literal detection follow-up

Working source uses `bank-paypal-literal-v1` before model inference. A retained
regular-account description containing the literal ASCII text `paypal`,
case-insensitively, can propose **PayPal transfer**. Processor prefixes are still
present at detection time. Generic payment text, spaced/full-width/lookalike
spellings, prepared samples and dedicated PayPal-account merchant records do not
activate it.

Manual decisions, confirmed type/category authority and always-review controls
take precedence. A detector result is an explained review candidate, not a
category, accepted classification or funding match. Existing explicit confirmation
and optional type-learning consent remain required. The detector version and
bank-account eligibility enter proposal cache dependencies.

The four fictional service tests in `tests/test_bank_paypal_detection.py` cover
case variants, no model calls, model absence, source/account isolation, protected
decisions, cache invalidation and acceptance/learning boundaries. The complete
419-Python/nine-JavaScript root suite passes in
`/tmp/opencode/money-followup-paypal-detector.log`. This does not authorize private
reprocessing or activation; role interpretation and retained-evidence reprocessing
have their own working-source checkpoints below.

Three persisted detector browser journeys pass in
`/tmp/opencode/money-followup-detector-browser.log`: offline literal detection,
explicit one-off acceptance, consented type learning and generic-text abstention.
The Review type control labels PayPal transfer explicitly and explains provisional
unmatched spending rather than presenting detection as a confirmed funding match.

## Evidence-role interpretation follow-up

`paypal-evidence-roles-v2` separates interpretation policy from the unchanged
`paypal-csv-v1` file format. Supported type meanings project to purchase, refund,
deposit, withdrawal, conversion, authorization/void and reversal roles. Original
cells and source identities remain retained.

- A completed merchant purchase/refund establishes its signed source amount.
  Foreign events require one exact opposite foreign conversion leg and one
  appropriately signed CAD leg. Those conversion rows join the merchant event's
  evidence; no exchange rate is guessed.
- CAD deposits must be positive and exactly fund the derived merchant cost when
  co-located. Withdrawals must be negative. `General Card Withdrawal` is a
  movement, not another refund. A completed withdrawal may coexist with an
  independently established refund, including a partial withdrawn amount.
- Pending/completed authorizations may accompany a uniquely compatible completed
  purchase. Currency, signed amount and any supplied merchant name must agree
  with either the merchant's source amount or its authoritative converted CAD
  cost. A CAD hold without conversion evidence cannot establish the missing cost.
  The hold may have a different transaction ID and creates no spending.
  A standalone supported authorization remains bookkeeping.
- Existing void/Other and denied-withdrawal reversal relationships still require
  their validated lifecycle evidence. Labels and Completed status alone do not
  justify discarding rows. Unknown types, conflicting holds, unexplained
  conversions, multiple competing merchant events and funding collisions remain
  unresolved with every source row retained.

The fictional role tests vary IDs, merchant names, status and row ordering rather
than matching a private sample layout. Workflow checks cover refund/card
withdrawal reconciliation and reordered overlapping foreign purchase/authorization
exports without duplicate spending. Retained old groups require the explicit
re-evaluation controls described below; browsing does not upgrade their interpretation.

Task 6.5 checkpoint: all focused PayPal parser/workflow/HTTP tests and the full
426-Python/nine-JavaScript root suite pass in
`/tmp/opencode/money-followup-paypal-roles.log`.

## Converted CAD funding follow-up

Pending CAD deposits become settlement-eligible only against an established
completed purchase's **derived CAD cost**, not its source-currency minor units.
Foreign-only evidence without an authoritative CAD leg remains unresolved.
No inferred exchange rates, zero substitution or category guesses are used.

Task 6.6 checkpoint: parser, persisted workflow and HTTP regressions cover both
import orders, converted pending deposits with compatible authorizations, exact
seven-day boundary, cross-month event dates, unequal source/CAD numeric amounts,
ties, later conversion-only evidence, card withdrawals/refund independence and
replay rejection at commit. The complete 432-Python/nine-JavaScript root suite
passes in `/tmp/opencode/money-followup-paypal-cad.log`. Existing source dates,
different-account constraints and mutually unique-closest matching are unchanged.

## Completed CAD authorization adjustments

Policy `paypal-evidence-roles-v3` also supports a completed CAD authorization whose
amount differs from the final purchase, in either direction. It requires one
completed CAD purchase, one completed negative CAD authorization naming the same
non-empty merchant, and one supported positive CAD deposit exactly funding that
purchase in the same timestamp group. Supported pending deposits still require
the established final purchase before becoming settlement-eligible.

The final purchase supplies the expense amount. The authorization remains
inspectable bookkeeping; its difference is not classified as a tip or posted as
another expense. This rule is not specific to any merchant. Changed pending
authorizations, missing/different merchant names, foreign currency, missing or
unequal funding, competing events and unknown rows remain unresolved.

The policy version changes so records already processed under v2 can be explicitly
previewed again. File format and schema remain unchanged. Source implementation
did not authorize private deployment or reprocessing. Foreign-only purchase/card
funding still cannot establish a CAD cost.

Fictional parser regressions cover both adjustment directions, pending/completed
bank/card deposits, row permutations, exact amounts and all-row evidence. Negative
cases cover unsupported status/direction/currency, missing/unequal funding,
merchant mismatch, duplicate roles and unknown rows. Persisted tests cover both
bank import orders, once-only spending, read-only v2 reprocessing preview,
explicit application, raw-import preservation and repeat idempotence.

Verification: the parser regression first failed with authorization conflicts,
and the v2 reprocessing regression first failed because the group was skipped.
After the change, `npm test` passes 473 Python and nine JavaScript tests;
frontend units pass 212 tests. Legacy JavaScript syntax, strict OpenSpec validation
and whitespace checks pass. Logs:
`/tmp/opencode/money-adjusted-authorization-tests.log` and
`/tmp/opencode/money-adjusted-authorization-frontend-units.log`.
No frontend code changed; no browser-suite result is claimed for this follow-up.

### Separately approved deployment

The user subsequently requested deployment. The verified preview at
`http://127.0.0.1:43119` now runs frozen policy v3 with the prior frontend assets
unchanged. Only `money/paypal.py` differs from the preceding frozen backend.
Before activation, 96 PayPal tests passed against the frozen package itself.

Fresh private backup:
`/home/argc/.local/share/money-app/backups/20261130T021251.191512Z-paypal-authorization-v3/pre-authorization-v3-schema13.sqlite`.
Release:
`/home/argc/.local/share/money-app/releases/20261130T021251.191512Z-paypal-authorization-v3`.
Deployment metadata: `/tmp/opencode/money-authorization-v3-deployment.json`.

Activation verified schema 13, exact preservation of every stored table's records,
unchanged actual/prorated contributions, backup checksum, served assets and owner
identity. Workspace identity was rotated; old-tab requests are rejected, so refresh
before inspection. No notification was dismissed and no import, reconciliation or
retained-evidence re-evaluation was performed. Those financial changes still
require the user's preview and confirmation.

## Retained-evidence reprocessing backend

Working schema 13 adds interpretation-policy and problem-kind markers to PayPal groups. Upgrade
only marks historical groups with the earlier policy; it does not reprocess
them. Fictional populated upgrade, failure rollback/retry and backup restoration
tests preserve all previous stored fields.

`POST /api/paypal/reprocess/preview` accepts only `group_ids`: 1–100 distinct
retained group IDs. It evaluates a private in-memory SQLite snapshot, not the
live ledger, and returns sorted scope, workspace/policy identity, a baseline
`preview_token`, processed/unchanged/resolved/remaining counts and the number of
new merchant transactions. It does not invoke the model, reupload a file, write a
receipt or change notifications.

`POST /api/paypal/reprocess` requires exactly `group_ids`,
`interpretation_version`, `preview_token`, `operation_id` and `confirm: true`.
The financial/source/rule baseline, requested policy and current workspace must
still agree. One atomic transaction reinterprets older-policy groups, preserves
stable economic identities, reconciles funding, updates problems/coverage and
saves a `paypal_reprocess` operation receipt. Protected manual review fields and
linked allocation/recurrence state cannot be overwritten.

Already-current groups are unchanged, including unresolved missing-CAD groups.
Repeating an operation ID conflicts; recover its exact receipt through
`GET /api/planning/operations?operation_id=...`, never through changed problem
counts or an automatic second write. A new explicit same-policy evaluation
cannot invent missing evidence or duplicate merchant transactions/notifications.
Old report snapshots conflict when contributions or coverage change.

The real-data preview remains on its separately approved schema-11 release.
Schema-13 migration and reprocessing are not authorized against it.

Task 6.7 checkpoint: 442 Python and nine JavaScript root regressions pass in
`/tmp/opencode/money-followup-reprocessing.log`. Eleven focused service,
HTTP and migration tests cover read-only previews, newly supported retained
evidence, restart/exact receipts, same-policy idempotence, missing-CAD persistence,
manual/linked preservation, stale workspace/policy/report baselines and
rollback/retry. The eleventh test adds explicit concurrent-allocation conflict
coverage after the 442-test root run; it passes in the focused service suite.

## Explicit re-evaluation controls and problem states

Open a notification's **Inspect retained group** link. Evidence inspection remains
read-only. **Preview retained-evidence re-evaluation** evaluates this one named
group and shows the requested policy and projected processed/unchanged,
resolved/remaining and new-transaction counts. Check its confirmation before
**Re-evaluate this retained group**. Cancel returns focus without publishing.

Current interpretations distinguish unsupported lifecycle, conflicting
relationships and missing authoritative CAD evidence. Earlier unclassified
interpretations say they need review instead of inventing a diagnosis. Understood
movements awaiting absent bank counterparts are pending funding, not processing
errors. Re-running the policy cannot manufacture missing CAD evidence.

A pending/uncertain re-evaluation holds the shared financial write lock across
routes. Its global status retains the submitted scope/version.
**Check exact re-evaluation operation** verifies the exact receipt before
unlocking; changed counts alone cannot acknowledge a write. A verified absent
operation permits only a new explicit preview and confirmation. Restore invalidates
old-workspace requests. After success, source inspection and notifications refresh;
a failed notification refresh retains stale entries and says the check failed
rather than claiming no problems remain.

Task 6.8 checkpoint: four new client/session tests and 14 persisted browser
journeys cover confirmation/cancellation, resolution, persistent missing CAD,
notification clearing/deduplication, failed refresh, lost replies, stale baselines,
restore invalidation and keyboard/reflow in both themes. The focused 48-browser
run also includes all 31 Rules and three detector journeys. The complete
446-Python/nine-JavaScript root suite passes in
`/tmp/opencode/money-followup-preintegration.log`.

## Seeded role-policy regression coverage

`tests/test_paypal_generated.py` uses seed **20261125**. Its final matrix generates 84 supported
purchase/refund × CAD/USD/JPY/EUR/GBP × absent/pending/completed funding and
compatible source-currency or evidenced-CAD authorization combinations. Five seeded row permutations per case
produce 420 supported interpretations. Another 360 missing-CAD, duplicate-CAD,
unknown-row, conflicting-foreign-leg and competing-merchant variants must abstain.
All source rows are accounted for, with exact signed CAD event/funding totals.

Seventeen selected generated workflows exercise partial exports, retained legacy
evidence, explicit reprocessing, accepted bank counterparts, reordered overlapping
exports, repeated same-policy evaluation, manual decisions and once-only reports.
They preserve stored source values, economic identities and an empty processing
problem list for understood combinations. Existing allocation/recurrence/manual
protection tests remain part of the full root suite. All three generator tests
pass in `/tmp/opencode/money-followup-generated.log`.

These synthetic cases verify the stated policy, not real bank-format coverage,
merchant accuracy, unattended acceptance or user usability.

## Final follow-up gate

Section 6 passes its final fictional-data gate: 447 Python/nine JavaScript,
204 frontend units, 224 production browser and 37 legacy browser journeys, plus
lint/typecheck/build, strict OpenSpec, legacy syntax and whitespace checks.
The final expanded generator and evidenced-CAD authorization regression are
included. Final frozen assets, measured contrast/44px/keyboard/zoom/theme
evidence, click-through report and remaining boundaries are recorded in
`docs/rules-paypal-followup-verification.md`.

This verifies working source at schema 13. The real preview remains on its
separately approved schema-11 release; it was not restarted, migrated or
reprocessed, and no git publication occurred.
