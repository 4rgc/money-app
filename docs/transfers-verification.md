# Transfer verification

**Status: Transfer checks verified locally and in the approved preview.** The schema 7 preview at `http://127.0.0.1:43119/` was upgraded to schema 8 on 2026-11-24 with explicit authorization. This does not authorize default frontend cutover or any other private-ledger migration. Collision resolution remains open; whole-app acceptance and cutover remain pending.

## Target behavior

- `Transfer` means a possible account movement. It does not prove that the other account belongs to the user.
- An unpaired negative Transfer counts as an expense, defaulting to Other. An unpaired positive Transfer offsets expenses, defaults to Other, and is not income. The category remains editable.
- Only an exact opposite-signed CAD-cent amount in a different owned account can be paired as a `Personal transfer`. Paired legs are excluded from expense and income reports.
- The Review Transfers tab lists every unpaired Transfer. Editing its category does not remove its Transfer type or eligibility for later pairing.
- Pairing is attempted when a saved rule or accepted local categorization classifies a transaction as Transfer, or when the user confirms Transfer in Review. An unaccepted model proposal does not change a transaction or trigger pairing. New records must be checked against earlier unmatched records in either import order.
- Pair only a unique exact candidate. Do not choose arbitrarily when several candidates match. Collision handling remains open; do not add a mandatory extra reconciliation step without approval.
- Saved rules may reuse confirmed transaction types and categories, including Transfer, with existing learning consent and scope.
- Preserve previously confirmed Transfer decisions, raw records, and report totals during migration. Use the `Personal transfer` label only for verified pairs. Label old non-spending records `Previously confirmed transfer`; do not imply they were paired.

## Transfer checks

- [x] Schema 8 stores new Transfer intent as an expense kind with Transfer type and unpaired/paired status, plus a saved pair relation. Legacy Transfers retain legacy status and existing report treatment. Raw imported values do not change.
- [x] Exact-cent pairs require opposite signs and different account IDs. A paired transaction appears in only one pair.
- [x] New Transfers are excluded only after verified pairing. Previously confirmed legacy Transfers retain their prior non-spending treatment. Unpaired negative and positive Transfers affect expenses as specified; positive Transfers do not count as income.
- [x] Category edits preserve Transfer status and pairing eligibility. The Review Transfers tab lists all unpaired records.
- [x] A saved-rule classification, accepted local classification, and user confirmation each trigger pairing. An unaccepted model proposal does not write or pair.
- [x] Both sequential import orders pair a unique match. Multiple candidates do not produce an arbitrary pair or an unapproved mandatory action.
- [x] Category rules do not change transaction type or categorize income/non-expenses. Separately confirmed type rules respect scope and the original type baseline.
- [x] Learned type-rule rescan protects excluded unsaved group/purchase drafts while still reusing the rule on eligible off-page groups.
- [x] A populated fictional schema 7 database is migrated in an isolated test. Existing decisions, raw records, and report totals remain unchanged; no pair is fabricated for legacy records.
- [x] `GET /api/transfers` lists transaction records. Transfer edits check the expected review version and, for type changes, the expected raw kind. Pairing changes advance both legs' versions.
- [x] Type-rule reads, previews and updates enforce the same revision and baseline protections as category rules.

Evidence: `/tmp/opencode/money-transfers-delivery-backend.log` (285 Python and 9 legacy JavaScript tests), `/tmp/opencode/money-transfers-delivery-unit.log` (148 frontend unit tests), `/tmp/opencode/money-transfers-delivery-browser.log` (140 frontend browser tests), and `/tmp/opencode/money-transfers-delivery-legacy-browser.log` (37 legacy browser journeys). The populated schema 7 migration, reopen, backup/restore and injected-failure checks are in `tests/test_transfer_schema.py`. The tested build is `/tmp/opencode/money-transfers-delivery-dist`.

## Approved preview upgrade

The preview database passed SQLite integrity and foreign-key checks before and after migration. A private mode-0600 backup was made outside the repository and verified; fingerprints for all old tables matched. The migration ran atomically from a frozen source snapshot at schema version 8. All old column values matched the backup after migration, server startup and six browser reads. The new transfer-pair and type-rule tables were empty at migration; no legacy record was reclassified and no pair was fabricated.

Read-only monthly and all-date regular/all expense summaries matched the schema 7 backup exactly. Raw source, signed amounts, categories, types, decisions and rules were unchanged. The six browser screens and Transfers/Type Rules views loaded with non-read requests blocked and no external calls. No private transaction values or screenshots were recorded.

The old release assets remain available for rollback. A database rollback requires stopping the preview, preserving the newer database, restoring the schema 7 backup and using a compatible Python release; restoring assets alone does not roll back the database. The default-ledger server was not changed, and no other private database was upgraded.

## Scoped visual review

Ten fictional screenshots are in `/tmp/opencode/money-transfers-delivery-visuals/`: six queue views at 1440×900 desktop, 320×800 phone, and 768×900 with 200% CSS zoom, each in light and dark themes; plus four Type Rules detail and disable-preview views in both themes. The parent inspected the desktop queue, phone queue, zoomed queue, Type Rules details and buttons. This scoped review follows the existing calm green direction (ENERGY 1 / RHYTHM 1 / MOTION 1); no assets were added. Controls were checked with native focus, Tab and End, category input/save, cross-route recovery, both themes and a 44px save target. These scoped checks passed. Actual OS zoom, screen-reader review and whole-app usability acceptance remain pending.

## Verified refund offsets

The posted-month refund behavior in task 4.6 is verified. These checks do not verify Transfer pairing or the future refund-to-original allocation workflow.

- $1.00 expense plus $1.00 explicitly classified refund nets to $0.00.
- $1.00 expense plus $0.40 explicitly classified refund leaves $0.60.
- A refund posted in February offsets February; January remains unchanged without an allocation.
- A positive import is income until explicitly classified as an expense refund. The original positive source amount remains unchanged.

Evidence: `tests/test_refund_offsets.py` (2 tests) and `frontend/tests/browser/refund-offsets.spec.ts` (full 140-browser run).

Do not start the new code against another private schema 7 database without explicit authorization and a private pre-upgrade backup. The approved preview upgrade does not authorize other private-ledger migrations. Never include private financial values, database paths, or personal account details in this note.
