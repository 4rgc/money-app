# Architecture decisions

One file per architecture decision that spans several changes or that an agent would otherwise propose again. OpenSpec design artifacts reference these records in one sentence each instead of restating them; requirements stay in OpenSpec.

Format: `NNNN-short-title.md` with `Status`, `Date`, `Decision`, `Why`, `Revisit if` and `Source`. Supersede a record by writing a new one and setting the old status to `superseded by NNNN`; do not rewrite history. When a record shapes a building block, add it to that entry's `adrs` list in [docs/primitives.md](../primitives.md) in the same PR. `npm run check` validates the format and every ADR link in OpenSpec.

| ADR | Decision |
| --- | --- |
| [0001](0001-local-only.md) | Local-only: loopback server, no external services for financial data |
| [0002](0002-python-domain-authority.md) | Python domain modules and SQLite own financial logic |
| [0003](0003-react-frontend.md) | Vite + React + TypeScript + shadcn/ui frontend served as built assets |
| [0004](0004-integer-minor-units.md) | Money is signed integer minor units; CAD cents stay separate from native currency |
| [0005](0005-immutable-raw-imports.md) | Raw imports are immutable; derived fields are versioned and editable |
| [0006](0006-staged-categorization.md) | Categorization is a staged pipeline where confirmed user knowledge wins |
| [0007](0007-local-model-adapter.md) | Local model behind a replaceable loopback adapter, no remote fallback |
| [0008](0008-replaceable-merchant-index.md) | Public merchant data lives in a separate replaceable SQLite index |
| [0009](0009-local-exchange-rates.md) | Exchange rates are fetched in bulk from public series and looked up locally |
| [0010](0010-revision-checked-writes.md) | Financial writes are revision-checked with operation receipts and never replayed |
| [0011](0011-frontend-drafts-and-storage.md) | Frontend keeps server snapshots apart from drafts; no financial data in browser storage |
| [0012](0012-feature-owned-frontend.md) | Frontend code is organized by feature |
| [0013](0013-versioned-migrations.md) | Schema changes are versioned atomic migrations; live upgrades need a private backup and approval |
| [0014](0014-backup-and-staged-restore.md) | Backups use SQLite's backup mechanism; restores are staged and validated before activation |
| [0015](0015-agent-merge-gates.md) | Agent merges pass hard gates from `main` and two app reviewers; issue labels are not a trust boundary |
| [0016](0016-derived-inbox.md) | The inbox and automatic matches are derived; only the owner's answers are stored |
| [0017](0017-coverage-ranges.md) | Declared coverage ranges decide completeness, waiting and duplicates |
| [0018](0018-foreign-charge-tolerance.md) | Foreign charges match within a tolerance after coverage; FX rules are never learned |
| [0019](0019-separate-sample-instance.md) | Sample and fictional data run in a separate instance |
| [0020](0020-answer-journal.md) | Owner answers are journalled and projected into the existing decision tables |
| [0021](0021-agent-approvals-check.md) | Agent approvals are a check from `main`; owner-only paths need the owner as code owner |
