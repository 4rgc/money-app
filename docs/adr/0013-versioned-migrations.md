# 0013: Schema changes are versioned atomic migrations

Status: accepted
Date: 2026-12-03

## Decision

Each schema change is one versioned migration that runs in a single SQLite transaction and advances the version only after validating links and foreign keys; any failure rolls back schema, data and version together, and a retry must not duplicate records. Determine the next version from the implementation, not from planning text. Prove each migration on populated fictional databases, including an injected mid-migration failure, before review. Do not open the owner's live database with migration-capable code without a verified private backup outside git and the owner's explicit approval. Rolling back frontend assets does not roll back a schema.

## Why

The live ledger is the only copy of years of reviewed decisions. A migration that can half-apply, or a test that runs on real data, is not recoverable.

## Revisit if

The app gains an automated, owner-run upgrade path that takes and verifies the backup itself.

## Source

[build-budget-tracker design, "Migration Plan"](../../openspec/changes/build-budget-tracker/design.md#migration-plan)
