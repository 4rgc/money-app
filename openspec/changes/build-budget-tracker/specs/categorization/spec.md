## ADDED Requirements

### Requirement: Apply explicit merchant rules
The system SHALL apply approved rules before model decisions, support merchant defaults and always-review settings, and require explicit remember-for-merchant action to generalize a correction.

#### Scenario: One-off correction
- **WHEN** the user changes one Amazon purchase to Gifts without selecting remember
- **THEN** only that transaction changes

### Requirement: Score local decisions
The system SHALL use a replaceable local decision-model interface returning category scores and an insufficient-information outcome. Automatic acceptance SHALL require a configured evaluated threshold and no conflicting evidence.

#### Scenario: Uncertain merchant
- **WHEN** the best category score is below its configured threshold
- **THEN** the transaction enters the review queue with proposed choices

### Requirement: Evaluate automation
The system SHALL report accuracy among auto-accepted decisions, coverage, evaluation sample size and runtime cost against held-out confirmed data. Model versions, prompts, category sets and thresholds SHALL be versioned; material changes require reevaluation.

#### Scenario: Model replacement
- **WHEN** a new model is installed
- **THEN** previous validation does not automatically qualify it for unattended acceptance

### Requirement: Explain and reverse decisions
The system SHALL record rule or model provenance, display explanations based on actual decision evidence, permit manual override, and preview historical rule changes before applying them.

#### Scenario: Historical rule update
- **WHEN** a merchant rule would affect 80 existing transactions
- **THEN** the affected set is previewed and manual overrides remain protected unless explicitly included

### Requirement: Separate transaction type
The system SHALL distinguish expense, income, transfer, investment trade, contribution and unreviewed records before spending aggregation.

#### Scenario: Unreviewed deposit
- **WHEN** an incoming transaction has no reliable type
- **THEN** it remains visibly unreviewed rather than becoming salary or a refund automatically
