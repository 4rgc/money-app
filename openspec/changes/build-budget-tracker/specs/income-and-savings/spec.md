## ADDED Requirements

### Requirement: Separate salary and deposits
The system SHALL accept effective-dated gross salary and payroll RRSP deductions while using imported pay deposits as actual take-home income. RRSP deductions SHALL not be subtracted from net deposits a second time.

#### Scenario: Payroll RRSP
- **WHEN** gross income is 10000, payroll RRSP is 1000 and the actual pay deposit is 6500
- **THEN** actual take-home is 6500 and the RRSP contribution is reported separately

### Requirement: Count TFSA contributions once
The system SHALL recognize confirmed TFSA contribution transfers once across both account legs, exclude internal investment buys and sells, and distinguish withdrawals and registered-account transfers from new contributions.

#### Scenario: Two-sided contribution
- **WHEN** a 500 debit and matching TFSA credit are imported
- **THEN** contributions total 500, not 1000, and spending is unchanged

### Requirement: Reconcile internal transfers
The system SHALL pair internal account transfers and credit-card payments without double-counting spending or income; ambiguous matches require review.

#### Scenario: Credit-card payment
- **WHEN** a chequing debit pays an imported Amex balance
- **THEN** the payment is a transfer and original card purchases remain the expenses
