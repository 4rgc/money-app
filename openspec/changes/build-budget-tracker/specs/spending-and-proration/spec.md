## ADDED Requirements

### Requirement: Keep independent dimensions
The system SHALL retain category independently from regular/irregular classification and optional group, default category analysis to regular-only, and allow an all-spending view.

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
