# 0014: Backups use SQLite's backup mechanism; restores are staged

Status: accepted
Date: 2026-12-03

## Decision

Backups use SQLite's backup mechanism for a consistent snapshot, verify integrity, schema and foreign keys, and record a manifest with format version, schema version, workspace identity and digest. Restores load into a private staging location, validate there (upgrading a supported older schema only in staging), show a read-only preview and need explicit confirmation bound to that preview. The owning server quiesces writes, takes a recovery snapshot of the current workspace and then activates the staged file atomically. Do not upload backups anywhere or accept arbitrary filesystem paths.

## Why

Copying a live WAL database file can capture a torn state. Staging means a corrupt or newer backup is rejected before it touches the current ledger.

## Revisit if

The owner wants scheduled or off-machine backups, which would need their own decision under [0001](0001-local-only.md).

## Source

[build-budget-tracker design, "Browser backup and restore lifecycle"](../../openspec/changes/build-budget-tracker/design.md#browser-backup-and-restore-lifecycle)
