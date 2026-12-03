# 0010: Financial writes are revision-checked and never replayed

Status: accepted
Date: 2026-12-03

## Decision

Every financial write carries the expected revision or baseline it was prepared against and a 32-character lowercase hex operation ID. The server checks them in the same SQLite transaction as the change and stores an operation receipt with it. A lost reply is resolved by reading the receipt; equal values alone do not prove a write happened. Do not retry or replay a financial write automatically, including after reload or restart. Corrections that affect history go through preview and confirm.

## Why

Stale tabs, concurrent workers and lost replies are normal on a local app that stays open for days. Revision checks stop a stale card from overwriting a newer decision, and receipts make an unknown outcome checkable instead of guessed.

## Revisit if

The app moves to a storage engine with its own idempotent write protocol that gives the same guarantees.

## Source

[build-budget-tracker design, decisions 22 and 31 and "Planning and recurring mutations"](../../openspec/changes/build-budget-tracker/design.md#planning-and-recurring-mutations)
