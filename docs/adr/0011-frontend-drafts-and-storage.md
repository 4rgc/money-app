# 0011: Frontend keeps snapshots apart from drafts; no financial data in browser storage

Status: accepted
Date: 2026-12-03

## Decision

Server snapshots stay separate from editable drafts, selection and mutation state. Drafts are keyed by source, stable record identity and baseline revision, never by page index. Feature hooks own fetching, cancellation and stale-response guards. Validate API responses at the boundary instead of trusting TypeScript casts. Do not put financial payloads in localStorage, IndexedDB, service workers, URLs or logs; drafts live in app-lifetime memory.

## Why

A refresh must not erase what the owner is typing, and a submitted change is pending until the server acknowledges it. Browser storage would leave financial data on disk outside the database the owner backs up and protects.

## Revisit if

The owner needs drafts to survive a browser reload and accepts an encrypted, explicitly cleared store.

## Source

[build-budget-tracker design, decision 31 and "State and interaction contract"](../../openspec/changes/build-budget-tracker/design.md#state-and-interaction-contract)
