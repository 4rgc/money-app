# Writing and changing ADRs

These rules override the ADR format in the domain-modeling skill (`.agents/skills/domain-modeling/ADR-FORMAT.md`). `npm run check` enforces the format; the rest is on you.

## Never rewrite an accepted record

- An accepted ADR's Decision, Why, Revisit if and Source are history. Don't edit them, not even to "amend" with a date.
- To change a decision, write a new ADR and set the old one's status to `Status: superseded by NNNN`. That status line is the only edit allowed on an accepted record, apart from fixing a broken link or a typo.
- There is no partial supersede. Status is either `accepted` or `superseded by NNNN`. The new record restates everything from the old one that still holds, so a reader never needs both.

## Format

- File name `NNNN-short-title.md`, with an `# NNNN: Title` heading.
- Sections, in order: `Status`, `Date`, `## Decision`, `## Why`, `## Revisit if`, `## Source`.
- Numbering: one above the highest number on `main` and in every open PR that adds an ADR (`gh pr list --state open --search "docs/adr"`). Two open PRs must never share a number.
- Requirements stay in OpenSpec. An ADR records the architecture decision and why; OpenSpec designs link to it in one sentence.

## In the same PR

- Add a row to the table in [README.md](README.md). For a supersede, keep the old row too.
- When the record shapes a building block, add it to that entry's `adrs` list in [docs/primitives.md](../primitives.md). For a supersede, replace the old number there.
- Repoint links that cite a superseded record to the new one (`grep -rn "NNNN-" docs openspec`). Records that cite it as history keep their links.
- Writing an ADR is high risk ([risk tiers](../agents/risk-tiers.md)), so the owner merges the PR.
- Run `npm run check`.
