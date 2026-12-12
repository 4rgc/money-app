# 0017: Declared coverage ranges decide completeness, waiting and duplicates

Status: accepted
Date: 2026-12-11

## Decision

Each import declares the date range it covers for its account. The range is prefilled from the first and last row dates and stays editable; imports that predate this get a range inferred the same way and marked inferred. An account can carry a close date. Coverage ranges, not months and not the latest row date, decide when a month is complete, when a PayPal purchase stops waiting, when an automatic link may be concluded, and how duplicates are counted. Rows outside every earlier range for the account go in as they are; inside an overlap, identical rows are counted against the copies already stored. This replaces the per-row possible-duplicate flag. A declared range is a derived, editable field, not raw evidence ([0005](0005-immutable-raw-imports.md)).

## Why

A quiet account and an account whose statement isn't imported look the same from row dates alone; only a declared range tells them apart. Duplicates in bank exports only happen where two imports overlap, so counting inside the overlap keeps genuine repeats, and a wrong range cannot lose data.

## Revisit if

Supported exports start carrying a reliable statement period, which could then prefill or replace the declared range.

## Source

[One-inbox decisions C1–C7, I2, I5 and S16](../poc-one-inbox/decisions.md). Decided in [#30](https://github.com/4rgc/money-app/issues/30) of the [one-inbox map](https://github.com/4rgc/money-app/issues/19).
