# Dashboard, planning and recovery verification

Status: working-source expansion implemented and its automated delivery gate
passed. This is not deployment, private migration or default-frontend
acceptance. Requirements remain in
[`build-budget-tracker`](../openspec/changes/build-budget-tracker/tasks.md).

## Financial behavior

- Overview requires a month and independently selects regular/all spending and
  actual/prorated attribution. Signed category contributions and explicitly
  unallocated plans reconcile to the displayed total. Refund-only and zero-net
  categories remain inspectable.
- Trends contain twelve calendar months. Unobserved months are unknown, not
  verified zero. Calendar coverage remains unverified and comparisons provisional.
  Contribution pages are bounded and reject a changed report snapshot.
- Budget targets are optional nonnegative cents; blank and zero differ. Planned
  net income is nullable. Planned capacity and category target variance are not
  actual cash. Copying an earlier plan requires explicit draft adoption and
  revision-checked Save.
- Recurring suggestions require conservative exact-scope calendar evidence and
  explicit confirmation. End dates and effective price history preserve earlier
  forecasts; month-end/leap-day anchors recover after shorter months. An actual
  charge replaces one forecast occurrence, not another booked transaction.
- Overview's upcoming list uses today through three calendar months, independently
  of the spending month. Budgets forecasts use their selected budget month.
  Obligation, suggestion and occurrence lists paginate independently.
- Explicit allocations inherit the original expense's month/category/regularity/
  group. Partial residuals retain an explicit classification. Linked originals
  remain available outside the current candidate page.
- Group and annual prorated contributions replace their actual contributions.
  Group rounding allocates the total schedule first, preserving every signed
  source/category annual total. Unallocated plan remainder shares that schedule;
  it has no invented purchase, merchant or category. Negative net bases/categories
  require review rather than fabricated planned reserves.
- Planning writes use revision checks and persisted exact-operation receipts.
  Unknown replies require reconciliation without automatic replay. Drafts stay
  in session memory, not persistent financial browser storage.

## Recovery boundary

The browser downloads a verified SQLite snapshot, including committed WAL data.
Packages contain unencrypted private financial records and must stay outside git.
The optional merchant-label workspace and unchanged prepared CSV are excluded;
back up that matched pair separately.

Restore validates a bounded package in private staging, migrates supported older
schemas there and binds confirmation to the current workspace/data fingerprint.
The owning server checks worker exit, takes a verified recovery copy, closes its
connections and atomically replaces the ledger. Exact-operation status survives
replacement; other tabs' old workspace writes conflict.

Packages are limited to **64 MiB**. Cooperating server ownership and SQLite writer
locks are checked; uncooperative external readers cannot be proven absent. No
unrelated process is stopped. Failure after replacement preserves recovery
evidence and remains uncertain rather than automatically rolling back.

## Evidence

Parent independently reran all 400 Python and nine root JavaScript tests plus
37 legacy browser journeys successfully at the stable integration checkpoint.
Logs: `/tmp/opencode/money-domain-parent-backend.log` and
`/tmp/opencode/money-domain-parent-legacy.log`.
Parent also verified 500 seeded signed
allocation cases: every source conserves cents, monthly group totals match the
total allocation schedule and input order does not change the result.

| Area | Regression evidence |
| --- | --- |
| Signed reports, coverage, category series, targets and group rounding | `tests/test_reporting.py` |
| 10,000 fictional rows, bounded queries/pages/response size, all-page conservation and stale snapshots | `tests/test_reporting_history.py` |
| Budget CAS/copy, allocation limits/protected edits/pagination and populated migration rollback | `tests/test_planning.py` |
| Detection, end dates, effective prices, calendar anchors, actual matching and forecast pagination | `tests/test_recurring.py` |
| Manifest/schema/integrity checks, quiescence, stale preview, failure and recovery | `tests/test_backup.py`, `tests/test_backup_http.py` |
| Committed WAL records and source immutability | `tests/test_backup_wal.py` |
| HTTP contracts and security | `tests/test_reporting_http.py` |

The frontend passes 192 unit tests, lint and production typecheck/build.
The complete browser suite against immutable
`/tmp/opencode/money-dashboard-final-dist` passed **193/193 tests**, including
**41 new-domain journeys**. Log:
`/tmp/opencode/money-domain-final-browser-complete.log`.
This includes corrected monthly group totals, actual backup UI recovery without
replay, effective-price/end-date history, independent recurring pagination and
151-original reimbursement pagination with retained linked baselines.

Eight four-route craft cases passed and captured 32 fictional screenshots. Parent
inspected the final desktop Overview, 768px Budgets, 320px dark Recurring payments
and 200%-CSS-zoom Backup preview. The matched-pair review recovery notice is
visible. Actual OS zoom and screen-reader acceptance are not established.

Owned browser files pass scoped ESLint and strict TypeScript. An optional broader
standalone browser-fixture typecheck including `bounded-lists.spec.ts` reports
`merchant-review-fixtures.ts:31` (TS2769): optional `Place.locality` is not assignable
to the fixture's inferred required string. That fixture was not changed by this
expansion. The configured production TypeScript build and complete browser runtime
suite pass. Production build also emits a non-failing large-bundle warning.

Reproduce backend checks with `npm test`; retain `npm run test:browser`,
`node --check web/app.js`, `npm run spec:validate` and `git diff --check`.
Frontend checks run from `frontend/`: `npm test`, `npm run lint`, `npm run build`
and Playwright against an isolated fictional server using the selected built
asset directory.

## Remaining gates

After the automated gate, the user explicitly authorized backup and activation on
the existing real-data preview for manual verification. Its owner was stopped,
a private backup verified, migration rehearsed in staging, and schema 8→11
activated with the frozen final assets. Local comparisons confirmed all previous
stored fields and regular/all spending totals were preserved. Detailed baselines
remain private outside git. This is preview activation, not default frontend
cutover or final manual acceptance.

- Actual OS zoom, screen-reader checks and explicit user usability acceptance
  remain open; CSS zoom and automated craft checks do not replace them.
- Representative bank/PDF/trade qualification and held-out categorization
  qualification are not established by fictional tests.
- Registered payroll/TFSA/RRSP work is a scaffolded follow-on, not delivered here.
- Unrelated deployments, default cutover, commit and push remain unperformed;
  passing verification alone does not authorize them.
