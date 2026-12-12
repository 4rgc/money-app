## ADDED Requirements

### Requirement: Recognize explicit PayPal refunds at their actual CAD value
The system SHALL derive a positive Expense offset from supported completed PayPal refund evidence. A foreign-currency refund SHALL use its associated exact CAD conversion, not the original purchase's exchange rate. Recognition SHALL be independent of withdrawal settlement and SHALL NOT infer original-expense allocation or original-month attribution.

#### Scenario: Foreign-currency refund has a different CAD value
- **WHEN** a completed PayPal refund has a uniquely consistent foreign-currency and positive CAD conversion chain
- **THEN** one refund offset uses the actual converted CAD cents, preserves every source row and follows existing category and regularity review without becoming income

#### Scenario: Refund withdrawal later fails
- **WHEN** an established PayPal refund's associated withdrawal is denied or reversed
- **THEN** the refund remains recognized while the movement's settlement is reconsidered separately, without counting the withdrawal or its reversals as additional refunds

#### Scenario: Refund CAD value cannot be established
- **WHEN** a card-converted refund has no PayPal CAD conversion
- **THEN** it counts at the estimate marked "about" and follows card-credit matching, without guessing the original exchange rate or silently ignoring the refund; only evidence that fits no supported case stays unreadable

#### Scenario: Completed CAD refund and card withdrawal
- **WHEN** a supported completed CAD Payment Refund coexists with an opposite completed General Card Withdrawal and their relationship is uniquely consistent
- **THEN** one positive Expense offset is recognized at the refund date, the withdrawal remains separate movement evidence and neither row is counted as income or a second refund

#### Scenario: Withdrawal settlement changes after refund recognition
- **WHEN** new lifecycle evidence changes an established refund's withdrawal settlement state without contradicting the merchant refund
- **THEN** only the supported movement relationships are reconsidered; the refund is neither dropped nor added again merely because settlement changed

### Requirement: Allocate repayments to original expenses in the inbox
After "Someone paid me back", the system SHALL suggest up to three expenses from any account dated from 60 days before to 4 days after the repayment, ranked by whether the repayment equals the expense's remaining cost or an even share of it (1/2 to 1/6) within 1 dollar or 3 percent, whichever is wider (limit as income-and-savings specifies), then by recency, with a search for the rest. One repayment SHALL cover one or many expenses, and allocations SHALL be unlinkable.

#### Scenario: Shared restaurant bill
- **WHEN** a 100 reimbursement is linked to a 200 restaurant expense
- **THEN** net Dining spending becomes 100 and both original records remain intact

#### Scenario: Suggest likely expenses
- **WHEN** a 50.00 repayment arrives and a 100.00 expense from 12 days earlier is in a different account
- **THEN** that expense is suggested as a half share, ranked ahead of unrelated expenses

### Requirement: Limit allocations to what is owed
An allocation SHALL lower that expense's cost. Allocations SHALL NOT exceed the repayment or an expense's remaining cost, several repayments to one expense SHALL add up to at most its cost, and an expense already fully paid back SHALL NOT be pickable. Any excess over the allocations SHALL count as income without asking.

#### Scenario: Excess is income
- **WHEN** a 100.00 repayment is allocated 60.00 to one expense
- **THEN** the other 40.00 counts as income without a question

#### Scenario: Expense already paid back
- **WHEN** an expense's remaining cost is zero
- **THEN** it reads "Already paid back" and cannot be selected

### Requirement: Split a repayment in a list-and-detail editor
Selecting several expenses SHALL open a split editor in the list-and-detail layout: expenses with search and checkboxes on the left, selected expenses with editable amounts and full, 1/2, 1/3 and 1/4 buttons on the right, and a running "Allocated $X of $Y, $Z left over (counts as income)". Amounts SHALL be prefilled in proportion to each expense's remaining cost, capped at that cost, then adjusted by the owner.

#### Scenario: Split across several expenses
- **WHEN** the owner selects several expenses for one repayment
- **THEN** a split editor opens in the list-and-detail layout with expenses and search on the left and the selected ones on the right with editable amounts and full, 1/2, 1/3 and 1/4 buttons, showing a running "Allocated $X of $Y, $Z left over (counts as income)"
- **AND** amounts are prefilled in proportion to each expense's remaining cost, only what is left after typed amounts is shared across untouched rows, and search results carry share labels

#### Scenario: Prefill rounds to whole cents within each cost
- **WHEN** the prefill is computed
- **THEN** whole cents are assigned by largest remainder and no amount exceeds that expense's remaining cost
- **AND** any part of the repayment beyond the selected expenses' remaining cost is left over and counts as income

#### Scenario: Phone split editor
- **WHEN** the owner opens the split editor on a phone
- **THEN** the expense list is shown first and then the selected expenses

### Requirement: Attribute to original expense
The system SHALL apply linked offsets to the original expense month and inherit its category, regularity and group. A separate cash-flow dashboard SHALL not be required.

#### Scenario: Delayed reimbursement
- **WHEN** January food is reimbursed in February
- **THEN** January spending is reduced and the source transaction still shows its February receipt date

### Requirement: Treat explicitly classified refunds as posted-month expense offsets
An explicitly classified refund SHALL be a positive-signed Expense, not income. It offsets expenses in its current posted month, retains its signed source amount, and uses the refunded expense's category and regularity. A positive sign alone SHALL NOT identify a refund. Original-expense matching, partial allocation/linking and attribution to the original month remain future work; without that workflow the refund affects only its posted month.

#### Scenario: Full reversal offsets to zero cents
- **WHEN** a 100-cent expense and an explicitly classified 100-cent positive refund share a posted month, category and regularity
- **THEN** their net expense for that category and month is zero cents, the refund is not income, and both signed source amounts remain unchanged

#### Scenario: Partial refund offsets exact cents in its posted month
- **WHEN** a 100-cent expense and an explicitly classified 40-cent positive refund share a posted month, category and regularity
- **THEN** net expense is 60 cents, the refund is not income, and the source amount remains positive 40 cents

#### Scenario: Cross-month refund before allocation linking exists
- **WHEN** an expense is posted in January and its explicitly classified refund is posted in February without an original-expense allocation
- **THEN** the positive refund offsets February expenses in the same category and regularity; January is not restated by an inferred link

### Requirement: Recompute derived totals
The system SHALL recompute affected reports and proration after link, unlink or correction without modifying raw imported values.

#### Scenario: Unlink reimbursement
- **WHEN** the user unlinks a 100 offset
- **THEN** the original expense returns to its prior total and the incoming payment returns to the inbox as "What was this money?"

#### Scenario: Reprocessing encounters an allocated or manually reviewed refund
- **WHEN** retained PayPal refund evidence is reprocessed after a confirmed allocation or manual review
- **THEN** the existing refund identity and protected decisions remain intact, or a conflicting update requires explicit review; reprocessing does not duplicate the offset, remove its allocation or silently change attribution

### Requirement: Preserve attribution without counting offsets twice
Linked offset portions SHALL replace their posted-month expense offset with original-expense attribution exactly once. The unlinked residual of a refund SHALL retain explicit classification, and the excess of a repayment over its allocations SHALL count as income. Allocation reads SHALL explain original and receipt dates, category, regularity, group and remaining allocatable amounts.

#### Scenario: Partially link a posted-month refund
- **WHEN** 40 cents of a 100-cent February refund is explicitly linked to a January expense
- **THEN** January receives only the linked 40-cent offset, February retains only its explicitly classified 60-cent residual and neither portion is counted twice

### Requirement: Validate allocation writes against both sides
Link/unlink operations SHALL atomically check incoming and expense revisions, nonnegative exact-cent amounts and both remaining allocation limits. Conflicting or unknown outcomes SHALL preserve drafts and require exact-operation reconciliation before retry without automatic replay.

#### Scenario: Concurrent allocation exceeds remaining amount
- **WHEN** another tab allocates part of either record before a pending allocation is submitted
- **THEN** the stale allocation is rejected without partial links or altered raw records and current remaining amounts are available for explicit rebase

### Requirement: Match card-converted refunds to card credits
A card-converted refund SHALL follow the estimate and near-charge rules against card credits. A refund SHALL be expected where its purchase was paid from: a card-funded purchase is refunded to that card and matched only there, and a balance-funded purchase is refunded to the PayPal balance and nothing is matched.

#### Scenario: Card-funded purchase is refunded
- **WHEN** a card-converted refund has exactly one credit on the paying card within 3 days and within 3 percent of its estimate
- **THEN** the credit links automatically once the refund has stopped waiting, and another card's credit is never offered

#### Scenario: Balance-funded purchase is refunded
- **WHEN** the original purchase was paid from the PayPal balance
- **THEN** the refund returns to the balance and no card credit is matched
