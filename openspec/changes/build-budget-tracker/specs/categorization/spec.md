## ADDED Requirements

### Requirement: Normalize merchant evidence
The system SHALL preserve the original transaction description and produce deterministic, versioned search variants for English, French, Japanese and mixed-script text. Normalization SHALL use verified institution-specific patterns, retain merchant-bearing text and support Unicode width, case, punctuation and whitespace normalization.

#### Scenario: Japanese half-width description
- **WHEN** a description contains a payment prefix followed by a merchant in half-width katakana
- **THEN** the original text is retained and a normalized merchant-oriented variant is available for matching

#### Scenario: Unverified token removal
- **WHEN** a token is not covered by a verified institution-specific pattern
- **THEN** the system retains a search variant containing that token rather than irreversibly discarding it

### Requirement: Retrieve local merchant candidates
The system SHALL search a replaceable local Canadian and Japanese merchant index using exact aliases before substring, trigram and fuzzy retrieval. Candidate results SHALL retain source identity, country, matched alias, business evidence and retrieval features. Country SHALL be optional evidence rather than a required preclassification.

#### Scenario: Country is not established
- **WHEN** a description has no reliable country evidence
- **THEN** retrieval considers both Canadian and Japanese candidates and does not guess a country merely from the issuing account

#### Scenario: No merchant candidate
- **WHEN** no suitable merchant is present in the local index or user-confirmed merchants
- **THEN** the transaction continues through type and review handling without a fabricated merchant

#### Scenario: Exact unambiguous alias
- **WHEN** one exact alias identifies one merchant and no evidence conflicts
- **THEN** the configured deterministic match policy can identify it without invoking the decision model

### Requirement: Apply explicit merchant rules
The system SHALL apply confirmed user rules before model decisions, support exact-description reuse, merchant defaults and always-review settings, and require explicit remember-for-merchant action to generalize a correction. User rules SHALL survive replacement of the public merchant index.

#### Scenario: One-off correction
- **WHEN** the user changes one Amazon purchase to Shopping without selecting remember
- **THEN** only that transaction changes

#### Scenario: Confirmed recurring merchant
- **WHEN** a later transaction matches the explicitly confirmed scope of a saved merchant rule
- **THEN** the saved classification is reused without invoking the decision model

#### Scenario: Merchant index refresh
- **WHEN** the public merchant index is replaced with a newer validated release
- **THEN** user-confirmed rules and user-defined merchants remain available

### Requirement: Constrain merchant decisions
The system SHALL give the local decision model only retrieved candidate identifiers and allow it to accept one candidate, reject all candidates or return uncertain. Procedural validation SHALL reject malformed output and any accepted identifier absent from the supplied candidate set.

#### Scenario: Invented merchant identifier
- **WHEN** model output names a merchant identifier that was not supplied as a candidate
- **THEN** the result is rejected and the transaction remains unresolved

#### Scenario: Local model unavailable
- **WHEN** the configured loopback model service is stopped, loading or fails within a bounded timeout
- **THEN** deterministic rules and retrieval remain usable and model-dependent decisions are queued for manual review or later retry without a remote fallback

### Requirement: Accommodate bounded local-model cold starts
Categorization SHALL use finite, configurable request deadlines and bounded retries that accommodate on-demand model loading. Exhausted attempts SHALL stop processing visibly, preserve existing proposals, and never trigger remote fallback or automatic job restart.

#### Scenario: On-demand model finishes loading within the deadline
- **WHEN** a local categorization request is delayed by model loading but returns a valid decision within the configured deadline
- **THEN** categorization processes that decision and continues rather than reporting the model unavailable merely because loading was not immediate

#### Scenario: Local model exceeds the bounded attempts
- **WHEN** the configured request attempts are exhausted without a usable local-model response
- **THEN** processing stops visibly, processed counts and remaining unprocessed transactions or sample rows are distinguished, existing proposals remain reviewable, and retrying the job requires explicit user action without a remote fallback

### Requirement: Separate merchant identity from spending category
The system SHALL decide transaction type, merchant identity and spending category as separate results with separate evidence and confidence. Merchant business data SHALL be category evidence, not a conclusive spending category, and insufficient evidence SHALL leave the category unresolved.

#### Scenario: Ambiguous marketplace purchase
- **WHEN** Amazon is confidently identified but the description does not establish what was purchased
- **THEN** the merchant can be accepted while the spending category remains unresolved

#### Scenario: Non-spending transaction
- **WHEN** a transaction is confirmed as a transfer, investment trade or contribution
- **THEN** merchant or business-category evidence does not turn it into spending

### Requirement: Use the canonical spending categories
The system SHALL categorize expenses as Dining, Home, Health, Entertainment, Groceries, Transportation, Shopping, Utilities or Other. Uncategorized SHALL remain a review state rather than a spending category.

#### Scenario: Insufficient category evidence
- **WHEN** an expense cannot be assigned to a canonical spending category at an evaluated acceptance threshold
- **THEN** it remains Uncategorized and enters review

### Requirement: Score local category decisions
The system SHALL use a replaceable local decision interface returning category scores and an insufficient-information outcome. Automatic acceptance SHALL require an evaluated threshold, no conflicting evidence and a valid category from the configured canonical set.

#### Scenario: Uncertain category
- **WHEN** the best category result does not satisfy its evaluated acceptance policy
- **THEN** the transaction enters the review queue with proposed choices rather than being auto-accepted

### Requirement: Evaluate automation
The system SHALL evaluate retrieval and accepted decisions on held-out, merchant-disjoint confirmed data, reporting Canadian and Japanese results separately. Reports SHALL include retrieval recall, candidate misses, auto-accepted precision, coverage, false acceptance, abstention, category accuracy, unseen-merchant performance, sample size and runtime cost.

#### Scenario: Model replacement
- **WHEN** a new model, prompt, category set, merchant index or threshold policy is installed
- **THEN** previous validation does not automatically qualify the changed pipeline for unattended acceptance

#### Scenario: Sparse evaluation group
- **WHEN** a country and category group lacks enough confirmed examples to support an acceptance threshold
- **THEN** that group remains review-only and its sample size is reported

### Requirement: Explain and reverse decisions
The system SHALL record normalization, rule, retrieval, model, index and category provenance; display explanations based on actual evidence; permit manual override; and preview historical rule changes before applying them. Merchant and category confidence SHALL be stored separately.

#### Scenario: Historical rule update
- **WHEN** a merchant rule would affect 80 existing transactions
- **THEN** the affected set is previewed and manual overrides remain protected unless explicitly included

### Requirement: Review provisional merchant matches and confirm reusable knowledge
The system SHALL explain provisional merchant matches and require explicit confirmation before persisting merchant/category knowledge. Merchant identity alone SHALL NOT assign a category. Bulk selection SHALL NOT broaden learning scope. A visible new-review learning control SHALL be enabled by default but may be unchecked before approval; legacy approvals, ordinary saves, and sample judgments SHALL NOT create ledger rules. Sample judgments SHALL be source-fingerprint bound.

#### Scenario: Confirm a match and learn its category
- **WHEN** the user confirms a pending expense group, selects a canonical category, and explicitly enables learning for that confirmation
- **THEN** the selected group is confirmed and a durable, versioned rule is recorded with applicable source and account/institution/country/direction scope and provenance

#### Scenario: Confirm identity only
- **WHEN** the user confirms a merchant identity without explicitly confirming a category
- **THEN** the merchant identity may be retained but the category remains unresolved and no category rule is created

#### Scenario: Fuzzy suggestion is not confirmation
- **WHEN** the matcher proposes a fuzzy or ambiguous merchant link
- **THEN** it is explained as provisional and cannot create or apply a category rule unless the user explicitly confirms the relevant identity and category

### Requirement: Cascade only explicit confirmed category rules
After ledger confirmation, the system SHALL rescan waiting groups and apply only unique, active, explicitly confirmed category rules to eligible pending expenses with matching scope and unchanged baselines. Applied groups may leave pending review. Models, fuzzy/unconfirmed matches, conflicting rules, and sample judgments SHALL NOT authorize cascades. Type, source context, raw imports, and manual overrides SHALL be preserved; non-expenses SHALL NOT be categorized as spending.

#### Scenario: Exact confirmed rule resolves waiting cards across pages
- **WHEN** confirming one group creates a category rule that exactly matches another pending expense group on a different review page and all scoped evidence agrees
- **THEN** the waiting group is automatically assigned that category with rule provenance and no model-quality or unattended-model-acceptance claim

#### Scenario: Ambiguous or fuzzy-only category remains pending
- **WHEN** a waiting group has only a fuzzy/unconfirmed match, or applicable confirmed rules conflict in category or scope
- **THEN** the group remains pending for review and its category is unchanged

#### Scenario: Protected decision or non-expense
- **WHEN** a candidate cascade group has a manual override, changed baseline, or non-expense transaction type
- **THEN** the cascade leaves that decision unchanged

#### Scenario: Sample judgment isolation
- **WHEN** the user confirms a category judgment from prepared sample data
- **THEN** the judgment is stored only against that source hash and cannot create ledger merchant/category rules or modify transactions

### Requirement: Preview and safely correct confirmed merchant rules
The system SHALL let users inspect confirmed rules and their aliases, preview rule changes, and explicitly update a category, disable a rule, or exclude an alias. A change SHALL be committed only against the previewed rule revision. Its impact preview SHALL distinguish pending and automatically derived decisions and SHALL protect explicit manual overrides. Stale proposal/rule revisions or changed transaction baselines SHALL conflict rather than silently overwrite decisions.

#### Scenario: Correct a learned category
- **WHEN** the user previews and confirms a category change for a confirmed rule
- **THEN** only affected automatically derived decisions are updated or returned to review, pending impacts are reported, and explicit manual overrides remain unchanged

#### Scenario: Stale correction or confirmation
- **WHEN** a rule or proposal changes after its review preview, or concurrent processing changes a transaction baseline
- **THEN** the attempted write is rejected as stale and the user must reload and review current evidence

### Requirement: Explicitly scope exact and branch merchant rules
The system SHALL treat exact matching as the default for new rules and for legacy rules without an explicit scope. A user MAY opt an exact rule into branch scope through preview-and-confirm correction without reconfirming every eligible branch. Stale previews, manual decisions and changed baselines SHALL remain protected.

#### Scenario: Legacy exact rule remains exact
- **WHEN** an existing rule has no persisted scope or has exact scope
- **THEN** only its exact eligible match is applied; a possible branch match remains pending unless the user explicitly opts into branch scope

#### Scenario: Opt into branches through correction preview
- **WHEN** the user previews an exact rule correction and explicitly selects branch scope
- **THEN** the preview identifies supported branch candidates and affected/pending/protected records, and confirmation applies only the revision-checked safe scope while preserving manual decisions

#### Scenario: Page-spanning eligible branch cascade
- **WHEN** a user explicitly confirms branch scope and category for a safe matching rule, and a unique unchanged pending expense on another page satisfies the same scope
- **THEN** that expense may receive the explicitly confirmed category with rule provenance; exact-only rules do not trigger this branch cascade

### Requirement: Require conservative branch identity evidence
Branch matching SHALL require a complete whole-token distinctive fixed merchant anchor plus a branch suffix. It SHALL NOT rely on arbitrary character-prefix similarity, short or generic shared prefixes, numeric identity loss, dakuten loss, or transitive alias chaining. Ambiguous or conflicting category, scope, type, alias or source evidence SHALL remain pending. Merchant identity alone SHALL NOT assign a category; only an explicit confirmed category rule may authorize a cascade.

#### Scenario: Whole-token anchor and unsafe branch evidence
- **WHEN** a candidate shares a complete distinctive merchant anchor and has a branch suffix
- **THEN** it may be considered under explicit branch scope; candidates based only on arbitrary prefixes, generic/short anchors, numeric identity loss, dakuten loss, transitive aliases, or conflicting evidence remain pending

### Requirement: Preserve confirmed knowledge across matching strategy changes
Matching-strategy version changes SHALL be separate from user knowledge revisions and SHALL NOT invalidate all prior confirmed rules.

#### Scenario: Matching strategy version changes
- **WHEN** branch matching logic is revised
- **THEN** existing confirmed rules remain available and only affected derived decisions are reconsidered through protected preview/cascade behavior

### Requirement: Treat local-place data as optional bounded corroboration
The system MAY use the existing local read-only merchant/place index to corroborate a branch using description, available location and country evidence. This bounded evidence SHALL be local-only and explainable, and SHALL NOT assign categories or be a prerequisite for ordinary or online merchants.

#### Scenario: Place data supports or conflicts with a branch
- **WHEN** available local place evidence agrees with a candidate branch, conflicts with it, or is ambiguous
- **THEN** matching explanation records support, conflict or ambiguity respectively; conflicting/ambiguous evidence remains pending and no place evidence supplies a category

#### Scenario: Place index or location is absent
- **WHEN** the optional index, candidate place or transaction location is missing, or the merchant is online
- **THEN** branch review remains available from safe description evidence and ordinary merchant processing is not globally blocked

#### Scenario: Index changes after confirmation
- **WHEN** the local index is refreshed or unavailable after a user-confirmed rule is saved
- **THEN** the rule and user knowledge remain intact, with index provenance used only to explain current corroboration

### Requirement: Keep place corroboration bounded and non-authoritative
Missing index/place/location is unknown, not a global failure. Issuer country SHALL NOT be treated as transaction location. Conflicting or ambiguous branch/location evidence SHALL remain pending. Index refresh, absence or changed place evidence SHALL NOT erase confirmed user rules. Sample decisions remain isolated by source hash; no external request or model write path is permitted.

#### Scenario: Issuer country is not transaction location
- **WHEN** account issuer country is known but transaction location is unavailable
- **THEN** issuer country alone is not treated as place corroboration

#### Scenario: Place evidence has no authority to write
- **WHEN** place evidence is available during categorization or sample review
- **THEN** it cannot assign a category, create ledger rules from sample data, or trigger external requests/model writes

### Requirement: Separate transaction type
The system SHALL distinguish expense, income, transfer, investment trade, contribution and unreviewed records before spending aggregation.

#### Scenario: Correct a provisional transaction type
- **WHEN** an imported transaction's sign-derived default does not match its actual purpose
- **THEN** the user can reclassify it before relying on spending or income aggregation

#### Scenario: No directional default
- **WHEN** an imported transaction has a normalized amount of zero
- **THEN** it remains visibly unreviewed until the user assigns a type

### Requirement: Review in a task-focused queue and detail workspace
The redesigned Review screen SHALL provide a compact scannable queue and selected-item detail view rather than requiring every item to be fully expanded. Original description, proposed category, review reason and single-item confirmation SHALL be immediately available. Detailed merchant/location evidence and technical provenance SHALL be progressively disclosed without hiding essential warnings. Ledger and source-hash-bound sample workspaces SHALL be visibly distinct.

#### Scenario: Inspect and confirm one item
- **WHEN** the user opens an item, changes its choices and explicitly confirms it
- **THEN** the current choices are submitted without requiring bulk selection, while full original evidence remains accessible and protected exceptions are not silently accepted

#### Scenario: Review samples rather than ledger records
- **WHEN** the user switches between sample and ledger review
- **THEN** the active source is explicit and drafts, selections and learning scope cannot leak between sources or sample hashes

### Requirement: Distinguish processed rows from review groups
Progress SHALL identify processed transactions or sample rows separately from review-group counts. Grouping SHALL preserve every occurrence. Available proposals SHALL NOT be presented as confirmed decisions.

#### Scenario: Repeated purchases produce fewer review groups
- **WHEN** a completed job processes 130 transactions represented by 80 review groups
- **THEN** progress identifies 130 processed transactions separately from the 80 groups, all occurrences remain represented, and the interface does not imply that 50 transactions were skipped

#### Scenario: Ready proposals are not confirmed decisions
- **WHEN** a job produces ready proposals and groups needing a decision
- **THEN** both counts are labeled as review groups, ready proposals remain unconfirmed until an explicit confirmation action, and groups needing a decision are not presented as unprocessed solely because their choices remain unresolved

### Requirement: Inspect purchases before confirming a review category
The Review detail SHALL expose a selected ledger group's purchases with imported date, exact signed CAD amount and account. Reads SHALL be bounded, paginated and revision/membership-bound, preserving distinct identical purchases. Original cells SHALL be accessible for retained time/context, without inventing purchase timestamps. Samples SHALL NOT expose ledger purchases, and late or unrelated responses SHALL NOT populate current details.

#### Scenario: Judge a category using dates and amounts
- **WHEN** the user selects a ledger review group containing repeated purchases
- **THEN** individual purchases and their dates, amounts and accounts are accessible before confirmation, with all occurrences reachable through pagination and original row disclosure

#### Scenario: Inspect without confirming
- **WHEN** the user browses purchases, pages through them or opens original evidence
- **THEN** no transaction, proposal, rule, selection or category draft is changed and no model inference is triggered

#### Scenario: Evidence changes or arrives late
- **WHEN** a requested group revision is stale or a response arrives after the user switches group, page or source
- **THEN** stale or unrelated purchases are not shown as current evidence and failures offer an explicit retry or queue reload

### Requirement: Correct individual purchase categories within Review
Each expanded ledger purchase SHALL offer a Category selector and explicit Save category action. Saving SHALL confirm only that transaction as a manual correction, without learning or changing siblings. Type, imported fields and other review fields SHALL be preserved. Group membership and stale selections SHALL be reconciled before later group confirmation. Conflicts and uncertain outcomes SHALL preserve drafts and require safe recovery. Samples SHALL NOT expose ledger editing.

#### Scenario: Purchases in one group need different categories
- **WHEN** the user saves Dining for one purchase and Shopping for another purchase in the same review group
- **THEN** each category is stored as that transaction's manual correction, no sibling is changed, and no reusable rule is created even when the group's learning toggle is enabled

#### Scenario: Category correction preserves other transaction fields
- **WHEN** the user saves an individual purchase category
- **THEN** transaction type, signed amount, imported date, description, account, raw source, regularity and optional group label remain unchanged, and a transfer, trade or contribution is not converted into spending

#### Scenario: Confirm a group after individual corrections
- **WHEN** the user saves individual categories and subsequently confirms the remaining group
- **THEN** group membership is refreshed, stale single or bulk selections cannot authorize a write, and the previously corrected transactions retain their individual categories rather than receiving the group's category

#### Scenario: Browse pages or receive delayed responses while editing
- **WHEN** the user has unsaved purchase categories and changes transaction page, review group or source, or an earlier request completes late
- **THEN** drafts remain bound to their transaction and baseline, unrelated or newer drafts are preserved, and a late response cannot display or save a correction against another transaction or source

#### Scenario: Another tab changes the purchase before saving
- **WHEN** an individual category save uses a baseline that another tab or worker has changed
- **THEN** the save conflicts without overwriting the newer decision or other fields, and the draft remains available for comparison and explicit recovery

#### Scenario: Individual save outcome is unknown
- **WHEN** an individual category save loses its acknowledgment or returns an unverifiable result
- **THEN** further conflicting saves and group confirmation remain blocked until saved state is reconciled, the request is not automatically replayed, and unrelated drafts remain intact

### Requirement: Separate selection from confirmation and learning scope
Bulk checkboxes SHALL select only, with a stable toolbar showing selected counts across pages and the existing selection limit. Single and bulk confirmation SHALL expose the applicable learning state: learning enabled visibly by default with a one-off opt-out, exact scope by default and separate unchecked branch consent. Selection, navigation and rendering SHALL NOT write decisions or broaden scope.

#### Scenario: Select across pages
- **WHEN** the user selects ready items on different pages
- **THEN** their source-bound selection persists with an accurate count, while unresolved exceptions remain visible and excluded from ready-only selection

#### Scenario: Confirm and resolve off-page matches
- **WHEN** a single or bulk confirmation learns an eligible reusable rule
- **THEN** all waiting groups are re-evaluated under existing safeguards and the result distinguishes directly confirmed items from rule-resolved items, including off-page results

### Requirement: Preserve review drafts and recover consequential failures
The UI SHALL key drafts and selections by source and stable item identity, retain baseline revisions, prevent duplicate in-flight submissions and preserve unrelated drafts and edits made after submission. Late fetch/mutation responses SHALL NOT replace newer state. Conflict and uncertain-write errors SHALL remain visible with recovery actions; the UI SHALL reconcile uncertain writes rather than automatically replay them.

#### Scenario: Edit while another confirmation completes
- **WHEN** an unrelated confirmation refreshes the queue after the user has edited another item
- **THEN** that item's draft remains intact and stale responses cannot replace newer choices

#### Scenario: Saved state changed elsewhere
- **WHEN** a cross-tab or worker change invalidates a submitted baseline
- **THEN** the attempted write conflicts, the user's draft is retained for comparison and the UI offers reload/review rather than overwriting the newer saved decision

### Requirement: Correct saved rules in a dedicated workflow
The Rules screen SHALL expose the active source, saved category, exact/branch scope, aliases and evidence. Category, scope, disable and alias corrections SHALL retain the existing preview-and-confirm contract and show pending, automatically derived and protected impacts. Changing any correction input SHALL invalidate the preview immediately; late or stale previews SHALL NOT enable Apply.

#### Scenario: Change correction after requesting a preview
- **WHEN** the user selects a different rule, action, category, scope or alias before the requested preview completes
- **THEN** the old response cannot enable Apply and only a preview of the current inputs and revision can authorize confirmation

#### Scenario: Narrow branch reuse
- **WHEN** the user previews and applies a change from branch to exact scope
- **THEN** the workflow preserves manually confirmed and exact-matching history, including location-aware exact matches, and reopens only eligible branch-derived history according to existing protections
