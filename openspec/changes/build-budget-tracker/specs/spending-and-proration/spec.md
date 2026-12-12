## ADDED Requirements

### Requirement: Count each PayPal economic event once
PayPal reporting SHALL distinguish merchant purchases and refunds from funding and lifecycle bookkeeping. Understood PayPal purchase incoming bank funds SHALL NOT independently create expense or income. An unmatched PayPal purchase outgoing bank charge SHALL retain provisional expense treatment, as the inbox specifies; reconciliation SHALL remove that provisional contribution atomically when the merchant event supplies spending.

#### Scenario: Bank charge is imported before PayPal activity
- **WHEN** a PayPal purchase outgoing bank charge has no reconciled PayPal purchase incoming bank funds counterpart
- **THEN** it retains its editable provisional expense treatment until reconciliation, rather than disappearing from spending merely because PayPal was identified

#### Scenario: Merchant event replaces provisional bank spending
- **WHEN** a PayPal purchase outgoing bank charge is reconciled with the incoming bank funds of a PayPal purchase already present or committed in the same operation
- **THEN** only the merchant purchase contributes spending after reconciliation, with no duplicate charge or additional income from funding

#### Scenario: Completed purchase coexists with authorization
- **WHEN** a uniquely supported completed PayPal purchase also contains retained authorization bookkeeping
- **THEN** only the merchant purchase contributes spending; the authorization does not create another charge or suppress the established purchase

#### Scenario: Card withdrawal accompanies a refund
- **WHEN** a supported PayPal refund and its card withdrawal are recognized
- **THEN** only the refund contributes its signed merchant offset, while the withdrawal contributes neither another offset nor spending/income

### Requirement: Attribute PayPal spending to PayPal event dates
PayPal merchant expenses SHALL use the PayPal purchase date for actual spending, and explicit PayPal refund offsets SHALL use the PayPal refund date. A later bank posting SHALL NOT move the merchant event to another month. All source dates and available timezones SHALL remain inspectable.

#### Scenario: Bank posts a purchase in the following month
- **WHEN** a PayPal purchase dated January 31 has a funding counterpart posted by the bank on February 2
- **THEN** the merchant expense appears in January, not February, and the bank posting date remains retained evidence

#### Scenario: Refund arrives in a later month
- **WHEN** a PayPal refund is dated February for a January purchase without an explicit original-expense allocation
- **THEN** the refund offsets February spending at its actual CAD value without restating January

### Requirement: Disclose month completeness
A month SHALL be complete when every open account covers all of it, from that account's first covered date to its close date, PayPal included, and nothing in it waits for an answer that changes totals or for a file. A partly uncovered month SHALL be marked partial, naming the account and missing dates; the stretch after an account's last import up to today or its close date SHALL count as a hole. The status SHALL be one line per cause.

#### Scenario: Purchase waiting for a file
- **WHEN** every account is covered for the month but one PayPal purchase in it is waiting for a file
- **THEN** the month is partial and the status reads "Partial: 1 payment waiting for a file."

#### Scenario: Months with holes
- **WHEN** a card is missing Sep 1 to 14, chequing is missing Sep 26 to 30, 2 questions are open and 1 payment waits for a file
- **THEN** the status reads "Partial: Birch card is missing Sep 1-14, chequing is missing Sep 26-30. 2 questions. 1 payment waiting for a file."

### Requirement: Decide which questions keep a month incomplete
Only questions that change totals SHALL keep a month from being complete: PayPal links, unreadable groups, "What was this money?" and "What did X cost in CAD?". Rows without a category SHALL count as Uncategorized. A group answered "Leave it for now" SHALL keep its money out of totals and its month incomplete.

#### Scenario: Uncategorized rows do not block completeness
- **WHEN** a month is fully covered, has no open total-changing question and 12 rows lack a category
- **THEN** it reads "Complete, 12 uncategorized"

#### Scenario: Unanswered PayPal item
- **WHEN** an unreadable PayPal group is answered "Leave it for now"
- **THEN** its money stays out of totals and the status reads "Partial: 1 unanswered PayPal item."

### Requirement: Disclose unresolved PayPal report coverage
Reports SHALL NOT present potentially duplicated PayPal contributions as a reconciled total, and SHALL distinguish unresolved interpretation from ordinary category review and from understood funding awaiting a file.

#### Scenario: Unlinked merchant and bank evidence may overlap
- **WHEN** PayPal merchant events and provisional PayPal purchase outgoing bank charges may represent the same spending but a unique link cannot yet be established
- **THEN** reports mark the month incomplete rather than asserting that both contributions are distinct confirmed spending

#### Scenario: Foreign event has no actual CAD cost
- **WHEN** retained purchase and funding evidence establishes only a foreign-currency amount
- **THEN** the purchase counts at an estimate marked "about", CAD reports say so, and the native numeric amount is never treated as CAD spending

### Requirement: Keep independent dimensions
The system SHALL retain category, regularity and group independently, default category analysis to regular-only, and allow all spending. Untyped rows count by sign until they pair. Exclude typed transfers, paired transfers, trades and contributions from spending. Explicit refunds offset expenses in their posted month.

#### Scenario: Dining during travel
- **WHEN** a Dining expense is tagged irregular and Japan trip
- **THEN** it remains Dining but does not inflate regular Dining totals

### Requirement: Prorate irregular groups
The system SHALL allocate a trip total equally across all twelve months of its starting calendar year. Actual mode SHALL use transaction dates. Planned and actual amounts SHALL NOT be added together.

#### Scenario: Cross-year trip
- **WHEN** a 3600 trip starts in December 2026 and ends January 2027
- **THEN** prorated mode allocates 300 to each month of 2026 and actual mode retains payment dates

### Requirement: Replace plans on completion
The system SHALL support editable planned totals and Mark complete. Before completion the prorated base SHALL be max(planned total, net actual); afterward it SHALL be net actual. Later offsets SHALL recompute all affected months.

#### Scenario: Trip exceeds estimate
- **WHEN** an unfinished trip planned at 3600 has net actual 4200
- **THEN** prorated mode uses 350 per month; completion uses final net actual even if it is below the plan

### Requirement: Keep planning simple
The system SHALL not require category-level trip plans. Known actual category amounts SHALL remain categorized; any remaining planned amount SHALL appear as an explicitly unallocated planning amount without guessed category splits.

#### Scenario: Future trip estimate
- **WHEN** a future trip has a 2400 plan and no transactions
- **THEN** overall prorated planning includes 200 per month without adding fictional Dining spending

### Requirement: Prorate annual recurring costs
The system SHALL keep annual subscriptions and bills regular while allocating them across their twelve-month billing period in prorated mode, replacing rather than adding their actual charges.

#### Scenario: Annual subscription
- **WHEN** a 120 subscription covers July through June
- **THEN** prorated mode assigns 10 to each billing month and actual mode shows 120 in the payment month

### Requirement: Conserve cents
The system SHALL preserve exact CAD totals in allocations by distributing remainder cents deterministically to the earliest allocation months.

#### Scenario: Indivisible annual amount
- **WHEN** 100 cents is allocated over twelve months
- **THEN** four months receive 9 cents and eight receive 8 cents, totaling 100

### Requirement: Prevent overlapping spending allocations
An expense SHALL NOT be simultaneously allocated through an annual recurring obligation and an irregular group. Actual basis SHALL retain original economic-event dates; prorated basis SHALL replace affected actual contributions with their allocation schedule, not add both.

#### Scenario: Annual charge also has an irregular group
- **WHEN** a user tries to activate two overlapping allocation policies for one charge
- **THEN** the conflicting change is rejected for explicit resolution without changing raw evidence or double-counting the charge

### Requirement: Explain plans and allocation evidence
Prorated reports SHALL distinguish booked category allocations from unallocated planned remainder and retain links to original records or group plans. Planning amounts SHALL NOT be presented as imported purchases. Negative net allocation bases SHALL require review instead of inventing negative future reserves.

#### Scenario: Plan exceeds categorized actuals
- **WHEN** an incomplete irregular group has planned amount above its net actual spending
- **THEN** known actual categories keep their exact allocations and the positive excess appears only as Unallocated plan, with no invented merchant or category

#### Scenario: Offsets exceed an allocation base
- **WHEN** corrections make an annual or group net base negative
- **THEN** the app exposes a reviewable allocation problem and signed source evidence without generating fictitious negative planned reserves

### Requirement: Protect group plan revisions
Group plan, start-year and completion changes SHALL use revision checks and exact-operation receipts. Link/unlink and correction SHALL atomically recompute affected contributions without modifying raw source amounts or overwriting newer decisions.

#### Scenario: Completion races with another correction
- **WHEN** a group completion request uses an outdated plan or expense baseline
- **THEN** it conflicts without partially updating the allocation schedule and the user's draft remains available for explicit recovery

### Requirement: Publish coherent reports after PayPal reprocessing
Successful PayPal reprocessing SHALL update economic contributions, funding exclusions and coverage/problem state coherently. Newly established events SHALL retain their source dates and supported exact CAD amounts without duplicating prior occurrences. Existing report snapshots SHALL be invalidated when contributions change, and protected allocations SHALL not be silently broken.

#### Scenario: Reprocessing resolves a retained purchase and its funding match
- **WHEN** updated interpretation establishes a purchase from retained evidence and uniquely reconciles its provisional bank charge
- **THEN** reports atomically show the merchant contribution and remove the matched provisional contribution once, without an intermediate claimed-complete double count

#### Scenario: Another contribution page uses a pre-reprocessing snapshot
- **WHEN** a client requests the next contribution page after reprocessing changed its report snapshot
- **THEN** the old snapshot is rejected or served consistently rather than mixing old and newly derived contributions

#### Scenario: Reprocessing does not establish missing CAD value
- **WHEN** a newer interpretation still has no authoritative CAD evidence for a retained foreign event
- **THEN** the affected amount stays marked "about" and the report does not claim that running reprocessing alone established a complete CAD total

### Requirement: Separate native payment reconciliation from CAD valuation
A supported foreign purchase SHALL be recognizable, categorizable and eligible for account reconciliation without actual CAD conversion. Native amounts and expectations SHALL NOT enter totals as actual CAD, but a card-converted purchase SHALL count at an estimate marked "about" until its charge links. A native-currency match alone SHALL NOT supply actual CAD cost, and an open "What did X cost in CAD?" question SHALL keep its month incomplete; keeping the estimate closes it.

#### Scenario: USD account funds a USD purchase
- **WHEN** a USD purchase is reconciled with its USD incoming bank funds and USD outgoing bank charge in an account kept in USD
- **THEN** the relationship matches without claiming any PayPal conversion, and the purchase counts once at that day's Bank of Canada rate, marked "converted", with no question

#### Scenario: CAD account settles a foreign purchase
- **WHEN** an actual CAD outgoing bank charge is matched under the automatic or answered policy
- **THEN** that posted CAD amount replaces the estimate and the matched outgoing and incoming bank movements add no separate spending or income

#### Scenario: Matching prediction is available but no actual charge is linked
- **WHEN** account rules calculate an expected CAD charge without establishing actual CAD settlement
- **THEN** the expectation counts as an estimate marked "about", not as an actual CAD expense, a complete CAD total or a zero-cost event

### Requirement: Count foreign-currency account rows at the daily rate
Rows in an account kept in a foreign currency SHALL count at that day's Bank of Canada rate, shown as "converted", with no question. Each purchase SHALL contribute once whether its PayPal funding came from a foreign-currency account or PayPal converted it to CAD.

#### Scenario: Converted row is labeled
- **WHEN** a 20.00 USD row in a USD account counts at that day's rate
- **THEN** its CAD amount is marked "converted" and no question is raised

#### Scenario: PayPal purchase funded from the USD account
- **WHEN** a USD PayPal purchase is funded from a USD account row
- **THEN** the purchase counts once at the converted amount of the account row and the incoming bank funds add no second expense

#### Scenario: PayPal converts the purchase to CAD
- **WHEN** PayPal converts a USD purchase to CAD and the CAD charge hits a CAD account
- **THEN** the purchase counts once at the actual CAD amount

### Requirement: Recompute currency corrections without double counting
Currency corrections, account matches and supported valuation changes SHALL update reports, funding exclusions, inbox questions and snapshots coherently. Each purchase SHALL have at most one current reporting contribution; funding/conversion legs SHALL NOT add merchant expenses. Missing-value coverage SHALL count economic occurrences, not their matched funding legs. Existing history and protected decisions SHALL remain unchanged unless explicitly included in a valid correction.

#### Scenario: Foreign purchase counts once from either funding path
- **WHEN** one USD PayPal purchase is funded from a USD account and another is converted to CAD by PayPal
- **THEN** each counts exactly once, the first at the converted amount of its account row and the second at its actual CAD amount, with no double counting

#### Scenario: Retained foreign evidence becomes understood
- **WHEN** versioned re-evaluation recognizes an existing native purchase and its current account match
- **THEN** original occurrence identities and dates remain stable, duplicate purchase/funding contributions are prevented, and only the conditions actually resolved are cleared
- **AND** existing CAD history, allocations, categories and protected decisions remain unchanged unless explicitly included in a valid correction
