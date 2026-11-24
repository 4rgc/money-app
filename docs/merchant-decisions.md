# Merchant decisions: implemented review workflow and limits

Merchant identity, spending category, and transaction type are separate
decisions. A merchant match alone does not establish what was purchased, and
merchant evidence must not turn transfers, trades, or contributions into
spending. The requirements are in
[OpenSpec categorization](../openspec/changes/build-budget-tracker/specs/categorization/spec.md).

## Categorization review

The Automatic categorization screen can run bounded local categorization jobs
against imported transactions or a prepared descriptions-only sample-label CSV.
Repeated descriptions are grouped with available location and country evidence.
The configured local model proposes category and type; uncertain or incomplete
groups remain exceptions. Model scores are uncalibrated and are not accuracy
estimates.

Review a ready card with **✓ Confirm this card**. Its checkbox is only for bulk
selection; selecting a card does not confirm it. “Select ready suggestions on
this page” selects ready cards, not exceptions. “Confirm selected” approves
selected groups (up to 100 at a time), and selections can span pages. Confirm
the transaction type and category carefully: a non-expense type does not count
as spending.

**Reuse confirmed categories for matching descriptions** is enabled by default
for a new review. Turn it off before confirming when the decision should be
one-off. The choice takes effect only when the confirmation is submitted.
Advanced **exact-description rules** are a separate, opt-in ledger-only
mechanism. Ordinary transaction Save does not create reusable knowledge.

An explicitly confirmed category rule may apply to unique, eligible pending
expenses and future imports. Existing manual decisions and non-expenses are
protected; rules do not silently rewrite history. Fuzzy matches are review-only
suggestions, never confirmation. To change a saved rule, open **Correct a saved
categorization rule**, preview affected pending, automatic, and protected-manual
counts, then explicitly apply a category change, disable the rule, or exclude
an alias. Preview tokens/revisions guard against stale changes; if a conflict
occurs, reload and review again.

Sample preview is separate from the ledger. Its judgments and confirmed rules
are tied to the prepared CSV's source hash. They do not create transactions,
set transaction types, create ledger category rules, or constitute merchant
identity gold labels. Changing the source file makes prior source-bound
decisions unavailable rather than carrying them over to different evidence.

## Matching and persistence

- Descriptions are retained and normalized into versioned search variants.
- The replaceable local Canada/Japan merchant index is separate from user
  knowledge. Matching suggestions and index candidates are not ground truth.
- The categorization review can show proposed or confirmed merchant evidence.
  Only explicit category confirmation creates reusable confirmed category
  knowledge; identity alone never supplies a category.
- User rules and aliases are persisted locally. Rule changes do not automatically
  rewrite raw imports. Review-derived classifications can be corrected through
  the preview workflow; manual history is protected.
- Local category and type proposals use the `CategoryDecisionAdapter`.
  `MerchantDecisionAdapter` is a separate bounded, candidate-only, review-only
  adapter; it has no remote fallback.
- Endpoint and model settings are CLI-only, not accepted from browser requests.
  If the configured model is unavailable, manual review remains available.

## What is not established

There are no qualified automatic merchant or category decisions. Retrieval
quality, acceptance thresholds, gold labels, and calibration remain pending;
do not describe proposals as confidence-qualified. The sample-label workflow
and merchant-group-disjoint split procedure are documented in
[merchant evaluation preparation](merchant-evaluation.md), but preparing
splits does not provide confirmed ground truth or complete evaluation.
Historical decision previews and broader accounting workflows are incomplete.

## Exact and branch scope (operationally verified in preview)

Branch-scope support and optional place corroboration are operationally verified
in the local preview environment with the current code and Places index. Existing
and legacy rules stay exact-only unless the user explicitly broadens them; they
are never silently upgraded. The preview workspace is at schema v6. The existing
ledger database was left untouched and has not yet been migrated.

Before starting the updated app against an existing v5 ledger, make a private
pre-upgrade backup. The current app performs the v5-to-v6 rule migration and
then the v6-to-v7 persistent-account migration on startup;
do not infer that the untouched ledger has already been migrated from the
preview check. A populated migration failure/retry regression verifies rollback
and retry preservation; the existing ledger still requires its own backed-up
startup to migrate.

For an existing rule, open **Correct a saved categorization rule**, choose
**Change exact/branch reuse scope**, select **Explicit whole-token branches**,
then use **Preview correction** and **Apply correction**. The preview is
revision-checked and reports impacts; narrowing a rule reopens branch-derived
history while retaining exact-derived and manual decisions. For a new
confirmation, **Also reuse for explicit whole-token merchant branches** is a
separate, unchecked consent option. Matching requires a distinctive complete
whole-token anchor followed by branch text. Generic/short shared prefixes,
numeric identity loss, dakuten loss, transitive alias chaining, conflicting
scope/type/category/source context, and ambiguous anchors remain review cases.
A confirmed merchant identity alone still does not establish a category.

Optional read-only local-place corroboration is configured with
`--merchant-index /path/to/local-merchant-index.sqlite`; it does not require the
separate `--review-labels` diagnostic workflow. It uses bounded exact local
index evidence and source-provided brand relationships, with an available
location cue used to disambiguate matching places. Missing/unavailable index,
place or location is unknown, not a gate for ordinary or online merchants.
Conflicts, ambiguous matches and truncated candidate sets abstain for review.
Issuer country is not transaction location. Place evidence cannot assign a
category or make external/model writes; its index signature and rule/matching
provenance explain the evidence. Index refresh does not erase user rules.

Implementation and focused verification are recorded in completed tasks
[3.15–3.17](../openspec/changes/build-budget-tracker/tasks.md). Preview
operations were verified without model requests; the real ledger was not
modified. These features do not qualify retrieval quality or unattended
categorization: tasks 3.5, 3.9 and 3.10 remain incomplete.

## Local-data handling

Evaluation descriptions and labels are private financial data. Keep source
statements, sample files, database backups, and review files under ignored
`data/` or another private location, never commit them, and do not send them to
a remote service. The categorization endpoint must be a loopback service; the
app has no remote fallback. The evaluation preparation tool reads descriptions
and sub-descriptions, not amounts; source CSVs are immutable. Generated
manifests contain hashes and counts, not transaction descriptions. Use
fictional examples in documentation and tests.
