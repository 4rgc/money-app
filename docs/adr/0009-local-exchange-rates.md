# 0009: Exchange rates are fetched in bulk and looked up locally

Status: accepted
Date: 2026-12-03

## Decision

Reference exchange rates come from the Bank of Canada Valet API as bulk daily series (for example `FXUSDCAD`) and are stored as versioned local observations. Each purchase date is looked up locally. Do not send transaction-specific requests, dates, amounts or descriptions to the provider. The adapter uses an allowlist of hosts and series, explicit timeouts and size limits, and cannot fetch user-supplied URLs. A failed refresh keeps the labeled prior observations; no import or financial write waits on the network.

## Why

The owner approved automatic public-rate retrieval. Fetching whole series reveals nothing about the ledger, works offline after the first refresh and makes previews repeatable.

## Revisit if

The Bank of Canada stops publishing a needed series, or the owner needs a currency it does not cover.

## Source

[build-budget-tracker design, "Public daily rates, local lookup"](../../openspec/changes/build-budget-tracker/design.md#public-daily-rates-local-lookup)
