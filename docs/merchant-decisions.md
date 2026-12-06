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

Branch-scope support and optional place corroboration were operationally verified
in the historical schema-v6 preview with its Places index. Existing and legacy
rules stay exact-only unless the user explicitly broadens them; they are never
silently upgraded. That historical check does not establish the schema of another
workspace or activation of the current working source.

Current working source includes later versioned migrations. Production migration
and deployment are on hold; do not start migration-capable source against a private
ledger until activation is separately approved. Before an approved update, identify
its owner, stop it safely and verify a private pre-upgrade backup. Populated
fictional migration failure/retry regressions establish rollback preservation,
not permission to migrate a real workspace.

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
categorization: tasks 3.5 and 3.10 remain incomplete. Task 3.9 has the separate
regression evidence below.

## Persistence and correction regression evidence

Task 3.9 is verified by these fictional-data regressions:

| Required behavior | Passing tests |
| --- | --- |
| Separate provenance survives restart; unknown confidence stays unknown | `test_merchant_rules.test_separate_merchant_and_category_provenance_survive_restart` |
| Identity alone leaves category unresolved without category provenance | `test_merchant_rules.test_identity_only_exact_mapping_bypasses_model_and_keeps_category_unresolved` |
| Cache reuse and account/source isolation | `test_categorization_jobs.test_cache_same_evidence_reused_and_account_context_distinct`, `test_persistent_cache_isolated_by_account_and_sample_source_hash` |
| Model, prompt, category-set and normalization changes independently reject stale cache | `test_categorization_jobs.test_each_category_cache_dependency_invalidates_independently` |
| Index/matching changes preserve confirmed knowledge and unrelated categories | `test_categorization_merchant_learning.test_index_refresh_reconsiders_places_not_independent_category_or_confirmed_knowledge`, `test_matching_version_reconsiders_pending_evidence_without_rewriting_confirmed_history`, `test_merchant_rules.test_public_index_refresh_keeps_user_merchant_and_saved_rule` |
| Correction, disable and alias exclusion protect unrelated rules, manual decisions, non-expenses and samples | `test_categorization_merchant_learning.test_category_correction_preserves_unrelated_manual_nonexpense_and_sample_history`, `test_disable_preserves_unrelated_manual_nonexpense_and_sample_history`, `test_alias_exclusion_preserves_unrelated_manual_nonexpense_and_sample_history` |

The five focused suites passed 98 tests. Subsequent root integration passed
398 Python and nine JavaScript tests; all 37 legacy browser journeys also passed,
including the restored always-review reason display. Tests compare retained
source and signed amounts where derived results change. This verifies persistence,
cache isolation and correction protections, not held-out accuracy or unattended
categorization.

## Local-data handling

Evaluation descriptions and labels are private financial data. Keep source
statements, sample files, database backups, and review files under ignored
`data/` or another private location, never commit them, and do not send them to
a remote service. The categorization endpoint must be a loopback service; the
app has no remote fallback. The evaluation preparation tool reads descriptions
and sub-descriptions, not amounts; source CSVs are immutable. Generated
manifests contain hashes and counts, not transaction descriptions. Use
fictional examples in documentation and tests.
