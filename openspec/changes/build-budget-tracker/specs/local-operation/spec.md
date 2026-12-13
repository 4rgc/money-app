## ADDED Requirements

### Requirement: Recover inbox answers without replay
Links between PayPal purchases and bank charges SHALL be made automatically when unambiguous and otherwise through inbox questions. Pending or uncertain writes SHALL retain global conflicting-write locks across navigation and recover by exact-operation receipts without automatic replay or persistent browser financial storage.

#### Scenario: Inspect and postpone a question
- **WHEN** a user browses candidate charges, opens original rows or chooses Later on a question
- **THEN** financial records and rules remain unchanged, and keyboard focus and full evidence remain reachable in narrow/enlarged layouts and both themes

#### Scenario: Answer reply is lost
- **WHEN** an answer commits but its reply is lost
- **THEN** recovery verifies the exact submitted operation before unlocking, survives navigation and process restart through the saved receipt, and does not infer success from equal categories or a visible link alone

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

### Requirement: Deliver the modular local frontend
The frontend SHALL use Vite, React, strict TypeScript, shadcn/ui and Tailwind, with Playwright verification. Python SHALL serve built assets locally without requiring a production Node process. Feature-owned modules SHALL separate the application shell, shared UI primitives, API contracts and individual workflows; financial domain authority SHALL remain in Python/SQLite.

#### Scenario: Run a built release
- **WHEN** a previously built release starts through the local Python server without a Node process or Internet access
- **THEN** its implemented screens, local assets and API workflows remain available

#### Scenario: Develop through Vite
- **WHEN** a developer uses the loopback Vite frontend with the local backend
- **THEN** a narrowly configured proxy supports API requests without wildcard CORS or removal of Host, Origin or cross-site protections

#### Scenario: Render imported evidence safely
- **WHEN** imported text contains HTML-like content
- **THEN** it is displayed as text rather than executed, and production assets and shadcn interactions work under the tested production content security policy

### Requirement: Navigate by task
The system SHALL provide Overview, Budgets, Recurring payments, Inbox, Transactions, Imports and Rules screens as their real workflows ship. Advanced SHALL contain diagnostics and Backup and restore; merchant-label evaluation SHALL exist only in the sample instance and the production instance SHALL NOT show it. Navigation SHALL identify the current screen and preserve hash-entry links for the screens that exist. Unimplemented capabilities SHALL NOT appear as working features.

#### Scenario: Open an existing link
- **WHEN** the user opens or refreshes a supported existing hash-entry link
- **THEN** the corresponding redesigned screen opens without requiring a visit to another screen first

#### Scenario: Leave unsaved work
- **WHEN** the user navigates away from a screen with unsaved edits
- **THEN** edits are retained in the current session or the user is warned and can cancel departure rather than silently losing them

### Requirement: Provide accessible adaptive interaction states
The system SHALL provide keyboard-operable controls, visible focus, labeled inputs, accessible overlay titles and focus restoration. It SHALL follow OS light/dark preference, respect reduced motion and supplement status colors with text. Critical content/actions SHALL remain reachable at 320px width and 200% zoom, with full-text access to long evidence.

#### Scenario: Operate the inbox with a keyboard
- **WHEN** the user opens details, changes a category, confirms and closes an overlay using the keyboard
- **THEN** controls are reachable, focus stays visible and returns to a meaningful inbox item or inbox control after the answered question leaves

#### Scenario: Narrow layout and long evidence
- **WHEN** the viewport narrows or text is enlarged with a long mixed-script description
- **THEN** navigation, full evidence and confirmation remain reachable without clipped critical controls or page-level horizontal overflow

### Requirement: Bound long collections to the remaining visible viewport
Long collections across implemented destinations and retained-source disclosures SHALL use a focusable native scroll region. Its maximum height SHALL use the actual visible space below its measured top edge less the caller's reserve, without a proportional viewport or fixed 512px cap. Short collections keep natural height; offscreen regions use a small fallback. A logical-viewport minimum clamp SHALL support CSS zoom, and observer feedback SHALL NOT repeatedly clamp region height.

#### Scenario: Fill available height on tall viewports
- **WHEN** a long collection is visible at viewport heights of 800, 900, 1080, 1200 or 1600 CSS pixels
- **THEN** it grows to the actual available space below its top and reserve rather than stopping at a 55%-of-viewport or 512px cap

#### Scenario: Keep short and offscreen collections usable
- **WHEN** a collection has few rows or its region is below the visible viewport
- **THEN** the short collection keeps natural height and the offscreen region uses a small fallback instead of reserving a tall empty area

### Requirement: Keep bounded collections operable
Collection regions SHALL preserve native keyboard and wheel scrolling. Sticky table headings SHALL use an opaque background, and horizontal overflow SHALL stay in the table region. Headings, filters, pagination and save/continue actions remain outside. Do not virtualize or discard records, clip the document body, or reset selection, drafts or scroll position when collections update.

#### Scenario: Scroll a collection without losing context
- **WHEN** a user scrolls a long collection using keyboard End or the wheel, filters or paginates, or edits a draft
- **THEN** collection scrolling remains keyboard-operable, surrounding page controls remain reachable, and existing selection and drafts are preserved

#### Scenario: Responsive viewport and theme coverage
- **WHEN** the bounded collections are verified at widths 320, 768 and 1440px, and at 768px width with 200% CSS zoom, in both OS themes
- **THEN** rows remain reachable, actions stay outside the collection, no page-level horizontal overflow is introduced, and observer updates do not clamp the region

### Requirement: Search saved categorization rules
The Rules screen SHALL search merchant names, saved descriptions and aliases, categories and account scopes. Paused or excluded aliases and their categories remain searchable. Matching SHALL ignore case and Unicode width, and every query word SHALL match somewhere across saved evidence.

#### Scenario: Search all saved rule evidence
- **WHEN** a query contains terms found across a saved merchant name, paused or excluded alias, category or account scope
- **THEN** the saved rule remains searchable when every term matches, regardless of case or Unicode width

### Requirement: Preserve Rules search context and selection
Filtering SHALL preserve a selected rule, its unsaved edits and its existing preview when the selected rule is filtered out.

#### Scenario: Filter out the selected rule
- **WHEN** the active query no longer matches the selected saved rule
- **THEN** its selection, unsaved edits and valid existing preview remain available until the user selects another rule or changes the relevant correction input

### Requirement: Expose recoverable workflow states
Loading, empty, failure, stale and unavailable-service states SHALL identify a safe next action. Critical errors SHALL NOT rely only on transient toasts. Previously loaded data SHALL remain distinguishable from current successful results.

#### Scenario: Failed refresh
- **WHEN** a refresh fails after previously loaded data is shown
- **THEN** the screen identifies that data's loaded scope and stale status, exposes retry and does not label it as a successful result for newly selected filters

### Requirement: Preserve privacy and behavior during frontend replacement
The rewrite SHALL preserve implemented workflows, confirmed decisions, manual protections and exact integer CAD cents. It SHALL introduce no CDN assets, external fonts, telemetry, financial payload logging or persistent financial browser caches. Design artifacts, test fixtures, screenshots and traces SHALL use fictional data. Full implementation SHALL follow user approval of fictional-data layouts; default cutover SHALL follow parity checks and explicit user usability acceptance.

#### Scenario: Verify the replacement
- **WHEN** the replacement is considered for default use
- **THEN** existing capability parity, production-build behavior, security, race regressions, accessibility and reviewed visual baselines are verified, and passing tests alone do not substitute for user usability acceptance

#### Scenario: Roll back the frontend
- **WHEN** a compatible previous frontend build is restored after a UI failure
- **THEN** rollback changes assets without overwriting financial records or confirmed decisions

### Requirement: Back up the ledger through the browser
The system SHALL offer a local browser backup/download workflow producing a consistent verified snapshot with format/schema compatibility metadata and content integrity checks. Backups SHALL preserve raw evidence and decisions, disclose unencrypted private contents and never require external transmission or arbitrary filesystem paths.

#### Scenario: Back up while the ledger uses WAL
- **WHEN** the user requests a backup with committed activity in the current database
- **THEN** the downloaded snapshot includes all committed state consistently, passes integrity and foreign-key checks and does not omit transactions merely because they remain in a WAL file

### Requirement: Preview and validate restoration
Restore SHALL validate a bounded uploaded package in private staging, including manifest, checksum, safe entries, database integrity, foreign keys and version compatibility. Preview SHALL identify replacement implications without modifying current data. Unsupported newer versions SHALL reject; supported older migrations SHALL run only in staging before confirmation.

#### Scenario: Corrupt or unsupported backup
- **WHEN** the user uploads truncated bytes, invalid checksums, unsafe archive paths or an unsupported newer schema
- **THEN** preview fails with an actionable error and the current database remains untouched

#### Scenario: Cancel a restore preview
- **WHEN** the user cancels or leaves before explicitly confirming a validated preview
- **THEN** no current data is replaced and staged preview state cannot imply a completed restore

### Requirement: Restore with ownership and a verified recovery copy
Restore confirmation SHALL bind the preview digest and current workspace revision. Activation SHALL require verified write/job quiescence, ownership-safe connection closure and a verified recovery backup of current data before atomic replacement. Success SHALL require reopening and validating restored state; unrelated processes SHALL NOT be stopped.

#### Scenario: A categorization worker has not exited
- **WHEN** a restore is requested but an owned worker remains alive after a stop timeout
- **THEN** activation is refused or remains safely pending without replacing the current database, and timed close alone is not accepted as proof of quiescence

#### Scenario: Another process owns the database
- **WHEN** safe exclusive activation cannot be established
- **THEN** the system provides an explicit owner-safe stop/restart path and does not replace live files, kill an unrelated process or report success prematurely

#### Scenario: Failure after activation
- **WHEN** validation fails after a replacement attempt
- **THEN** the verified prior recovery copy and staged/restored evidence remain preserved for explicit recovery, without destructive rollback overwriting newer writes

### Requirement: Reconcile restore outcomes and invalidate stale work
Restore SHALL retain exact-operation status outside the replaced ledger. Unknown replies SHALL require status reconciliation without automatic replay. Activation SHALL change workspace identity and invalidate old previews, snapshots and mutations so other tabs cannot save pre-restore drafts into restored data.

#### Scenario: Restore acknowledgment is lost
- **WHEN** activation succeeds but the browser loses its response
- **THEN** exact owner-side operation status can verify completion without activating the package again

#### Scenario: Another tab retains a draft
- **WHEN** an older tab submits a write after restoration
- **THEN** the old workspace baseline conflicts and its draft is retained for explicit comparison rather than silently changing the restored database

### Requirement: Separate autonomous feature work from live activation
Remaining features SHALL be implementable and verifiable on isolated fictional workspaces before default frontend cutover. Passing automation SHALL NOT substitute for explicit final user usability acceptance. Private migration, restart, deployment and reprocessing SHALL require separate explicit authorization for their scope; a prior preview activation SHALL NOT authorize unrelated or subsequent activation.

#### Scenario: Features pass fictional verification
- **WHEN** dashboard, future-budget, recurring or recovery tests pass before final user acceptance and no separate private activation has been authorized
- **THEN** delivered evidence can be recorded while default cutover and private migration remain unperformed and separately gated

#### Scenario: User authorizes one real-data preview activation
- **WHEN** the user separately authorizes a backed-up private preview upgrade for manual verification
- **THEN** that identified activation can proceed within its authorized scope without implying final usability acceptance, default frontend cutover or permission for subsequent private-data operations

### Requirement: Expose deletion and transaction inspection in Rules
The Rules screen SHALL provide distinctly labeled Delete and Pause/Disable actions and separate current-classification and current-match inspection views for applicable rule kinds. Deletion SHALL expose its impact preview and explicit confirmation. Browsing SHALL remain read-only and SHALL NOT be presented as applying a rule.

#### Scenario: Inspect then cancel deletion
- **WHEN** a user opens a rule's transaction views, reviews deletion impacts and cancels confirmation
- **THEN** the underlying rule and decisions remain unchanged and its inspected evidence stays reachable

#### Scenario: Delete with keyboard and return to a useful control
- **WHEN** a user operates rule inspection and deletion using the keyboard
- **THEN** controls have accessible names and visible focus, confirmation is explicit, and after deletion focus returns to a useful rule-list or search control rather than disappearing with the deleted item

### Requirement: Preserve rule inspection context and honest states
Rule transaction views SHALL distinguish loading, verified empty, failure and stale membership, offer safe retry and preserve selected source/rule/view/page and unrelated drafts in session memory. Narrow and enlarged layouts SHALL keep full evidence, pagination and correction actions reachable.

#### Scenario: Rule inspection request fails
- **WHEN** loading or refreshing a rule's transactions fails after prior evidence was displayed
- **THEN** the prior scope is labeled stale, retry is available and the failure is not represented as a verified empty or current list

#### Scenario: Navigate away with a correction draft
- **WHEN** a user leaves rule transaction inspection and returns within the session
- **THEN** source/rule/view/page context and unrelated correction drafts remain available without automatically applying a rule or storing financial payloads persistently

### Requirement: Explain distinct PayPal processing conditions
PayPal inspection and report coverage SHALL distinguish unsupported lifecycle, conflicting relationships, matching questions and missing CAD valuation. A supported native payment SHALL NOT be labeled unsupported solely because no CAD conversion occurred. Consistent bookkeeping and ordinary exact-CAD movements awaiting counterparts SHALL NOT create processing errors. Inspection SHALL NOT dismiss a problem, guess a value or reprocess data.

#### Scenario: Foreign-only funding lacks CAD evidence
- **WHEN** retained evidence establishes a native-currency purchase and incoming bank funds without authoritative CAD cost evidence
- **THEN** inspection separates its supported payment interpretation and current matching state from the missing actual CAD value, which counts at the estimate marked "about", retaining source activity without claiming that matching or an expected exchange rate supplies actual CAD value

#### Scenario: Supported evidence becomes fully understood
- **WHEN** successful reprocessing resolves a formerly unsupported authorization or withdrawal relationship
- **THEN** only the resolved problem clears; an ordinary category review or understood unmatched movement does not replace it with a false processing error

### Requirement: Recover explicit PayPal reprocessing without replay
Re-evaluation of retained unresolved PayPal evidence SHALL identify its requested scope, interpretation version and outcome. Unknown replies SHALL retain a conflicting-operation lock until exact-operation status is reconciled, without automatic replay. Stale workspace or protected baselines SHALL require explicit review rather than overwriting changed decisions.

#### Scenario: User requests re-evaluation without reuploading
- **WHEN** a user explicitly requests supported re-evaluation of retained unresolved PayPal evidence
- **THEN** the workflow uses existing evidence, reports resolved and remaining problem outcomes honestly and does not require another import of the same file

#### Scenario: Reprocessing acknowledgment is lost
- **WHEN** reprocessing commits but its reply is lost
- **THEN** recovery verifies the exact requested scope/version/operation before conflicting actions unlock, without submitting a second reprocessing write or treating changed problem counts alone as proof

#### Scenario: Another tab retains pre-restore reprocessing state
- **WHEN** an older tab submits a reprocessing request after workspace replacement
- **THEN** the old workspace baseline conflicts and no restored records are modified from that stale request

### Requirement: Use explicit PayPal purchase terminology
User-facing reconciliation SHALL name the merchant event **PayPal purchase**, the account charge **PayPal purchase outgoing bank charge**, and PayPal's received movement **PayPal purchase incoming bank funds**. Conversion records SHALL remain separately named and inspectable. Consequential choices SHALL show actual descriptions, account names, currencies, dates and values. Original CSV labels and values SHALL remain unchanged.

#### Scenario: User inspects a foreign purchase
- **WHEN** inspection shows a purchase, its bank movements and any conversion records
- **THEN** each role uses the agreed terminology alongside original evidence, without vague references such as "the bank" or implying that all records are separate purchases

### Requirement: Compute current outgoing-charge candidates on demand
Every import and the opening or refreshing of a matching question SHALL compute candidates from current transactions, account rules and local dated rates regardless of import order. Results SHALL be bounded and stably paginated under a financial/rule/rate/workspace snapshot, not frozen at PayPal import. Ranking SHALL use absolute time distance, then absolute amount difference in the charged currency. Display ties SHALL NOT establish financial uniqueness.

#### Scenario: Bank charges arrive after PayPal import
- **WHEN** a later bank import adds candidate charges before the user opens or refreshes the question
- **THEN** those current charges participate in matching and ranking without reimporting PayPal or relying on the old import-time candidate list

#### Scenario: PayPal arrives after bank charges
- **WHEN** PayPal is imported after compatible outgoing account charges already exist
- **THEN** the same current-data matching policy and complete candidate pool apply

#### Scenario: Candidate ranking has tied or date-only evidence
- **WHEN** candidates tie or an imported source lacks a usable timestamp
- **THEN** stable identity may break display-order ties but cannot establish financial uniqueness, and date-only sources disclose their coarser precision without invented times

#### Scenario: Question shows alternatives outside automatic limits
- **WHEN** zero or multiple charges qualify for automatic matching
- **THEN** the inbox question lists compatible alternatives ranked by time and value difference, with the percent off and days apart, actual and expected amounts, account, dates, original rows and a real select action

### Requirement: Revalidate current candidates before matching confirmation
An open matching question and its answer SHALL bind selected records, competing candidates, account rules, local rates, protected relationships and workspace revisions. An import or relevant change affecting results SHALL invalidate an older preview and require refresh. Navigation SHALL retain selection intent and unrelated drafts without presenting stale candidates as current. Uncertain writes SHALL retain conflicting-write locks and recover by exact-operation receipts, not replay.

#### Scenario: Another import adds a second qualifying charge
- **WHEN** a question showed one qualifying charge and a later import adds another before the answer saves
- **THEN** the answer is rejected and the question shows the new ambiguity instead of silently saving the previously unique candidate

#### Scenario: Account rule changes while a question is open
- **WHEN** the applicable fee, currency, rate/date policy or rate evidence changes while a question is open
- **THEN** expected values and candidates must be recomputed and the old answer cannot be saved

#### Scenario: Matching resolves but CAD valuation remains missing
- **WHEN** a card-converted purchase's match is saved without actual CAD settlement evidence
- **THEN** only the matching condition clears; the distinct "What did X cost in CAD?" question and the "about" marking on affected totals remain
- **AND** when the payer is an account kept in a foreign currency, the purchase counts at that day's Bank of Canada rate marked "converted" and no question exists

#### Scenario: Matching write is pending or its reply is lost
- **WHEN** an answer is in flight or the client cannot determine its outcome
- **THEN** conflicting-write locks remain active and recovery verifies the exact operation receipt without replay or inferring success from an equal amount

### Requirement: Show PayPal purchases and their link status in Transactions
Transactions SHALL list transactions with their original source rows, offer a filter for PayPal purchases, show a link status per PayPal purchase (settled, waiting for a file, no charge found, paid from an account you don't import, or needs an answer) with a separate amount label (none, "about" or "converted"), and open a detail view with the link evidence. There SHALL be no separate Payments screen.

#### Scenario: Filter PayPal purchases
- **WHEN** the owner filters Transactions to PayPal purchases
- **THEN** each purchase shows one link status and, where it applies, the amount label "about" or "converted"

#### Scenario: Open the link evidence
- **WHEN** the owner opens a PayPal purchase's detail
- **THEN** it shows the linked charge or why none is linked, the incoming bank funds, the dates and the original PayPal and statement rows

### Requirement: Show the inbox question count on its navigation link
The Inbox navigation link SHALL show the number of open questions. There SHALL be no top-bar notifications pop-out; every condition that needs an answer is an inbox question.

#### Scenario: Count follows the inbox
- **WHEN** an import adds two questions or an answer removes one
- **THEN** the count on the Inbox link changes to match the open questions

#### Scenario: No open questions
- **WHEN** nothing needs an answer
- **THEN** the Inbox link shows no count

### Requirement: Run samples as a separate instance
Prepared sample data and fictional data SHALL run as a separate instance with separate database files, a staging instance beside the production one. The production instance SHALL NOT show sample sources, and the real data path SHALL NOT be used for samples.

#### Scenario: Production never shows samples
- **WHEN** the owner opens any screen of the production instance
- **THEN** no sample source, sample workspace or sample judgment appears

#### Scenario: Sample run uses its own files
- **WHEN** the staging instance runs on fictional data
- **THEN** it reads and writes only its own database files and never opens the production database
