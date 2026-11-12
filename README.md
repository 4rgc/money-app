# money-app

A local-only personal budgeting app for CAD accounts. **Working first slice:** CSV/TSV preview and import, duplicate review, transaction type/category editing, regular/irregular labels, optional group labels, and regular/all actual-spending totals by month and category. SQLite persists locally.

## Run

Requires Python 3.11+. No Python packages, cloud accounts or bank credentials needed.

```bash
python3 -m money.server
```

Open **http://127.0.0.1:8765**. Use that exact host; localhost is intentionally not an alias. Stop with Ctrl+C. Default data file: `data/money.db`. Alternative: `python3 -m money.server --db /your/private/path/money.db --port 8766`.

### Import and review

1. Export CSV/TSV with headers and one signed amount column. Set the account, exact column names, date format and expense sign convention. This is a generic importer, **not yet validated bank-specific support**.
2. Preview before committing. Errors identify invalid rows and block the entire preview. Maximum 2 MB / 10,000 rows per file; UTF-8 input.
3. Possible matches against existing transactions start unchecked. Identical purchases within the same file are retained. You can explicitly select a suspected duplicate when it is a real additional purchase. If another import for the account commits while you review, preview the file again.
4. Commit the selected rows. Exact file replay is blocked per account, even if only some rows were selected. To recover omitted rows in this early version, use a distinct export containing them and review overlaps. There is no import undo yet.
5. New rows are **Unreviewed** and excluded from spending totals. Select Expense, Income, Transfer, Investment or Contribution; enter category, irregular flag and optional group; save. Trades and contributions remain stored without counting as expenses. If another tab changed the same transaction, load the saved values before reapplying your edit.
6. The dashboard defaults to regular spending, actual basis. Pick a month or leave blank for all dates. Include irregular to see all reviewed expenses. Totals with unreviewed transactions are labeled incomplete and link to the review list. Reports also flag skipped rows for the selected period and older imports whose coverage could not be checked. A failed refresh identifies the last loaded period and filters.

Try `examples/sample.csv` with default headers and negative expense amounts. All records are fictional. Date, description and amount must be valid; zero values are retained. Optional extra columns remain preserved in raw source text but are not yet extracted into structured trade fields.

## Product plan and current limits

The complete target requirements and phased checklist are in [the OpenSpec change](openspec/changes/build-budget-tracker/proposal.md), with [design](openspec/changes/build-budget-tracker/design.md) and [tasks](openspec/changes/build-budget-tracker/tasks.md). User decisions are in the [wayfinder map](https://github.com/4rgc/money-app/issues/1).

**Not implemented yet:** automatic categorization/merchant rules/local model, PDF extraction, verified bank adapters, reusable mappings, transfer matching, structured trade parsing, payroll inputs, reimbursement linking, proration/plans, subscriptions, budget targets and trend charts. This foundation does not yet automate the user's categorization work. The reports currently show actual reviewed expenses only.

## Privacy and backup

Everything runs on your desktop. No external assets, API calls, telemetry or bank logins. The app binds only to loopback and rejects cross-origin writes. It is not designed for public hosting or multi-user use. Data is not application-encrypted; protect your desktop account and disk. Source files and financial data must never enter this repository.

To back up: stop the app and copy the database (`data/money.db` by default, or the path supplied with `--db`) to a private location outside the checkout. To restore: stop the app, keep a copy of the existing database, replace it with the backup and restart. Restoring a copied database is covered by tests, including saved categories and review flags. Store private exports and custom databases outside the checkout or under the ignored `data/` directory.

## Development and OpenSpec

Node/npm are used for OpenSpec and the development tests. The app runs with Python alone.

```bash
npm ci
npm test
node --check web/app.js
npm run spec:validate
npm run spec:status
```

Run the browser suite with `npx playwright install --with-deps --only-shell chromium` once, then `npm run test:browser`. CI runs the suite on Chromium with two workers. Each test gets its own temporary database and local server. For a scenario that starts with existing data, use the browser fixture’s `seed` option to supply an object with a `batches` array of fictional statements and review decisions. The fixture seeds through the app API, and the test drives the browser.

Codex and Claude OpenSpec workflows are included. Matt Pocock's 27 active engineering/productivity skills are vendored for Codex and linked for Claude. Source revision and file hashes: `docs/agents/matt-pocock-source.json`; license alongside it. They are repository-local skills, not installed into your personal ChatGPT skill collection. Experimental/out-of-scope upstream skills are excluded. Update deliberately from the upstream repository, retaining provenance and license; do not install a second plugin copy for the same agent.
