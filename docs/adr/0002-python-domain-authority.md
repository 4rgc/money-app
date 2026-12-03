# 0002: Python domain modules and SQLite own financial logic

Status: accepted
Date: 2026-12-03

## Decision

Financial rules live in the Python `money/` modules, and SQLite is the source of truth. `money/server.py` validates transport and delegates. The frontend formats and renders; it does not recompute totals, reproduce domain rules or orchestrate model decisions. One local server serializes writes. The runtime uses the Python 3.11+ standard library only.

## Why

One authority means a report total, a drill-down page and a review decision all come from the same projection. A second copy of the rules in TypeScript would drift, and a dependency-free Python runtime keeps the app installable without a build server.

## Revisit if

A second client (mobile, CLI) needs offline computation without the server, or a calculation becomes too slow to serve per request.

## Source

[build-budget-tracker design, decision 1 and "Backend domain seams and API coordination"](../../openspec/changes/build-budget-tracker/design.md#backend-domain-seams-and-api-coordination)
