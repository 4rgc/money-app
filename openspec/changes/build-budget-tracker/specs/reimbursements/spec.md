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
- **WHEN** foreign-currency refund evidence lacks a unique supported CAD conversion
- **THEN** the group remains unresolved rather than estimating CAD value, guessing the original exchange rate or silently ignoring the refund

#### Scenario: Completed CAD refund and card withdrawal
- **WHEN** a supported completed CAD Payment Refund coexists with an opposite completed General Card Withdrawal and their relationship is uniquely consistent
- **THEN** one positive Expense offset is recognized at the refund date, the withdrawal remains separate movement evidence and neither row is counted as income or a second refund

#### Scenario: Withdrawal settlement changes after refund recognition
- **WHEN** new lifecycle evidence changes an established refund's withdrawal settlement state without contradicting the merchant refund
- **THEN** only the supported movement relationships are reconsidered; the refund is neither dropped nor added again merely because settlement changed

### Requirement: Link offsets in the UI
The system SHALL let users link refunds or reimbursements to one or more original expenses, allocate partial amounts, view suggestions, and unlink allocations. Allocations SHALL not exceed the incoming amount or remaining expense amount; unmatched excess requires separate classification.

#### Scenario: Shared restaurant bill
- **WHEN** a 100 reimbursement is linked to a 200 restaurant expense
- **THEN** net Dining spending becomes 100 and both original records remain intact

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
- **THEN** the original expense returns to its prior total and the incoming payment requires classification

#### Scenario: Reprocessing encounters an allocated or manually reviewed refund
- **WHEN** retained PayPal refund evidence is reprocessed after a confirmed allocation or manual review
- **THEN** the existing refund identity and protected decisions remain intact, or a conflicting update requires explicit review; reprocessing does not duplicate the offset, remove its allocation or silently change attribution

### Requirement: Preserve attribution without counting offsets twice
Linked offset portions SHALL replace their posted-month expense offset with original-expense attribution exactly once. Unlinked residuals SHALL retain explicit classification. Allocation reads SHALL explain original and receipt dates, category, regularity, group and remaining allocatable amounts.

#### Scenario: Partially link a posted-month refund
- **WHEN** 40 cents of a 100-cent February refund is explicitly linked to a January expense
- **THEN** January receives only the linked 40-cent offset, February retains only its explicitly classified 60-cent residual and neither portion is counted twice

### Requirement: Validate allocation writes against both sides
Link/unlink operations SHALL atomically check incoming and expense revisions, nonnegative exact-cent amounts and both remaining allocation limits. Conflicting or unknown outcomes SHALL preserve drafts and require exact-operation reconciliation before retry without automatic replay.

#### Scenario: Concurrent allocation exceeds remaining amount
- **WHEN** another tab allocates part of either record before a pending allocation is submitted
- **THEN** the stale allocation is rejected without partial links or altered raw records and current remaining amounts are available for explicit rebase
