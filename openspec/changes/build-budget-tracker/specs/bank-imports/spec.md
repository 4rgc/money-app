## ADDED Requirements

### Requirement: Preview and validate tabular imports
The system SHALL import CSV and TSV through explicit account, column, date and sign mappings; preview before committing and reject invalid rows without partial writes.

#### Scenario: Invalid money
- **WHEN** a row has NaN, missing fields, an ambiguous unsupported date or fractional cents
- **THEN** the preview fails with a row error and no transaction is committed

### Requirement: Default transaction type from sign mapping
The system SHALL use the configured expense sign to assign an editable initial transaction type. A non-zero amount matching the expense sign SHALL default to expense, an amount with the opposite sign SHALL default to income, and a zero amount SHALL remain unreviewed.

#### Scenario: Positive expense amounts
- **WHEN** the user configures expenses as positive and imports a positive purchase and a negative deposit
- **THEN** the purchase is normalized as a negative expense and the deposit as positive income

#### Scenario: Correct a sign-derived default
- **WHEN** a sign-derived expense or income is actually a transfer, investment trade or contribution
- **THEN** the user can change its transaction type without modifying the retained source amount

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

### Requirement: Guide import through explicit review steps
The redesigned Imports screen SHALL separate file/account selection, mapping, preview and explicit commit. It SHALL show field/row validation errors with recovery actions, preserve valid setup inputs after errors, and distinguish suspected historical overlaps from distinct identical rows within the file. Changing file, account or mapping SHALL invalidate an existing or in-flight preview before commit is available.

#### Scenario: Change mapping during preview
- **WHEN** the user changes the source file, account, date format, column mapping or expense-sign convention while a preview is loaded or being requested
- **THEN** the old preview cannot be committed and a late response cannot restore its commit action; the user must preview the current setup

#### Scenario: Correct an invalid import
- **WHEN** preview rejects invalid source rows or mapping
- **THEN** the screen explains the affected field or row, retains valid setup values and permits a corrected preview without writing a partial import

#### Scenario: Commit reviewed selections
- **WHEN** the user explicitly commits selected preview rows
- **THEN** duplicate protection and same-file identical-purchase semantics remain unchanged, the pending commit cannot be submitted twice, and an uncertain network result is reconciled before replaying a write

### Requirement: Select or create a persistent import account
Import setup SHALL let users select an existing account or explicitly create and select a new account with a stable ID. Creation SHALL persist independently of importing a file. Exact duplicate names SHALL NOT create duplicate accounts. Loading, empty and failed account-list states SHALL be distinguishable, and uncertain creation outcomes SHALL be reconciled before retrying.

#### Scenario: Select an existing account
- **WHEN** the user selects a previously created account during import setup
- **THEN** preview and final confirmation identify that account as the destination, and duplicate/replay checks use the selected account's identity

#### Scenario: Create an account and cancel the import
- **WHEN** the user explicitly creates an account during setup and then cancels or leaves without importing
- **THEN** the account is saved and selected after successful creation, remains available for a later import, and no transactions are created merely by creating the account

#### Scenario: Account name already exists
- **WHEN** the user attempts to create an account with an exact existing name
- **THEN** no duplicate account is created and the interface offers the existing account for explicit selection without renaming or merging accounts

#### Scenario: Change the destination after preview
- **WHEN** the user selects or creates a different destination account after a preview is loaded or while it is being requested
- **THEN** the old preview cannot be committed, late responses cannot restore it, and a new preview is required for the selected account

#### Scenario: Account list is unavailable
- **WHEN** loading the account list fails
- **THEN** the interface shows a recoverable error with retry rather than presenting the failure as an empty account list or inventing a selected account

#### Scenario: Account creation acknowledgment is lost
- **WHEN** an explicit account-creation request has an uncertain outcome
- **THEN** the interface preserves the submitted name, checks saved account state before permitting another creation attempt, and does not automatically replay the request

### Requirement: Migrate name-based account history safely
The system SHALL migrate existing account names into persistent accounts with stable IDs and link historical imports and transactions without automatically merging case or spelling variants. Migration SHALL preserve raw records, amounts, categories, account-scoped rules and existing replay protection. Migration SHALL be atomic and leave the prior schema and records intact on failure.

#### Scenario: Upgrade a populated name-based ledger
- **WHEN** an existing ledger containing imports and transactions identified by account name is upgraded
- **THEN** each distinct existing name is represented by a persistent account, historical records are associated with the correct account, and stored names, raw source, signed amounts, reviewed categories and report totals remain unchanged

#### Scenario: Preserve distinct legacy names
- **WHEN** existing account names differ in case or spelling
- **THEN** migration does not automatically combine their records, and each retains its own account identity

#### Scenario: Preserve replay protection after migration
- **WHEN** a previously imported file is submitted again for its migrated account
- **THEN** the existing exact replay protection still rejects it despite the introduction of account IDs, while account-scoped overlap behavior remains unchanged

#### Scenario: Preserve account-scoped categorization rules
- **WHEN** existing category rules or description mappings are scoped to a migrated account name
- **THEN** they remain applicable to that same account without becoming global or applying to another account, and confirmed decisions remain unchanged

#### Scenario: Roll back a failed account migration
- **WHEN** migration fails after starting to create or link persistent accounts
- **THEN** all partial schema and data changes are rolled back, the prior ledger remains intact, and retrying the migration can complete without duplicate accounts or lost history
