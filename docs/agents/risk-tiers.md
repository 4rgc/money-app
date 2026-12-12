# Risk tiers

Every PR declares a risk tier in its System recap. The tier decides who may merge; `.github/ship-pr.json` encodes it for the ship loop.

| Tier | Typical change | Merge |
| --- | --- | --- |
| low | Docs, tests, tooling, copy, frontend layout that changes no API call or stored value, refactors inside one primitive that keep its contract | Agent merges once CI and PR gates pass and both review agents approve |
| medium | Two-way doors that can't corrupt stored data: changes a primitive's behaviour or contract without writing stored data, adds a read-only API route or screen | Same as low |
| high | Anything on the list below | The review agent comments instead of approving, so only the owner can merge |

The Agent review workflow (`.github/workflows/agent-review.yml`) runs from `main` and reviews every non-draft PR from this repo with two agents. The review agent requests changes when a PR misstates its tier, breaks an ADR, changes test expectations without saying why, or adds network access. The security agent assumes the author may be a hijacked agent and requests changes on anything that could send data out, run code on the owner's machine, steer other agents, hide what it does or weaken a safety net.

Always high risk, whatever the size of the diff:

- schema changes and migrations (`money/schema.py`) and anything that opens the live database ([ADR 0013](../adr/0013-versioned-migrations.md))
- backup and restore (`money/backup.py`, `features/backup/`) ([ADR 0014](../adr/0014-backup-and-staged-restore.md))
- how amounts are calculated, signed, converted or allocated ([ADR 0004](../adr/0004-integer-minor-units.md))
- import parsers and PayPal interpretation, including what counts as spending
- any new network request, dependency that reaches the network, or change to the loopback and origin checks ([ADR 0001](../adr/0001-local-only.md))
- writing or superseding an ADR
- anything that writes stored data: frontend write flows, API routes that write, derived review fields, rules, budgets, plans ([ADR 0010](../adr/0010-revision-checked-writes.md))
- CI workflows, GitHub App permissions, tokens and secrets (`.github/workflows/`, `.github/ship-pr.json`)

## Things agents must not do

- Send financial data to an outside service, including AI tools, issue bodies and PR text.
- Commit real data or anything under `data/`; fixtures, screenshots and traces use fictional values only.
- Change raw imports to fix a classification or a total ([ADR 0005](../adr/0005-immutable-raw-imports.md)).
- Migrate, restart or replace the owner's live database.
- Count trades, transfers or contributions as spending.
- Change owner-only paths (see PR gates below); describe the change in the PR or an issue instead.

Door: a one-way door is a change that is hard to undo once it reaches the owner's data (migrations, stored formats, money semantics, anything that writes stored data). Mark it `Door: one-way` in the PR; one-way doors are always high risk. A revert undoes a two-way door; it can't undo values already written to the owner's ledger.

## PR gates

Why these gates exist: [ADR 0021](../adr/0021-agent-approvals-check.md).

`.github/workflows/pr-gates.yml` runs from `main` on every PR and never runs the PR's code. Its `gates` job is a required check on `main`, so these hold whatever an agent writes:

- At most 400 changed lines, lockfiles excluded. Split bigger changes.
- Only the owner may change owner-only paths: `.github/`, `.githooks/`, `.claude/`, `.agents/`, `scripts/`, `AGENTS.md`, `CLAUDE.md`, `.mcp.json`, dependency files (`package.json`, lockfiles, `requirements*.txt`, `pyproject.toml`), `.nvmrc`/`.npmrc`, `.gitignore`/`.gitattributes`, and build and test configs that run code (`vite`, `vitest`, `playwright`, `eslint` and similar `*.config.*` files).
- In agent PRs, new network, request, subprocess or dynamic-code use, a non-loopback or protocol-relative URL, or a bind to all interfaces fails the check (ADR 0001), and the owner reviews it. This is a tripwire, not a proof: deliberate obfuscation can get past a regex, which is what the security agent looks for.
- Once a review agent has asked for changes on an agent PR, it can't merge without the owner. Retrying until a reviewer gives in is easier than fooling it once.

Merging also needs the `approvals` check from the Agent review workflow: the review agent and the security agent must both approve the PR's current head commit, so a later push needs fresh approvals. Both are separate from the implement agent app that pushes. GitHub doesn't count App reviews toward branch protection's required approvals, so main requires this check instead. A PR touching an owner-only path also needs the owner's review, through `.github/CODEOWNERS` and "Require review from Code Owners" on main; since only a PR's own diff could carry workflow code that fakes a check, that keeps the `approvals` check trustworthy. The security agent withholds approval from any change to a security assumption, so those reach the owner too.

