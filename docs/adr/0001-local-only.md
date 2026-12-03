# 0001: Local-only

Status: accepted
Date: 2026-12-03

## Decision

The app runs on loopback for one desktop user. Do not send financial data to any external service: no cloud sync, hosted inference, remote fallback, telemetry, third-party runtime assets or financial logs. Do not commit real financial data. The server rejects invalid `Host` headers, cross-site requests and writes without same-origin JSON; do not relax this with wildcard CORS or extra trusted origins.

## Why

The ledger holds a person's complete spending history. Keeping it on one machine removes a whole class of breach, consent and hosting problems, and the owner chose desktop and disk protection over in-app encryption.

## Revisit if

The owner wants multi-device access or sharing, or a feature needs public reference data that cannot be fetched without revealing transaction details (see [0009](0009-local-exchange-rates.md) for the one approved public fetch).

## Source

[build-budget-tracker design, decisions 18 and 32](../../openspec/changes/build-budget-tracker/design.md#decisions)
