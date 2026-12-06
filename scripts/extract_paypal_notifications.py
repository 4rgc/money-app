"""Export unresolved PayPal evidence without opening the ledger for writing."""
import argparse
from contextlib import closing
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from money.tabular import read_statement


def extract(db):
    groups = [dict(row) for row in db.execute("""
        SELECT g.*, a.name AS account,
               coalesce(p.reason, g.reason) AS notification_reason
        FROM paypal_groups g
        JOIN accounts a ON a.id = g.account_id
        LEFT JOIN paypal_group_problems p ON p.group_id = g.id
        WHERE g.status = 'unresolved' OR p.group_id IS NOT NULL
        ORDER BY g.date DESC, g.id
    """)]
    accounts = {group["account_id"] for group in groups}
    rows_by_account = {}
    for account_id in accounts:
        rows = {}
        imports = db.execute("""
            SELECT DISTINCT i.id, i.source FROM imports i
            JOIN paypal_group_evidence e ON e.import_id = i.id
            JOIN paypal_groups g ON g.id = e.group_id
            WHERE g.account_id = ? ORDER BY i.id
        """, (account_id,))
        for imported in imports:
            headers, records = read_statement(
                imported["source"].removeprefix("\ufeff"),
                {"Transaction ID", "Date", "Time", "TimeZone"})
            for line, values in records:
                rows[(imported["id"], line)] = {
                    "import_id": imported["id"], "source_row": line,
                    "headers": headers, "values": values,
                }
        rows_by_account[account_id] = rows

    for group in groups:
        rows = rows_by_account[group["account_id"]]
        keys = [tuple(row) for row in db.execute("""
            SELECT import_id, source_row FROM paypal_group_evidence
            WHERE group_id = ? ORDER BY import_id, source_row
        """, (group["id"],))]
        missing = [key for key in keys if key not in rows]
        if missing:
            raise ValueError("Stored evidence references unavailable source rows.")
        evidence = [rows[key] for key in keys]
        cells = [dict(zip(row["headers"], row["values"])) for row in evidence]
        transaction_ids = {
            row["Transaction ID"].strip() for row in cells
            if row["Transaction ID"].strip()
        }
        stamps = {
            tuple(row[field].strip() for field in ("Date", "Time", "TimeZone"))
            for row in cells
        }
        related = []
        for key, row in rows.items():
            if key in keys:
                continue
            values = dict(zip(row["headers"], row["values"]))
            matches = []
            if values["Transaction ID"].strip() in transaction_ids:
                matches.append("same_transaction_id")
            if tuple(values[field].strip() for field in
                     ("Date", "Time", "TimeZone")) in stamps:
                matches.append("same_exported_timestamp")
            if matches:
                related.append(dict(row, included_because=matches))
        group["original_rows"] = evidence
        group["related_rows"] = related
        group["events"] = [dict(row) for row in db.execute("""
            SELECT * FROM paypal_events WHERE group_id = ? ORDER BY event_key
        """, (group["id"],))]
    return {
        "format_version": 1,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "notification_count": len(groups),
        "relationship_note": (
            "Related rows are candidates from the same account, not confirmed links. "
            "Timestamp comparisons use unchanged exported date/time/timezone text. "
            "Rows with different IDs and timestamps are not included."
        ),
        "notifications": groups,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True,
                        help="New private JSON file outside the repository.")
    args = parser.parse_args()
    database = args.db.expanduser().resolve(strict=True)
    output = args.output.expanduser().resolve()
    repository = Path(__file__).resolve().parents[1]
    if output.is_relative_to(repository):
        parser.error("Keep financial exports outside the repository.")
    if output == database:
        parser.error("Output must not be the database.")

    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only = ON")
        db.execute("BEGIN")
        bundle = extract(db)

    descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
        json.dump(bundle, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print(f"Exported {bundle['notification_count']} notifications to {output}")
    print("Private financial data: keep local; do not upload or commit.")


if __name__ == "__main__":
    main()
