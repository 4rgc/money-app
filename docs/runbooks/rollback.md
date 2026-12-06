# Rollback

The app has no feature flags and no deployment: the owner runs a checkout of this repo against their own database. Rolling back means going back to an earlier commit, and for schema changes, an earlier database. Schema rules are in [ADR 0013](../adr/0013-versioned-migrations.md).

## Code or frontend only (no schema change)

1. Stop the app.
2. `git checkout <last-good-commit>`. If the frontend is in use, rebuild it: `npm --prefix frontend ci && npm --prefix frontend run build`.
3. Start the app with the same `--db` path.

No data changes, so nothing else is needed. To find whether a commit changed the schema, check whether `CURRENT_SCHEMA_VERSION` in `money/schema.py` differs between the two commits.

## A release that migrated the schema

Older code cannot open a newer schema, and rolling back the frontend does not roll back the database.

1. Stop the app. Make sure no other process owns the database.
2. Copy the current (newer) database somewhere private outside the checkout. It holds every change made since the upgrade; keep it for explicit recovery.
3. Restore the pre-upgrade backup taken before the upgrade, either through **Backup and restore** on the older release or by copying the stopped backup file into place.
4. `git checkout` the release that matches the backup's schema version, then start it.
5. Run `python3 scripts/restore_drill.py <backup>` first if you are unsure the backup is good.

Changes made after the backup are not in the restored database. Re-enter them by hand from the kept copy; do not merge databases with SQL.

## Before any upgrade

Take a backup from **Backup and restore**, or stop the app and copy the database file, and keep it outside the checkout. Agents never perform this step against the owner's database; see [docs/agents/risk-tiers.md](../agents/risk-tiers.md).
