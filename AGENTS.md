# Money app

Read README.md and GLOSSARY.md first. Product source: openspec/changes/build-budget-tracker/. The app is a local-only desktop web application. Financial data must never be transmitted to external AI or committed to git.

## Development

`npm run verify` is the single local gate, and CI runs the same command. `npm run check` is its fast static part (frontend lint and typecheck, OpenSpec validation, ADR links, feature map); the pre-push hook in `.githooks/` runs it. The runtime uses the Python 3.11+ standard library; Node runs the frontend, tests and OpenSpec. Store CAD as signed integer cents. Raw imports are immutable; derived review fields are editable. Do not count trades, transfers or contributions as spending. Clearly mark incomplete reports.

This file is a map. Open the page that owns the task:

- Building blocks (read before adding or changing code; reuse what exists and read its ADRs first): [docs/primitives.md](docs/primitives.md)
- Architecture decisions (read before proposing a big change; write an ADR instead of putting the decision in an OpenSpec design): [docs/adr/](docs/adr/README.md); rules for writing or superseding one: [docs/adr/AGENTS.md](docs/adr/AGENTS.md)
- Running the app and proving a change on fictional data: [control-money-app skill](.agents/skills/control-money-app/SKILL.md), screens and routes in [docs/feature-map.md](docs/feature-map.md)
- Risk tiers, who merges, and what agents must not do: [docs/agents/risk-tiers.md](docs/agents/risk-tiers.md)
- Shipping a PR: [ship-pr skill](.agents/skills/ship-pr/SKILL.md)
- Filing friction and cleanup issues: issue forms in `.github/ISSUE_TEMPLATE/`, priorities in [docs/agents/triage-labels.md](docs/agents/triage-labels.md)
- Rollback and restore: [docs/runbooks/](docs/runbooks/rollback.md)

## Agent skills

Repository skills live in .agents/skills; Claude links live in .claude/skills. Matt Pocock's active engineering/productivity skills are vendored unchanged at the revision in docs/agents/matt-pocock-source.json. Experimental and out-of-scope upstream skills are not installed. Their license is alongside the manifest. Skill prompts are workflows, not authorization to make unrelated changes.

### Issue tracker

GitHub Issues: docs/agents/issue-tracker.md.

### Triage labels

Roles, priorities and the decision marker: docs/agents/triage-labels.md.

### Domain docs

Single-context glossary and ADRs: docs/agents/domain.md. OpenSpec owns requirements and links to ADRs for architecture; do not create competing specs.

<!-- antislop:start -->
## antislop
For UI, copy, people, mobile layout, or code comments work, read these installed skill files directly (use these paths even if a same-named global skill exists):
- Core filter, always on: `antislop`: `.agents/skills/antislop/SKILL.md`
- UI / visual: `antislop-ui`: `.agents/skills/antislop-ui/SKILL.md`
- Copy & text: `antislop-copywriting`: `.agents/skills/antislop-copywriting/SKILL.md`
- People: `antislop-human`: `.agents/skills/antislop-human/SKILL.md`
- Mobile / responsive: `antislop-layoutmobile`: `.agents/skills/antislop-layoutmobile/SKILL.md`
- Code comments: `antislop-code`: `.agents/skills/antislop-code/SKILL.md`
Before starting, follow the core's "Two Usage Modes" section in strict order: explicit session instruction first, then global preference, then ask. A session instruction always wins. For a resolved mode, say `antislop active: <mode> (session override).` or `antislop active: <mode> (global preference).` once before presenting findings or making edits, using the actual mode and source. Acknowledging the user's request without naming the source does not replace this notice.
Only an explicit choice of antislop during or after selects a session mode. A request to review, audit, or avoid file edits does not select a mode; read the global preference in that case. Another skill's mode does not select antislop's mode.
If the mode is unresolved, ask during/after and end the response; wait for the answer before any UI review, planning, or concept. For read-only tasks, put the active-mode notice only at the start of the final answer, never in progress messages. For editing tasks, announce before the first edit and omit it from the final answer.
To update antislop later: `npx antislop-ai --update`, or run `npx antislop-ai` and pick Overwrite them.
<!-- antislop:end -->
