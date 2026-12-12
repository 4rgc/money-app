# 0019: Sample and fictional data run in a separate instance

Status: accepted
Date: 2026-12-11

## Decision

Sample and fictional data run in a separate app instance with its own database files, a staging instance beside production. The production instance never shows sample sources, sample workspaces or sample-only screens such as merchant-label evaluation. The sample instance never uses the real data path.

## Why

One data source per instance removes the need to mark sample views as different inside the app, and real and fictional records cannot mix. The owner has no use for sample data in day-to-day use.

## Revisit if

The owner wants to compare sample and real results side by side in one view.

## Source

[One-inbox decisions S13 and S17](../poc-one-inbox/decisions.md). Decided in [#30](https://github.com/4rgc/money-app/issues/30) of the [one-inbox map](https://github.com/4rgc/money-app/issues/19).
