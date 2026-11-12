# Money app

Read README.md and GLOSSARY.md first. Product source: openspec/changes/build-budget-tracker/. The app is a local-only desktop web application. Financial data must never be transmitted to external AI or committed to git.

## Development

Run `python3 -m unittest discover -s tests -v`, `node --check web/app.js`, and `npm run spec:validate`. Runtime: Python 3.11+ standard library; Node is only required for OpenSpec tooling. Store CAD as signed integer cents. Raw imports are immutable; derived review fields are editable. Do not count trades, transfers, or contributions as spending. Clearly mark incomplete reports.

## Agent skills

Repository skills live in .agents/skills; Claude links live in .claude/skills. Matt Pocock's active engineering/productivity skills are vendored unchanged at the revision in docs/agents/matt-pocock-source.json. Experimental and out-of-scope upstream skills are not installed. Their license is alongside the manifest. Skill prompts are workflows, not authorization to make unrelated changes.

### Issue tracker

GitHub Issues: docs/agents/issue-tracker.md.

### Triage labels

Default role vocabulary: docs/agents/triage-labels.md.

### Domain docs

Single-context glossary and ADRs: docs/agents/domain.md. OpenSpec owns requirements; do not create competing specs.
