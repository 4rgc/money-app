# 0008: Public merchant data lives in a separate replaceable index

Status: accepted
Date: 2026-12-03

## Decision

Public merchant data (Overture Places for Canada and Japan) is built offline into its own SQLite database from a pinned, schema-validated release. Do not store user rules or confirmed merchants in it. Refresh builds a staging index, validates it and activates it atomically with a rollback copy. DuckDB and network access belong to the build tool, not to transaction processing. The index is optional read-only evidence: it never assigns a category, and its absence never blocks import or review.

## Why

Public data changes schema and identity between releases. Keeping it replaceable and separate means a refresh can never erase what the owner confirmed.

## Revisit if

A different public source replaces Overture, or the index needs per-user annotations that cannot live in the ledger.

## Source

[build-budget-tracker design, decisions 7, 8 and 25](../../openspec/changes/build-budget-tracker/design.md#decisions)
