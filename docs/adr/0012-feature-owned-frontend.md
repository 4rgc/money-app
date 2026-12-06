# 0012: Frontend code is organized by feature

Status: accepted
Date: 2026-12-03

## Decision

`frontend/src` is split into `app/` (shell, navigation, providers), `features/<name>/` (each feature's components, hooks and state), `components/ui/` (shadcn primitives), `components/shared/` (application components proven in more than one feature), `lib/api/` (typed requests and response validation), `lib/money/` (integer-cent formatting) and `styles/` (tokens). App composes features; shared code never imports a feature. Do not add a global mutable store or a giant root component.

## Why

Feature ownership keeps a change to Review from reaching into Budgets, and makes it obvious where new code goes.

## Revisit if

Two or more features need the same server state badly enough that per-feature hooks duplicate fetching and invalidation.

## Source

[build-budget-tracker design, decision 30](../../openspec/changes/build-budget-tracker/design.md#decisions)
