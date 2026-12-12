# 0016: The inbox and automatic matches are derived; only the owner's answers are stored

Status: accepted
Date: 2026-12-11

## Decision

Inbox questions, automatic PayPal links, transfer pairs and the waiting and no-charge-found states are computed from current evidence (imported rows, coverage, rules) plus what the owner recorded, and recomputed after every import and every answer. An automatic match is never stored as a decision. The app stores only owner answers and the owner's rejections of automatic matches, so an undone match is never made again. Owner types and protected decisions outrank automatic matching, as [0006](0006-staged-categorization.md) already requires. Undoing any answer returns the state before it. Whether answers are kept as a log or as rows in the existing decision tables is open in [#38](https://github.com/4rgc/money-app/issues/38).

## Why

Results must not depend on import order: a statement imported later can settle a purchase that was waiting, and nothing has to be re-accepted. The old reconciliation page stored accepted proposals, which went stale when new evidence arrived. With derived matches, undo means removing one answer, and the POC showed that this restores the derived state exactly for every answer kind.

## Revisit if

Recomputing over a full ledger is too slow for interactive use. Then cache the derived state keyed by an evidence version, but still store no automatic match as a decision.

## Source

[One-inbox decisions C7, P3, T2, S8, S15 and S21](../poc-one-inbox/decisions.md), checked in the [POC play-through](../poc-one-inbox/play-through.md). Decided in [#30](https://github.com/4rgc/money-app/issues/30) of the [one-inbox map](https://github.com/4rgc/money-app/issues/19).
