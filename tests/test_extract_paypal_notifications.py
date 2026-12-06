import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/extract_paypal_notifications.py"
spec = importlib.util.spec_from_file_location("extract_paypal_notifications", SCRIPT)
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)


class ExtractPayPalNotificationsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE accounts(id INTEGER, name TEXT);
            CREATE TABLE imports(id INTEGER, source TEXT);
            CREATE TABLE paypal_groups(id TEXT, account_id INTEGER, date TEXT,
                status TEXT, reason TEXT);
            CREATE TABLE paypal_group_problems(group_id TEXT, reason TEXT);
            CREATE TABLE paypal_group_evidence(group_id TEXT, import_id INTEGER,
                source_row INTEGER);
            CREATE TABLE paypal_events(group_id TEXT, event_key TEXT);
            INSERT INTO accounts VALUES(1, 'Fictional PayPal'), (2, 'Other account');
            INSERT INTO paypal_groups VALUES
                ('problem', 1, '2026-01-01', 'unresolved', 'Old reason'),
                ('related', 1, '2026-01-02', 'resolved', ''),
                ('other', 2, '2026-01-02', 'resolved', '');
            INSERT INTO paypal_group_problems VALUES('problem', 'Current reason');
            INSERT INTO paypal_group_evidence VALUES
                ('problem', 1, 2), ('related', 2, 2), ('other', 3, 2);
        """)
        header = "Transaction ID,Date,Time,TimeZone,Name\n"
        for identifier, source in (
            (1, header + 'same,01/01/2026,01:00:00,UTC,"Fictional\nmerchant"\n'),
            (2, header + "same,01/02/2026,02:00:00,UTC,Related\n"
                        "different,01/01/2026,01:00:00,UTC,Conversion\n"
                        "unrelated,01/03/2026,01:00:00,UTC,Unrelated\n"),
            (3, header + "same,01/02/2026,02:00:00,UTC,Other account\n"),
        ):
            self.db.execute("INSERT INTO imports VALUES(?, ?)", (identifier, source))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def test_original_rows_and_same_account_candidates_without_writes(self):
        before = list(self.db.iterdump())
        self.db.execute("PRAGMA query_only = ON")
        result = exporter.extract(self.db)
        self.assertEqual(result["notification_count"], 1)
        group = result["notifications"][0]
        self.assertEqual(group["notification_reason"], "Current reason")
        self.assertEqual(group["original_rows"][0]["values"][-1], "Fictional\nmerchant")
        self.assertEqual(
            [row["included_because"] for row in group["related_rows"]],
            [["same_transaction_id"], ["same_exported_timestamp"]])
        self.assertEqual(before, list(self.db.iterdump()))

    def test_cli_private_output_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "source.sqlite"
            output = Path(directory) / "review.json"
            with sqlite3.connect(database) as target:
                self.db.backup(target)
            before = database.read_bytes()
            command = [sys.executable, str(SCRIPT), "--db", str(database),
                       "--output", str(output)]
            subprocess.run(command, check=True, capture_output=True)
            self.assertEqual(json.loads(output.read_text())["notification_count"], 1)
            self.assertEqual(output.stat().st_mode & 0o777, 0o600)
            exported = output.read_bytes()
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertEqual(output.read_bytes(), exported)
            self.assertEqual(database.read_bytes(), before)

    def test_missing_database_is_not_created(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "missing.sqlite"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--db", str(database),
                 "--output", str(Path(directory) / "review.json")],
                capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(database.exists())
