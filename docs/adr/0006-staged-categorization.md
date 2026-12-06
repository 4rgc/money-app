# 0006: Categorization is a staged pipeline where confirmed user knowledge wins

Status: accepted
Date: 2026-12-03

## Decision

Categorization runs in fixed stages: normalized evidence, confirmed user rules, merchant candidate retrieval, a constrained merchant decision only when needed, category assignment, then an acceptance policy. Confirmed user knowledge has the highest precedence and bypasses model inference. Any stage may abstain into review. Procedural code owns orchestration, validation, retries and provenance; a model may only pick a supplied candidate, reject all or say uncertain, and it never invents a merchant. Raw model confidence is not a probability; acceptance thresholds come from measured, held-out evaluation, and sparse groups stay review-only.

## Why

Accuracy matters more than coverage. Keeping each stage separate makes failures attributable, and letting the owner's confirmed decisions win means the app never overrules something the owner already said.

## Revisit if

Held-out evaluation shows a single end-to-end classifier beats the pipeline on precision at the same coverage, with provenance still explainable.

## Source

[build-budget-tracker design, decisions 5, 10, 11 and 13](../../openspec/changes/build-budget-tracker/design.md#decisions)
