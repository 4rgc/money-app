## ADDED Requirements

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

### Requirement: Recompute derived totals
The system SHALL recompute affected reports and proration after link, unlink or correction without modifying raw imported values.

#### Scenario: Unlink reimbursement
- **WHEN** the user unlinks a 100 offset
- **THEN** the original expense returns to its prior total and the incoming payment requires classification
