# Decision to requirement trace

Source: `docs/poc-one-inbox/decisions.md`. Each ID appears once (S8-S18 were added in a later round, S23-S26 by ADR 0020, S27-S29 on 2026-12-12). "Primary" is where the behavior is required; "also" lists further requirements that carry part of it. Status: new, rewritten (an existing requirement changed in place), or note (nothing in a spec changed, with where it landed). Requirement titles are the final titles in the spec PRs #43-#46, which bring them to main.

| ID | Capability | Requirement title | Status |
| --- | --- | --- | --- |
| C1 | bank-imports | Declare the dates each import covers | new |
| C2 | bank-imports | Declare the dates each import covers | new |
| C3 | bank-imports | Declare the dates each import covers (also Show coverage on the Imports timeline) | new |
| C4 | bank-imports | Close an account | new |
| C5 | income-and-savings | Wait for coverage before concluding that no charge was found (also Link only after a purchase stops waiting) | new |
| C6 | spending-and-proration | Disclose month completeness, including that no PayPal purchase in the month waits for a file (also Decide which questions keep a month incomplete; budgets-and-recurring: Show each month's status beside its total; bank-imports: Show coverage on the Imports timeline) | rewritten (replaces Disclose unresolved PayPal report coverage) |
| C7 | design.md | "One inbox" section, coverage dependency direction (also budgets-and-recurring: Show each month's status beside its total) | note |
| I1 | inbox | List everything that needs an answer in one inbox (also bank-imports: Guide import through explicit review steps, Refused file scenario) | new |
| I2 | bank-imports | Decide duplicates by coverage | rewritten (replaces Review duplicates) |
| I3 | bank-imports | Guide import through explicit review steps | rewritten |
| I4 | bank-imports | Drop pending charges at import | new |
| I5 | bank-imports | Drop pending charges at import (also Declare the dates each import covers, Pending rows shorten the range) | new |
| I6 | inbox | Ask about unreadable PayPal activity in one shape (also bank-imports: Guide import through explicit review steps) | new |
| I7 | bank-imports | Preserve PayPal occurrences across overlapping exports (also inbox: Ask only what the app cannot settle itself) | rewritten (new scenario) |
| P1 | categorization | Detect explicit PayPal bank descriptions before model inference (also income-and-savings: Link PayPal purchases to their bank charges when unambiguous) | rewritten |
| P2 | bank-imports | Map a details column | new |
| P3 | income-and-savings | Link PayPal purchases to their bank charges when unambiguous (also Match PayPal funding to the right statement row; categorization: Preserve authority and consent for PayPal candidates, Preserve merchant knowledge when a PayPal charge links; local-operation: Recover inbox answers without replay) | rewritten (replaces Explicitly reconcile categorized bank PayPal expenses and the reconciliation workspace) |
| P4 | inbox | Ask about PayPal charges that match nothing (also spending-and-proration: Count each PayPal economic event once) | new |
| P5 | inbox | Offer other debits when a purchase has no charge found | new |
| F1 | income-and-savings | Match PayPal funding to the right statement row; bank-imports: Prefer explicit conversion evidence over calculated expectations unchanged | note (nothing new) |
| F2 | spending-and-proration | Separate native payment reconciliation from CAD valuation (also bank-imports: Calculate account-specific expected charges, Establish CAD cost from explicit linked evidence; income-and-savings: Link card-converted purchases only when one near charge qualifies) | rewritten |
| F3 | income-and-savings | Link card-converted purchases only when one near charge qualifies (also Compare expected charges account by account, Preserve timestamp precision in the three-day policy, Link a near charge only by an explicit answer) | new, with three rewritten |
| F4 | design.md | "One inbox" section, facts (also income-and-savings: Link card-converted purchases, FX rules are entered, not learned scenario) | note |
| F5 | reimbursements | Match card-converted refunds to card credits | new |
| F6 | income-and-savings | Link only after a purchase stops waiting | new |
| F7 | spending-and-proration | Count foreign-currency account rows at the daily rate (also bank-imports: Keep foreign-currency account rows as transactions; Recompute currency corrections without double counting, new scenario) | new |
| T1 | income-and-savings | Settle typed transfers by their type (replaces Distinguish Transfer from Personal transfer) | rewritten |
| T2 | income-and-savings | Pair opposite rows between the owner's accounts automatically (also Re-derive pairs when rows arrive or are typed; Settle typed transfers by their type) | rewritten (replaces Pair only exact opposite-signed Transfers and Attempt pairing when Transfer classification is accepted) |
| T3 | income-and-savings | Settle typed transfers by their type, which now includes the "no matching row found" mark (also inbox: Ask only what the app cannot settle itself) | rewritten (replaces Keep all unmatched Transfers reviewable) |
| K1 | categorization | Ask category questions in the inbox (also local-operation: Navigate by task) | rewritten (replaces Review in a task-focused queue and detail workspace) |
| K2 | inbox | Offer one bulk card for suggested categories (also Open the bulk card in a list-and-detail layout) | new |
| K3 | categorization | Categorize automatically after every import | new |
| K4 | categorization | Direct category questions to PayPal purchases | new |
| K5 | categorization | Separate confirmation from learning scope | rewritten (replaces Separate selection from confirmation and learning scope) |
| K6 | inbox | Show the transaction type with a suggestion when it is unusual | new |
| K7 | categorization | Hold category questions for known transfer patterns | new |
| K8 | inbox | List everything that needs an answer in one inbox | new |
| K9 | inbox | Sort questions by impact | new |
| K10 | inbox | Answer in place without the list reordering | new |
| R1 | inbox | Ask what unexplained incoming money was | new |
| R2 | reimbursements | Allocate repayments to original expenses in the inbox | rewritten (replaces Link offsets in the UI) |
| R3 | reimbursements | Split a repayment in a list-and-detail editor | new |
| R4 | reimbursements | Limit allocations to what is owed (also Preserve attribution without counting offsets twice; Attribute to original expense unchanged) | new, one sentence rewritten |
| R5 | inbox | Remember income sources and payers | new |
| R6 | bank-imports | Recognize received personal PayPal payments (parsing); inbox: Ask what unexplained incoming money was, "Personal payment received through PayPal" scenario (the question) | new |
| R7 | inbox | Remember income sources and payers | new |
| U1 | inbox | Route other unresolved PayPal groups to their own questions (also bank-imports: Account for every retained PayPal row, new scenario) | new |
| U2 | inbox | Ask about unreadable PayPal activity in one shape | new |
| U3 | inbox | Pre-select the likely answer without saving it (also Ask about unreadable PayPal activity in one shape, scenarios) | new |
| U4 | spending-and-proration | Decide which questions keep a month incomplete | new |
| U5 | inbox | Ask about unreadable PayPal activity in one shape, Confirmed purchase behaves like any purchase scenario | new |
| S1 | inbox | Ask only what the app cannot settle itself | new |
| S2 | inbox | Ask what unexplained incoming money was | new |
| S3 | inbox | Ask only what the app cannot settle itself (also income-and-savings: Wait for coverage before concluding that no charge was found; local-operation: Show PayPal purchases and their link status in Transactions) | new |
| S4 | bank-imports | Recognize received personal PayPal payments; Read raw PayPal rows from the stored import text | new |
| S5 | design.md | "One inbox" section, facts | note |
| S6 | design.md | "One inbox" section, open points (also proposal.md What Changes; tasks 9.x blocked markers) | note |
| S7 | proposal.md | What Changes, the one-inbox bullet | note |
| S8 | income-and-savings | Link PayPal purchases to their bank charges when unambiguous (also categorization: Preserve authority and consent for PayPal candidates) | new scenario, rewritten |
| S9 | income-and-savings | Settle typed transfers by their type (the "no matching row found" mark is part of it) | rewritten |
| S10 | local-operation | Show PayPal purchases and their link status in Transactions | new |
| S11 | local-operation | Show the inbox question count on its navigation link | new (replaces the Notifications requirements) |
| S12 | inbox | Ask what unexplained incoming money was, "Unanswered money counts as income for now" scenario | new |
| S13 | local-operation | Run samples as a separate instance (also categorization: sample wording removed) | new |
| S14 | proposal.md | What Changes; replaced requirements removed across all specs, tasks 2.15/2.16 marked superseded | note |
| S15 | inbox | Show what the app handled and let the owner undo it (the only place that defines undo; income-and-savings refers to it) | rewritten |
| S16 | income-and-savings | Settle typed transfers by their type, "Previously confirmed Transfer records" scenario | rewritten |
| S17 | local-operation | Navigate by task (merchant-label evaluation in the sample instance only). Back up the ledger through the browser: the "Optional review workspace is separate" scenario is removed because production no longer has that workspace; backup and restore and its other scenarios are unchanged | rewritten |
| S18 | local-operation | Navigate by task (no `#review` redirect; old Review links not specified) | rewritten |
| S19 | inbox | Show how many purchases wait for a file (also local-operation: Show PayPal purchases and their link status in Transactions) | new (replaces List purchases that wait for a file) |
| S20 | inbox | Ask what a foreign purchase cost in CAD; Ask about PayPal charges that match nothing (scenarios on answers) | new |
| S21 | inbox | Show what the app handled and let the owner undo it, the "undo any answer" sentence; design.md names #38 for the mapping | rewritten |
| S22 | inbox | Show what the app handled and let the owner undo it (undone transfer pair becomes ordinary rows; also income-and-savings: Settle typed transfers by their type) | rewritten |
| S23 | design.md | "One inbox" section, ADR 0020 pointer; tasks 9.25-9.27 | note |
| S24 | design.md | "One inbox" section; task 9.28 | note |
| S25 | design.md | "One inbox" section; task 9.29 | note |
| S26 | design.md | "One inbox" section; task 9.30 | note |
| S27 | income-and-savings | Compare percentage limits on integer cents (also tasks 9.10, 9.17) | new |
| S28 | income-and-savings | Preserve timestamp precision in the three-day policy (also task 9.10) | rewritten (replaces the one-day policy) |
| S29 | bank-imports | Keep foreign-currency account rows as transactions, "Missing daily rate" scenario (also Calculate account-specific expected charges, "Rate is unavailable" scenario; Establish CAD cost from explicit linked evidence; spending-and-proration: Count foreign-currency account rows at the daily rate) | new |

Requirements added by the owner's later answers, not tied to one decision ID: local-operation "Show the inbox question count on its navigation link" (replaces the Notifications requirements), "Run samples as a separate instance" (replaces the prepared-sample requirements).
