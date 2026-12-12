# Feature map

Every screen and API route, with how to seed fictional data and reach it through `node scripts/control.mjs`. Screens come from `frontend/src/app/route.ts`; API paths come from `money/server.py`. `node scripts/control.mjs map --check` (part of `npm run check`) fails when either list and this file disagree.

Start every check with `control dev --fresh --seed`, which imports `examples/sample.csv` into the account `Fictional checking`. Never point the control script at `data/`.

## Screens

### #overview

Net spending, monthly trend, categories, merchants, upcoming obligations and budget comparison for one month. Seed: `control seed`, then open month `2026-11`. Reach: `control browse --path '#overview'`. Check: `control request GET '/api/dashboard?month=2026-11&all=0&basis=actual' --contains total_cents`.

### #budgets

Monthly category targets and planned income. Seed: none needed; a month without a plan shows the empty state. Reach: `control browse --path '#budgets'`. Check: `control request GET '/api/budgets?month=2026-11' --contains revision`.

### #recurring

Confirmed bills and subscriptions, suggestions and forecasts. Seed: three consecutive months of one merchant are needed for a suggestion; the sample has one month, so expect no suggestions. Reach: `control browse --path '#recurring'`. Check: `control request GET '/api/recurring?month=2026-11' --contains subscriptions`.

### #backup

Verified backup download and staged restore. Seed: `control seed`. Reach: `control browse --path '#backup'`. Check: `control request POST /api/backups --data '{}' --contains token`.

### #paypal-reconciliation

PayPal groups, problems and reconciliation previews. Seed: run `control execute --code-file frontend/tests/support/seed_legacy_paypal.py`. Reach: `control browse --path '#paypal-reconciliation'`. Check: `control request GET /api/paypal/problems`.

### #inbox

Read-only questions derived from the ledger, sorted by impact, with the open count on the Inbox link. Two kinds exist so far: category questions for PayPal purchases and "We couldn't read this PayPal activity" for unreadable PayPal groups (read-only; the answers come later). Seed: run `control execute --code-file frontend/tests/support/seed_inbox.py`. Reach: `control browse --path '#inbox'`. Check: `control request GET /api/inbox --contains questions`.

### #review

Categorization queue for the ledger or prepared samples. Seed: `control seed`, then `control request POST /api/categorization/start --data '{"source":"ledger"}'`; without a local model running, groups wait in review. Reach: `control browse --path '#review'`. Check: `control request GET /api/categorization/info --contains sources`.

### #transactions

Transaction list with original source rows. Seed: `control seed`. Reach: `control browse --path '#transactions'`. Check: `control request GET /api/transactions --contains Loblaws`.

### #imports

File, account and mapping setup, preview and commit. Seed: none; `control seed` exercises the same API. Reach: `control browse --path '#imports'`. Check: `control request GET /api/accounts`.

### #rules

Saved category and type rules, inspection, correction and deletion. Seed: `control seed` and confirm one review group with learning enabled. Reach: `control browse --path '#rules'`. Check: `control request GET /api/categorization/rules?source=ledger`.

### #merchant-review

Optional merchant-label evaluation over prepared samples, kept apart from the ledger. Seed: needs `--review-labels`, which `control dev` does not pass; the screen shows its unavailable state. Reach: `control browse --path '#merchant-review'`.

## API

Workspace and imports: `/api/workspace`, `/api/accounts`, `/api/accounts/creation`, `/api/preview`, `/api/commit`, `/api/imports/status`, `/api/imports/source`, `/api/currency/source/preview`, `/api/currency/source`.

Ledger and reports: `/api/inbox`, `/api/transactions`, `/api/transactions/source`, `/api/update`, `/api/transfers`, `/api/report`, `/api/summary`, `/api/dashboard`, `/api/dashboard/transactions`.

Categorization and rules: `/api/categorization/info`, `/api/categorization/start`, `/api/categorization/job`, `/api/categorization/groups`, `/api/categorization/transactions`, `/api/categorization/transaction-category`, `/api/categorization/approve`, `/api/categorization/rules`, `/api/categorization/rules/preview`, `/api/categorization/rules/update`, `/api/categorization/rules/transactions`, `/api/transaction-type-rules`, `/api/transaction-type-rules/preview`, `/api/transaction-type-rules/update`, `/api/transaction-type-rules/transactions`, `/api/merchant-rules`, `/api/merchant-rules/resolve`, `/api/merchants`, `/api/user-merchants`.

Merchant evaluation: `/api/merchant-review`, `/api/merchant-review/info`, `/api/merchant-review/groups`, `/api/merchant-review/options`, `/api/merchant-review/decide`, `/api/merchant-review/export`.

Planning: `/api/budgets`, `/api/recurring`, `/api/plans/groups`, `/api/reimbursements`, `/api/planning/operations`.

PayPal and currency: `/api/paypal/groups`, `/api/paypal/problems`, `/api/paypal/reconciliation`, `/api/paypal/reconciliation/preview`, `/api/paypal/reconciliation/operations`, `/api/paypal/reprocess`, `/api/paypal/reprocess/preview`, `/api/paypal/native-purchases`, `/api/paypal/native-purchases/category`, `/api/paypal/native-purchases/operations`, `/api/paypal/currency-candidates`, `/api/paypal/currency-match`, `/api/paypal/currency-match/preview`, `/api/paypal/currency-match/operations`, `/api/accounts/conversion-rules`, `/api/accounts/expected-charge`, `/api/exchange-rates/status`, `/api/exchange-rates/refresh`.

Backup: `/api/backups`, `/api/backups/download`, `/api/backups/recovery`, `/api/restore/preview`, `/api/restore`, `/api/restore/status`.
