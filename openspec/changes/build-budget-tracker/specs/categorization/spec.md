## ADDED Requirements

### Requirement: Preserve merchant knowledge when a PayPal charge links
When a PayPal-mentioning bank charge links to a PayPal purchase, automatically or by an answer, the system SHALL preserve useful bank category knowledge and offer its category, regularity and group for the purchase as a pre-selected suggestion. Conflicting protected merchant decisions SHALL need a separate answer. Future rule reuse SHALL require separate consent and show narrow exact scopes; broad existing rules SHALL NOT be silently rewritten or deleted.

#### Scenario: Carry known category to the merchant purchase
- **WHEN** a linked bank charge has a confirmed category and the PayPal purchase has no conflicting protected metadata
- **THEN** the purchase's category question offers that category pre-selected, nothing saves without a tap, and the bank metadata is preserved

#### Scenario: Consent to narrow future reuse
- **WHEN** the user separately consents to the bank type and PayPal merchant-category knowledge shown with the answer
- **THEN** future matching imports reuse those exact scoped decisions while unrelated broad rules and protected history remain unchanged

#### Scenario: Future authority conflicts
- **WHEN** proposed future knowledge cannot resolve existing applicable authority safely
- **THEN** the question explains the conflict and refuses that reusable correction rather than claiming future imports are fixed

### Requirement: Categorize PayPal purchases by their underlying merchant
The system SHALL categorize supported PayPal purchases and refunds using merchant evidence from PayPal rather than a bank's generic processor description. A supported native-currency purchase SHALL be eligible for category review independently of unavailable CAD valuation. Existing confirmed-rule scope, learning consent, manual protections and review policy SHALL apply. PayPal transfer SHALL describe a movement type, not a spending category.

#### Scenario: Resolve a bank processor description to a merchant purchase
- **WHEN** a PayPal purchase outgoing bank charge is linked to the PayPal purchase incoming bank funds of a resolved PayPal merchant purchase
- **THEN** the merchant expense follows the existing categorization workflow while both funding legs remain non-spending and original bank and PayPal descriptions remain inspectable

#### Scenario: Merchant category is not yet known
- **WHEN** PayPal evidence establishes a purchase but no applicable rule or accepted review establishes its category
- **THEN** the purchase becomes a category question in the inbox without a PayPal processing error, and neither merchant identity nor processor recognition invents a category

#### Scenario: USD purchase is understood before CAD valuation
- **WHEN** supported evidence establishes a USD PayPal purchase but no actual CAD conversion is available
- **THEN** the merchant can be categorized using its native amount/currency and existing category policy; the missing CAD valuation is separately disclosed, not shown as a zero amount or an unsupported merchant

#### Scenario: Account conversion rule does not authorize category learning
- **WHEN** an account-specific expected value helps match a purchase to an outgoing bank charge
- **THEN** matching does not invent or learn a merchant category, regularity or group, and any reusable category knowledge still requires its existing separate consent

#### Scenario: Reprocessing encounters a manual decision
- **WHEN** new PayPal evidence or changed rules cause derived activity to be reconsidered
- **THEN** explicit manual decisions and unsaved review baselines remain protected, with conflicting changes requiring the existing revision-bound answer workflow

### Requirement: Direct category questions to PayPal purchases
A category question SHALL go to the PayPal purchase on the PayPal account, never to a PayPal-mentioning bank row, which linking or its own question covers, and never to a row already typed or paired.

#### Scenario: Linked bank charge is not asked
- **WHEN** a PayPal-mentioning bank charge links to a PayPal purchase
- **THEN** only the purchase gets a category question

#### Scenario: Typed or paired row is not asked
- **WHEN** a row is already typed by a rule or the owner, or is paired as a transfer
- **THEN** no category question is created for it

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
The system SHALL apply confirmed user rules before model decisions, support exact-description reuse, merchant defaults and always-review settings, and require explicit remember-for-merchant action to generalize a correction. Saved rules may reuse confirmed transaction types and categories, including Transfer, with existing learning consent and scope. User rules SHALL survive replacement of the public merchant index.

#### Scenario: One-off correction
- **WHEN** the user changes one Amazon purchase to Shopping without selecting remember
- **THEN** only that transaction changes

#### Scenario: Confirmed recurring merchant
- **WHEN** a later transaction matches the explicitly confirmed scope of a saved merchant rule
- **THEN** the saved classification is reused without invoking the decision model

#### Scenario: Remember a confirmed rule
- **WHEN** the user confirms a transaction type or category and explicitly consents to the existing rule memory at a selected scope
- **THEN** the confirmed type or category may be reused only for matching evidence within that scope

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
- **THEN** processing stops visibly, processed counts and remaining unprocessed transactions are distinguished, existing proposals remain reviewable, and retrying the job requires explicit user action without a remote fallback

### Requirement: Separate merchant identity from spending category
The system SHALL decide transaction type, merchant identity and spending category as separate results with separate evidence and confidence. Merchant business data SHALL be category evidence, not a conclusive spending category, and insufficient evidence SHALL leave the category unresolved.

#### Scenario: Ambiguous marketplace purchase
- **WHEN** Amazon is confidently identified but the description does not establish what was purchased
- **THEN** the merchant can be accepted while the spending category remains unresolved

#### Scenario: Investment trade or contribution
- **WHEN** a transaction is confirmed as an investment trade or contribution
- **THEN** merchant or business-category evidence does not turn it into spending

#### Scenario: Typed transfer is settled by its type
- **WHEN** a transaction is typed as Transfer
- **THEN** it is settled by its type, as income-and-savings specifies

#### Scenario: Pairing does not change source evidence
- **WHEN** two explicitly classified Transfer legs are paired as a transfer
- **THEN** both are excluded from expense and income totals while their imported signed amounts and raw source records remain unchanged

### Requirement: Use the canonical spending categories
The system SHALL categorize expenses as Dining, Home, Health, Entertainment, Groceries, Transportation, Shopping, Utilities or Other. Uncategorized SHALL remain a review state rather than a spending category.

#### Scenario: Insufficient category evidence
- **WHEN** an expense cannot be assigned to a canonical spending category at an evaluated acceptance threshold
- **THEN** it remains Uncategorized and enters review

### Requirement: Score local category decisions
The system SHALL use a replaceable local decision interface returning category scores and an insufficient-information outcome. Automatic acceptance SHALL require an evaluated threshold, no conflicting evidence and a valid category from the configured canonical set.

#### Scenario: Uncertain category
- **WHEN** the best category result does not satisfy its evaluated acceptance policy
- **THEN** the transaction becomes a category question with proposed choices rather than being auto-accepted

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
The system SHALL explain provisional merchant matches and require explicit confirmation before persisting merchant/category knowledge. Merchant identity alone SHALL NOT assign a category. Bulk selection SHALL NOT broaden learning scope. A visible new-review learning control SHALL be enabled by default but may be unchecked before approval; legacy approvals and ordinary saves SHALL NOT create ledger rules.

#### Scenario: Confirm a match and learn its category
- **WHEN** the user confirms a pending expense group, selects a canonical category, and explicitly enables learning for that confirmation
- **THEN** the selected group is confirmed and a durable, versioned rule is recorded with applicable source and account/institution/country/direction scope and provenance

#### Scenario: Confirm identity only
- **WHEN** the user confirms a merchant identity without explicitly confirming a category
- **THEN** the merchant identity may be retained but the category remains unresolved and no category rule is created

#### Scenario: Fuzzy suggestion is not confirmation
- **WHEN** the matcher proposes a fuzzy or ambiguous merchant link
- **THEN** it is explained as provisional and cannot create or apply a category rule unless the user explicitly confirms the relevant identity and category

### Requirement: Cascade only explicit confirmed rules
After confirmation, the system SHALL apply unique, active, confirmed category rules only to eligible pending expenses with matching scope and unchanged baselines. Category rules SHALL NOT change transaction type or categorize non-expenses. Preserve source context, raw imports and manual decisions.

#### Scenario: Exact confirmed rule resolves waiting cards across pages
- **WHEN** confirming one group creates a category rule that exactly matches another pending expense group elsewhere in the inbox and all scoped evidence agrees
- **THEN** the waiting group is automatically assigned that category with rule provenance and no model-quality or unattended-model-acceptance claim

#### Scenario: Ambiguous or fuzzy-only category remains pending
- **WHEN** a waiting group has only a fuzzy/unconfirmed match, or applicable confirmed rules conflict in category or scope
- **THEN** the group remains pending for review and its category is unchanged

#### Scenario: Protected decision or excluded movement
- **WHEN** a candidate cascade group has a manual override, changed baseline, investment-trade or contribution type, or is a paired transfer
- **THEN** the cascade leaves that decision unchanged

#### Scenario: Category rule cannot convert income or another non-expense
- **WHEN** a category rule matches a transaction whose original type is income or another non-expense
- **THEN** the category rule does not change its type or assign an expense category

#### Scenario: Category rule does not reach a typed transfer
- **WHEN** a typed Transfer matches a confirmed category rule
- **THEN** no expense category is applied because the row is not spending

### Requirement: Reuse separately confirmed transaction-type rules
The system SHALL reuse a transaction type only from a separately confirmed type rule with matching scope and unchanged original type baseline. Saved rules may reuse confirmed transaction types and categories, including Transfer, with existing learning consent and scope.

#### Scenario: Apply a separately confirmed transaction-type rule
- **WHEN** a saved transaction-type rule matches an eligible record whose original type baseline is unchanged
- **THEN** the confirmed type may be reused with its rule provenance; a category rule alone cannot authorize that type change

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
Missing index/place/location is unknown, not a global failure. Issuer country SHALL NOT be treated as transaction location. Conflicting or ambiguous branch/location evidence SHALL remain pending. Index refresh, absence or changed place evidence SHALL NOT erase confirmed user rules. No external request or model write path is permitted.

#### Scenario: Issuer country is not transaction location
- **WHEN** account issuer country is known but transaction location is unavailable
- **THEN** issuer country alone is not treated as place corroboration

#### Scenario: Place evidence has no authority to write
- **WHEN** place evidence is available during categorization
- **THEN** it cannot assign a category, or trigger external requests/model writes

### Requirement: Separate transaction type
The system SHALL distinguish expense, income, Transfer, investment trade, contribution and unreviewed records before spending aggregation. A row typed as Transfer SHALL be excluded from spending whether or not it pairs. An untyped row SHALL count by its sign until it pairs.

#### Scenario: Correct a provisional transaction type
- **WHEN** an imported transaction's sign-derived default does not match its actual purpose
- **THEN** the user can reclassify it before relying on spending or income aggregation

#### Scenario: No directional default
- **WHEN** an imported transaction has a normalized amount of zero
- **THEN** it remains visibly unreviewed until the user assigns a type

### Requirement: Ask category questions in the inbox
The inbox SHALL absorb the categorization queue, and Rules and rule inspection SHALL keep their own screen. A category question SHALL show the original description, details, proposed category and review reason with single-item confirmation immediately available, and SHALL disclose detailed evidence and technical provenance progressively without hiding essential warnings.

#### Scenario: Inspect and confirm one item
- **WHEN** the user opens a category question, changes its choices and explicitly confirms it
- **THEN** the current choices are submitted without requiring bulk selection, while full original evidence remains accessible and protected exceptions are not silently accepted

### Requirement: Hold category questions for known transfer patterns
A category question SHALL appear as soon as its row is categorized, except for a known transfer pattern: a description that has paired as a transfer before, or that the owner marked as sometimes a transfer. Such a row SHALL wait until the 7 days around it are covered on the owner's other accounts and SHALL then get a category question only if it remains unpaired.

#### Scenario: Known transfer pattern waits for coverage
- **WHEN** a deposit whose description paired as a transfer before is imported and the owner's other account does not yet cover the 7 days around it
- **THEN** no category question appears; once those days are covered and the deposit is still unpaired it gets a category question

### Requirement: Categorize automatically after every import
Categorization, including the local model when it is available, SHALL run automatically after every import with no manual job. When bounded attempts are exhausted, processing SHALL stop visibly and retrying SHALL remain an explicit action.

#### Scenario: Import commits
- **WHEN** an import commits
- **THEN** rules, retrieval and the local model process the new rows without the owner starting a job, and the resulting questions appear in the inbox

### Requirement: Distinguish processed rows from questions
Progress SHALL identify processed transactions separately from question counts. Grouping SHALL preserve every occurrence. Available proposals SHALL NOT be presented as confirmed decisions.

#### Scenario: Repeated purchases produce fewer questions
- **WHEN** a completed run processes 130 transactions represented by 80 questions
- **THEN** progress identifies 130 processed transactions separately from the 80 questions, all occurrences remain represented, and the interface does not imply that 50 transactions were skipped

#### Scenario: Ready proposals are not confirmed decisions
- **WHEN** a run produces ready proposals and questions needing a decision
- **THEN** both counts are labeled as questions, ready proposals remain unconfirmed until an explicit confirmation action, and questions needing a decision are not presented as unprocessed solely because their choices remain unresolved

### Requirement: Inspect purchases before answering a category question
A category question's detail SHALL expose selected ledger purchases with imported date, account, exact signed native amount/currency and actual CAD value when established. Missing CAD value SHALL be explicit; expectations SHALL NOT be labeled actual CAD. Reads SHALL be bounded, paginated and revision/membership-bound, preserving distinct identical purchases and original evidence. Stale or unrelated responses SHALL NOT populate current details.

#### Scenario: Judge a category using dates and amounts
- **WHEN** the user selects a ledger category question containing repeated purchases
- **THEN** individual purchases and their dates, amounts and accounts are accessible before confirmation, with all occurrences reachable through pagination and original row disclosure
- **AND** original cells expose retained time/context without inventing purchase timestamps

#### Scenario: Inspect without confirming
- **WHEN** the user browses purchases, pages through them or opens original evidence
- **THEN** no transaction, proposal, rule, selection or category draft is changed and no model inference is triggered

#### Scenario: Evidence changes or arrives late
- **WHEN** a requested question revision is stale or a response arrives after the user switches question, page or source
- **THEN** stale or unrelated purchases are not shown as current evidence and failures offer an explicit retry or inbox reload

### Requirement: Correct individual purchase categories within a category question
Each expanded ledger purchase SHALL offer a Category selector and explicit Save category action. Saving SHALL confirm only that transaction as a manual correction, without learning or changing siblings. Type, imported fields and other review fields SHALL be preserved. Group membership and stale selections SHALL be reconciled before later group confirmation. Conflicts and uncertain outcomes SHALL preserve drafts and require safe recovery.

#### Scenario: Purchases in one group need different categories
- **WHEN** the user saves Dining for one purchase and Shopping for another purchase in the same category question
- **THEN** each category is stored as that transaction's manual correction, no sibling is changed, and no reusable rule is created even when the group's learning toggle is enabled

#### Scenario: Category correction preserves other transaction fields
- **WHEN** the user saves an individual purchase category
- **THEN** transaction type, signed amount, imported date, description, account, raw source, regularity and optional group label remain unchanged; a typed Transfer, investment trade or contribution does not become spending

#### Scenario: Confirm a group after individual corrections
- **WHEN** the user saves individual categories and subsequently confirms the remaining group
- **THEN** group membership is refreshed, stale single or bulk selections cannot authorize a write, and the previously corrected transactions retain their individual categories rather than receiving the group's category

#### Scenario: Browse pages or receive delayed responses while editing
- **WHEN** the user has unsaved purchase categories and changes transaction page, category question or source, or an earlier request completes late
- **THEN** drafts remain bound to their transaction and baseline, unrelated or newer drafts are preserved, and a late response cannot display or save a correction against another transaction or source

#### Scenario: Another tab changes the purchase before saving
- **WHEN** an individual category save uses a baseline that another tab or worker has changed
- **THEN** the save conflicts without overwriting the newer decision or other fields, and the draft remains available for comparison and explicit recovery

#### Scenario: Individual save outcome is unknown
- **WHEN** an individual category save loses its acknowledgment or returns an unverifiable result
- **THEN** further conflicting saves and group confirmation remain blocked until saved state is reconciled, the request is not automatically replayed, and unrelated drafts remain intact

### Requirement: Separate confirmation from learning scope
Single and bulk answers SHALL expose the applicable learning state. "Remember for future imports" SHALL be on by default per merchant and off for a merchant whose past rows carry different categories, with exact scope by default and separate unchecked branch consent. Answering, navigating and rendering SHALL NOT write decisions or broaden scope.

#### Scenario: Remember defaults follow past rows
- **WHEN** one merchant's past rows carry a single category and another's carry different categories
- **THEN** remembering is on by default for the first and off for the second, and an answer without remembering saves one decision per payment

#### Scenario: Confirm and resolve off-page matches
- **WHEN** a single or bulk confirmation learns an eligible reusable rule
- **THEN** all waiting questions are re-evaluated under existing safeguards and the result distinguishes directly confirmed items from rule-resolved items, including those elsewhere in the inbox

### Requirement: Preserve review drafts and recover consequential failures
The UI SHALL key drafts and selections by source and stable item identity, retain baseline revisions, prevent duplicate in-flight submissions and preserve unrelated drafts and edits made after submission. Late fetch/mutation responses SHALL NOT replace newer state. Conflict and uncertain-write errors SHALL remain visible with recovery actions; the UI SHALL reconcile uncertain writes rather than automatically replay them.

#### Scenario: Edit while another confirmation completes
- **WHEN** an unrelated confirmation refreshes the queue after the user has edited another item
- **THEN** that item's draft remains intact and stale responses cannot replace newer choices

#### Scenario: Saved state changed elsewhere
- **WHEN** a cross-tab or worker change invalidates a submitted baseline
- **THEN** the attempted write conflicts, the user's draft is retained for comparison and the UI offers reload/review rather than overwriting the newer saved decision

### Requirement: Correct saved rules in a dedicated workflow
The Rules screen SHALL expose the active source, saved category/type, exact/branch scope, aliases and evidence. Category, scope, disable, delete and alias corrections SHALL retain the preview-and-confirm contract and distinguish pending, automatically derived and protected impacts. Changing any correction input SHALL invalidate the preview immediately; late or stale previews SHALL NOT enable Apply.

#### Scenario: Change correction after requesting a preview
- **WHEN** the user selects a different rule, action, category, scope or alias before the requested preview completes
- **THEN** the old response cannot enable Apply and only a preview of the current inputs and revision can authorize confirmation

#### Scenario: Narrow branch reuse
- **WHEN** the user previews and applies a change from branch to exact scope
- **THEN** the workflow preserves manually confirmed and exact-matching history, including location-aware exact matches, and reopens only eligible branch-derived history according to existing protections

### Requirement: Delete saved rules without erasing financial history
Users SHALL be able to delete saved category and transaction-type rules, distinctly from pausing them. Deleted rules SHALL disappear from normal rule lists and stop future reuse while retaining their audit identity and provenance references. Deletion SHALL NOT remove raw imports, shared merchant identities or protected manual decisions.

#### Scenario: Delete a category rule or transaction-type rule
- **WHEN** a user confirms deletion of either rule kind after reviewing its impact
- **THEN** that rule leaves normal lists and future reuse, its historical identity remains inspectable through provenance, and unrelated rules and protected decisions remain unchanged

#### Scenario: Processing encounters a deleted rule
- **WHEN** a queued proposal, cached result or later import refers to a deleted rule
- **THEN** it cannot apply or resurrect the deleted rule, and any eligible alternative rule must independently satisfy its own scope and protection checks

### Requirement: Commit rule deletion against previewed impacts
Rule deletion SHALL require an explicit, revision-bound impact preview and confirmation. It SHALL distinguish pending, automatically derived and protected decisions and apply only the previewed eligible correction effects atomically. Stale baselines SHALL conflict. Unknown outcomes SHALL require exact-operation reconciliation without automatic replay.

#### Scenario: Cancel deletion
- **WHEN** a user previews deletion and cancels before confirming
- **THEN** the rule, classifications and financial relationships remain unchanged

#### Scenario: Rule or transaction changes after preview
- **WHEN** a rule revision, affected decision or financial relationship changes after deletion was previewed
- **THEN** confirmation conflicts without partial deletion or overwritten newer decisions and requires a fresh impact review

#### Scenario: Delete a type rule with derived financial relationships
- **WHEN** previewed deletion corrects eligible decisions derived from a transaction-type rule
- **THEN** affected transfer/funding relationships and reports remain consistent with those corrected decisions in the same atomic change while manual classifications remain protected

#### Scenario: Deletion reply is lost
- **WHEN** deletion commits but its acknowledgment is lost
- **THEN** the client verifies that exact submitted operation before unlocking conflicting actions and does not infer success from the rule merely being absent

### Requirement: Inspect current rule applications from recorded provenance
Each saved rule SHALL expose a read-only view of transactions currently classified by that rule, based on recorded decision provenance rather than shared description or category. Rows SHALL identify original evidence and the rule's contribution to the current decision. Missing provenance SHALL remain unknown rather than being reconstructed as confirmed application.

#### Scenario: Similar classifications have different sources
- **WHEN** two transactions share a category and matching text but only one current decision records the selected rule as its source
- **THEN** only that transaction appears as currently classified by the rule; the other's similar values do not imply an application

#### Scenario: Manual correction supersedes a rule decision
- **WHEN** a protected manual correction replaces a previously rule-derived category or type
- **THEN** the transaction is not falsely presented as currently classified by that rule, although retained audit history remains available

### Requirement: Inspect current matches separately from recorded applications
Rules SHALL expose a separate read-only current-match view using saved account/source/direction/type, alias/exclusion and exact/branch scopes. Matching rows SHALL explain eligibility, protection, precedence or conflicts. Matching text SHALL NOT imply that the rule supplied the current decision or is allowed to overwrite it.

#### Scenario: A current match is protected
- **WHEN** a transaction satisfies the selected rule's matching scope but its manual decision prevents reuse
- **THEN** the current-match view identifies the protection and does not claim that the rule has applied or can overwrite it

#### Scenario: Exclusion or account scope rejects a similar description
- **WHEN** text resembles the rule but its alias is excluded or account/source scope does not match
- **THEN** it is not represented as an eligible current match or included in eligible preview counts

### Requirement: Keep rule inspection scoped and consistently paginated
Rule application and matching views SHALL have bounded stable pagination and identify rule, source, revision and membership snapshot. Counts and preview membership SHALL agree for the same effect/scope. Changed snapshots SHALL require refresh rather than mixed pages. Reading SHALL NOT apply rules, invoke inference or change decisions.

#### Scenario: Membership changes between pages
- **WHEN** another correction or import changes inspection membership after its first page is loaded
- **THEN** a later page either uses that exact snapshot or conflicts for refresh instead of silently mixing revisions

### Requirement: Detect explicit PayPal bank descriptions before model inference
For eligible bank records, categorization SHALL identify the literal substring `paypal` case-insensitively in the retained description or details before model inference, and treat the row as a candidate PayPal outgoing bank charge. It SHALL NOT rely on fuzzy processor similarity, account names, generic payment words or amount/sign alone, except where the inbox offers an exactly matching debit for a purchase with no charge found. PayPal-account merchant events SHALL remain outside this detector.

#### Scenario: Case variants with the model unavailable
- **WHEN** eligible bank descriptions contain `PAYPAL`, `PayPal` or `paypal` and the local model is unavailable
- **THEN** each becomes a candidate charge without a model request or guessed merchant category

#### Scenario: PayPal appears only in the details
- **WHEN** a statement row's description is generic and its details text names PayPal
- **THEN** the row is a candidate exactly as if the description had named PayPal

#### Scenario: Processor name is absent
- **WHEN** bank evidence contains only a generic payment/transfer description and details, or a similar nonliteral processor spelling
- **THEN** this detector does not identify it as PayPal merely from that evidence

### Requirement: Preserve authority and consent for PayPal candidates
Detection SHALL preserve protected/manual decisions, always-review controls and applicable confirmed-rule precedence. Detection alone SHALL NOT write a type or category or create learned knowledge. A link made automatically under the matching requirements SHALL NOT use a protected or manually typed row, SHALL be visible and undoable, SHALL NOT create learned knowledge, and SHALL NOT broaden any rule's scope. Detection provenance SHALL identify the policy version and source context.

#### Scenario: Existing decision takes precedence
- **WHEN** a literal PayPal description already has a protected decision or an applicable confirmed rule
- **THEN** detection does not overwrite that authority, broaden its reuse scope or bypass an always-review requirement

#### Scenario: Candidate has not linked
- **WHEN** a candidate charge has no unique matching PayPal purchase
- **THEN** detection alters no classification and creates no reusable rule; the existing explicit confirmation and learning consent remain required for any category knowledge
