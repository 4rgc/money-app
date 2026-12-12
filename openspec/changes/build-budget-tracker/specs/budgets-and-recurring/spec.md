## ADDED Requirements

### Requirement: Show categories and trends
The system SHALL show category and total spending, actual/prorated modes, regular-only/all filters, and drill-down to contributing records. A month's completeness status SHALL be visible beside its total. Expense totals SHALL exclude rows typed as transfers, paired transfers, investment trades and contributions.

#### Scenario: Incomplete month
- **WHEN** a month has open questions that change totals or an account that does not cover it
- **THEN** its total is identified as incomplete, names the cause and links to the inbox or the Imports timeline

### Requirement: Support optional targets
The system SHALL support optional monthly category targets and over/under amounts without requiring every category to have a target. Regular targets SHALL compare regular spending on the chosen reporting basis.

#### Scenario: Untargeted category
- **WHEN** the user sets a Dining target but no Transportation target
- **THEN** both categories remain visible and only Dining shows target variance

### Requirement: Separate category budget remaining from cash
The system SHALL label target minus comparable spending as remaining category budget, not actual cash or income. Optional user-entered planned net income SHALL be nullable and distinct from imported income or payroll. Planned capacity SHALL remain unavailable without it. Future targets and forecasts SHALL remain separate from booked actuals.

#### Scenario: Plan a month without deposits
- **WHEN** the user enters category targets for a future month containing no imported transactions or payroll profile
- **THEN** the plan can be saved, no income or actual spending is invented, and target remaining is not described as cash available

### Requirement: Track recurring payments
The system SHALL offer a Recurring payments page separating Subscriptions and Bills, with cadence, monthly/annual equivalents, upcoming estimates, manual correction and price-change review.

#### Scenario: Annual insurance
- **WHEN** the user confirms an annual insurance payment
- **THEN** it appears under Bills with its cadence and monthly equivalent

### Requirement: Avoid false cancellation
The system SHALL not infer cancellation from missing imports alone. Expected charges SHALL be marked estimates and matched actual charges SHALL replace estimates without double-counting.

#### Scenario: Missing bank statement
- **WHEN** an expected renewal is absent from an uncovered period
- **THEN** the payment is marked uncertain rather than canceled

### Requirement: Answer spending questions on Overview
Overview SHALL show selected-period net spending, monthly trends, signed category comparisons, merchant contributors, upcoming confirmed obligations and a separately scoped budget comparison. Each chart SHALL answer a named question and expose exact accessible tabular values. Production values SHALL derive from saved data or explicitly labeled plans/estimates.

#### Scenario: Inspect spending without decorative metrics
- **WHEN** the user opens Overview with imported expenses and confirmed obligations
- **THEN** the main amount identifies its loaded scope, trends and categories answer spending questions, upcoming charges are labeled estimates, and each contributing category or merchant opens its evidence

#### Scenario: No financial history exists
- **WHEN** Overview has no imported records
- **THEN** it explains the empty state and offers Imports without seeded financial values, invented trends or presumed income

### Requirement: Show each month's status beside its total
Overview SHALL show beside each month's total the month status that spending-and-proration defines, with each cause naming what is missing and linking to its source. Overview SHALL read coverage and the inbox, never the reverse.

#### Scenario: Causes link to their source
- **WHEN** a month is partial
- **THEN** coverage holes link to the Imports timeline, open questions and unanswered PayPal items link to the inbox, and waiting payments link to Transactions filtered to "waiting for a file"

#### Scenario: Labels carry through
- **WHEN** a month contains a card-converted purchase without a linked charge and a USD account row
- **THEN** Overview shows the labels "about" and "converted" that spending-and-proration defines wherever their amounts appear

### Requirement: Inspect category trends over calendar months
The system SHALL expose a selected category's signed monthly series as well as total spending trends, preserving report basis and regularity. Unknown observation months SHALL remain gaps, not verified zero. Observed months SHALL link to their exact category contributions, with accessible tabular values.

#### Scenario: Inspect Dining across months
- **WHEN** the user selects Dining in the monthly trend
- **THEN** the displayed series contains authoritative Dining contributions for the twelve-month window, retains regular/all and actual/prorated selections, and each observed month opens matching signed evidence

### Requirement: Reconcile signed totals and categories
Report totals SHALL equal their signed category contributions plus any explicitly disclosed unallocated planning amount. Refunds and expense offsets SHALL retain negative spending contributions. Zero-net categories with activity and net-negative categories SHALL remain inspectable. Uncategorized contributions SHALL be explicit rather than silently omitted.

#### Scenario: Refunds exceed charges
- **WHEN** a category has 100 cents of expenses and 140 cents of posted-month refunds
- **THEN** it displays negative 40 cents of net spending, contributes negative 40 cents to the total and exposes both signed source contributions

#### Scenario: Full refund nets to zero
- **WHEN** two opposite signed spending contributions in a category net to zero
- **THEN** the category remains available for inspection and its zero net amount does not imply that no transactions occurred

### Requirement: Preserve independent report scopes
The new dashboard SHALL require an explicit month, with independent regular/all spending and actual/prorated basis echoed in results. Existing all-date report compatibility SHALL remain intact. Late or failed requests SHALL NOT relabel a previously loaded snapshot as the newly requested scope. Coverage warnings SHALL remain visible with actionable evidence links.

#### Scenario: Change basis without changing regularity
- **WHEN** the user switches from regular actual to regular prorated and then to all prorated
- **THEN** each result preserves the other selected dimensions and its category sums match that result's net total

#### Scenario: Refresh to another month fails
- **WHEN** a new month request fails after an earlier month was loaded
- **THEN** the retained values remain labeled with the earlier scope and stale status, and retry does not imply that new data succeeded

### Requirement: Compare observed periods honestly
The dashboard SHALL show twelve calendar months ending at the selected month, missing observations as null and separate observed totals. A month SHALL be calendar-verified only when it is complete under the coverage rules; otherwise coverage SHALL remain unverified. Comparisons SHALL be provisional; percent change SHALL use the absolute prior net denominator and be unavailable for zero.

#### Scenario: Partial current month
- **WHEN** a current month is compared with its predecessor and an account does not cover it
- **THEN** the comparison names both calendar months and discloses the partial coverage instead of claiming a full-month improvement from partial imports

#### Scenario: Zero or negative prior denominator
- **WHEN** prior net spending is zero or negative
- **THEN** exact signed cent change remains visible, zero produces unavailable percentage and nonzero negative prior spending uses its absolute denominator with provisional interpretation

#### Scenario: Month has no observations
- **WHEN** a selected or trend month has no observed records
- **THEN** its calendar total is unknown rather than verified zero and observed-month alternatives do not silently change the user's selected scope

#### Scenario: Unresolved PayPal evidence
- **WHEN** a selected month has unresolved PayPal interpretation, a possible overlap between PayPal and bank charges or a payment waiting for a file
- **THEN** its coverage reasons remain visible beside the spending answer and linked to evidence

### Requirement: Drill down to exact report contributions
Category, merchant and month drill-down SHALL preserve the report scope and snapshot, expose every signed contributor through bounded stable pagination and reconcile to its aggregate. Prorated allocations SHALL disclose attribution and original evidence separately. Stale snapshots SHALL require refresh rather than mixing pages.

#### Scenario: Inspect a prorated annual charge
- **WHEN** the user opens a month containing one allocation from an annual charge posted in another month
- **THEN** drill-down shows that month's exact allocation and the original charge separately, without losing it through a posted-date transaction filter

#### Scenario: Inspect offset contributors
- **WHEN** the user opens a category containing expenses, refunds and expense offsets
- **THEN** all signed contributing records remain reachable with exact scope and no expense-sign-only or absolute-amount filter silently dropping offsets

#### Scenario: Data changes between pages
- **WHEN** a saved classification changes after the first contribution page was loaded
- **THEN** another page of the old snapshot is rejected or served from that exact retained snapshot, never silently combined with new totals

### Requirement: Plan future monthly budgets
The system SHALL provide a dedicated Budgets page with explicit future-capable month selection, nullable planned net income, optional regular category targets and atomic explicit Save. Blank targets SHALL mean untargeted; zero SHALL mean an explicit zero target. Targets SHALL be nonnegative exact CAD cents and SHALL NOT create ledger transactions.

#### Scenario: Save only selected targets
- **WHEN** the user saves Dining at zero, Groceries at a positive target and Transportation blank for a future month
- **THEN** that month retains the two explicit targets, Transportation remains untargeted, and no actual expense or income is created

#### Scenario: Invalid target
- **WHEN** a submitted target is negative, fractional-cent, unsafe in size or associated with an unknown category
- **THEN** the entire save fails with an actionable validation error and no partial budget change

### Requirement: Copy plans only through explicit drafts
Copy previous month and stable-history baseline actions SHALL disclose source scope and proposed values before draft adoption. They SHALL NOT autosave, silently overwrite dirty targets or treat missing history as zero. Insufficient baseline evidence SHALL leave manual planning usable.

#### Scenario: Copy previous month
- **WHEN** the user requests a previous-month copy while current target edits exist
- **THEN** source month/revision, values and replacement implications are previewed and require explicit adoption, with no saved change until Save budget and a changed source revision rejecting the stale copied save

#### Scenario: History is incomplete
- **WHEN** a baseline lacks sufficient completed, observed regular-actual months
- **THEN** the app explains why it cannot offer a stable baseline rather than deriving targets from missing coverage or blocking manual targets

### Requirement: Scope budget comparisons explicitly
Budget comparison SHALL identify the budget month, regularity and actual/prorated basis. Targeted categories SHALL show target, comparable spending and signed remaining target; untargeted categories SHALL remain visible without false variance. Targets, forecasts and actual/prorated contributions SHALL NOT be summed as multiple expenses.

#### Scenario: All-date report and future budget
- **WHEN** the report spans all dates while the selected budget month is future
- **THEN** the budget comparison names its own month and shows no invented future actuals instead of comparing an all-time total to one monthly target

### Requirement: Confirm conservative recurring suggestions
Recurring detection SHALL separate suggestions from confirmed Bills and Subscriptions. Monthly suggestions SHALL require three consecutive observed months and yearly suggestions two consecutive anniversary years, matching exact identity/normalized description, account and category, within three calendar days and max(100 cents, 5%) amount tolerance. Competing occurrences SHALL remain unresolved; detection SHALL NOT book charges.

#### Scenario: Repeated monthly charges
- **WHEN** three independent expenses satisfy the versioned monthly identity, calendar-window and amount policy
- **THEN** the app offers a reviewable monthly suggestion with its dates and amounts, not an automatically confirmed subscription or future transaction

#### Scenario: Annual payment observed only once
- **WHEN** only one annual-looking charge exists
- **THEN** the user can manually create an annual obligation but the app does not claim observed yearly recurrence

#### Scenario: Ambiguous identity or amount change
- **WHEN** candidate charges have only fuzzy merchant similarity, competing cycle membership or an out-of-tolerance price change
- **THEN** they remain suggestions requiring review rather than altering confirmed identity, amount or spending

### Requirement: Edit monthly and yearly obligations
Users SHALL explicitly confirm and edit Bills/Subscriptions, monthly/yearly cadence, amount, category, calendar anchor and optional end date. Forecasts SHALL retain the original anchor across short months and leap years. Confirmed cancellation SHALL stop future estimates without deleting history.

#### Scenario: Month-end and leap anchors
- **WHEN** an obligation is anchored on the 31st monthly or February 29 yearly
- **THEN** missing days clamp to that month's last day while subsequent valid months or leap years restore the retained original anchor

#### Scenario: Price change requires confirmation
- **WHEN** a new observed amount differs materially from the confirmed obligation
- **THEN** a price-change review shows the evidence and preserves the previous effective plan until an explicit revision-checked correction

### Requirement: Keep obligation forecasts separate from booked spending
Upcoming charges SHALL be labeled estimates with coverage uncertainty. A uniquely matched actual occurrence SHALL replace its forecast display once, never create another booked transaction. Monthly and annual equivalents SHALL identify their basis; exact twelve-month allocation schedules SHALL conserve cents.

#### Scenario: Actual replaces an estimate
- **WHEN** a confirmed obligation's uniquely eligible actual charge is imported
- **THEN** the forecast occurrence links to that actual rather than adding both forecast and charge to spending or commitments

#### Scenario: Annual amount is indivisible
- **WHEN** a confirmed annual obligation is 100 cents
- **THEN** its exact monthly schedule allocates 9 cents to four earliest billing months and 8 cents to eight later months, while a rounded monthly equivalent is labeled approximate

### Requirement: Recover planning and obligation writes safely
Budget and recurring writes SHALL validate revisions and exact operation identity atomically. Conflicts SHALL preserve drafts; unknown outcomes SHALL block conflicting retries until exact-operation reconciliation. Month/identity-keyed drafts and later edits SHALL survive route changes within the session without persistent financial browser storage.

#### Scenario: Save reply is lost
- **WHEN** a budget or obligation save commits but its reply is lost
- **THEN** the UI verifies that exact submitted operation before unlocking another conflicting write and never automatically replays the request or treats equal values alone as acknowledgment

#### Scenario: Another tab updates the plan
- **WHEN** a submitted baseline is stale
- **THEN** the server rejects the write, retains the saved newer plan and lets the user compare and explicitly rebase their retained draft
