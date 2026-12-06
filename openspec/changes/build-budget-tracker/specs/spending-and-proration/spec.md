## ADDED Requirements

### Requirement: Count each PayPal economic event once
PayPal reporting SHALL distinguish merchant purchases and refunds from funding and lifecycle bookkeeping. Understood PayPal funding rows SHALL NOT independently create expense or income. An unmatched bank-side PayPal charge SHALL retain provisional expense treatment; reconciliation SHALL remove that provisional contribution atomically when the merchant event supplies spending.

#### Scenario: Bank charge is imported before PayPal activity
- **WHEN** a bank-side PayPal charge has no reconciled PayPal funding counterpart
- **THEN** it retains its editable provisional expense treatment until reconciliation, rather than disappearing from spending merely because PayPal was identified

#### Scenario: Merchant event replaces provisional bank spending
- **WHEN** a bank-side PayPal charge is reconciled with funding for a PayPal purchase already present or committed in the same operation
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

### Requirement: Disclose unresolved PayPal report coverage
Reports SHALL mark affected scopes incomplete when PayPal processing cannot establish economic events or cannot rule out overlap with provisional bank spending. They SHALL distinguish unresolved interpretation from ordinary category review and understood funding awaiting a bank match, and SHALL NOT present potentially duplicated contributions as a reconciled total.

#### Scenario: Missing interpretation affects a report
- **WHEN** a retained PayPal group cannot be interpreted or its CAD value cannot be established
- **THEN** the affected report identifies incomplete coverage and links to unresolved evidence without inventing an expense, refund or balancing transfer

#### Scenario: Unlinked merchant and bank evidence may overlap
- **WHEN** PayPal merchant events and provisional bank-side charges may represent the same spending but a unique funding match cannot be established
- **THEN** reports disclose unreconciled overlap and incomplete totals rather than asserting that both contributions are distinct confirmed spending

#### Scenario: Foreign event has no established CAD cost
- **WHEN** retained purchase and funding evidence establishes only a foreign-currency amount
- **THEN** the purchase and its matching state remain inspectable independently of CAD valuation, while CAD reports disclose the missing value and incomplete coverage rather than treating the event as verified zero or converting its native numeric amount into CAD spending

### Requirement: Keep independent dimensions
The system SHALL retain category, regularity and group independently, default category analysis to regular-only, and allow all spending. Unpaired Transfers remain expenses or offsets until paired as Personal transfers. Exclude paired Personal transfers, trades and contributions from spending. Explicit refunds offset expenses in their posted month.

#### Scenario: Dining during travel
- **WHEN** a Dining expense is tagged irregular and Japan trip
- **THEN** it remains Dining but does not inflate regular Dining totals

### Requirement: Prorate irregular groups
The system SHALL allocate a trip total equally across all twelve months of its starting calendar year. Actual mode SHALL use transaction dates. Planned and actual amounts SHALL never be added together.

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
- **THEN** the report keeps the missing-evidence warning and does not claim that running reprocessing alone established a complete CAD total

### Requirement: Separate native payment reconciliation from CAD valuation
A supported foreign purchase SHALL be recognizable, categorizable and eligible for account reconciliation without actual CAD conversion. Native amounts and expectations SHALL NOT enter actual CAD totals. An actual matched CAD outgoing charge SHALL supply actual CAD cost; a native-currency match alone SHALL NOT. Missing CAD value SHALL remain actionable with scope-specific incomplete CAD coverage even when the payment relationship is understood.

#### Scenario: USD account funds a USD purchase
- **WHEN** a USD purchase is reconciled with its USD incoming bank funds and USD outgoing bank charge
- **THEN** the relationship can be matched without claiming any CAD conversion, while the purchase still requires separate supported CAD valuation for CAD reporting

#### Scenario: CAD account settles a foreign purchase
- **WHEN** an actual CAD outgoing bank charge is matched under the supported automatic or explicit-review policy
- **THEN** that posted CAD amount supplies the merchant purchase's actual CAD cost and the matched outgoing and incoming bank movements do not add separate spending or income

#### Scenario: Matching prediction is available but no actual charge is linked
- **WHEN** account rules calculate an expected CAD charge without establishing actual CAD settlement
- **THEN** the expectation is shown as matching evidence, not an actual CAD expense, a complete CAD total or a zero-cost event

### Requirement: Recompute currency corrections without double counting
Currency corrections, account matches and supported valuation changes SHALL update reports, funding exclusions, notifications and snapshots coherently. Each purchase SHALL have at most one current reporting contribution; funding/conversion legs SHALL NOT add merchant expenses. Missing-value coverage SHALL count economic occurrences, not their matched funding legs. Existing history and protected decisions SHALL remain unchanged unless explicitly included in a valid correction.

#### Scenario: Retained foreign evidence becomes understood
- **WHEN** versioned re-evaluation recognizes an existing native purchase and its current account match
- **THEN** original occurrence identities and dates remain stable, duplicate purchase/funding contributions are prevented, and only the conditions actually resolved are cleared
- **AND** existing CAD history, allocations, categories and protected decisions remain unchanged unless explicitly included in a valid correction
