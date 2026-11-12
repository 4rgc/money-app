## ADDED Requirements

### Requirement: Keep financial data local
The system SHALL perform parsing, categorization and storage on the desktop without transmitting financial data externally. The initial web server SHALL bind only to loopback, reject cross-origin writes and serve no third-party assets.

#### Scenario: Malicious website
- **WHEN** another origin attempts a JSON mutation
- **THEN** the local server rejects the request

### Requirement: Preserve and recover data
The system SHALL persist data locally, support documented backup and restoration, and exclude private statements/databases from version control. Derived data SHALL be rebuildable from retained source and decisions.

#### Scenario: Restart
- **WHEN** the app restarts with the same database
- **THEN** committed records and review decisions remain available

### Requirement: Degrade without a model
The system SHALL allow import, review and reporting when the local decision model is unavailable; it SHALL queue unresolved classifications rather than block all work.

#### Scenario: Model offline
- **WHEN** the model service is stopped
- **THEN** existing rules and manual review remain usable without any cloud fallback
