# Primitives catalog

The building blocks of the app. Before adding or changing code, find the primitive that already does the job and reuse it; read its ADRs before changing its behaviour. A PR that adds or reshapes a primitive, or writes or supersedes an ADR, updates this file in the same PR. `npm run check` fails when an `adrs` entry names a record that does not exist.

## Backend (`money/`)

- **Schema and migrations**: `money/schema.py`. Versioned SQLite schema; every change is one atomic migration. adrs: [0013]
- **Answer journal**: `money/answer_journal.py`. Append-only owner answers, undo rows, once-only baselines and effective-answer readers; nothing writes to it yet. adrs: [0010, 0013]
- **Ledger**: `money/ledger.py`, `money/tabular.py`. CSV/TSV preview and commit, retained raw rows, review fields, report totals in signed CAD cents. adrs: [0002, 0004, 0005]
- **Accounts**: `money/accounts.py`. Stable account IDs and creation receipts. adrs: [0010]
- **HTTP adapter**: `money/server.py`. Loopback-only transport validation and routing; delegates every financial rule. adrs: [0001, 0002]
- **Normalization**: `money/normalization.py`. Deterministic, versioned description variants. adrs: [0005]
- **Categorization pipeline**: `money/categorization.py`, `money/categorization_jobs.py`. Staged proposals, grouped review, acceptance. adrs: [0006, 0010]
- **Merchant rules and lifecycle**: `money/merchant_rules.py`, `money/rule_lifecycle.py`, `money/rule_inspection.py`. Confirmed user knowledge, retirement and read-only evidence. adrs: [0006, 0010]
- **Merchant decision adapter**: `money/merchant_decision.py`. Loopback model call that returns accept, reject or uncertain. adrs: [0006, 0007]
- **Merchant index**: `money/merchant_index.py`, `money/merchant_matching.py`, `scripts/build_*`. Replaceable public merchant search. adrs: [0008]
- **Merchant evaluation**: `money/merchant_review.py`, `money/merchant_eval_prep.py`, `money/retrieval_eval.py`. Sample-only labelling and metrics, isolated from the ledger. adrs: [0006]
- **Transfers**: `money/transfers.py`. Possible-transfer intent and exact owned-account pairing. adrs: [0004]
- **PayPal interpretation**: `money/paypal.py`, `money/paypal_native.py`, `money/paypal_native_review.py`, `money/paypal_reprocessing.py`, `money/paypal_reconciliation.py`. Versioned reading of PayPal exports and reconciliation with bank charges. adrs: [0004, 0005, 0010]
- **Currency evidence and matching**: `money/currency_storage.py`, `money/native_imports.py`, `money/conversion_rules.py`, `money/currency_candidates.py`, `money/currency_matching.py`. Native amounts kept apart from CAD, expected-charge matching. adrs: [0004, 0010]
- **Exchange rates**: `money/exchange_rates.py`. Bulk public series, local lookup. adrs: [0001, 0009]
- **Reporting**: `money/reporting.py`. Snapshot-bound signed contributions behind Overview and drill-down. adrs: [0002, 0004]
- **Planning and recurring**: `money/planning.py`, `money/recurring.py`. Budget targets, group plans, offsets and confirmed obligations. adrs: [0004, 0010]
- **Backup and restore**: `money/backup.py`. Verified snapshots and staged restore. adrs: [0013, 0014]

## Frontend (`frontend/src/`)

- **Shell and routing**: `app/`. Navigation, route aliases, workspace boundary. adrs: [0003, 0012]
- **Features**: `features/<name>/`. One folder per screen with its own hooks and state. adrs: [0012]
- **UI primitives**: `components/ui/`. shadcn components; add new ones with the shadcn CLI instead of writing overlays by hand. adrs: [0003]
- **Shared components**: `components/shared/`. Components used by more than one feature, such as `ScrollRegion` and `OriginalSourceRow`. adrs: [0012]
- **API boundary**: `lib/api/`. Typed route clients and response contracts; no mutation retries. adrs: [0010, 0011]
- **Drafts and write locks**: `lib/state/`. Identity-keyed drafts and ledger write locks in app memory. adrs: [0010, 0011]
- **Money formatting**: `lib/money/`. Integer-cent CAD formatting. adrs: [0004]

## Legacy

- **Original page**: `web/`. Dependency-free frontend kept until cutover is approved; do not add features here. adrs: [0003]
