## ADDED Requirements

### Requirement: Show categories and trends
The system SHALL show category and total spending, actual/prorated modes, regular-only/all filters, and drill-down to contributing records. Incomplete imports and unreviewed counts SHALL be visible.

#### Scenario: Incomplete month
- **WHEN** a month has unreviewed transactions
- **THEN** its total is identified as incomplete and links to review

### Requirement: Support optional targets
The system SHALL support optional monthly category targets and over/under amounts without requiring every category to have a target. Regular targets SHALL compare regular spending on the chosen reporting basis.

#### Scenario: Untargeted category
- **WHEN** the user sets a Dining target but no Transportation target
- **THEN** both categories remain visible and only Dining shows target variance

### Requirement: Define remaining money
The system SHALL distinguish actual-period remaining money from planned budget capacity. Actual remaining SHALL be net take-home deposits minus confirmed external savings contributions and all net expenses on the selected basis; payroll RRSP SHALL not be deducted twice. Gross salary alone SHALL not determine spendable cash.

#### Scenario: Savings and spending
- **WHEN** take-home is 6500, TFSA contributions are 500 and total actual net expenses are 3000
- **THEN** actual-period remaining is 3000, regardless of gross salary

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
