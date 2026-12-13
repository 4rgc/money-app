## ADDED Requirements

### Requirement: Import PayPal activity with retained evidence
The system SHALL offer a versioned PayPal CSV import into an explicitly selected dedicated PayPal account. Preview SHALL distinguish source rows from derived purchases, refunds, funding movements, understood bookkeeping and unresolved groups. Every original row and its provenance SHALL remain available without treating every row as a ledger expense.

#### Scenario: Preview and commit PayPal activity
- **WHEN** the user previews a supported PayPal export
- **THEN** the preview identifies the destination and proposed interpretations before explicit atomic commit, and committed interpretations retain links to all contributing source rows

#### Scenario: Unsupported PayPal layout
- **WHEN** required headers or date, currency or amount semantics are unsupported
- **THEN** the app reports the unsupported evidence without silently applying a generic sign mapping or partially importing fabricated purchases

### Requirement: Resolve consistent same-timestamp PayPal groups
The system SHALL automatically use matching source date, time and timezone to group PayPal evidence when row roles, currencies and exact amounts establish one consistent interpretation. Timestamp coincidence alone SHALL NOT resolve conflicting candidates. Transaction IDs SHALL NOT be assumed unique across lifecycle rows.

#### Scenario: CAD purchase and funding
- **WHEN** a completed CAD payment and a single same-timestamp CAD incoming bank funds record have equal opposite signed amounts and consistent roles
- **THEN** the app derives one merchant expense and one funding movement without an extra mandatory confirmation step

#### Scenario: Foreign purchase with CAD conversion
- **WHEN** a completed foreign-currency payment has one consistent same-timestamp conversion chain and corresponding CAD funding
- **THEN** the merchant comes from the payment and its exact integer CAD cost comes from the CAD conversion, without estimating an exchange rate or counting foreign and CAD rows as separate purchases

#### Scenario: Timestamp group has conflicting candidates
- **WHEN** same-timestamp rows permit multiple purchase, funding or conversion interpretations or have inconsistent amounts
- **THEN** the group remains unresolved with its evidence and reason, and no arbitrary interpretation is accepted

### Requirement: Distinguish PayPal lifecycle bookkeeping from spending
The system SHALL interpret PayPal type, status and related evidence together. Recognized authorizations, holds, voids and their supported bookkeeping sequences SHALL NOT become expenses. A pending funding status SHALL NOT invalidate an otherwise established completed purchase. Unsupported lifecycle combinations SHALL remain unresolved rather than being discarded.

#### Scenario: Completed payment with pending bank funding
- **WHEN** a supported completed payment has consistent incoming bank funds whose status is Pending
- **THEN** the purchase is recognized and funding remains separately tracked rather than dropping the purchase or treating funding as income

#### Scenario: Authorization is completed or voided
- **WHEN** supported evidence identifies authorization lifecycle rows, including a Completed authorization or an Other row reconciled to a voided hold
- **THEN** those rows remain inspectable bookkeeping and do not add spending; an Other label alone never authorizes exclusion

#### Scenario: Funding withdrawal is denied
- **WHEN** a withdrawal is followed by a supported denial or reversal sequence
- **THEN** the app tracks that lifecycle without treating the withdrawal as proven bank settlement, counting reversals as purchases, or undoing an independently established merchant refund

### Requirement: Preserve PayPal occurrences across overlapping exports
The system SHALL block exact file replay per account and reconcile supported overlapping PayPal activity without duplicating purchases, refunds or funding. Repeated transaction IDs across lifecycle states SHALL NOT erase distinct source evidence, and distinct identical purchases SHALL remain distinct.

#### Scenario: Later export repeats activity with a new status
- **WHEN** an overlapping export contains previously retained activity and additional lifecycle evidence
- **THEN** the app retains the evidence and updates only supported derived interpretation without creating another economic occurrence or overwriting manual decisions

#### Scenario: Overlapping export raises no question
- **WHEN** a PayPal export overlaps an earlier export and the merged activity is readable
- **THEN** the overlap is merged by counting identical rows without a preview warning or inbox question, and only a resulting unreadable group reaches the inbox

#### Scenario: Cut-off export lacks required evidence
- **WHEN** a group lacks evidence required to establish its meaning or exact CAD amount
- **THEN** unsupported interpretation remains unresolved, while an established native-currency event may separately lack CAD valuation; either condition can be reconsidered when later evidence arrives, without fabricated balancing rows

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

#### Scenario: Positive amount is not enough to identify a refund
- **WHEN** an imported positive amount has not been explicitly classified as an expense refund or Transfer
- **THEN** it keeps the configured sign-derived default and is not automatically converted to a spending offset from its sign alone

### Requirement: Retain source records
The system SHALL retain raw source data, source row, mapping, account and evidenced normalized signed CAD cents. Foreign-currency evidence SHALL retain its explicit currency and signed integer minor-unit amount separately from nullable CAD valuation; a missing CAD value SHALL NOT be represented by zero or by the foreign numeric amount. Investment trade details SHALL be retained for future features without entering consumption totals.

#### Scenario: ETF purchase
- **WHEN** a Wealthsimple record describes an ETF buy within a TFSA
- **THEN** the record remains available and contributes zero to spending and new contributions

### Requirement: Decide duplicates by coverage
The system SHALL block exact file replay for the same account and decide duplicates by coverage, not by a per-row flag. Rows dated outside every earlier import's coverage SHALL import as they are; inside the overlap, identical rows SHALL be counted so that copies already stored are skipped, surplus copies are imported and stored rows the file lacks are kept. Only posted rows SHALL be counted. The preview SHALL report the overlap in words.

#### Scenario: Repeated transit fares
- **WHEN** a file contains two identical same-day fares dated outside any earlier coverage
- **THEN** both are imported

#### Scenario: Statement overlaps the previous import
- **WHEN** a new file repeats 14 rows already stored for Sep 25 to 30 and adds one new row in that range
- **THEN** the 14 are skipped, the new row is imported, and the preview says "14 already there, 1 new"

#### Scenario: Surplus identical copies
- **WHEN** the overlap holds three identical rows in the new file and two already stored
- **THEN** two are skipped and one is imported

#### Scenario: Stored row missing from the new file
- **WHEN** a stored row inside the overlap is absent from the new file
- **THEN** the stored row is kept

#### Scenario: Declared range is wrong
- **WHEN** an earlier import's declared range was too wide
- **THEN** no row is lost; unmatched leftovers are imported rather than dropped

#### Scenario: Identity and leftovers
- **WHEN** rows inside the overlap share the same date, description and amount
- **THEN** they count as identical, and rows that match no stored row are imported silently

#### Scenario: Pending rows take no part
- **WHEN** a dropped pending row has the same date, description and amount as a posted row in the new file
- **THEN** the posted row is imported and the dropped row never counts

### Requirement: Declare the dates each import covers
Each import SHALL declare the date range it covers for its account, stored as date ranges and never as months. The preview SHALL show "This file covers <from> to <to>", prefilled from the first and last row dates and editable. A declared range SHALL stay editable after commit as a derived review field, not raw evidence. An import that predates this requirement SHALL get an inferred range, marked "inferred" and editable.

#### Scenario: Prefilled range
- **WHEN** a file's rows run from Sep 1 to Sep 30
- **THEN** the preview shows "This file covers Sep 1 to Sep 30" and the owner can change either date before committing

#### Scenario: Pending rows shorten the range
- **WHEN** a file's last 7 days contain a pending row the owner marked dropped, the earliest dated Sep 26
- **THEN** the prefilled range ends on Sep 25

#### Scenario: Edit the range after commit
- **WHEN** the owner corrects an import's covered range after commit
- **THEN** only the derived coverage changes and the raw rows and source text stay unchanged

#### Scenario: Older import has no declared range
- **WHEN** an import from before coverage existed is shown on the Imports timeline
- **THEN** its range comes from its first and last row dates and is marked "inferred"

### Requirement: Close an account
The system SHALL provide a Close account action that records a stop date. After that date the account SHALL count toward no month's completeness.

#### Scenario: Close a card
- **WHEN** the owner closes a card with stop date Oct 31
- **THEN** months from November no longer need that card's coverage, and its earlier coverage is unchanged

### Requirement: Show coverage on the Imports timeline
The Imports screen SHALL show a timeline per account with covered ranges, inferred ranges marked, close dates and the holes between ranges. The stretch after an account's last import, up to today or its close date, SHALL be shown as a hole. The timeline SHALL show the same holes that the Overview month status names.

#### Scenario: Gap between two statements
- **WHEN** an account's imports cover Sep 15 to 25 and Oct 1 to 31
- **THEN** the timeline shows a hole for Sep 26 to 30

#### Scenario: Account has not been imported recently
- **WHEN** an open account's last import ends Oct 15 and today is Oct 28
- **THEN** the timeline shows Oct 16 to Oct 28 as a hole

### Requirement: Drop pending charges at import
The system SHALL drop pending charges at import; they are not money spent. The mapping SHALL offer an optional status column and a posted value, prefilled "posted". Without a status column the preview SHALL ask "Any of these still pending?" over the file's last 7 days, nothing ticked by default. The prefilled coverage SHALL end the day before the earliest dropped pending row, and the posted charge SHALL arrive in a later file with no pending-to-posted matching.

#### Scenario: File has a status column
- **WHEN** the mapping names a status column and rows with another value than posted appear
- **THEN** those rows are dropped, counted in the preview as pending, and the covered range ends before the earliest of them

#### Scenario: File has no status column
- **WHEN** the owner previews a file without a status column
- **THEN** the preview lists the last 7 days' rows under "Any of these still pending?" with none ticked, and ticked rows are dropped

#### Scenario: Pending charge later posts
- **WHEN** a later file contains the posted version of a dropped pending charge
- **THEN** it imports as a normal row with no matching against the dropped row

### Requirement: Map a details column
The mapping SHALL offer an optional details column: one secondary text column per format, stored with each row and shown under the description. Every description check, including the PayPal mention test and rule matching, SHALL search the details as well. For the bank layout the details SHALL be the sub-description; for the chequing export they SHALL be `payee`, with `transaction_sub_type` as the description.

#### Scenario: PayPal named only in the details
- **WHEN** a statement row's details contain PayPal and its description does not
- **THEN** the row is a candidate PayPal outgoing bank charge

#### Scenario: Details shown with the description
- **WHEN** a row has details
- **THEN** the transaction and any inbox question show the details under the description

### Requirement: Keep foreign-currency account rows as transactions
Rows in an account kept in a foreign currency SHALL be ordinary transactions that retain their original amount and currency, so rules, categories, types and pairing apply to them. Their CAD value SHALL be derived as spending-and-proration specifies.

#### Scenario: USD account row
- **WHEN** a row of 20.00 USD is imported into an account kept in USD
- **THEN** the transaction retains 20.00 USD and a rule or category can be applied to it

#### Scenario: Missing daily rate
- **WHEN** the rate for the row's date is unavailable under the rate-date policy
- **THEN** the row's CAD value is unavailable rather than guessed, and the missing value is disclosed

### Requirement: Recognize received personal PayPal payments
The PayPal parser SHALL recognize personal payments received through PayPal, not only merchant payments, and keep their source rows. The inbox specifies the question they raise.

#### Scenario: Friend sends money through PayPal
- **WHEN** an imported PayPal export contains a completed personal payment received
- **THEN** the parser reads it as a received payment, not as an unreadable group

### Requirement: Read raw PayPal rows from the stored import text
The system SHALL read raw PayPal rows back from the stored import text and SHALL NOT re-parse them from a file. The row index SHALL NOT be the lookup key for a row whose field spans several lines.

#### Scenario: Show the raw rows of a group
- **WHEN** an inbox question or Transactions detail shows a PayPal group's raw rows
- **THEN** they come from the stored import text, and no source file is reopened

#### Scenario: Multi-line field
- **WHEN** a PayPal export holds a field that spans several lines
- **THEN** the stored text still returns each row whole, and no row is cut or shifted by the line break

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
The redesigned Imports screen SHALL separate file/account selection, mapping, preview and explicit commit, show field/row validation errors with recovery actions and preserve valid setup inputs after errors. The preview SHALL report overlap with earlier imports in words and SHALL NOT offer row checkboxes; unwanted rows are excluded later like any transaction. Changing file, account or mapping SHALL invalidate an existing or in-flight preview before commit is available.

#### Scenario: Change mapping during preview
- **WHEN** the user changes the source file, account, date format, column mapping or expense-sign convention while a preview is loaded or being requested
- **THEN** the old preview cannot be committed and a late response cannot restore its commit action; the user must preview the current setup

#### Scenario: Correct an invalid import
- **WHEN** preview rejects invalid source rows or mapping
- **THEN** the screen explains the affected field or row, retains valid setup values and permits a corrected preview without writing a partial import

#### Scenario: Commit the previewed file
- **WHEN** the user explicitly commits the preview
- **THEN** duplicate protection and same-file identical-purchase semantics remain unchanged, the pending commit cannot be submitted twice, and an uncertain network result is reconciled before replaying a write

#### Scenario: PayPal import has unreadable groups
- **WHEN** a committed PayPal import leaves unreadable groups
- **THEN** the screen shows a link to the inbox questions rather than the questions themselves

#### Scenario: Refused file
- **WHEN** the importer refuses a file for a bad row, an unsupported format or an exact re-import
- **THEN** the error stays on this screen and no inbox question is created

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

### Requirement: Return to reusable import setup after finalization
After a successful import or verified recovery that the file is finalized, Imports SHALL return to File and account, clear the finalized file, and retain the selected account and mapping for another file. Recovery SHALL NOT replay the import. File-finalized status alone does not prove this tab's exact row selection.

#### Scenario: Import succeeds
- **WHEN** the selected rows are imported successfully
- **THEN** the finalized file is cleared, File and account is shown, and the account and mapping remain selected for the next import

#### Scenario: Recover a finalized file without claiming exact selection proof
- **WHEN** recovery verifies that the file is finalized
- **THEN** Imports returns to File and account, clears the finalized file, retains account and mapping, and does not submit the import again; recovery does not claim proof of this tab's exact submitted row selection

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

### Requirement: Interpret supported PayPal evidence by economic relationships
PayPal interpretation SHALL use supported evidence roles, statuses, currencies, signed amounts, source identifiers and lifecycle context rather than merchant-specific rules, fixed group layouts or row order. Timestamp equality, a Completed status or net-zero balance alone SHALL NOT prove an economic event or justify discarding evidence.

#### Scenario: Supported relationships appear in different layouts
- **WHEN** supported purchase/refund, funding, conversion and bookkeeping evidence has one consistent interpretation despite changed merchants, identifiers, row order or optional bookkeeping
- **THEN** the same economic relationships resolve with exact amounts and retained provenance rather than requiring the original sample layout

#### Scenario: A balanced group has competing interpretations
- **WHEN** a timestamp group nets to zero but multiple merchant, conversion or funding relationships remain possible
- **THEN** the conflicting evidence stays unresolved instead of resolving by balance alone or selecting the first candidate

### Requirement: Allow consistent authorizations alongside completed purchases
Supported pending or completed authorizations SHALL remain bookkeeping when uniquely consistent with an established completed purchase using available currency, amount and lifecycle/merchant evidence. Their coexistence SHALL NOT require an absent void row or create another expense. Conflicting authorization evidence SHALL remain reviewable, not be globally ignored.

#### Scenario: CAD purchase has funding and completed authorization
- **WHEN** a completed CAD payment, opposite consistent pending funding and a completed authorization establish one supported purchase interpretation
- **THEN** one purchase and its funding are recognized, the authorization remains inspectable bookkeeping and no additional spending is created

#### Scenario: Converted purchase also has authorization
- **WHEN** a foreign payment has uniquely consistent explicit CAD conversion/funding evidence and a compatible authorization in the purchase currency
- **THEN** one purchase uses the exact converted CAD cost without the authorization invalidating it or adding another charge

#### Scenario: Completed CAD authorization differs from the final funded purchase
- **WHEN** one timestamp group contains a unique completed CAD purchase, one completed negative CAD authorization naming the same non-empty merchant, and one supported positive CAD deposit exactly funding the final purchase
- **THEN** the authorization MAY differ in amount in either direction and remains bookkeeping; the final purchase determines spending, with every source row retained
- **AND** the system SHALL NOT infer that the difference is a tip, create another expense for the difference, or require a merchant-specific exception

#### Scenario: Changed authorization lacks final-payment evidence
- **WHEN** an authorization differs in amount but lacks the unique exact CAD purchase/deposit relationship, is still pending, names another or no merchant, uses another currency, or competes with another authorization
- **THEN** the changed authorization remains unresolved rather than being discarded or used to invent a CAD cost

#### Scenario: Authorization contradicts the established relationship
- **WHEN** an authorization's available amount, currency, merchant or lifecycle evidence conflicts with the proposed purchase relationship and does not meet the supported completed-CAD adjustment conditions
- **THEN** the contradiction remains unresolved and is explained rather than being excluded solely because the row is labeled authorization

### Requirement: Establish CAD cost from explicit linked evidence
A foreign PayPal merchant event SHALL require uniquely linked authoritative CAD evidence before contributing an actual CAD amount, with estimate rules as income-and-savings specifies. Supported conversion evidence SHALL establish the foreign cancellation and exact CAD value. Foreign funding alone, a displayed exchange-rate field or a similar numeric bank amount/date SHALL NOT justify an invented CAD value.

#### Scenario: Purchase and card funding are both foreign currency
- **WHEN** a completed foreign purchase is funded in that same foreign currency without authoritative linked CAD evidence
- **THEN** a uniquely supported native-currency purchase and its incoming bank funds can be recognized without inventing CAD value; when the funding account is kept in that currency the purchase counts at that day's Bank of Canada rate, marked "converted", with no question, and funding is not another purchase

#### Scenario: Later retained evidence establishes CAD value
- **WHEN** additional evidence uniquely establishes the missing CAD conversion for a retained foreign event
- **THEN** the event can resolve at the evidenced CAD value without duplicating the merchant occurrence or altering its original source date

### Requirement: Retain native currency without silently reinterpreting history
The system SHALL preserve native purchase and movement amounts with explicit currency, currency precision and source provenance independently of CAD valuation. Import mapping SHALL explicitly identify the currency supplied by the source or the selected account's confirmed currency context. Existing imports, normalized CAD fields, identities and decisions SHALL NOT be silently relabeled from account names, descriptions or amount similarity.

#### Scenario: USD source amount has no CAD value
- **WHEN** supported PayPal evidence establishes a USD purchase and corresponding USD incoming bank funds
- **THEN** the native amounts remain inspectable as USD and can support account reconciliation without becoming CAD cents or requiring a fabricated conversion

#### Scenario: Existing account history needs a currency correction
- **WHEN** retained source evidence shows that an earlier import's currency interpretation needs correction
- **THEN** a revision-bound preview and explicit confirmation identify affected records and reports before derived changes, preserving original source values and protected decisions

### Requirement: Calculate account-specific expected charges
The system SHALL retain explicitly configured effective-dated conversion rules tied to stable funding-account identities. Rules SHALL identify billing currency, dated exchange-rate source and direction, rate-date policy, conversion fee and rounding. Expected charges SHALL be calculated separately for each eligible account in its billing currency using exact decimal or rational arithmetic. With no rule the Bank of Canada rate SHALL apply; a missing rate or rule conflict SHALL mean no estimate.

#### Scenario: Account applies a percentage conversion fee
- **WHEN** a foreign purchase is expected to be converted to CAD by an account configured with a 2.5 percent fee
- **THEN** the expected amount uses the dated foreign-to-CAD rate multiplied by 1.025, records the applied rule/rate/date, and is labeled expected rather than an actual posted cost
- **AND** the calculation applies the account rule's rounding without binary floating-point financial arithmetic

#### Scenario: Account has no FX rule
- **WHEN** a foreign purchase could have been paid by an account with no entered FX rule
- **THEN** its "about" estimate uses the dated Bank of Canada rate alone, with no fee, as ADR 0018 decides

#### Scenario: Account is charged in the purchase currency
- **WHEN** the account's billing currency matches the purchase and no applicable conversion is evidenced or configured
- **THEN** the comparison uses that currency without inventing a conversion fee or claiming that the native match establishes CAD valuation

#### Scenario: Rate is unavailable for the required date
- **WHEN** the applicable rule cannot obtain its required rate from retained local data under its explicit date policy
- **THEN** expected conversion remains unavailable and the inbox asks "What did X cost in CAD?"; the system does not silently select another date or infer a rate from an arbitrary nearby transaction

#### Scenario: Purchase date the Bank did not publish
- **WHEN** a purchase date is on or before the latest stored Bank of Canada observation date but has no observation, and a published observation exists within the seven calendar days before it
- **THEN** the expected conversion uses the most recent preceding published observation and records the requested date, the actual rate date and that a preceding day was used
- **AND** when the preceding observation is more than seven calendar days earlier the rate is unavailable and the inbox asks "What did X cost in CAD?"

#### Scenario: Purchase date after the latest stored observation
- **WHEN** a purchase date is after the latest stored observation and every weekday since that observation through the purchase date is a weekend or an official Bank of Canada holiday that applies to its Ottawa Head Office
- **THEN** the expected conversion uses the latest stored observation and records both dates and that the official holiday calendar justified it
- **AND** when any such weekday is not an applicable holiday, or no holiday calendar was ever retrieved, the rate is unavailable as not yet published; Quebec-only and other-province holidays never count

#### Scenario: Holiday calendar cannot be refreshed
- **WHEN** the Bank's holiday calendar request fails while the rate request succeeds
- **THEN** the new rates are kept, previously retrieved holiday versions stay in the local record, and the two outcomes are reported separately

### Requirement: Prefer explicit conversion evidence over calculated expectations
Supported PayPal conversion records SHALL remain retained and linked to their economic event. A uniquely evidenced conversion SHALL determine its converted amount before account prediction. Predictions SHALL NOT overwrite contradictory evidence, discard conversion rows or apply another conversion fee to an already converted charge. A confirmed actual CAD outgoing bank charge SHALL establish actual CAD purchase cost separately from the matching expectation.

#### Scenario: PayPal has already converted a purchase
- **WHEN** a foreign purchase has a uniquely supported foreign cancellation and exact CAD conversion
- **THEN** matching uses the evidenced CAD amount without applying the account's hypothetical foreign conversion fee again

#### Scenario: Posted charge differs slightly from its prediction
- **WHEN** a valid confirmed match identifies an actual CAD outgoing bank charge whose amount differs from the expected value
- **THEN** the actual CAD amount supplies the purchase's CAD cost while the expected value, difference and conversion evidence remain inspectable

### Requirement: Account for every retained PayPal row
Interpretation SHALL retain each source row as economic, movement, bookkeeping or explicitly unresolved evidence. Unknown types, incompatible amounts/statuses and competing relationships SHALL NOT be silently discarded to force success. Different lifecycle roles SHALL NOT require identical transaction IDs, and repeated IDs SHALL NOT erase distinct evidence. The inbox specifies how unresolved groups are asked about.

#### Scenario: Unknown row accompanies a familiar layout
- **WHEN** an otherwise familiar group also contains a row whose economic role cannot be established
- **THEN** that row and the unresolved impact remain visible instead of being ignored to reproduce a known sample's result

#### Scenario: Distinct role identifiers are consistent
- **WHEN** a payment, its supported funding and its authorization have different transaction IDs but their other relationship evidence uniquely agrees
- **THEN** differing role identifiers alone do not invalidate the supported interpretation

### Requirement: Reprocess retained PayPal evidence without reimporting files
Versioned reprocessing SHALL reconsider retained unresolved evidence without file reupload or bypassing replay protection. It SHALL preserve stable economic identities, raw sources and manual decisions while atomically updating supported derived events, funding relationships, problems and reports. Changed protected or linked baselines SHALL conflict for review rather than be overwritten.

#### Scenario: Updated interpretation understands existing evidence
- **WHEN** retained unresolved groups are re-evaluated under a newer supported interpretation
- **THEN** newly established events use the existing retained evidence without another import, duplicate economic occurrences or lost source links

#### Scenario: Reprocessing is repeated
- **WHEN** the same retained evidence is reprocessed again without new facts
- **THEN** event counts, exact amounts, occurrence identities and inbox questions remain stable rather than accumulating duplicates

#### Scenario: Manual or linked state changes during reprocessing
- **WHEN** a manual decision or allocation/recurrence relationship changes after the reprocessing baseline was established
- **THEN** the conflicting update is refused or surfaced for explicit review without partially overwriting protected decisions or breaking financial relationships
