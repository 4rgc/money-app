## Why

Manual transaction categorization makes budgeting expensive to maintain, while unfamiliar and noisy Canadian and Japanese merchant descriptions make unattended automation risky. The user needs a trustworthy local workflow that reuses confirmed decisions, identifies merchants from local evidence, abstains when evidence is insufficient, and distinguishes normal living costs from trips and other irregular expenses.

The replacement frontend's spending dashboards, future budgets, recurring payments, allocations and browser backup/restore have passed their automated delivery gate, but manual usability acceptance remains open. Manual verification has identified missing rule deletion and per-rule transaction inspection, plus valid PayPal lifecycle combinations that remain unresolved. The next refinement must address those gaps without fitting the importer only to individual sample groups or inventing CAD values when conversion evidence is absent.

## What Changes

- Add a temporary PayPal reconciliation page for already-categorized bank expenses and corresponding imported PayPal purchases. Preview evidence, known category, protection/conflicts and before/after spending; explicitly confirm funding intent and merchant classification atomically. Preserve useful category rules and consent separately to narrow future-reuse corrections rather than rewriting broad merchant rules. This newly authorized interaction is not verified by earlier section-6 evidence. Private activation remains paused.

- **Current priority:** address manual-verification gaps in rule lifecycle/transaction inspection and generalized PayPal interpretation, then continue remaining ingestion and qualification work. Preserve delivered Overview, Budgets, recurring, allocation and recovery behavior, the existing Vite/React/strict-TypeScript/shadcn/Tailwind frontend and outstanding usability/cutover gates.
- Separate Overview, Review, Transactions, Imports and Rules into task-focused screens, with optional merchant-label evaluation and diagnostics under Advanced. Deliver the redesigned Review and Rules workflows first.
- Establish a fictional-data design approval checkpoint before full implementation, feature-owned modules, typed API boundaries, accessible interaction states and a tested production-asset cutover.
- Preserve the Python/SQLite backend, existing data, API safeguards, confirmed-rule semantics and sample isolation. A frontend rewrite alone does not require a financial-data migration or authorize changes to real decisions.
- Establish OpenSpec and repository agent tooling.
- Deliver a first usable CSV/TSV preview, commit, manual-review and actual-spending slice.
- Return Imports to File and account after a successful import or verified finalized-file recovery; clear the finalized file, retain account/mapping, and never replay the write. File-finalized status does not prove this tab's exact row selection.
- Add a staged local categorization path: transaction type, confirmed user rules, Canadian/Japanese merchant retrieval, constrained local-model decisions, spending-category assignment and review gates.
- Keep confirmed `Transfer` distinct from paired `Personal transfer`: an unpaired possible own-account movement remains an expense or expense offset until a unique exact opposite-signed amount is paired across two owned accounts. Saved rules may reuse confirmed transaction types and categories, including Transfer, with existing learning consent and scope. Do not silently reinterpret older confirmed Transfers.
- Count explicitly classified positive refunds as expense offsets in their posted month, not income; defer original-expense matching, partial allocation and original-month attribution.
- Add a versioned PayPal CSV import into a dedicated PayPal account. Resolve consistent same-timestamp purchase, conversion and funding groups automatically, categorize using PayPal merchant evidence, reconcile bank-side PayPal transfers without double counting, and retain unsupported or ambiguous groups as unresolved.
- Recognize explicit PayPal refunds separately from withdrawal success, exclude understood authorization/void bookkeeping from spending, and expose unresolved processing problems through a top-bar notifications pop-out. Ordinary category review and understood movements awaiting a bank counterpart are not processing errors.
- Generalize PayPal interpretation around supported evidence roles and economic relationships: purchases/refunds, deposits/withdrawals, conversions, authorizations and reversals. Validate currency, signed amounts, statuses, identifiers and lifecycle context rather than merchant names, row order or exact sample layouts. Supported card withdrawals must not hide established refunds, and consistent authorizations may accompany completed purchases without adding spending.
- Validate foreign funding against the established CAD merchant amount, not the foreign numeric amount. Retain genuinely ambiguous or unexplained evidence and distinguish missing CAD valuation from unsupported lifecycle. Foreign-only funding SHALL NOT establish an actual CAD cost; account-specific expected values may assist reconciliation under the follow-up policy below without being presented as actual posted charges. Versioned reprocessing must reconsider already-imported unresolved groups from retained evidence without file reimport, duplicate economic occurrences, raw-source changes or overwritten manual decisions. Verify generated combinations, row permutations, overlaps, partial evidence and conflicting/unknown cases using fictional fixtures.
- Add deterministic, case-insensitive literal `paypal` detection on bank descriptions before model inference, respecting manual decisions and applicable confirmed-rule precedence. Identify a PayPal movement without guessing its underlying spending category or excluding provisional spending before the existing funding-reconciliation requirements are met.
- Add Rules search across saved names, descriptions/aliases, categories and account scopes, and bound long collections across every screen to the actual remaining viewport without hiding surrounding actions or discarding records.
- Add explicit deletion for saved category and transaction-type rules, distinct from pausing, with revision-bound impact preview and confirmation. Remove deleted rules from normal rule lists and future reuse while retaining audit/provenance history and protecting manual decisions and raw imports.
- Let users inspect separate bounded, paginated per-rule views of transactions currently classified by that rule and transactions matching its current scope. Explain actual provenance versus potential applicability, including protected/conflicting cases; browsing must not apply a rule or change financial decisions.
- Integrate provisional merchant matching into categorization review, with clear match explanations and durable, explicitly confirmed merchant/category knowledge. Only confirmed category rules may cascade to eligible pending transactions; fuzzy matches remain proposals.
- Extend that review path with explicit, previewable exact-versus-branch rule scope and optional, bounded local-place corroboration. Exact matching remains the default; branch reuse requires consent and conservative whole-token evidence, and place evidence never assigns a category.
- Build a replaceable local merchant index from a pinned public dataset while keeping user-confirmed mappings durable across index refreshes.
- Deliver spending trends and signed category/merchant drill-down, independent regular/all and actual/prorated controls, confirmed recurring obligations, future monthly category targets, reimbursement allocations and local browser backup/restore.
- Extract gross/payroll RRSP profiles, TFSA contribution identification and registered-linked remaining-money accounting into the stacked `track-registered-savings` follow-on. Preserve implemented contribution storage and exclusions; general deposits, Transfer pairing and PayPal stay in this change. PDF extraction and structured investment-trade parsing remain deferred and unverified.
- Retain original records and investment activity rather than discarding data that is outside today's spending reports.

### PayPal account-based currency reconciliation follow-up

Support account-specific foreign-currency PayPal reconciliation while retaining explicit conversion evidence. Prefer evidenced PayPal conversion amounts; otherwise calculate an expected charge using effective-dated account currency, exchange-rate, fee and rounding rules. Expected values assist matching and are not actual posted CAD costs. Use the user-facing terms **PayPal purchase**, **PayPal purchase outgoing bank charge** and **PayPal purchase incoming bank funds**; original source descriptions and conversion records remain unchanged.

Automatically reconcile only a unique eligible outgoing bank charge within one day and less than 50 cents from its expected amount, with no competing claim on that charge. One day means inclusive ±24 hours when both records provide usable timestamps, or ±1 source calendar day for date-only records without invented times. A difference of exactly 50 cents does not qualify. This new expected-value path does not replace the existing exact-CAD funding policy.

Zero or multiple qualifying charges require review. Review candidates are computed from current imported evidence and ranked by time distance, then amount difference, with both differences visible. Opening or refreshing review incorporates newly imported transactions regardless of import order. Confirmation rechecks the chosen charge, competing candidates, account/rate rules and workspace baseline; changed candidate results require renewed preview rather than applying a stale selection.

Preserve original currencies, conversion rows, protected decisions and once-only spending. Distinguish account matching from CAD valuation. An actual matched CAD charge supplies actual CAD purchase cost; matching a USD charge does not manufacture a CAD conversion. Add explicit implementation and verification tasks without claiming earlier delivery covers this extension.

## Capabilities

The user previously authorized remaining feature implementation before default frontend cutover and subsequently authorized a privately backed-up upgrade of the identified real-data preview for manual verification. That preview activation is complete; final manual acceptance and default cutover remain open. This revision records the approved rule-management and PayPal follow-up scope, including account-based currency reconciliation. PayPal account setup changes remain excluded; the follow-up adds currency/conversion rules for relevant funding accounts rather than redesigning PayPal account creation. Planning edits do not themselves authorize implementation, another live restart, reprocessing private data or further deployment.

### New Capabilities
- `bank-imports`: Preview and validate tabular imports and related behavior.
- `categorization`: Normalize descriptions, retrieve local merchant candidates, apply explicit user rules, constrain local-model decisions, assign spending categories and abstain safely.
- `income-and-savings`: Preserve ordinary deposits, general Transfer pairing and PayPal funding; registered payroll/savings requirements move to the stacked follow-on.
- `reimbursements`: Link offsets in the UI and related behavior.
- `spending-and-proration`: Keep independent dimensions and related behavior.
- `budgets-and-recurring`: Useful Overview dashboards, future monthly category budgets and confirmed monthly/yearly Bills and Subscriptions.
- `local-operation`: Keep financial data local, deliver a task-focused accessible frontend, and verify secure local development and production assets.

### Modified Capabilities

None. This repository previously contained only its title README.

## Impact

Retains Python standard-library/SQLite financial authority, locally served React assets and existing category services. Adds versioned planning/recurring/recovery persistence only where necessary, authoritative bounded reporting APIs and feature-owned UI modules. Node remains build/test tooling, not a production runtime. Fictional fixtures cover money, conflicts, recovery and responsive states; no external assets, telemetry or financial-data transmission are introduced. Unavailable bank fixtures, held-out labels and manual acceptance remain explicit verification blockers, not fabricated completion. `track-registered-savings` is a scaffolded dependent change, not implemented scope.
