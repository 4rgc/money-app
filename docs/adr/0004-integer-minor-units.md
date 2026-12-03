# 0004: Money is signed integer minor units

Status: accepted
Date: 2026-12-03

## Decision

Store CAD as signed integer cents. Do not use floats or decimal strings for stored amounts. Foreign-currency evidence keeps its own native currency, precision and signed integer minor units, separate from a nullable CAD valuation; a foreign amount never occupies a field that means CAD cents. Allocations split with quotient and remainder, with extra cents going to the earliest months.

## Why

Integer cents make sums exact and reproducible, so a refund of 40 cents against 100 cents always leaves 60. Keeping native and CAD values apart stops an unavailable exchange rate from silently becoming a wrong CAD total.

## Revisit if

A supported currency needs sub-minor-unit precision that integers in its own minor unit cannot represent.

## Source

[build-budget-tracker design, decisions 2 and 16](../../openspec/changes/build-budget-tracker/design.md#decisions)
