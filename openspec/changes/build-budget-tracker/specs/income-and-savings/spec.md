## ADDED Requirements

### Requirement: Link PayPal purchases to their bank charges when unambiguous
A statement row whose description or details mention PayPal SHALL be a candidate PayPal purchase outgoing bank charge; amount alone SHALL NOT qualify. The unique exact opposite of a purchase's incoming bank funds, within 7 days and nearest on both sides, SHALL link automatically once the purchase stops waiting, unless the owner protected or typed it by hand. A tie, or such a candidate, SHALL ask "Which charge paid for X?" listing the row. Undo is as the inbox specifies.

#### Scenario: Existing merchant rule left the bank entry as an expense
- **WHEN** a PayPal purchase outgoing bank charge categorized by an earlier rule has one exact opposite counterpart within 7 days and its purchase is no longer waiting
- **THEN** the charge links as funding, the PayPal purchase supplies the spending once, and the link appears in Handled for you

#### Scenario: Competing candidates
- **WHEN** two candidates tie for the nearest date or competing purchases claim one charge
- **THEN** the system links neither and asks "Which charge paid for X?" listing the charges

#### Scenario: Charge is already linked
- **WHEN** a candidate charge is already linked to another purchase
- **THEN** it is not offered or linked again

#### Scenario: Protected or typed row is the unique candidate
- **WHEN** the only exact opposite charge was typed or categorized manually by the owner, or carries a protected decision
- **THEN** nothing links automatically and the purchase asks "Which charge paid for X?" with that charge listed

### Requirement: Match PayPal funding to the right statement row
Funding matches SHALL require exact opposite non-zero CAD cents, different owned accounts and bank dates within seven calendar days either side of the PayPal funding date. The closest eligible date SHALL take priority; only a unique closest match in both directions SHALL link. Each movement SHALL match at most once, and links SHALL be re-derived on every import so import order does not matter.

#### Scenario: Match PayPal and bank imports in either order
- **WHEN** both a PayPal purchase outgoing bank charge and its uniquely eligible PayPal funding counterpart are available
- **THEN** matching runs regardless of import order and excludes both funding legs from spending and income while retaining the merchant purchase as spending

#### Scenario: Understood funding awaits bank evidence
- **WHEN** the app understands a PayPal funding movement but an account that could have paid it does not yet cover its dates
- **THEN** the purchase is waiting and listed as waiting for a file, without inventing a bank transaction and without a processing error

#### Scenario: Closest eligible bank posting wins
- **WHEN** multiple exact-CAD candidates fall within the inclusive seven-calendar-day window and one is uniquely closest in both directions
- **THEN** the closest candidate is linked rather than leaving the relationship unresolved merely because farther candidates exist

#### Scenario: Equally close counterparts remain indistinguishable
- **WHEN** eligible candidates tie for the smallest absolute calendar-day distance or competing movements prevent a unique closest relationship
- **THEN** no candidate is chosen arbitrarily and the inbox asks "Which charge paid for X?"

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

### Requirement: Settle typed transfers by their type
A row typed as a transfer by a rule or the owner SHALL be excluded from spending with no question, whether or not it pairs and whatever account it points to; a contribution likewise. An untyped row SHALL count by its sign as an expense or income until it pairs, an uncategorized expense counting as Uncategorized; a paired row SHALL be a transfer. Transactions SHALL mark an unpaired typed transfer "no matching row found". Card payments MAY be typed on both sides the same way.

#### Scenario: Row typed as a transfer without a pair
- **WHEN** a rule types a debit as a transfer and no opposite row exists in another owned account
- **THEN** it is excluded from spending with no question and Transactions marks it "no matching row found"

#### Scenario: Typed row that does pair
- **WHEN** a row typed as a transfer pairs with an opposite row
- **THEN** it stays excluded from spending, settled by its type, and the pair is shown

#### Scenario: Untyped row counts by sign
- **WHEN** an untyped debit has no pair
- **THEN** it counts as an Uncategorized expense, and an untyped credit counts as income until it pairs or is answered

#### Scenario: Card payment typed on both sides
- **WHEN** a card payment is typed as a transfer on both the chequing and card sides
- **THEN** both are excluded from spending with no question

#### Scenario: Previously confirmed Transfer records
- **WHEN** this behavior meets a ledger with past rows confirmed as Transfer that never paired
- **THEN** they stop counting as spending, past months are recomputed, and Handled for you shows one entry such as "6 past transfers no longer count as spending (-$1,240.00)" linking to those rows in Transactions; raw records are unchanged

### Requirement: Pair opposite rows between the owner's accounts automatically
Untyped rows SHALL pair automatically when their amounts are exactly opposite, they belong to two of the owner's accounts, they are within 7 days of each other, each is the other's only candidate and both dates are covered. A paired row SHALL be a transfer whatever its description. A typed row SHALL NOT be re-decided by pairing; when one does pair, the pair SHALL stand. Pairs SHALL be visible and undoable, as the inbox specifies.

#### Scenario: Pair a unique exact opposite
- **WHEN** a 500.00 debit in chequing and a 500.00 credit in savings are 2 days apart and neither has another candidate
- **THEN** they become a transfer whatever their descriptions, are excluded from expenses and income, and keep their raw records and signed amounts

#### Scenario: Other account does not cover the dates
- **WHEN** the 7 days around a row are not all covered on the other account
- **THEN** the row counts by its sign until it pairs

#### Scenario: Collision leaves rows unpaired
- **WHEN** more than one candidate has the same exact opposite amount
- **THEN** nothing pairs and the inbox asks nothing

#### Scenario: More than seven days apart
- **WHEN** two otherwise matching rows are 8 days apart
- **THEN** they do not pair

#### Scenario: Typed row stands
- **WHEN** a row typed by the owner as a contribution has an exact opposite in another account
- **THEN** pairing does not change its type, and if the two pair, the pair stands

### Requirement: Re-derive pairs when rows arrive or are typed
Pairing SHALL be re-derived on every import and whenever a row is typed as Transfer by a saved rule, accepted local categorization or the owner, so import order does not matter. An unaccepted model proposal SHALL NOT write or trigger pairing.

#### Scenario: Sequential imports are checked in either order
- **WHEN** two accounts' matching rows are imported sequentially in either account order
- **THEN** the later import pairs the unique exact match once both dates are covered

#### Scenario: Accepted classification pairs with an existing leg
- **WHEN** a saved rule, accepted local categorization or the owner types a row as Transfer and an exact opposite leg is unpaired in another owned account
- **THEN** pairing is re-derived and a unique match becomes a transfer

#### Scenario: Unaccepted proposal does not pair or write
- **WHEN** a local model proposes Transfer but no rule or owner has accepted it
- **THEN** the proposal alone does not change transaction type or trigger pairing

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

### Requirement: Wait for coverage before concluding that no charge was found
A PayPal purchase SHALL be waiting while some open account that could have paid it does not cover the 7 days on either side of its date. An account could have paid only if it is open, kept in CAD, and has ever had an outgoing bank charge that mentions PayPal. Once every such account covers those days and nothing links, the purchase SHALL be "no charge found", which counts at PayPal's CAD amount and is silent unless the inbox has candidates to offer, as the inbox specifies.

#### Scenario: Statement ends before the purchase window closes
- **WHEN** a card that has paid PayPal before has a statement ending 3 days after a purchase
- **THEN** the purchase is waiting, an exact charge in the file does not link yet, and the purchase counts at PayPal's amount

#### Scenario: Every account covers the window
- **WHEN** every account that could have paid covers 7 days either side and no charge matches
- **THEN** the purchase becomes no charge found without a question

#### Scenario: Foreign-currency account cannot have paid
- **WHEN** an account is kept in a foreign currency
- **THEN** it does not make a CAD purchase wait

### Requirement: Link only after a purchase stops waiting
Every automatic link, CAD matches included, SHALL wait until the purchase has stopped waiting. A card paying PayPal for the first time SHALL make nothing wait, and its charge SHALL still link when its statement arrives. A PayPal purchase after a close date that no imported account paid SHALL read "paid from an account you don't import".

#### Scenario: A new card pays PayPal for the first time
- **WHEN** a card with no earlier PayPal-mentioning charge is imported after a purchase
- **THEN** the purchase was not waiting for it, and the card's charge links when it is present and matches

#### Scenario: Exact charge in an incomplete statement
- **WHEN** an exact opposite charge is present but a card that could have paid does not yet cover the 7 days around the purchase
- **THEN** nothing links yet

#### Scenario: Purchase after a close date
- **WHEN** a PayPal purchase falls after an account's close date and no imported account paid it
- **THEN** it reads "paid from an account you don't import"

### Requirement: Link card-converted purchases only when one near charge qualifies
A card-converted purchase SHALL count at an estimate marked "about" until its charge links: the card's FX rule prediction when one exists, else the Bank of Canada rate alone. It SHALL link automatically only when it has stopped waiting, exactly one PayPal-mentioning charge is within 3 days and 3 percent of the estimate, both limits inclusive, and no other purchase claims that charge. Otherwise the inbox SHALL ask "Did this charge pay for X?". The linked charge SHALL supply the CAD that counts.

#### Scenario: One charge within both limits
- **WHEN** the purchase has stopped waiting, estimate 82.79, and one unclaimed PayPal-mentioning charge of 84.12 exists 2 days away
- **THEN** the charge links automatically and 84.12 counts instead of the estimate

#### Scenario: Charge is outside a limit
- **WHEN** the nearest charge is 4 days away or more than 3 percent off
- **THEN** nothing links automatically and the inbox asks "Did this charge pay for X?" or, when no charge is near, "What did X cost in CAD?"

#### Scenario: Two purchases claim one charge
- **WHEN** a charge qualifies for two purchases
- **THEN** neither links automatically and the inbox asks "Did this charge pay for X?" for each purchase

#### Scenario: No charge links
- **WHEN** a card-converted purchase has stopped waiting and no charge links
- **THEN** the inbox asks "What did X cost in CAD?", as the inbox specifies

#### Scenario: Protected or linked conflicts
- **WHEN** an otherwise compatible charge has conflicting protected decisions or allocation/recurrence relationships
- **THEN** it stays in ambiguity checks and the answer is asked rather than overwriting those decisions

#### Scenario: FX rules are entered, not learned
- **WHEN** the owner enters an FX rule for a card
- **THEN** the estimate tightens, and answers alone never create or change an FX rule

#### Scenario: Estimate without a rule
- **WHEN** the card has no FX rule
- **THEN** the estimate uses the Bank of Canada rate alone

#### Scenario: Several cards have FX rules
- **WHEN** more than one card has an FX rule
- **THEN** each card's near charges are checked against that card's own rule, and the estimate shown before a link uses the rule of the card that last paid this merchant, else the Bank of Canada rate alone

### Requirement: Compare expected charges account by account
The account-based path SHALL compare each compatible owned account's expected charge with its outgoing bank charges in the same billing currency, using that account's own rule. The 3-day and 3-percent limits SHALL be measured in the charged currency, and the charge SHALL be eligible, unused and free of competing purchase claims. Zero or multiple qualifying charges SHALL go to the inbox question rather than an automatic link.

#### Scenario: Percentage is measured in the charged currency
- **WHEN** the outgoing account charge is denominated in USD
- **THEN** its expected and actual values are compared in USD within 3 percent, not by comparing USD and CAD numeric amounts

#### Scenario: Each card is checked against its own rule
- **WHEN** two cards have different FX rules and each has a near charge
- **THEN** each charge is compared with the expected value from its own card's rule

### Requirement: Compare percentage limits on integer cents
Every percentage limit in this change SHALL be compared on integer cents without rounding: |difference| × 100 ≤ percent × expected. This applies to the 3 percent card limit, the 5 percent near-charge offer and the repayment share limit, where a repayment r matches 1/n of an expense's remaining cost c when 100 × |r × n − c| ≤ max(10000 × n, 3 × c).

#### Scenario: Limit falls on a boundary
- **WHEN** an expected charge of 10000 cents differs by exactly 300 cents
- **THEN** it is within 3 percent, and a difference of 301 cents is not

#### Scenario: No rounding of the expected amount
- **WHEN** the expected amount is 3333 cents and the difference is 100 cents
- **THEN** it is not within 3 percent, because 100 × 100 exceeds 3 × 3333

#### Scenario: Repayment matches an even share
- **WHEN** an expense has 10000 cents remaining and a repayment of 5100 cents is compared with half of it
- **THEN** 100 × |5100 × 2 − 10000| = 20000 is within max(20000, 30000), so it matches, while 5200 cents gives 40000 and does not

### Requirement: Preserve timestamp precision in the three-day policy
The expected-value path SHALL use an inclusive absolute elapsed-time limit of 72 hours when both records provide usable timezone-aware timestamps. Otherwise it SHALL use an inclusive absolute difference of three retained source calendar days, disclose date-only precision, and SHALL NOT invent a time or shift a date-only bank record into a guessed timezone. This path SHALL NOT replace or weaken the exact-CAD, seven-day nearest-on-both-sides policy.

#### Scenario: Timestamp or amount is at a boundary
- **WHEN** a candidate is exactly 72 hours away with usable timestamps and exactly 3 percent off
- **THEN** it meets both limits; a candidate more than 72 hours away or more than 3 percent off does not

#### Scenario: Bank source contains dates only
- **WHEN** an outgoing charge lacks a usable timestamp
- **THEN** the system uses source calendar-day distance, accepts at most three days for the automatic window, and does not fabricate intraday closeness

### Requirement: Link a near charge only by an explicit answer
When a purchase has no automatic link, the inbox SHALL let the owner pick a current compatible charge, including alternatives outside the automatic limits, or answer that it was something else. Saving the answer SHALL atomically save one link and its supported valuation, preserve source identities and metadata, and prevent duplicate use. Protected merchant or linked conflicts SHALL require separate resolution. Answers SHALL NOT create or change FX rules.

#### Scenario: User chooses among near charges
- **WHEN** the question lists several near charges and the owner picks one
- **THEN** only that link is saved, with the owner's answer recorded as its authority, and the question shows the percent off and days apart for each charge beforehand

#### Scenario: Charge is no longer available
- **WHEN** another operation uses the selected charge before the answer saves
- **THEN** the answer conflicts without a partial link or duplicate spending and the question is refreshed

#### Scenario: Answer that it was something else
- **WHEN** the owner answers that the charge did not pay for the purchase
- **THEN** the pair is rejected and the charge gets its own "What was this PayPal charge?" question
- **AND** a card-converted purchase gets "What did X cost in CAD?", while a CAD purchase falls back to no charge found, silent and counted at PayPal's CAD amount
