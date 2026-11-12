## 1. Foundation

- [x] 1.1 Initialize pinned OpenSpec tooling and Codex/Claude workflows.
- [x] 1.2 Vendor active Matt Pocock skills with provenance, license and repository configuration.
- [x] 1.3 Implement local SQLite import preview and atomic selected-row commit with integer CAD amounts.
- [x] 1.4 Implement exact replay prevention and reviewable overlap detection.
- [x] 1.5 Implement manual type/category/regularity/group review and regular/all actual summaries.
- [x] 1.6 Add loopback web UI, same-origin request checks and runtime-data exclusions.
- [x] 1.7 Complete regression, HTTP and strict OpenSpec validation.
- [x] 1.8 Add automated Chromium tests for statement import, duplicate review and cross-tab saves.
- [ ] 1.9 Complete visual validation on a desktop.

## 2. Bank ingestion (after foundation)

- [ ] 2.1 Obtain sanitized Scotiabank, Amex and Wealthsimple fixtures; validate account/date/sign/ID semantics.
- [ ] 2.2 Persist reusable mappings and add versioned bank adapters, including separate debit/credit columns.
- [ ] 2.3 Extract and retain structured investment trade fields, statement balances and reconciliation evidence.
- [ ] 2.4 Add local PDF extraction with page provenance, reconciliation and explicit exception UI.
- [ ] 2.5 Add import rollback/reopen, pending-to-posted matching and scalable pagination.

## 3. Trustworthy categorization (after normalized imports)

- [ ] 3.1 Add explicit merchant rules, always-review and remember-for-merchant controls.
- [ ] 3.2 Evaluate local decision-model candidates against desktop constraints; do not select from size claims alone.
- [ ] 3.3 Add replaceable inference adapter, calibrated threshold gates and abstention.
- [ ] 3.4 Add held-out evaluation, confidence/coverage reporting, protected manual overrides and historical-change previews.

## 4. Accounting and planning

- [ ] 4.1 Add gross/payroll RRSP profiles and confirmed salary-deposit reconciliation.
- [ ] 4.2 Pair transfers, identify TFSA contributions once and preserve trades outside consumption totals.
- [ ] 4.3 Add refund/reimbursement allocation UI with partial linking/unlinking and original-month attribution.
- [ ] 4.4 Add irregular group plan/start-year/completion and exact-cent annual proration.
- [ ] 4.5 Add regular annual bills over billing periods and prevent overlap/double-counting of allocations.

## 5. Reports and recurring payments

- [ ] 5.1 Add category/month trends, drill-down and independent regular/all, actual/prorated filters.
- [ ] 5.2 Add optional category targets and clearly labeled planned/actual remaining money.
- [ ] 5.3 Add recurring detection, Bills/Subscriptions, manual corrections and incomplete-coverage handling.
- [ ] 5.4 Add backup/restore UI, schema migrations and large-history performance checks.
- [ ] 5.5 Verify all requirement scenarios end to end before archiving this change.
