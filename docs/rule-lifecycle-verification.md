# Rule lifecycle follow-up

Working-source checkpoints for tasks 6.1–6.3. The running real-data preview
remains on the earlier frozen schema-11 release. This note does not authorize a
private upgrade, reprocessing or deployment.

## Deletion versus pausing

Pause/Disable stops reuse while leaving a rule in the normal list. Delete also
removes it from normal lists, retaining the rule's stable audit identity and
provenance references. Explicit later learning can create an independent new
rule; it cannot reactivate the deleted identity.

Deletion previews pending, automatically derived and protected impacts. On
confirmation, only eligible derived decisions follow the existing correction
policy; manual decisions, raw sources and unrelated rules remain intact.
Stale previews conflict. Transfer/PayPal funding relationships are recomputed
atomically with type corrections.

## Backend contract

Existing category and transaction-type preview/update endpoints accept
`action: "delete"`. Preview remains read-only. Update additionally requires a
32-character lowercase hexadecimal `operation_id`, together with the preview
token and rule revision. Other correction payloads are unchanged.

Deletion returns its exact-operation receipt. Read
`GET /api/planning/operations?operation_id=...` to reconcile a lost reply; never
infer success from the rule being absent or automatically replay the mutation.
Receipt kinds distinguish `category_rule_delete` and `type_rule_delete`.

Normal rule reads exclude deleted rules. Explicit `include_deleted=1` on either
rule-list endpoint exposes audit records with their deletion marker. Source
selection remains explicit for category/sample rules, and sample deletion checks
the unchanged prepared-source fingerprint.

Schema 12 preserves all prior columns and references, adds retirement markers,
and keeps uniqueness among non-deleted rules. Deleted records cannot be updated
back into active rules. Populated fictional schema-11 upgrade, injected failure
rollback/retry and backup restoration are covered in
`tests/test_rule_lifecycle_schema.py`.

Service and HTTP regressions are in `tests/test_rule_lifecycle.py` and
`tests/test_rule_lifecycle_http.py`: manual/source protection, global type-rule
scope, new identity after re-learning, canceled/stale previews, source-hash
conflicts, exact receipts across restart and hostile-origin/field rejection.

The PayPal follow-up remains separate unchecked work. These checkpoints do not
close whole-app manual acceptance or the final follow-up integration gate.

Checkpoint: all nine new service/HTTP/migration tests pass, alongside the complete
409-Python/nine-JavaScript root suite. Log:
`/tmp/opencode/money-followup-rule-deletion.log`.

## Transaction inspection

Read-only endpoints:

- `GET /api/categorization/rules/transactions`
- `GET /api/transaction-type-rules/transactions`

Both require `rule_id` and `revision`. Optional `view=applied|matches` defaults to
`applied`; `offset` defaults to zero and `limit` to 20, with a maximum of 100.
Category rules additionally support `source=ledger|samples`; type rules are
ledger-only. Pass the returned `snapshot_id` on subsequent pages. Changed
membership or rule revisions conflict instead of mixing pages.

`applied` uses the current recorded decision provenance and excludes superseding
manual decisions. `matches` evaluates current scope and explains protection,
another classification source, ineligible movements or unresolved authority.
Matching is not proof of application or permission to overwrite a decision.
Preview impacts are returned separately: potential current matches and the
pending/derived/protected effects of an existing correction preview are distinct
counts, not interchangeable totals.

Rows expose signed cents and original transaction IDs without full statement
text. Prepared samples use `record_kind: "sample_evidence"`, source-hash-bound
evidence IDs and null transaction/date/account/amount fields, never invented
ledger purchases. Reads neither run the model nor change the ledger; the same
scope/effect logic supplies inspection and correction previews.

Inspection tests cover manual supersession, global type rules, exact/branch
scope, account/direction isolation, alias exclusion, unchanged data versions,
sample-source conflicts, 151 distinct purchases across all pages, bounded HTTP
responses and stale snapshot rejection.

Task 6.2 checkpoint: 415 Python and nine JavaScript tests pass in
`/tmp/opencode/money-followup-rule-inspection.log`; 192 frontend baseline units
pass in `/tmp/opencode/money-followup-frontend-baseline.log`. UI task 6.3 is not
included in those results.

## Rules controls

The selected category or transaction-type rule now has separate **Currently
classified by this rule** and **Matches current scope** views. Each ledger row
shows the original imported date, account, signed CAD amount, current category/type
and an **Original source row** disclosure. Prepared evidence is explicitly labeled
and never receives invented purchase fields.

**Preview rule deletion** shows pending/derived/protected effects separately from
inspection counts. Check the named confirmation before **Delete rule** becomes
available. **Cancel deletion** writes nothing and returns focus to its preview
button. Successful deletion reloads the lists and returns focus to category
search (or its empty-list heading) or the type-rule heading.

Inspection view/page context and correction drafts remain in session memory across
route changes. Category/type corrections and deletion share a financial write
lock. After a lost reply, **Check exact deletion operation** reads the frozen
operation's receipt. Rule absence, equal values and another tab's later revision
cannot acknowledge deletion. A verified absent operation unlocks only a new,
explicit preview/confirmation attempt; no mutation is replayed.

Task 6.3 checkpoint: eight new contract/session tests pass in the 200-unit frontend
suite; lint, typecheck and build pass. All 30 persisted Rules browser journeys
pass, including 13 new lifecycle scenarios, in
`/tmp/opencode/money-followup-rules-ui-browser.log`. Fictional keyboard/cancellation,
44px targets and page-overflow checks cover 320/768/1440px, 200% CSS zoom and both
OS themes. Full integration, measured contrast and final artifact review remain
task 6.10; this is not permission to upgrade the real-data preview.

The final section-6 gate now passes, including the actual verified-absence
deletion receipt shape, 31 persisted Rules journeys and final recovery/focus
contrast checks. See `docs/rules-paypal-followup-verification.md` for the complete
447-Python/204-unit/224-browser/37-legacy-browser evidence and deployment limits.
