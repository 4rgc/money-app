# PayPal currency follow-up verification

Product requirements remain in `openspec/changes/build-budget-tracker/`.
This file records delivered checks, not a competing specification.

## 8.1 — Storage and migration

Working source uses schema **14**. The separately deployed private preview has
not been migrated or restarted for this work.

`money/currency_storage.py` adds native source/event evidence, nullable CAD
valuation with authority, versioned account rules, immutable rate observations
and matching relationships. Native USD minor units remain distinct from existing
CAD-cent fields. Source/import/account ownership and currency precision are
checked; actual CAD valuation cannot be replaced by an unlabeled prediction.
Rules and rates retain versions for later decisions to reference. Native and
legacy PayPal matching cannot consume the same outgoing bank charge.

The migration creates storage only. It does not backfill currency interpretations,
reprocess PayPal groups, calculate expectations, download rates or change reports.
Those behaviors require later section-8 tasks.

Six fictional tests in `tests/test_currency_schema.py` verify:

- A populated schema-13 ledger, including a matched PayPal purchase and a protected
  irregular category decision, retains every existing table's records and both
  actual/prorated dashboard responses after upgrade and reopen.
- An SQLite pre-upgrade backup can be restored into an isolated file, upgraded and
  reopened with the same records and reports.
- A deliberately interrupted migration rolls back new tables and schema version;
  retry succeeds without changing historical data.
- Native amount/currency storage, nullable CAD authority and version constraints
  reject invalid or mismatched evidence.
- Referenced rule/rate versions cannot be overwritten.
- Legacy and native-currency matches cannot reuse each other's outgoing charge.

The legacy schema-7 fixture now removes later currency tables before constructing
its historical schema; this keeps its migration assertions meaningful.

`npm test` passes **479 Python and nine JavaScript tests**.
Evidence: `/tmp/opencode/money-currency-storage-tests.log`.
Legacy JavaScript syntax, strict OpenSpec validation and whitespace checks pass.

## Deployment and recovery boundary

No live database, private export or running preview was used for these tests.
Do not open the private ledger with working source to inspect this feature:
`Ledger` runs migrations on open. Implementation does not authorize activation.

Any later activation needs a fresh verified backup that includes work performed
since earlier deployment backups. Older application versions cannot open schema
14. Database rollback requires a separately coordinated restore with the owner
stopped, preserving newer work for explicit recovery; reverting assets is not a
database downgrade.

## 8.2 — Native interpretation and explicit currency correction

Working policy `paypal-evidence-roles-v4` recognizes uniquely supported foreign
purchases and same-currency incoming bank funds without creating a CAD transaction.
USD, EUR and GBP use two decimal places; JPY uses integer units. Unknown rows,
conflicting authorizations/conversions and inconsistent funding remain blocked.
Foreign refunds still require the existing actual-CAD conversion evidence.

Converted foreign purchases retain their native evidence alongside their
established CAD transaction. Later conversion evidence can establish CAD value
for a previously native-only occurrence without a duplicate purchase. Overlapping
exports retain all original source rows and native evidence links.

Generic import mapping now accepts an explicit `currency`. A non-CAD mapping
stores selected native source records without putting their numbers in CAD fields.
An optional `timestamp` column requires an explicit offset and agreement with
the retained source date. Existing default-CAD imports are unchanged. Account/file
replay protection, descriptions in overlap checks, sign conventions, selection
and stale-account checks remain in effect.

`POST /api/currency/source/preview` accepts exactly `transaction_id`, `currency`
and `include_manual` for historical regular-account records. It reads the original
row/mapping and proposes native interpretation without modifying source text,
mapping or normalized CAD fields. Protected decisions require explicit inclusion;
existing linked relationships require separate resolution.

`POST /api/currency/source` additionally requires the returned `preview_token`,
an `operation_id` and `confirm: true`. The current financial/workspace baseline is
checked atomically and a `source_currency` receipt is saved with the correction.
Use the existing exact-operation status endpoint after an uncertain reply, never
replay. New imports or changed financial state invalidate stale previews.

Corrected non-CAD sources are excluded from legacy exact-CAD PayPal/Transfer
matching and the temporary CAD correction inventory. Native payment inspection
exposes a separate missing-CAD condition, and existing report coverage continues
to warn rather than treating a recognized native purchase as complete CAD data.
Native category/report projections and matching controls remain later tasks
8.5–8.9; these backend additions are not an end-to-end UI delivery claim.

Fictional parser/service/HTTP tests cover native currency precision, authorizations,
unknown rows, funding contradictions, overlap/reopen provenance, later conversion,
native imports, same-file replay, description-specific duplicates, historical
correction previews, protected/stale writes and exact receipts. Additional tests
prove corrected USD values cannot match numeric CAD PayPal or Personal-transfer
counterparts. The complete root suite passes **494 Python/nine JavaScript tests**;
frontend units pass **212**. Syntax, strict OpenSpec and whitespace checks pass.
Logs: `/tmp/opencode/money-native-currency-tests.log` and
`/tmp/opencode/money-native-currency-frontend-units.log`.

## 8.3 — Public reference rates and local cache

`money/exchange_rates.py` provides `BankOfCanadaProvider.fetch()`,
`ExchangeRates.refresh()`, `status()` and `lookup(base, quote, 'YYYY-MM-DD')`.
No route or UI calls them yet; refresh controls arrive with task 8.8, and
expectations from them with 8.4.

**Public network behavior.** Only an explicit `refresh()` touches the network. It makes two
bounded GETs: the Valet `FX_RATES_DAILY` group for `start_date=2017-01-01` through today's
date, then the Bank's holiday calendar
(`https://www.bankofcanada.ca/?feed=ical&content_type=upcoming-events&utility=bank-holidays`).
Both requests are identical for every workspace, with no transaction dates, amounts, accounts,
descriptions or body. Shared limits: 10-second timeout, 16 MiB response, no redirects, status 200,
the expected content type (`application/json` or `text/calendar`) and an unchanged response URL.
The rate response also needs unique JSON keys, exactly the allowlisted series `FXUSDCAD`,
`FXEURCAD`, `FXGBPCAD`, `FXJPYCAD` (CAD per unit, business daily) and at most 10,000 dated rows.
Other series are ignored. Rates must be positive decimal text; floats are never used. Refresh
refuses to run inside a financial write transaction. Imports, review and lookups never wait on the
network.

**Atomic versioned cache.** A validated rate response is stored as one `fx_rate_batches` row plus
`fx_rate_observations` (series, base, quote, date, exact decimal, retrieval time, content SHA-256)
in one transaction. An identical response adds nothing; a provider revision adds a new batch.
Batches and observations are immutable, so earlier evidence that references an observation id
survives a revision. `lookup` reads the newest rate batch only.

**Holiday feed.** The feed is read with a strict stdlib iCalendar parser (line unfolding, `VEVENT`
blocks; a missing `UID`, `DTSTART` or `SUMMARY`, an unbalanced block, a bad date or an event-free
document rejects the whole feed). A UTC `DTSTART` is converted to a date in `America/Toronto`; a
date-only or floating value keeps its date. Each holiday is stored with its UID, date, summary,
description, the batch retrieval time and a content hash (SHA-256 of the parsed events, so volatile
feed metadata does not create versions). Schema 15 adds `fx_holiday_batches` and `fx_holidays`,
immutable like the rate tables. The feed lists upcoming holidays only and drops past ones, so earlier
batches are kept and the union of every batch is the local record. A holiday closes the Ottawa Head
Office when its description is `National holiday` or a `Provincial holiday` that names Ontario;
Quebec-only and other-province holidays, and events with no description, do not count. The feed has no
past years, so it says nothing about 2017 to the present beyond whatever batches were fetched.

**Lookup.** Entirely local and read-only. USD/EUR/GBP/JPY to or from CAD, cross pairs through CAD,
and same currency (rate 1, no cache needed) are supported as exact fractions plus a 40-digit display
string. A date with an observation uses it. Otherwise:
- On or before the latest stored observation date, the Bank's published series is the record: the
  day was a weekend, holiday or closure. The lookup uses the most recent preceding published day and
  reports it with `used_preceding_business_day`, `fallback_basis: published_series` and both dates. If
  that day is more than 7 calendar days earlier, the result is `unavailable` with `publication_gap`.
  A date with no earlier observation is `no_observation`.
- After the latest observation date, every weekday from the day after it through the requested date
  must be an applicable official holiday (weekends are skipped). If so, the latest observation is used
  with `fallback_basis: official_holiday_calendar` and the matching `holiday_ids`. Otherwise the result is
  `unavailable` with `not_yet_published`, and so is every weekday when no feed was ever fetched.
No future value or interpolation is used. A pair missing any needed series value (`missing_series`) and
an empty cache (`no_cache`) are also unavailable. Observations missing one series cell are stored for
the series present. `status()` reports `last_date` (the latest observation date), `holidays_available`,
`holidays_retrieved_at`, `holiday_count`, `holiday_first_date`, `holiday_last_date` and `holiday_error`
(set only on the result of a refresh whose feed failed).

**Failure and recovery.** Timeout, network, status, size, schema, duplicate-date,
bad-value and wrong-series/direction data all fail the whole refresh; the
previous cache stays, labeled by `status()`, and offline lookups of cached
history continue. The holiday feed is a separate step: its failure (timeout, size, status, content type,
response URL or parse error) keeps the stored holidays and a successful rate refresh, and `refresh()` returns
the two outcomes separately (`refreshed`/`changed`/`error`/`checked_at` for rates, and the same under
`holidays`). Failure messages are generic. To recover, retry `refresh()`
when online. The cache holds only public data; it is restored
with ordinary database backups, and observations or holiday batches referenced by later decisions
must never be deleted. Holiday batches cannot be rebuilt for past years, so keep backups.

Fictional tests (`tests/test_exchange_rates.py`, `tests/test_exchange_rates_http.py`,
`tests/test_currency_schema.py`) use mocked providers only; no real network call is made.

## 8.4 — Account conversion rules and expected charges

`money/conversion_rules.py` reads and saves account rules and calculates expected
charges. Nothing downstream consumes it yet; matching (8.5) and the controls (8.8)
call it.

**Rule scope.** A rule belongs to one stable account ID (never a description or card
name) and not to a PayPal account. It holds an inclusive effective date range,
billing currency (CAD, USD, EUR, JPY, GBP), the rate source (`bank-of-canada`),
direction (`purchase_to_billing`: the purchase currency converted into the billing
currency), date policy (`purchase_date_preceding_business_day`), fee and rounding.
Source, direction and date policy are the only supported values, are stored with
the revision and are rejected if the request names anything else. The fee is a
percent with at most four decimals (stored over 1,000,000), `0` by default and
applied as `1 + fee` only when configured: `2.5` multiplies by `1.025`.
No issuer default exists. Rounding is `half_up` (half away from zero), `half_even`
or `down` (toward zero), applied once to the magnitude, with the sign restored.

**Revisions.** Each save appends an immutable revision of one rule. The latest
revision is current; earlier revisions stay readable (`include_history=1`) so a
later match can cite the exact `rule_id` and `rule_revision`. A new rule needs
`rule_id: null` and `expected_revision: 0`; an edit needs both current values or
fails with 409. Saves go through the planning receipt: reusing an operation ID
conflicts, and `GET /api/planning/operations` recovers a lost reply. A save that
would make two enabled rules cover the same date for one account is a 409. Disable
a rule (`enabled: false`) to retire it. Rules covering different date ranges
describe later fee or currency changes.

**Endpoints.**
- `GET /api/accounts/conversion-rules?account_id=N[&include_history=0|1]` returns
  `account_id`, `account_name`, `rules`, `history` (null unless requested),
  supported currencies and roundings, and the fixed source/direction/date policy.
- `POST /api/accounts/conversion-rules` with `account_id, rule_id,
  expected_revision, operation_id, effective_from, effective_to, billing_currency,
  fee_percent, rounding, enabled` (optional `rate_source, rate_direction,
  rate_date_policy`) returns `{result: rule, receipt}`.
- `GET /api/accounts/expected-charge?account_id&date&currency&amount_minor[&precision]`
  reads the cached rates only and returns the calculation below. It sends nothing
  to the network.

**Calculation.** `expected_charge(db, account_id, purchase_date, currency,
amount_minor, *, precision=None, conversion_evidence=(), rates=None)` takes a signed
native minor amount and returns, always with `label: 'expected'`:
`status` (`available` or `unavailable`), `reason`, `expected_currency`,
`expected_amount_minor` (same sign as the input), `method`, `rule_id`,
`rule_revision`, `rate_observation_ids`, `rate_requested_date`, `rate_date`,
`used_preceding_business_day`, `rate_numerator/denominator`, `fee_multiplier`,
`fee_applied` and `rounding`. The arithmetic is `Fraction` only: native amount x
exact dated rate x `1 + fee`, scaled to the billing currency's minor units, then
rounded once. Methods:
- `same_currency`: purchase currency equals billing currency; the native amount is
  unchanged, with no rate or fee.
- `paypal_conversion`: a supplied PayPal conversion amount in the billing currency
  is used as is, with no rate and no second fee. Evidence in another currency is
  ignored; two different amounts in the billing currency are unavailable
  (`conflicting_evidence`).
- `account_rule`: the calculation above.

Unavailable reasons: `no_rule` (none, disabled or outside its dates),
`conflicting_rules`, `conflicting_evidence`, `unsupported_currency`,
`unsupported_precision` (a stated precision other than 0 for JPY or 2 otherwise),
`rate_<lookup reason>` (`no_cache`, `no_observation`, `publication_gap`,
`not_yet_published`, `missing_series`), `rounds_to_zero` and `amount_out_of_range`. No default rule or
rate is ever guessed.

**Authority.** An expectation exists only to find the matching posted charge. It
is never the actual cost, and nothing here stores or reports it as CAD spending.
The matched posted charge supplies the actual amount (8.5-8.7). An evidenced
PayPal conversion is evidence about the amount, not an account rule outcome. A
same-currency expectation is a native comparison only.

Sixteen fictional tests (`tests/test_conversion_rules.py`, 14 service and
`tests/test_conversion_rules_http.py`, two HTTP) cover the 2.5 percent fee,
zero fee, all rounding modes at exact halves and both signs, date boundaries, weekend
fallback provenance, missing/disabled/conflicting rules, conflicting evidence,
stale/replayed saves, validation, unsupported precision and currency, and exact
arithmetic. No network call is made.

## 8.5 — Current-data candidate calculation

`money/currency_candidates.py` is the one read-only calculation for imports,
retained-evidence re-evaluation, review and confirmation. It never writes, never
persists a candidate list and makes no network call. Saving matches belongs to 8.6.

**Separate from exact-CAD matching.** This account-based expected-value policy
(`paypal-account-expected-match-v2`; v1 treated zone abbreviations as date-only) does not replace or alter the existing exact-CAD,
inclusive-seven-calendar-day, mutually-unique policy in `money/paypal_reconciliation.py`.
Purchases already settled by that policy (any funding match in the group) or by a
currency match are not open here, and a charge used by either policy is never offered.

**Purchases.** A PayPal purchase is open when its group is resolved, it has one
incoming bank funds event, and it has no currency or exact-CAD match. Its date, and its
time when usable, come from the retained group stamp.

**Outgoing charges.** Negative amounts in non-PayPal accounts that are unused:
retained `currency_sources` rows (native imports and corrected sources), plus ordinary
CAD bank transactions that have no currency source (they carry no time, so date-only).
Transactions must be `expense` or `unreviewed`; `paypal_transfer_intent` marks a normal
charge and is not a protection, but one already in an exact-CAD funding match is excluded; rows already in a currency match or
an exact-CAD funding match are excluded. No description filter is applied.

**Expectation.** For every account holding a charge, `expected_charge` is computed for
the purchase, passing the PayPal CAD conversion amount as evidence only when its authority
is `paypal_conversion`. A charge is compatible when its currency equals that account's
expected currency; charges in another currency are excluded and counted in
`incompatible_count`. An account whose expectation is unavailable (`no_rule`, missing
rate, ...) cannot qualify, but its charges are listed with that reason.

**Automatic gate.** A charge qualifies when all hold: compatible, available expectation,
time within limit, value within limit.
- Time: both records have a usable timezone-aware timestamp (an ISO `timestamp_utc`, or
  a time with `Z`/`UTC`/`GMT`/numeric offset that agrees with the source date): elapsed
  time at most 24 hours, inclusive. Otherwise the retained source calendar days differ by
  at most one. PayPal's zone abbreviations are converted with the fixed offset each
  one names (policy v2): `PST` -08:00, `PDT` -07:00, and likewise `NST`/`NDT`,
  `AST`/`ADT`, `EST`/`EDT`, `CST`/`CDT` (North American Central), `MST`/`MDT`,
  `AKST`/`AKDT`, `HST` and `JST`. Any other zone text stays date-only. Bank rows
  without a time stay date-only, so most PayPal-to-bank comparisons still use
  calendar days. No time is invented.
- Value: absolute difference of the magnitudes in the charge's currency strictly below
  50 minor units for two-decimal currencies (49 qualifies, 50 does not). A charge in a
  currency without a 50-cent equivalent (JPY) never qualifies: it is listed with
  `unsupported_precision` and, when within the time window, forces `review`.

Automatic matching needs exactly one qualifying charge, with no other open purchase also
qualifying for it, and no protection. Otherwise `outcome.status` is `review` with reasons
`no_qualifying_charge`, `multiple_qualifying_charges`, `competing_purchase_claim` or
`protected_charge` or `unsupported_precision`. Protected charges (manual decision, linked allocation, recurrence,
Transfer pair or general Transfer intent) stay in the pool and count toward ambiguity. Display
tie-breakers never establish uniqueness.

**Review ranking.** All current compatible charges, including outside the limits, ordered
by time distance (seconds with timestamps, otherwise calendar days as 86,400 seconds
each), then value difference (unavailable last), then account and stable identity. Each
item reports its reasons (`time_outside_limit`, `value_outside_limit`,
`expectation_unavailable:<reason>`, `protected:<kind>`, `claimed_by_other_purchase`).

**API.**
- `candidates(db, group_id, event_key, *, offset=0, limit=20, snapshot_id=None, rates=None)`
  returns `policy`, `snapshot_id`, `versions` (`policy`, latest `[rule_id, revision]` pairs,
  newest `rate_batch_id`), `purchase`, `outcome`, `offset`, `limit`, `total`,
  `incompatible_count` and a page of `items`.
- `evaluate(db, *, rates=None)` returns every open purchase's `outcome` and its own
  `snapshot_id`, for import-time and re-evaluation use.
- `GET /api/paypal/currency-candidates?group_id&event_key[&offset&limit(1-100)&snapshot_id]`
  exposes `candidates`. A `snapshot_id` that no longer matches is a 409.

`snapshot_id` is a SHA-256 over the policy, versions, purchase facts, the complete
unpaginated pool with expectations, protections and claims, and the outcome. A new
import, changed protection, rule revision or rate batch changes it, so 8.6 can reject a
stale preview. Pages never truncate the pool used to decide uniqueness.

Twenty-one service tests (`tests/test_currency_candidates.py`) and one HTTP test cover
zero/one/multiple charges, 49/50-cent and 24-hour/one-day boundaries, tied dates,
date-only precision, CAD/USD per-account comparison, competing claims, protected
candidates, used charges, unavailable expectations, conversion evidence, ranking and
pagination, stale snapshots, read-only behavior and both import orders. All data is
fictional.

## 8.6 — Automatic and reviewed matching operations

`money/currency_matching.py` writes matches from the 8.5 calculation. It does not change
the exact-CAD flow in `money/paypal_reconciliation.py`, which keeps its own policy,
tests and receipts. Schema is unchanged (still schema 14): `paypal_currency_matches`
already carries authority, rule/rate references, evidence JSON and an operation ID, so
there is no new migration to roll back.

**What one match writes**, in one transaction:
- a `paypal_currency_matches` row: purchase, incoming-funds event, outgoing source,
  expected amount/currency (negative minor units), rule and revision, first rate
  observation, `authority` (`automatic` or `manual`), policy `paypal-currency-match-v1`,
  the exact operation ID (manual, and re-evaluation) and `evidence_json` (snapshot ID,
  versions, full expectation and rate IDs, actual amount, time/value difference, reasons,
  pool size, protected consent);
- a `currency_sources` row for an ordinary CAD bank transaction that had none (the match
  table requires one); the transaction itself keeps every imported field;
- on a charge that has a transaction: `paypal_transfer_intent=1` and `review_version+1`,
  as the exact-CAD flow does, so the charge becomes excluded funding (also listed by
  `legacy_cad_exclusions`, shown as `matched` in `transactions()` and no longer an
  overlap warning in coverage). The charge's category, regularity, group and decisions
  are not changed, and no manual override is created;
- when the charge is CAD and the purchase had no CAD value: `cad_amount_cents` = the
  posted charge and `cad_authority='matched_charge'`. An existing PayPal/source CAD value
  is never overwritten; the posted amount is kept in the evidence. A USD charge leaves
  the purchase CAD-less and the receipt reports `cad_value_needed: true`. The expected
  amount is never the CAD cost.

`store_event` keeps a `matched_charge` value when later retained evidence has no CAD
amount; contradicting CAD evidence still raises the existing conflict.

**When automatic matching runs.** After a committed bank import, a native-account import
and a PayPal import (inside the same transaction, `Ledger.automatic_currency_matching`),
and inside explicit retained-evidence re-evaluation. It never runs at schema migration,
at open or at restore. It matches only purchases whose current outcome is `automatic`,
re-checked inside the write: exactly one qualifying charge, no protection, no competing
claim. A match that stops qualifying is skipped (savepoint rollback) and stays in review;
it never fails the import. Each match recomputes the pool, so one charge cannot serve two
purchases.

**Reviewed matching** (`CurrencyMatching(ledger, workspace_id)`):
- `preview(*, group_id, event_key, source_id, transaction_id, include_protected)`
  runs the write on an in-memory copy and returns the result plus `preview_token`
  (`POST /api/paypal/currency-match/preview`; a rejected selection returns `blocked`
  with the reason, as for exact-CAD). Any listed candidate with an available expectation
  can be chosen, including out-of-limit ones. The selection is the candidate's
  `(source_id, transaction_id)`.
- `apply(..., preview_token, operation_id, confirm)` runs under `Planning.mutate` kind
  `paypal_currency_match` (`POST /api/paypal/currency-match`). The token hashes the
  workspace, every baseline table (including rate, rule, source and native-event tables
  and pending category proposals), the purchase's complete-pool `snapshot_id`, the
  selection and the consent flag. A new import, rule revision, rate batch, competing
  match or protection change before confirmation is a 409 and writes nothing.
- `operation(operation_id)` / `GET /api/paypal/currency-match/operations?operation_id`
  returns `saved` with the exact receipt or `absent`; an ID used by another kind of
  operation is a 409. Reusing an ID with a different payload or repeating a saved
  payload is a 409, never a second write.

**Protection.** A `manual_decision` charge needs `include_protected: true` for that
preview and confirmation; the flag is part of the token. A charge tied to a reimbursement
allocation, recurring obligation, Transfer pair or Transfer intent is rejected even with
consent and must be resolved separately. If the purchase already has a CAD transaction
that is manually protected or linked and differs from the posted CAD charge, the match is
rejected for separate resolution. Automatic matching never takes a protected charge.

**Re-evaluation.** `PayPalReprocessing` includes the matching policy in its baseline
and runs the automatic pass for the selected groups' open purchases after interpreting
them, inside the same previewed/receipted operation (`currency_matches` in the result,
operation ID stored on the match). It does not replay imports, and purchases that are
already matched or exact-CAD matched are not open, so completed reconciliations are not
reopened. Protected/linked transactions are re-checked by the existing guard.

**Correction and recovery.** The design specifies no unmatch operation, so none exists.
A wrong confirmed match is recovered from a verified backup (a restore invalidates old
previews and receipts like any restore) or by a later, separately specified correction.
After a lost reply, read the exact operation ID: `saved` returns the original receipt,
`absent` allows only a fresh preview; do not replay or infer success from equal amounts.
Transactions, imports and raw source rows are never rewritten by a match.

Tests (all fictional): 18 service tests in `tests/test_currency_matching.py` and three
HTTP tests in `tests/test_currency_matching_http.py` cover both import orders, ambiguity
and claims, written records and preserved fields, out-of-limit and USD matches, preview
read-only and confirmation, invalidation by new imports, rules and rates, competing
writes, stale/unusable selections, protected consent and linked rejection, merchant
conflict, injected failure rollback and retry, wrong-kind/reused operation IDs,
automatic re-verification, re-evaluation (including stale-policy reprocessing keeping
the match), restart, repeat idempotence and lost-reply recovery over HTTP. The 8.5 tests
switch off the import hook (`automatic_currency_matching = False`) so they keep isolating
candidate calculation.

## 8.7 — Category review and coherent reporting

**Purchase states.** A recognized native purchase is either valued or CAD-less.
- *CAD-less* (no PayPal conversion, no matched CAD charge): no ledger transaction exists.
  Its category, regularity, group, review version and manual protection live on its
  `paypal_native_events` row. Confirmed merchant/category rules are applied when the
  purchase is first recognized and again when a categorization job starts
  (`apply_confirmed_rules`); a manual decision is never overwritten.
- *Valued* (converted by PayPal, or matched to an actual CAD outgoing charge): one ordinary
  ledger expense on the purchase date, so existing review, rules, reimbursement/recurrence
  protection, regularity/group and actual/prorated reporting apply unchanged.

**CAD match.** A CAD match creates that expense (`establish_cad_value`) with the posted charge as
its amount, copies the purchase's own category/regularity/group/manual protection, links
`cad_transaction_id` and `paypal_events.transaction_id`, and clears only the
missing-CAD problem. The matched bank charge stays excluded funding, so the cost is counted
once, in the purchase month. The charge's category, group and decisions are never copied to
the purchase (a protected charge needs consent as in 8.6; the purchase still needs its own review).
A USD match leaves the purchase CAD-less, its problem and its CAD-unavailable coverage in place.
A match whose purchase names a completed irregular group is rejected (Conflict, nothing written;
automatic matching leaves it in review) so completed allocation history does not change silently.
Reprocessing keeps the matched value and transaction and does not re-add the problem.

**Reporting.** Missing CAD is never zero and USD/expected amounts never enter CAD totals.
Coverage (dashboard `coverage`, legacy report `summary`) gains, scoped by purchase date:
`paypal_cad_unavailable_count` (one per native purchase, not per funding/conversion leg),
`paypal_cad_unavailable_by_currency` and `paypal_native_review_count`. Valuation-only problems are
no longer counted in `paypal_unresolved_count`. Snapshot ids include these facts, so a match,
categorization or valuation change invalidates older snapshot reads.

**API.**
- `GET /api/paypal/native-purchases?state=all|review|cad_unavailable|matching_needed&offset&limit`
  returns items with `conditions` (`category_review`, `matching_needed`, `cad_value_unavailable`),
  `valuation_status`, `matching_state`, `matching_needed`, native and CAD amounts, category fields,
  `review_version`, `manual_override` and `transaction_id`.
- `POST /api/paypal/native-purchases/category` (group_id, event_key, expected_review_version, category,
  irregular, group_name, operation_id) saves an explicit, revision-bound decision with an exact receipt;
  `GET /api/paypal/native-purchases/operations?operation_id` recovers a lost reply.
- `GET /api/paypal/problems` items carry `condition` (`cad_value_unavailable` or `processing_problem`).
- The currency-match receipt adds `purchase_transaction_id`, `conditions_cleared` and `conditions_remaining`.
- Review purchase pages add `native` (currency, amount_minor, precision, cad_authority) for valued native purchases.

**Limits.** No unmatch exists. Group-level approval and rule learning from review do not
cover CAD-less purchases (per-purchase explicit saves only; learning needs separate consent).
Rates, expected amounts and USD matches never value a purchase; only PayPal conversion
evidence or an actual CAD charge does. No schema change.

Tests (fictional): 13 service tests in `tests/test_native_reporting.py` and one HTTP test in
`tests/test_native_reporting_http.py`. The only edits to older tests are the 8.6 expectation that
the purchase now has a ledger transaction and the added `condition` key in the problems contract.
The root gate passes 581 Python and nine JavaScript tests.

## 8.8 Account conversion rules and rate status in the UI

**Where.** Imports, step "File and account", below the account chooser: the section "Foreign-currency
charges". It sits in the existing account context; PayPal account creation is unchanged. The section
lists bank and card accounts only, because PayPal accounts carry no rule.

**Workflow.**
1. Pick the account under "Account for this rule". Saved rules show their dates, revision, billing
   currency, fee, rounding and a sentence such as "Fictional Amex bills purchases in other currencies
   in CAD, using the Bank of Canada rate for the purchase date plus a 2.5% fee, rounded half up."
   Earlier revisions are under "Earlier versions".
2. "Add a rule" or "Edit rule" opens one draft per account. The fee has no default, since 2.5 percent is
   not a universal issuer fee. Nothing is saved until "Save rule". Drafts live only in the page session
   (they survive moving to other pages and back) and are never written to browser storage.
3. "Check an expected charge" asks the saved rules what a purchase should post as. It shows the
   requested rate date, the rate date actually used (and that it was the last published day before a
   weekend, holiday or closure), the rate, fee and rounding. Unsaved edits are never used.
4. "Exchange rates stored on this computer" shows "Rates up to <latest date>" with the count, first date and download time, then
   "Bank of Canada holidays known through <date>" (or that none are stored) and any holiday-feed error.
   "Refresh rates" is the only action that reaches the public network.

**Recovery.**
- Stale save (409): the saved rules reload, the draft is kept, and the newer revision is shown. Saving is
  blocked until the person chooses "Apply my edits to revision N" or "Use revision N instead". An untouched
  draft follows the newer revision silently.
- Overlap: caught before sending and again after a 409; the message names the other rule's dates.
- Lost reply: the form and account chooser lock. "Check whether the rule was saved" reads the exact
  operation receipt (`/api/planning/operations`); a matching receipt confirms the save, a missing one
  offers "Save the same rule again" with the same operation id. A 409 on a retry also checks the receipt first.
- Refresh failure: the server's `Cached data was retained.` message or a "did not answer" message is shown
  with "Try refreshing again"; the previously stored status stays visible. One refresh runs at a time and a
  refresh clears any displayed expected charge.
- Missing rates or rules show a plain reason: no turned-on rule for the date, two overlapping rules, no
  stored rate, no rate within 7 days, a rate not yet published, a missing currency series.

**New endpoints (`money/server.py`).** `GET /api/exchange-rates/status` returns `ExchangeRates.status()`;
`POST /api/exchange-rates/refresh` (empty object, no query) returns
`{refreshed, changed, error, checked_at, holidays: {refreshed, changed, error, checked_at}, cache}`. `handler_for` accepts `rates_provider` and `rates_clock`
so tests substitute a fictional provider; the real provider's request carries no ledger data.

**Contracts.** `frontend/src/lib/api/conversion-rules.ts` validates rules (fee numerator, percent and
multiplier must agree, dates real, history must contain each latest revision), listings, saves (receipt
hash, operation id and echoed fields must match the payload), expected charges and rate status/refresh.
A response that fails validation is treated as an uncertain write, never as saved.

**Verification (fictional only, no network).**
- `tests/test_exchange_rates_http.py`: four HTTP tests with a mocked provider (refresh, unchanged refresh,
  failure retaining cache, empty cache, validation, cross-origin refusal, no request on read).
- `frontend/tests/account-rules.test.ts`: contract, store, draft, revision-race, receipt-recovery,
  single-flight refresh, stale-calculation and no-browser-storage tests.
- `frontend/tests/browser/account-rules.spec.ts`: a production-asset backend on a fictional workspace; the
  refresh route is answered by a fictional seeding script (`tests/support/seed_exchange_rates.py`), never the
  Bank of Canada. Covers save/reopen/calculate, drafts across navigation, a revision race, an overlap,
  both lost-reply outcomes, refresh failure and retry by keyboard, unavailable reasons, 320/768/1440px in
  light and dark with 44px targets and 4.5:1 text, and a 200% zoom. Screenshots land in
  `frontend/test-results/*/account-rules-*.png`.

**Limits.** Rule saves do not take the global ledger-write lock; they change no ledger rows. Matching
review that binds rule versions is task 8.9. Expected amounts stay predictions and never become actual CAD.

## 8.9 Matching review in Review and Notifications

**Where.** Review has a third queue button, "PayPal purchases" (beside Transactions and Transfers). Notifications
gains a "PayPal purchases" section under the existing processing problems. No new route or destination.

**What the person sees and clicks.**
1. Notifications (or Review > PayPal purchases) lists foreign-currency PayPal purchases by condition: "Needs a charge
   chosen", "Needs a category", "CAD value unavailable", or all. The tray links straight to one purchase
   (`#review?paypal-purchase=<group>:<event>`) or to a filtered list (`#review?paypal-purchases=<state>`).
   The retained PayPal group page links to each of its purchases.
2. "Review this purchase" reads `GET /api/paypal/currency-candidates` again. Opening, "Refresh charges" and every return to
   the screen recompute from current imports; nothing is cached across a refresh except the person's choice.
3. The ranked list shows each account charge with its account name, date, currency and amount, the time apart (or
   "same day" when a time is missing), how many cents it is more or less than the expected amount, how the expectation
   was worked out (rule revision, rate date and any fall-back to the last business day, fee), whether it is inside the
   24-hour / one-calendar-day and 50-cent limits, protections (earlier decision, reimbursement, recurring payment,
   Transfer) and competing purchases. The original source row opens in place.
4. "Choose this charge" records an intent only. "Preview what changes" calls `POST /api/paypal/currency-match/preview`.
   The preview lists the becoming PayPal purchase outgoing bank charge, the actual CAD cost (or that none is added),
   the conditions cleared and left open, the pool size and consent. "I confirm this match as previewed above" enables
   "Confirm match" (`POST /api/paypal/currency-match`). A protected earlier decision needs its own checkbox before a
   preview can be requested.
5. PayPal purchase incoming bank funds are explained in a disclosure; PayPal's currency conversion rows stay in the
   retained group ("Inspect conversion records and original PayPal rows").
6. A purchase with no CAD transaction also gets a category list ("Category for this purchase") that calls
   `POST /api/paypal/native-purchases/category`. A purchase that already has a CAD transaction links to Transactions.

**Actionable matching versus CAD valuation.** "Needs a charge chosen" (`matching_needed`) is fixed here by choosing a
charge. "CAD value unavailable" (`cad_value_unavailable`) is a separate condition: only PayPal's own CAD conversion or a
matched CAD charge supplies a value. Matching a charge in the purchase's own currency (a USD card for a USD purchase)
clears the first and leaves the second, and the receipt and preview say so. "Needs a category" is a third condition,
cleared by its own save. Each clears independently; the Notifications badge counts processing problems, purchases
waiting for a charge and purchases waiting for a category, and the CAD-value problem keeps its own entry with its own
explanation and a link to the filtered list.

**Staleness and recovery.** A new import, rule, rate batch or protected decision changes `snapshot_id`. The screen then
discards the preview and confirmation with a message, keeps the choice, and requires a new preview. A preview reply that
returns after the choice changed, or for another snapshot, is dropped. A 409 on confirm writes nothing, releases the lock,
keeps the choice and reloads the charges. A backup restore changes the workspace identity, so an old preview is refused
(409) the same way. An unknown outcome keeps the global ledger-write lock, freezes the confirmed choice (even if the
reloaded list says the purchase is now matched), and offers "Check exact match operation", which reads
`GET /api/paypal/currency-match/operations`: a `saved` receipt equal to the previewed result unlocks, `absent` releases the
lock and keeps the choice without replay, anything else stays locked. The category save works the same way against
`/api/paypal/native-purchases/operations`.

**Session and storage.** Choices, previews, category drafts and the open purchase live in module-level session stores
(`frontend/src/features/review/matching/`), so they survive moving between pages. A full page reload clears them by design.
Nothing financial is written to browser storage.

**Read-only addition for native charges.** Native-account charges have no transaction record, so `/api/transactions/source`
cannot show them. `GET /api/imports/source?import_id&source_row` (`Ledger.import_source`) reads one retained row without
writing; the charge card uses it for the description and the existing original-row viewer. One new Python HTTP test covers
it. No other backend change.

**Verification (fictional data only).**
- `frontend/tests/currency-matching.test.ts`: contracts, sentences, store preview/confirm/lost-reply/absent/409/stale-reply
  and category recovery.
- `frontend/tests/browser/paypal-matching.spec.ts`: a production-asset backend per test. Both import orders, zero, multiple
  and protected cases, out-of-limit choice, USD own-currency match, later imports (invalidating and auto-matching), restore
  invalidation, both lost-reply outcomes for match and category, drafts and the open purchase across navigation, restart,
  Notifications, keyboard, 44px targets, bounded scrolling, 320/768/1440px, 200% zoom and light/dark with screenshots in
  `frontend/test-results/*/fictional-matching-*.png`.
- `frontend/tests/browser/paypal-ui.spec.ts` "read-only across restart" needed a new fixture. Since 8.2 a lone USD purchase is a
  recognised native purchase, not an unresolved group. The test now sends the purchase with a CAD bank-deposit row and no
  conversion, which stays unresolved until the later export adds the conversion rows. Its assertions about read-only
  inspection and restart are unchanged; its row counts reflect the now retained funding rows.

**Limits.** No unmatch exists (see 8.6). The consent checkbox for a protected earlier decision appears only while the chosen
charge is on the page shown; a charge on another page is still checked by the server at preview time and blocked with its
reason if consent is missing. The original-row viewer cannot open a native charge's row without the new read-only endpoint
above. Reports and the Overview coverage note are unchanged: missing CAD is never counted as zero.

## 8.10 — Integration gate

Run on fictional workspaces only. No real network call, private data, private deployment or private reprocessing was used.

**Gate results.**
- `npm test`: 598 Python tests (including the holiday-feed, migration and lookup-policy tests added with the official-calendar revision) and nine JavaScript tests pass.
- `node --check web/app.js`, `npm run spec:validate` (strict) and `git diff --check`: clean.
- `frontend/`: 245 unit tests pass; lint, typecheck and production build are clean (the build prints only a chunk-size advisory).
- `frontend/` Playwright against production assets: 270 of 270 pass. Root legacy Playwright suite: 37 of 37 pass.

**Coverage map for the 8.10 list.**
- Offline cached rates, provider changes and fallback dates: `tests/test_exchange_rates.py` (failed refresh keeps a usable cache, revisions keep referenced observations, local lookup is read-only) and `tests/test_exchange_rates_http.py`.
- Populated migration and recovery: `tests/test_currency_schema.py` (populated schema-13 upgrade, backup restore, injected failure rollback and retry, with actual and prorated reports compared).
- Receipts, restart and rollback of matching: `tests/test_currency_matching.py`.
- Cross-workflow preservation: new `tests/test_currency_integration.py`. In both import orders (PayPal USD first, Amex CAD charge first) it runs automatic matching beside an existing Transfer pair, a categorized expense and a reimbursement allocation. It checks that those transaction rows and allocation rows are byte-for-byte unchanged, that the report total rises by exactly the matched CAD charge once on both bases, then that a backup snapshot reopens with identical reports, match rows and relationship tables, `integrity_check` ok and no foreign-key violations.
- Browser journeys: `paypal-matching.spec.ts`, `account-rules.spec.ts`, `transfer-flows.spec.ts`, `backup-journeys.spec.ts`.

**Screenshot review (fictional artifacts in `frontend/test-results/`).** Account rules at 320, 768 and 1440px in both themes, and PayPal matching review at 320, 768, 1440px, 768px at 200% and Notifications at 320 and 1440px: no overflow, overlap or unreadable contrast in the new screens, and focus rings are visible. Two notes, neither changed:
- The `account-rules-zoom-200.png` test applies CSS `zoom` to a 640px window, so the `sm` breakpoint stays active and the fields show two clipped columns. A real 200% browser zoom of that window is a 320px layout, which is the single column seen in `account-rules-*-320.png`. The test's assertions pass, but the artifact does not prove real zoom. Check with real browser zoom during manual acceptance.
- Native `select` options ("Round half up (0.5 cents rounds to the next cent)") clip at 320px. Selected text is still readable in the open list. Existing Imports copy ("Choose a local statement. No data leaves th...") also clips at 320px; it is outside section 8.

**Remaining gates (not closed by this run).**
- Manual acceptance of the replacement frontend, including real OS or browser 200% zoom and screen-reader review (0.12, 0.13).
- Default frontend cutover.
- Private deployment and any private-ledger migration (schema 15).
- The holiday feed covers only upcoming holidays, so dates after the latest rate are checked against holidays fetched so far; past closures are explained by the published rate series itself. Tests use mocked providers and a fictional feed only; the first online refresh has not been run.
- Reprocessing private PayPal records, importing private foreign-currency statements and setting real account conversion rules are user-initiated actions.
- USD purchases matched to a USD card keep "CAD value unavailable" until PayPal's own conversion or a CAD charge supplies a value. Reports mark them incomplete.
