# 0005: Raw imports are immutable; derived fields are versioned

Status: accepted
Date: 2026-12-03

## Decision

Keep every imported file's original text, mapping and source rows unchanged. Do not edit or delete raw import data to fix a classification, reconcile a duplicate or balance a report. Review fields (type, category, regularity, group) are derived and editable. Derived decisions record the versions that produced them (normalization, rules, merchant index, prompt, model, category set), so a version change invalidates only the affected entries. Confirmed user decisions are authoritative, not cache.

## Why

Original evidence is what lets the owner check any number in a report, and what lets a better parser reprocess old files. Versioned derivations make a change in normalization or rules something you can measure and roll back instead of a silent rewrite.

## Revisit if

Storage of retained source files becomes a real constraint, or a legal requirement forces deletion of specific rows.

## Source

[build-budget-tracker design, decisions 2, 6, 14 and 38](../../openspec/changes/build-budget-tracker/design.md#decisions)
