# Risk tiers

Every PR declares a risk tier in its System recap. The tier decides who may merge; `.github/ship-pr.json` encodes it for the ship loop.

| Tier | Typical change | Merge |
| --- | --- | --- |
| low | Docs, tests, tooling, copy, frontend layout that changes no API call or stored value, refactors inside one primitive that keep its contract | Agent merges once CI is green and both review agents approve |
| medium | Changes a primitive's behaviour or contract, adds an API route or screen, changes a frontend write flow | Both review agents approve, then the owner merges |
| high | Anything on the list below | The review agent comments and the security agent reviews; the owner merges |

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
- Change anything under `.github/`. The required `Protected paths` check fails any PR that does unless the owner opened it; describe the change in the PR or an issue instead.

Door: a one-way door is a change that is hard to undo once it reaches the owner's data (migrations, stored formats, money semantics). Mark it `Door: one-way` in the PR; one-way doors are always high risk.
