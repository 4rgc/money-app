# 0007: Local model behind a replaceable loopback adapter

Status: accepted
Date: 2026-12-03

## Decision

Model inference runs on the owner's machine through a loopback adapter (currently Intern-Decision-4B on llama.cpp/llama-swap). Do not add a cloud model, hosted API or remote fallback. When the model is stopped, slow or failing, deterministic rules and retrieval continue and model-dependent work waits for review or an explicit retry. The model is replaceable behind the adapter contract; it is not qualified for unattended acceptance until evaluated.

## Why

Sending transaction descriptions to a hosted model would break [0001](0001-local-only.md). A narrow adapter lets the owner swap models after evaluation without touching the pipeline.

## Revisit if

A provider offers inference that provably never leaves the owner's machine boundary, or local hardware can no longer run a model of the required quality.

## Source

[build-budget-tracker design, decisions 11 and 18](../../openspec/changes/build-budget-tracker/design.md#decisions)
