# Scoped in-memory workflow state

Use `workspaceKey` for source/context scope. A sample key requires the current
64-character fingerprint supplied by categorization info; a missing fingerprint
disables sample state. Never derive it from group IDs. Resource generations
ignore late responses, while drafts and selections are keyed to their source and
stable identity/revision. Selection helpers enforce the 100-item approval cap
and let callers exclude exceptions from eligibility.

Draft writes deduplicate while pending. An acknowledgment clears only the exact
draft generation submitted; edits made during a save remain and require a fresh
server baseline before another write. Conflicts retain the draft. An uncertain
write blocks resubmission until explicit reconciliation: only mutation-specific
server evidence may confirm success; a matching category alone is not proof.
Keep uncertain outcomes ambiguous when the available read cannot distinguish
this write from an earlier or concurrent decision. No state is persisted to
browser storage.
