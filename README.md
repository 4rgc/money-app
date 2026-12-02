# money-app

A local-only personal budgeting app for CAD accounts. **Working first slice:** CSV/TSV preview and import, duplicate review, transaction type/category editing, regular/irregular labels, optional group labels, and regular/all actual-spending totals by month and category. SQLite persists locally.

The opt-in replacement frontend also implements dashboards, future budgets,
recurring payments, allocation editing and browser backup/restore. Its automated
integration gate passes; user acceptance remains open. **Default cutover and other
private deployments remain on hold.** The separately authorized preview at
**http://127.0.0.1:43119** now runs the verified reconciliation release at schema
13 after a private backup and staged upgrade. Existing records and spending
contributions were preserved; no import, reprocessing or reconciliation was run.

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
5. Non-zero rows receive an editable type from the selected sign convention: charges default to **Expense**, opposite-sign amounts to **Income**, and zero amounts remain **Unreviewed**. Review and correct transfers, trades, contributions, refunds and other exceptions; enter category, irregular flag and optional group; save. Trades and contributions remain stored without counting as expenses. If another tab changed the same transaction, load the saved values before reapplying your edit.
6. The dashboard defaults to regular spending, actual basis. Pick a month or leave blank for all dates. Include irregular to see all reviewed expenses. Totals with unreviewed transactions are labeled incomplete and link to the review list. Reports also flag skipped rows for the selected period and older imports whose coverage could not be checked. A failed refresh identifies the last loaded period and filters.

Try `examples/sample.csv` with default headers and negative expense amounts. All records are fictional. Date, description and amount must be valid; zero values are retained. Optional extra columns remain preserved in raw source text but are not yet extracted into structured trade fields.

### Split transactions by region with the local model

The standalone splitter preserves every source column and sends only selected description/location fields to the loopback Intern-Decision model:

```bash
python3 scripts/split_transactions_by_region.py /path/to/transactions.csv \
  --text-column Description \
  --text-column "Sub Description"
```

Without `--text-column`, common description, merchant, payee, location and notes headers are detected automatically. By default, selected `Location`, `Merchant Location`, `City`, `Country`, and `Sub Description` fields are scored first as location evidence. You can choose location fields explicitly with repeated `--location-column` options; each must also be selected with `--text-column`. A confident location-first result is used directly; an uncertain result retries with all selected evidence. `region_evidence` records whether the result came from location fields, combined fields, or no usable text. The model prioritizes explicit purchase locations, including for unfamiliar or romanized merchants; common alternate romanizations of Japanese ward names are considered, but a `-ku` ending alone is not location evidence. Payment annotations such as `(Apple Pay)` do not change the location. Conflicting or insufficient evidence should be reviewed. Results are written beside the input under `<input-name>-by-region/` as `canada.csv`, `japan.csv`, `neither.csv` and `review.csv`; existing outputs are not replaced unless `--overwrite` is supplied. The default endpoint is llama-swap's `http://127.0.0.1:9292/v1/completions`; override it with `--endpoint` if needed. Candidate log probabilities use the published Intern-Decision-4B temperature (1.9924182353655278); the default threshold is 0.60. This is a routing aid, not a measured accuracy guarantee.

### Search saved rules

In the replacement **Rules** screen, **Search rules** filters merchant names, saved descriptions, categories and account scopes. Search ignores case and full-width variants; every word must match somewhere in the saved evidence. Clear search restores the list. A selected rule and its unsaved edits remain open even when filtered out. Ledger and prepared-sample queries are kept separately in the current session.

Working source also offers separate **Currently classified by this rule** and
**Matches current scope** views for category/type rules. Matching alone does not
prove application or allow overwriting protected decisions. Inspect signed CAD
amounts and original source rows before using **Preview rule deletion**. Deletion
requires explicit confirmation and differs from Pause/Disable: it removes normal
visibility and future reuse while retaining audit history. A lost reply stays
locked until **Check exact deletion operation** verifies its receipt; deletion
is never replayed automatically. These follow-up controls are available in the
separately approved schema-13 preview release.

### PayPal follow-up (preview release)

Regular-account descriptions containing literal `paypal`, ignoring case, can
propose **PayPal transfer** without the model. Explicit acceptance and optional
learning consent remain required; protected decisions and confirmed rules take
precedence. This is not a category or a confirmed funding match.

Working source also provides **Preview retained-evidence
re-evaluation** from a retained group's inspector. Review its policy and projected
effects, then explicitly confirm. Missing CAD evidence remains unresolved; browsing
does not dismiss notifications. If a reply is lost, use **Check exact re-evaluation
operation**, including after navigation, rather than resubmitting. The release
upgrade does not itself reprocess retained groups; confirmation remains explicit.
See [PayPal verification and recovery](docs/paypal-verification.md) for supported
roles, exact CAD evidence requirements and the deployment boundary.
The [final follow-up verification](docs/rules-paypal-followup-verification.md)
records the completed fictional-data gate and remaining manual/source limits.

### Reconcile older categorized bank PayPal charges

The temporary **PayPal reconciliation** page (`#paypal-reconciliation`) handles
an existing bank Expense/category decision and its imported PayPal purchase.
It is available in the approved preview release. Refresh old tabs before use;
the upgrade invalidated their previous workspace identity.

1. If the PayPal lifecycle is still unsupported, inspect Notifications and preview
   retained-evidence re-evaluation first. Missing CAD evidence cannot be guessed.
2. Reload reconciliation inventory and inspect a bank charge. Missing, tied,
   already-used or linked funding remains explained rather than forced.
   Inspect scrolls to **Review this correction** and moves keyboard focus there,
   including after the inventory resizes.
3. Preview the bank and merchant correction. Check original rows, dates, category,
   regularity/group and the two records' before/after all-date actual spending.
4. Separately opt into exact future bank-type and PayPal merchant-category reuse
   if wanted. The preview lists the scopes; broad useful rules are not deleted.
5. Explicitly confirm. The bank retains its metadata but becomes excluded matched
   funding; the PayPal purchase supplies spending once with the confirmed category.
   Protected bank decisions require specific consent. Conflicting protected merchant
   decisions and allocation/recurrence links require separate resolution.

Future **exact matches** can reuse the consented knowledge in either import order
without this page. One-off corrections learn nothing; changed descriptions,
ambiguous/missing evidence and protected exceptions may still need review.
Regularity and group are carried to this purchase, not learned for future imports.
A lost reply stays globally locked across navigation until **Check exact
reconciliation operation** verifies the submitted receipt. Never resubmit an
unknown write. See [reconciliation verification](docs/paypal-reconciliation-verification.md).

### Local automatic categorization

The **Automatic categorization** section runs the configured local model over imported transactions or, optionally, a prepared descriptions-only sample CSV. Canonical spending categories are Dining, Home, Health, Entertainment, Groceries, Transportation, Shopping, Utilities and Other; Uncategorized remains a review state. It groups repeated descriptions, presents category and type suggestions, and keeps unresolved exceptions visible for review. Each ready card has its own **✓ Confirm this card** action. The checkbox on a card is only for bulk selection; “Select ready suggestions on this page” selects ready cards only. Confirm selected applies up to 100 selected groups, and selections can span pages. Exceptions remain visible but are not included in ready bulk selection. The **Reuse confirmed categories for matching descriptions** control is on by default for a new review; turn it off before confirming to make that confirmation one-off. Learning occurs only when you confirm, not by selecting the checkbox. The separate advanced exact-description option is off by default and applies only to imported transactions.

Confirmed rules can apply to matching pending expenses, and future imports can use saved rules. A fuzzy merchant match is only a review suggestion; it does not by itself confirm an identity or category. Use **Correct a saved categorization rule** to preview the affected counts before changing a category, disabling a rule, or excluding an alias. Manual decisions are protected. Sample-preview decisions and rules are isolated from the ledger and bound to the prepared source file's hash; they do not create transactions, transaction types, or ledger category rules. This remains a human-review workflow: model scores are uncalibrated, and neither retrieval quality nor categorization accuracy has been qualified. See [merchant decisions and current limits](docs/merchant-decisions.md) and [local evaluation preparation](docs/merchant-evaluation.md).

Categorization progress counts processed transactions (or sample rows); the Review queue counts groups. Repeated matching descriptions can share one group, so fewer groups does not mean transactions were skipped. “Ready” means a proposal is available, not confirmed; groups needing a decision still require manual review.

In the selected Review group, open **View N transactions** to inspect individual purchases before judging its category. Each page shows up to 20 purchases, newest imported date first, with exact signed CAD amounts and accounts. Open a purchase's **Original source row** for unchanged cells, including any retained time field. Imported dates are not verified purchase timestamps; times are not invented when absent. Browsing does not change drafts or decisions. Prepared samples have no ledger purchase list.

If purchases in one group need different categories, choose **Category for this transaction** and explicitly **Save category** on each purchase you want to correct. This saves a protected manual category for that transaction only, regardless of the group's learning toggle. It does not learn a rule, invoke the model or change the transaction's type, date, amount, regularity or group label. Saved purchases leave the pending group; **Confirm this group** then applies only to the remaining purchases. Existing group drafts require explicit rebase after membership changes, and unsaved individual category choices must be saved or discarded before confirming their group.

Individual drafts and save locks remain in memory across pagination and navigation. If a save acknowledgment is lost, group confirmation stays blocked until **Load saved category state** verifies that exact save; it is never automatically replayed. A failed queue refresh also keeps confirmation blocked until **Reload remaining group** succeeds. Cross-tab conflicts retain your choice for comparison; after loading saved state you can discard the conflicting correction or open Transactions to make a new edit.

Exact-versus-branch rule scope and optional local-place corroboration are operationally verified in the local preview environment with the current code and Places index. Existing saved rules remain exact-only unless explicitly broadened. To opt an existing rule in, open **Correct a saved categorization rule**, choose **Change exact/branch reuse scope**, select **Explicit whole-token branches**, then **Preview correction** and **Apply correction**. This previews affected history and protects manual decisions. For a new confirmation, the unchecked **Also reuse for explicit whole-token merchant branches** option is the separate consent; the exact-only default does not silently broaden old rules.

Optional local-place corroboration is read-only evidence, never a category source. Configure it independently of the label-review workflow with `--merchant-index /path/to/local-merchant-index.sqlite` when starting the app; `--review-labels` is not required for categorization. Missing index/place/location is unknown rather than a global gate; source-brand or location conflicts and ambiguous evidence remain for review. The place-corroboration preview was historically checked at schema v6; working source now includes subsequent migrations. Startup can migrate a database, so do not use an existing private ledger until the deployment hold is lifted and its owner, backup and restart are coordinated. Populated migration rollback/retry is covered by fictional regressions. See [merchant decisions and limits](docs/merchant-decisions.md). Provenance/cache/protected-correction task 3.9 is verified; merchant retrieval and unattended categorization qualification in 3.5 and 3.10 remain incomplete.

The local completion service defaults to `http://127.0.0.1:9292/v1/completions` and model `intern-decision-4b-q8`. Override with `--category-endpoint` and `--category-model` if using a different loopback service. Each request allows 30 seconds, including on-demand model loading, with at most two attempts. Use `--category-timeout` to adjust that deadline (greater than zero, maximum 60 seconds). A stopped job is not automatically restarted; after restoring the service, run categorization again. Existing proposals remain reviewable. To preview the prepared categorization examples, run `python3 -m money.server --categorization-samples data/categorization/samples.csv`. Prepared sample inputs are read-only; review approvals are stored separately and do not import rows into the ledger, set transaction types, or create merchant-identity gold labels.

#### Confirmed merchant-label review (opt-in)

This optional advanced diagnostic screen reviews grouped merchant-identity evidence from the prepared labels CSV. It does not edit transactions or categories and is not needed for automatic categorization. Start with private prepared labels and a separate review workspace; optionally supply a validated local merchant index for suggestions:

```bash
python3 -m money.server \
  --review-labels data/merchant-evaluation/review.csv \
  --review-db data/merchant-evaluation/review.sqlite \
  --merchant-index /path/to/local-merchant-index.sqlite
```

The index is optional; when absent or unreadable the screen says suggestions are unavailable and permits saving a known merchant name for later linkage (not retrieval gold) or marking the group uncertain. Search the local index by merchant name to find identities outside the initial suggestions; when the exact merchant/location is uncertain, skip rather than guess. Candidate suggestions are not gold labels, and none is selected in advance. Only explicitly selecting an exact local-index candidate creates retrieval gold. Decisions persist in the separate SQLite workspace; the prepared source CSV remains unchanged. You can finish review in the browser and tell the agent when you are done; it can export, split and evaluate locally. The download button is an optional CSV backup, not required, and pending/uncertain labels remain pending. Keep labels, workspace, index and exports local and outside version control. See [the local evaluation workflow](docs/merchant-evaluation.md). Browser review does not by itself complete task 3.5 or establish task 3.10 accuracy/calibration.

## Product plan and current limits

The complete target requirements and phased checklist are in [the OpenSpec change](openspec/changes/build-budget-tracker/proposal.md), with [design](openspec/changes/build-budget-tracker/design.md) and [tasks](openspec/changes/build-budget-tracker/tasks.md). User decisions are in the [wayfinder map](https://github.com/4rgc/money-app/issues/1).

Automatic categorization proposals and explicit bulk review are available, but have not been qualified against held-out labels; scores are uncalibrated and must not be interpreted as accuracy. Evaluated merchant retrieval, calibrated unattended-acceptance thresholds and gold labels remain incomplete. Representative bank qualification, reusable mappings, import rollback/reopen, PDF extraction and structured trade parsing remain incomplete. TFSA/RRSP and payroll planning are a scaffolded follow-on, not implemented.

The replacement frontend's expansion is implemented and automatically verified:

- **Overview:** explicit month, independent regular/all and actual/prorated scope, signed category/month trends and source-linked contribution pages. Calendar coverage stays unverified; comparisons are provisional.
- **Budgets:** optional regular category targets and optional planned net income for future months. Blank means untargeted; zero is an explicit target. Saved targets and forecasts do not create transactions or establish actual cash remaining.
- **Recurring payments:** separately confirmed Bills/Subscriptions and conservative evidence suggestions. Forecasts remain estimates, not spending; missing imports do not mean cancellation.
- **Allocations:** explicit refund/reimbursement links attribute linked portions to original expenses; group and annual schedules replace rather than add actual charges in prorated reports. Group monthly schedules conserve exact source/category totals and share rounding with any unallocated plan remainder.
- **Backup and restore:** local verified download and staged upload/preview, with explicit replacement confirmation, verified recovery copy and lost-reply reconciliation. The optional merchant-label workspace/source pair remains separate.

These features are available in the separately approved preview release. That
activation is not final usability acceptance or permission for default cutover
or another private deployment.

## Privacy and backup

Everything runs on your desktop. Categorization uses a configured loopback model endpoint; there is no remote fallback. The app binds only to loopback and rejects cross-origin writes. It is not designed for public hosting or multi-user use. Data is not application-encrypted; protect your desktop account and disk. Source files and financial data must never enter this repository.

For the existing release, stop its owning app before copying the database (`data/money.db` by default, or the path supplied with `--db`) to a private location outside the checkout. To restore offline, stop the owner, preserve the existing database and use a verified compatible backup; restarting newer source can migrate it. Never copy only a live SQLite main file and assume committed WAL records are included. The replacement frontend adds a browser snapshot/restore workflow verified with fictional integration tests; this does not authorize activating it against private data. Keep a separate pre-upgrade backup before an approved update. Store private exports and custom databases outside the checkout or under the ignored `data/` directory.

If opt-in merchant-label review is enabled, stop the app and back up `data/merchant-evaluation/review.sqlite` **together with the unchanged prepared `review.csv`**. The workspace verifies the source fingerprint on startup, so restoring only one of the pair can make prior review decisions unusable. The optional public merchant index is rebuildable and does not contain review decisions. The downloaded confirmed-labels CSV is an evaluation export, not a complete workspace backup; unlinked names and review provenance may not appear in it. Keep all of these files private and outside version control.

## Development and OpenSpec

Node/npm are used for OpenSpec, frontend builds and development tests. Python alone can serve the app, including an already-built frontend.

### Replacement frontend (under development)

The React frontend in `frontend/` is opt-in. The default remains the legacy UI until parity checks and explicit user usability acceptance authorize cutover; passing tests or design approval alone is not cutover approval.

Use the Node 24 LTS line selected by the root `.nvmrc` (`lts/lithium`); `frontend/package.json` requires Node `>=24.13.0 <25`. With nvm installed, run `nvm install` and `nvm use` from the repository root, then:

```bash
npm --prefix frontend ci
```

For connected development, start Python from the repository root in one terminal. **Choose a new, dedicated scratch database outside the checkout**, not the default ledger: Python startup can migrate an existing database. Use fictional data for development, screenshots and tests.

```bash
python3 -m money.server --db "$HOME/.local/share/money-app/frontend-scratch.db" --port 8766
```

In another terminal, configure the API origin explicitly to match that Python port:

```bash
MONEY_API_ORIGIN=http://127.0.0.1:8766 npm --prefix frontend run dev
```

Open the `127.0.0.1` development URL printed by Vite. `localhost` is unsupported; do not substitute it in the browser or API origin. No remote backend fallback is available.

For production-like verification, stop the scratch Python server above, build the assets, then serve them through Python instead:

```bash
npm --prefix frontend run build
python3 -m money.server --db "$HOME/.local/share/money-app/frontend-scratch.db" --port 8766 --web-root frontend/dist
```

Open `http://127.0.0.1:8766`. Serving the built assets requires no Node runtime. `npm --prefix frontend run preview` is **static-only**, with no connected API even when `MONEY_API_ORIGIN` is set; use Python-served assets or configured Vite development for working workflows.

Transactions can disclose stored original row cells and mapping read-only, including extra columns and original date/amount text. This reads retained database evidence, not the original file, and requires no new migration. Unparseable legacy evidence is reported unavailable rather than reconstructed.

#### Long data lists

The replacement frontend bounds long collections with a shared, focusable native scroll region. Long lists use the actual remaining viewport below their top edge, less a small reserved space for following content. Offscreen regions get a small fallback; short lists keep their natural height. This applies to lists and tables on Overview, Review, Transactions, Imports, Rules and Merchant identity evaluation, plus potentially large retained-source disclosures. Headings, filters, pagination and actions remain outside the collection region. Rows are not virtualized or discarded, the page body is not clipped, and selection, drafts and scroll position remain available during review. Observer feedback from resize, mutation and scroll updates is guarded to prevent height clamping. Combined tests pass across viewport heights of 800–1600px, at 768px width with 200% CSS zoom, in both OS themes, alongside the existing 320/768/1440px checks. Actual OS zoom, screen-reader and whole-app acceptance remain outstanding; see [frontend rewrite verification](docs/frontend-rewrite-verification.md).

#### Persistent import accounts

The replacement Imports screen lets you select an existing account or explicitly create a new one during setup. Creation saves the account immediately, without importing transactions. Leaving or canceling the import does not remove it. Exact duplicate names offer the existing account for explicit selection; case and spelling variants remain distinct. Preview and Final check identify the destination, and changing it requires a new preview.

After a successful import, the screen returns to File and account with the finalized file cleared. The account and mapping remain selected for your next file; the success notice confirms the completed import. Verified finalized-write recovery follows the same path.

If a creation reply is lost, use the account-creation recovery action before trying again. It checks the exact saved operation, not just whether an equal name exists. Recovery never automatically resubmits creation. Pending creation state is retained across routes in the current browser session, not across a browser reload.

**Upgrade precaution:** persistent accounts require a database migration, separately from the frontend rewrite. Keep a private pre-upgrade backup before starting updated Python code against an existing ledger. Migration links old imports and transactions to stable account IDs while retaining original names, raw evidence, amounts, decisions, account-scoped rules and name-derived replay protection. Do not assume an older Python release can open the upgraded database.

For a coordinated upgrade, stop the app, copy the database to a private location outside git, then start the updated app with the same `--db` path. To roll back the database, stop the app, preserve a copy of the newer database, restore the pre-upgrade backup and use the compatible release. Restoring that backup excludes any changes made after it, so retain the newer copy for explicit recovery. Replacing frontend assets alone does not reverse a migration. Development checks use isolated fictional databases; they do not authorize upgrading a running workspace.

#### Foreign-currency PayPal purchases

Working source uses schema 15. Under **Imports > Foreign-currency charges**, save a conversion rule per bank or card account (billing currency, Bank of Canada rate, fee, rounding). Rules are explicit and revisioned; nothing is guessed. **Refresh rates** is the only network action in this feature: it downloads the public Bank of Canada rate table and holiday list and sends no account names, dates or amounts. Dates the Bank did not publish use the last published rate; dates after the latest rate use the Bank's official holiday list, which covers upcoming holidays only. Stored rates keep working offline, and a failed refresh leaves them unchanged.

A PayPal purchase in another currency is matched to one account charge within 24 hours (one calendar day when a time is missing) and under 50 cents from the expected amount. Anything less certain appears in **Review > PayPal purchases** and Notifications, where you choose a charge, preview the change and confirm it. Matching never changes existing categories, Transfers or allocations. A USD match leaves the CAD value unavailable, and reports mark that coverage incomplete. Before upgrading a ledger, back it up as described above. See [PayPal currency verification](docs/paypal-currency-verification.md).

#### Transfers

Transfer pairing is implemented and verified in isolated fictional databases. An unmatched negative Transfer is an expense; an unmatched positive Transfer offsets expenses. Only a unique, exact opposite-signed CAD-cent match across different owned accounts is a Personal transfer. Unpaired Transfers remain editable in Review. Older confirmed Transfers retain their non-spending treatment without fabricated pairs. See the [transfer verification results and upgrade limits](docs/transfers-verification.md).

The transfer UI was inspected in fictional desktop, phone and CSS-zoom screenshots. Actual OS zoom, screen-reader review and whole-app acceptance remain open. With explicit authorization, the preview at [127.0.0.1:43119](http://127.0.0.1:43119/) was upgraded from schema 7 to schema 8 on 2026-11-24. The default-ledger server was left untouched, and this preview upgrade does not authorize default frontend cutover or other private database upgrades. Any further private upgrade requires a private backup and separate authorization.

### Checks

Run frontend checks from the repository root:

```bash
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run build
npm --prefix frontend run test:browser
```

Install Chromium once with `cd frontend && npx playwright install --with-deps --only-shell chromium`. Frontend browser tests use isolated fictional workspaces and built assets; build before running them. Keep the root backend, legacy and OpenSpec checks until cutover:

```bash
npm ci
npm test
node --check web/app.js
npm run spec:validate
npm run spec:status
```

Run the browser suite with `npx playwright install --with-deps --only-shell chromium` once, then `npm run test:browser`. CI runs the suite on Chromium with two workers. Each test gets its own temporary database and local server. For a scenario that starts with existing data, use the browser fixture’s `seed` option to supply an object with a `batches` array of fictional statements and review decisions. The fixture seeds through the app API, and the test drives the browser.

Codex and Claude OpenSpec workflows are included. Matt Pocock's 27 active engineering/productivity skills are vendored for Codex and linked for Claude. Source revision and file hashes: `docs/agents/matt-pocock-source.json`; license alongside it. They are repository-local skills, not installed into your personal ChatGPT skill collection. Experimental/out-of-scope upstream skills are excluded. Update deliberately from the upstream repository, retaining provenance and license; do not install a second plugin copy for the same agent.
