## Context

Decisions are recorded in GitHub issues 1–5. Single-person, desktop-local, CAD accounts. Scotiabank, Amex and Wealthsimple are initial sources. The first slice deliberately establishes trustworthy data handling before automatic categorization. Python 3.11+ and SQLite minimize runtime setup; no model or PDF dependency is selected yet.

## Goals / Non-Goals

Goals: exact money, retained provenance, reviewable import, clear regular spending, a replaceable local inference path, and explicit target behavior for later slices.
Non-goals: bank login/scraping, cloud inference, tax calculation, investment performance analytics, detailed trip itinerary planning, and implementing all proposed requirements in this PR.

## Decisions

1. Domain logic is in money/ledger.py; HTTP is an adapter in money/server.py; static HTML/JS has no external dependencies. SQLite is the source of truth. A single local server serializes writes. Heavy model/PDF jobs will need a bounded local worker in a later slice.
2. Signed cash movement is stored as integer CAD cents. Raw imports retain original text and mapping. Current normalized fields: account, date, description, amount, source row; editable fields: kind, category, irregular, group. Future trade parsing will extract security, quantity, price, fees and identifiers while preserving raw fields.
3. Preview is read-only, server-side, expires after 15 minutes, and holds at most ten pending previews. Commit validates selected indices and writes one atomic batch. Exact account/file replay is blocked. Matches on account/date/description/amount are candidates, not proven duplicates. All same-file identical rows are preserved. Skipping a row finalizes that file; a later distinct export is required to recover omitted rows in this first slice. An import rollback/reopen flow is future work.
4. New transactions are unreviewed and excluded from reported spending until typed as Expense. This is intentionally a manual foundation, not the promised final automation. Category and regularity are independent. Reports carry unreviewed counts.
5. Future inference accepts versioned transaction context, candidate category IDs, approved examples and model configuration; returns category scores and abstention. Explicit rules and overrides take precedence. Validate thresholds using merchant-disjoint/time-separated confirmed data to reduce leakage. Report precision, coverage, sample size and resource use. A score alone is not an accuracy claim. Exact model and numerical gate remain evaluation decisions.
6. Future entities: merchant rules, classification decisions, transfer pairs, contribution events, payroll profiles, reimbursement allocations, irregular groups with planned amount/start year/completion, recurring obligations with billing periods, and monthly budget targets. Foreign keys and allocation constraints must prevent orphaned/double-counted relationships. Corrections invalidate derived reports transactionally.
7. Refund links reduce original expense/category/month. Regular-only excludes irregular expenses. All-actual uses payment dates; all-prorated replaces group actuals with annual allocations. Before trip completion base=max(plan, net actual); after completion base=net actual. Allocate known net actual category totals and any positive planning remainder separately. Negative net expense handling requires review rather than inventing negative planned reserves. Annual bills allocate to 12 billing months; trips to 12 start-year calendar months. Remainder cents go to earliest months. There is no separate cash-flow dashboard.
8. Actual remaining money is net deposits less confirmed external savings and all expenses on the selected basis. Regular-only is an analysis filter, not a claim that irregular commitments do not exist. Planned capacity must be labeled and must not mix gross salary with take-home deposits.
9. First slice is loopback-only and rejects invalid Host, cross-site requests, and writes without same-origin JSON. Browser output uses textContent for imported values. No third-party scripts, remote calls, financial logs, or telemetry. SQLite is not encrypted by this app; desktop account and disk protection apply. Runtime data is gitignored. Backup: stop app, copy database; restoration is tested by reopening the copy. Later export/backup UI should preserve provenance and version compatibility.

## User flows

Import: choose file/account → select headers, date format and sign convention → preview dates/amounts/duplicates → commit selected rows → review type/category/regularity/group → inspect actual totals. Defaults are explicit, not claimed bank adapters.
Later: exception review replaces routine manual work; reimbursements have a dedicated allocation UI; recurring payments separate Bills and Subscriptions; actual/prorated and regular/all are independent controls.

## Risks / Trade-offs

Generic delimited files are not verified bank adapters. PDF/OCR can invent or miss rows; require reconciliation and source references. Limited import history can mislead recurring detection. Model calibration can drift with merchant mix. Read-all reporting is acceptable for the initial 10,000-row-per-file foundation but pagination/indexed aggregate queries are needed before a large-history performance claim. UI is functional and accessible but not a final visual design.

## Migration Plan

Initial schema is created on startup; no existing app data exists. Before changing it in future versions, add explicit schema versioning and tested migrations plus backup. No existing repository files beyond README are replaced. Ship on a review branch; do not merge automatically.

## Open Questions

Validated source layouts and statement reconciliation fixtures; local decision-model choice and measured thresholds; PDF extraction dependency; large-history benchmarks; precise recurrence tolerances. These are tracked implementation/evaluation gates, not claims already proven by this foundation.
