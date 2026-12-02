## ADDED Requirements

### Requirement: Explicitly reconcile categorized bank PayPal expenses
The system SHALL preview and explicitly confirm an existing bank Expense and established PayPal purchase/funding relationship as one atomic correction. Exact opposite CAD funding, different accounts, inclusive seven-day and complete-pool mutual unique-closest policy SHALL apply. Raw imports, identities and unrelated decisions SHALL remain unchanged. Ambiguous, missing or linked evidence SHALL NOT be forced into a match.

#### Scenario: Existing merchant rule left the bank entry as an expense
- **WHEN** a categorized bank PayPal expense has one eligible imported purchase/funding counterpart and the user confirms its current preview
- **THEN** the bank retains category metadata but becomes matched PayPal funding, the merchant purchase supplies spending once, and all changes and an exact-operation receipt commit together

#### Scenario: Protected bank classification requires explicit inclusion
- **WHEN** the selected bank entry has a protected manual decision
- **THEN** the correction requires specific acknowledgment for that bank entry and does not authorize changes to protected merchant metadata or unrelated manual history

#### Scenario: Competing candidates or changed state
- **WHEN** candidates tie, financial relationships conflict or the workspace/rule/review baseline changes after preview
- **THEN** the operation refuses the correction without partial changes or arbitrary matching

### Requirement: Reconcile PayPal funding with bank-side PayPal transfers
The system SHALL classify bank activity identified as PayPal through accepted rules or explicit review as PayPal transfers. Funding matches SHALL require exact opposite non-zero CAD cents, different owned accounts and bank dates within seven calendar days either side of the PayPal funding date. The closest eligible date SHALL take priority; only a unique closest match in both directions SHALL pair. Each movement SHALL match at most once.

#### Scenario: Match PayPal and bank imports in either order
- **WHEN** both a bank-side PayPal transfer and its uniquely eligible PayPal funding counterpart are available
- **THEN** reconciliation runs regardless of import order and excludes both funding legs from spending and income while retaining the merchant purchase as spending

#### Scenario: Understood funding awaits bank evidence
- **WHEN** the app understands a PayPal funding movement but no eligible bank counterpart has been imported
- **THEN** it remains in a visible pending-match state without inventing a bank transaction; ordinary exact-CAD pending matching is not a processing error, while the account-based expected-value path exposes its separately required matching review

#### Scenario: Closest eligible bank posting wins
- **WHEN** multiple exact-CAD candidates in eligible accounts fall within the inclusive seven-calendar-day window and one is uniquely closest in both directions
- **THEN** the closest candidate is matched rather than leaving the relationship unresolved merely because farther candidates exist

#### Scenario: Equally close counterparts remain indistinguishable
- **WHEN** eligible candidates tie for the smallest absolute calendar-day distance or competing movements prevent a unique closest relationship
- **THEN** the affected relationship remains unresolved, no candidate is chosen arbitrarily and an unresolved-processing notification identifies the conflict

#### Scenario: Keep source dates when comparing bank activity
- **WHEN** the app compares a PayPal funding date with a bank's date-only posting
- **THEN** it uses retained source calendar dates without inventing a bank timezone or shifting a date-only bank record, and a posting more than seven days away is ineligible

#### Scenario: Withdrawal denial does not establish a bank match
- **WHEN** a PayPal withdrawal has supported denial or reversal evidence
- **THEN** its original pending row alone cannot establish completed bank settlement, and any derived relationship affected by the new evidence is safely reconsidered without rewriting raw records or unrelated decisions

### Requirement: Preserve deposits and existing non-spending records
The system SHALL retain ordinary imported income/deposit classification and existing Contribution and investment-trade records without counting them as spending. Future category budgets SHALL NOT require payroll profiles or registered-contribution identification. Moving registered-savings scope SHALL NOT remove data, tables or existing classifications.

#### Scenario: Plan without registered savings
- **WHEN** the user has ordinary deposits and existing manually classified Contribution or investment-trade records but no payroll profile
- **THEN** spending and future category budgets remain usable, imported classifications are retained and the excluded records do not become consumption

### Requirement: Distinguish Transfer from Personal transfer
A `Transfer` SHALL mean a possible movement, not a proven personal one. Only a paired `Personal transfer` between different owned accounts SHALL be excluded from expenses and income. Until paired, negative Transfers SHALL be expenses and positive Transfers SHALL offset expenses, defaulting to Other; neither is income. Category remains editable, and unmatched Transfers remain reviewable without requiring a counterpart.

#### Scenario: Keep an unpaired outgoing Transfer in expenses
- **WHEN** a negative signed amount is confirmed as Transfer and no eligible opposite-signed leg exists in another owned account
- **THEN** it remains an editable Transfer and an expense in Other by default, appears in the Transfers review queue, and is not treated as a proven Personal transfer

#### Scenario: Keep an unpaired incoming Transfer as an expense offset
- **WHEN** a positive signed amount is confirmed as Transfer and no eligible opposite-signed leg exists in another owned account
- **THEN** it remains an editable Transfer and reduces expenses in Other by default, is not counted as income, and appears in the Transfers review queue

#### Scenario: Preserve Transfer review while no match exists
- **WHEN** no eligible counterpart is ever imported
- **THEN** the record remains an editable unpaired Transfer in the Transfers review queue and its expense or expense-offset treatment remains in effect without a permanent classification lock

#### Scenario: Preserve previously confirmed Transfer history
- **WHEN** the new Personal transfer distinction is introduced to a ledger with previously confirmed Transfer records
- **THEN** migration or compatibility behavior does not silently reinterpret those records or change their historical report totals

### Requirement: Pair only exact opposite-signed Transfers
The system SHALL pair only non-zero Transfer legs with equal absolute integer CAD cents, opposite signs and different owned accounts. Each leg can pair once. The system SHALL pair a unique exact candidate automatically and SHALL NOT choose arbitrarily among collisions. Collision handling remains open.

#### Scenario: Pair a unique exact opposite-signed amount
- **WHEN** a newly confirmed Transfer has exactly one unpaired, opposite-signed Transfer candidate with the same absolute integer CAD cents in a different owned account
- **THEN** the two legs become a Personal transfer for reporting and are excluded from expenses and income, while their raw records and signed amounts remain unchanged

#### Scenario: Recheck earlier unmatched Transfers
- **WHEN** a Transfer is imported and confirmed after a potential opposite-signed leg from another owned account was already left unpaired
- **THEN** the new Transfer is checked against eligible existing unpaired Transfers and a unique exact match becomes a Personal transfer

#### Scenario: Never pair a leg more than once or within one account
- **WHEN** pairing is evaluated
- **THEN** a leg can belong to at most one pair, the two legs must belong to different owned accounts, and a same-account or already-paired leg is ineligible

#### Scenario: Leave an exact-amount collision without an arbitrary pair
- **WHEN** more than one eligible opposite-signed Transfer candidate has the same exact absolute amount
- **THEN** the system does not choose an arbitrary candidate; collision resolution remains an open product decision, with no additional mandatory user action introduced by this requirement

### Requirement: Keep all unmatched Transfers reviewable
The Review Transfers tab SHALL list every unpaired Transfer. Users SHALL be able to edit its expense category without removing Transfer identity or eligibility for later pairing.

#### Scenario: Review an unpaired Transfer
- **WHEN** a Transfer has no eligible opposite-signed leg in another owned account
- **THEN** it appears in the Review Transfers tab and its expense category can be edited while it remains eligible for later pairing

### Requirement: Attempt pairing when Transfer classification is accepted
When a saved rule or accepted local categorization classifies a transaction as Transfer, or the user confirms Transfer in Review, the system SHALL immediately check for an exact opposite-signed leg in another owned account. An unaccepted model proposal SHALL NOT write or trigger pairing.

#### Scenario: Accepted saved-rule Transfer pairs with an existing leg
- **WHEN** an import receives a Transfer classification from a saved rule and an exact opposite-signed leg is already unpaired in another owned account
- **THEN** the system immediately attempts pairing and makes a unique match a Personal transfer

#### Scenario: Accepted local categorization triggers pairing
- **WHEN** local categorization accepts Transfer for a transaction and an exact opposite-signed leg is already unpaired in another owned account
- **THEN** the system immediately attempts pairing and makes a unique match a Personal transfer

#### Scenario: User-confirmed Transfer pairs with an existing leg
- **WHEN** the user confirms a Transfer in Review and an exact opposite-signed leg is already unpaired in another owned account
- **THEN** the system immediately attempts pairing and makes a unique match a Personal transfer

#### Scenario: Sequential imports are checked in either order
- **WHEN** two accounts' matching Transfers are imported sequentially in either account order
- **THEN** classification of the later leg immediately checks the earlier unmatched leg and pairs the unique exact match

#### Scenario: Unaccepted proposal does not pair or write
- **WHEN** a local model proposes Transfer but the proposal has not been accepted by an eligible saved rule or user confirmation
- **THEN** the proposal alone does not change transaction type or trigger pairing

#### Scenario: Review every unpaired Transfer
- **WHEN** one or more Transfers remain unmatched
- **THEN** the Review Transfers tab lists each unpaired leg and permits category editing without removing Transfer identity or eligibility for later pairing

#### Scenario: Record a friend's repayment as an expense offset
- **WHEN** the user classifies a positive repayment from a friend as Transfer, assigns it Dining, and there is no opposite-signed leg in another owned account
- **THEN** it remains an unpaired Transfer that offsets Dining expenses, is not income or a Personal transfer, and remains eligible for later pairing

### Requirement: Validate foreign-purchase funding against derived CAD value
CAD funding for an established foreign PayPal purchase SHALL be validated against its evidenced CAD cost, not its foreign numeric amount. Consistent pending funding SHALL remain eligible under the supported completed-purchase policy. Bank matching SHALL retain exact opposite CAD cents, different accounts, the inclusive seven-day window and mutual unique-closest selection.

#### Scenario: Pending CAD funding supports a converted purchase
- **WHEN** explicit conversion establishes a foreign purchase's CAD cost and a pending CAD funding deposit exactly offsets that cost
- **THEN** the foreign numeric amount does not prevent recognition of the supported funding relationship or reconciliation with its uniquely eligible posted bank counterpart

#### Scenario: CAD funding contradicts converted cost
- **WHEN** a funding amount does not exactly agree with the established CAD event value
- **THEN** the conflicting relationship remains unresolved rather than comparing unlike currencies or guessing a balancing amount

### Requirement: Treat supported card withdrawals as PayPal movements
Supported PayPal card withdrawals, including `General Card Withdrawal`, SHALL be retained as movements separate from merchant refunds and purchases. Their signed amount, currency, status and relationship evidence SHALL determine their supported role. Recognized PayPal movement rows SHALL NOT independently create income, expenses or additional refunds.

#### Scenario: Card withdrawal follows an established refund
- **WHEN** a completed CAD refund and opposite completed card withdrawal establish a supported relationship
- **THEN** the refund remains a merchant offset while the withdrawal is tracked separately without adding spending, income or another refund

### Requirement: Reconcile detected bank-side PayPal candidates only after acceptance
Literal bank-description detection SHALL identify a PayPal-transfer candidate without pairing or changing financial treatment before acceptance. Acceptance through existing confirmed-rule or explicit-review authority SHALL invoke the established funding matching policy. Identification alone SHALL NOT exclude provisional bank spending or invent the underlying merchant category.

#### Scenario: Detected candidate is still unconfirmed
- **WHEN** a bank description produces a PayPal-transfer candidate that has not been accepted
- **THEN** no type/category write or funding match occurs merely from detection and existing provisional treatment remains unchanged

#### Scenario: Accepted candidate has no funding counterpart
- **WHEN** a detected bank-side movement is accepted as PayPal transfer but no uniquely eligible funding counterpart exists
- **THEN** its provisional spending and applicable overlap warnings remain visible instead of treating identification as proof of reconciliation

### Requirement: Reconcile account-based expected charges only when uniquely eligible
The account-based path SHALL compare each compatible owned account's expected charge with its outgoing bank charges in the same billing currency. Automatic reconciliation SHALL require exactly one compatible charge within an inclusive one-day window and strictly less than 50 cents absolute amount difference in the charged currency. The charge SHALL be eligible, unused and free of competing purchase claims. Protected or linked conflicts SHALL require review.

#### Scenario: One compatible CAD charge meets both limits
- **WHEN** exactly one compatible unused CAD charge is within one day and differs from its account-specific expected value by less than C$0.50 without a competing purchase claim
- **THEN** the eligible relationship can reconcile automatically without requiring the user to select an otherwise unique match

#### Scenario: No charge or multiple charges meet the limits
- **WHEN** zero or more than one compatible charge falls within both automatic limits
- **THEN** no automatic match is saved and an actionable notification opens current matching review; the closest candidate is not automatically chosen merely because it ranks first

#### Scenario: Threshold is measured in the charged currency
- **WHEN** the outgoing account charge is denominated in USD rather than CAD
- **THEN** its expected and actual values are compared in USD with a strict US$0.50 threshold, not by comparing USD and CAD numeric amounts

#### Scenario: One charge is claimed by two purchases
- **WHEN** a charge qualifies for multiple purchases even though each purchase individually sees only that charge
- **THEN** neither relationship is automatically established and the competing claims remain reviewable

#### Scenario: Compatible charge has protected or linked decisions
- **WHEN** an otherwise compatible outgoing charge has conflicting protected decisions or allocation/recurrence relationships
- **THEN** the charge remains in ambiguity checks and requires review rather than being silently excluded to manufacture uniqueness or having its decisions overwritten

### Requirement: Preserve timestamp precision in the one-day policy
The expected-value path SHALL use an inclusive absolute elapsed-time limit of 24 hours when both records provide usable timezone-aware timestamps. Otherwise it SHALL use an inclusive absolute difference of one retained source calendar day, disclose date-only precision, and SHALL NOT invent a time or shift a date-only bank record into a guessed timezone. This new path SHALL NOT replace or weaken the existing exact-CAD, inclusive-seven-day mutual-closest policy.

#### Scenario: Timestamp or amount is at a boundary
- **WHEN** a candidate is exactly 24 hours away with usable timestamps and 49 cents different
- **THEN** it meets those two automatic limits; a candidate more than 24 hours away or exactly 50 cents different does not

#### Scenario: Bank source contains dates only
- **WHEN** an outgoing charge lacks a usable timestamp
- **THEN** the system uses source calendar-day distance, accepts at most one day for the automatic window, and does not fabricate intraday closeness

### Requirement: Confirm reviewed foreign-payment matches atomically
Review SHALL permit explicit selection of current compatible outgoing charges, including alternatives outside automatic limits. A fresh financial preview SHALL precede confirmation. Confirmation SHALL atomically save one relationship and supported valuation, preserve source identities/metadata, prevent duplicate use and require specific protected bank consent. Protected merchant or linked conflicts SHALL require separate resolution. Learning SHALL require separate consent.

#### Scenario: User chooses among multiple ranked charges
- **WHEN** review shows multiple compatible outgoing charges and the user selects one and confirms its current preview
- **THEN** only that selected relationship is saved, with the manual selection recorded as authority rather than falsely described as an automatic unique match
- **AND** preview identifies the purchase, incoming bank funds, outgoing charge, native/billed currencies, expectation/rule/rate, actual amount, time/value differences, protection and reporting effects before confirmation

#### Scenario: Charge is no longer available at confirmation
- **WHEN** another operation uses the selected charge or changes a protected relationship after preview
- **THEN** confirmation conflicts without a partial match, changed rules or duplicate spending
