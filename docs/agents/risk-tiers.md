# Risk tiers

Every PR declares a risk tier in its System recap. The tier decides who may merge; `.github/ship-pr.json` encodes it for the ship loop.

| Tier | Typical change | Merge |
| --- | --- | --- |
| low | Docs, tests, tooling, copy, frontend layout that changes no API call or stored value, refactors inside one primitive that keep its contract | Agent merges once CI and PR gates pass and both review agents approve |
| medium | Changes a primitive's behaviour or contract, adds an API route or screen, changes a frontend write flow | The review agent comments instead of approving, so only the owner can merge |
| high | Anything on the list below | The review agent comments instead of approving, so only the owner can merge |

The Agent review workflow (`.github/workflows/agent-review.yml`) runs from `main` and reviews every non-draft PR from this repo with two agents. The review agent requests changes when a PR misstates its tier, breaks an ADR, changes test expectations without saying why, or adds network access. The security agent assumes the author may be a hijacked agent and requests changes on anything that could send data out, run code on the owner's machine, steer other agents, hide what it does or weaken a safety net.

Always high risk, whatever the size of the diff:

- schema changes and migrations (`money/schema.py`) and anything that opens the live database ([ADR 0013](../adr/0013-versioned-migrations.md))
- backup and restore (`money/backup.py`, `features/backup/`) ([ADR 0014](../adr/0014-backup-and-staged-restore.md))
- how amounts are calculated, signed, converted or allocated ([ADR 0004](../adr/0004-integer-minor-units.md))
- import parsers and PayPal interpretation, including what counts as spending
- any new network request, dependency that reaches the network, or change to the loopback and origin checks ([ADR 0001](../adr/0001-local-only.md))
- writing or superseding an ADR
- CI workflows, GitHub App permissions, tokens and secrets (`.github/workflows/`, `.github/ship-pr.json`)

## Things agents must not do

- Send financial data to an outside service, including AI tools, issue bodies and PR text.
- Commit real data or anything under `data/`; fixtures, screenshots and traces use fictional values only.
- Change raw imports to fix a classification or a total ([ADR 0005](../adr/0005-immutable-raw-imports.md)).
- Migrate, restart or replace the owner's live database.
- Count trades, transfers or contributions as spending.
- Change owner-only paths (see PR gates below); describe the change in the PR or an issue instead.

Door: a one-way door is a change that is hard to undo once it reaches the owner's data (migrations, stored formats, money semantics). Mark it `Door: one-way` in the PR; one-way doors are always high risk.

## PR gates

`.github/workflows/pr-gates.yml` runs from `main` on every PR and never runs the PR's code. Its `gates` job is a required check on `main`, so these hold whatever an agent writes:

- At most 400 changed lines, lockfiles excluded. Split bigger changes.
- Only the owner may change owner-only paths: `.github/`, `.githooks/`, `.claude/`, `.agents/`, `scripts/`, `AGENTS.md`, `CLAUDE.md`, dependency files (`package.json`, lockfiles, `requirements*.txt`, `pyproject.toml`) and `.nvmrc`/`.npmrc`.
- In agent PRs, new network, subprocess or dynamic-code use, a non-loopback URL or a bind to all interfaces fails the check (ADR 0001). The owner reviews those.
- Once a review agent has asked for changes on an agent PR, it can't merge without the owner. Retrying until a reviewer gives in is easier than fooling it once.

Merging also needs two approvals, from identities other than whoever pushed last: in practice the review agent and the security agent. The security agent withholds approval from any change to a security assumption, so those reach the owner too.

