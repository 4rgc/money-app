## ADDED Requirements

### Requirement: Preview and validate tabular imports
The system SHALL import CSV and TSV through explicit account, column, date and sign mappings; preview before committing and reject invalid rows without partial writes.

#### Scenario: Invalid money
- **WHEN** a row has NaN, missing fields, an ambiguous unsupported date or fractional cents
- **THEN** the preview fails with a row error and no transaction is committed

### Requirement: Retain source records
The system SHALL retain raw source data, source row, mapping, account and normalized signed CAD cents. Investment trade details SHALL be retained for future features without entering consumption totals.

#### Scenario: ETF purchase
- **WHEN** a Wealthsimple record describes an ETF buy within a TFSA
- **THEN** the record remains available and contributes zero to spending and new contributions

### Requirement: Review duplicates
The system SHALL block exact file replay for the same account and flag overlapping records for review; it SHALL preserve distinct identical purchases within a source file.

#### Scenario: Repeated transit fares
- **WHEN** a file contains two identical same-day fares
- **THEN** both are offered for import, while matches against existing records are flagged and unchecked by default

### Requirement: Validate PDF extraction
The system SHALL support local PDF extraction with source-page provenance and reconciliation checks, routing uncertain extraction to review. Unsupported layouts SHALL fail visibly, never silently drop rows.

#### Scenario: Uncertain PDF table
- **WHEN** a locally extracted amount cannot be reconciled with the statement
- **THEN** the user sees the source and resolves the extraction before committing

### Requirement: Validate bank adapters
The system SHALL validate versioned Scotiabank, Amex and Wealthsimple mappings with sanitized representative fixtures before claiming bank-specific support. Generic column mapping alone SHALL not imply bank compatibility.

#### Scenario: New export layout
- **WHEN** headers change from a validated format
- **THEN** the import asks for mapping review rather than silently applying an obsolete layout
