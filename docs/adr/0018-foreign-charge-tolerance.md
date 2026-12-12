# 0018: Foreign charges match within a tolerance after coverage; FX rules are never learned

Status: accepted
Date: 2026-12-11

## Decision

A purchase that a card converted from a foreign currency counts at an estimate marked "about" until its charge links. The estimate uses the paying card's FX rule when the owner entered one, otherwise the Bank of Canada rate alone. It links automatically only once every account that could have paid covers the days around it, and only to a unique charge that mentions PayPal and falls within a bounded time window and percentage of the estimate, with no other purchase claiming it. Otherwise the inbox asks. The linked charge's CAD is what counts. FX rules come only from the owner and are never derived from answered pairs. This replaces exact expected-charge prediction as the automatic path; the limits themselves are requirements in the `build-budget-tracker` change.

## Why

Card networks convert at their own daily rates, which differ from the Bank of Canada rate, so a fee derived from one matched pair does not predict the next charge. An exact prediction to within half a cent would rarely fire. A tolerance gated by coverage links the common case and leaves the doubtful ones to the owner.

## Revisit if

Measured on the owner's real data, the tolerance produces wrong links, or supported card exports start including the original foreign amount and rate.

## Source

[One-inbox decisions F2–F6 and their revisions](../poc-one-inbox/decisions.md). Decided in [#30](https://github.com/4rgc/money-app/issues/30) of the [one-inbox map](https://github.com/4rgc/money-app/issues/19).
