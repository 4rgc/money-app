import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import paypal_reprocessing, schema
from money.ledger import Ledger
from test_paypal_workflow import paypal_csv, pp_row


class PayPalReprocessingMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/tmp/opencode')
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-schema12.sqlite'
        ledger = Ledger(self.path)
        try:
            account = ledger.create_account('Fictional migration PayPal', 'a' * 32, 'paypal')['account']
            preview = ledger.preview(paypal_csv([
                pp_row('Express Checkout Payment', 'Completed', 'CAD', '-13.17'),
                pp_row('General Card Deposit', 'Pending', 'CAD', '13.17'),
            ]), account_id=account['id'], mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
            ledger.commit(preview['token'], [0])
            row = ledger.transactions()[0]
            ledger.update(row['id'], {'kind': 'expense', 'category': 'Shopping',
                                     'irregular': True, 'group_name': 'Fictional trip'})
            with ledger.db:
                ledger.db.execute('ALTER TABLE paypal_groups DROP COLUMN interpretation_version')
                ledger.db.execute('ALTER TABLE paypal_groups DROP COLUMN problem_kind')
                ledger.db.execute('PRAGMA user_version=12')
            self.columns = {row[0]: [column[1] for column in ledger.db.execute(f'PRAGMA table_info("{row[0]}")')]
                for row in ledger.db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            self.before = self.snapshot(ledger.db)
        finally:
            ledger.db.close()

    def snapshot(self, db):
        return {table: [tuple(row) for row in db.execute('SELECT ' +
            ','.join('"' + column + '"' for column in columns) + f' FROM "{table}" ORDER BY rowid')]
            for table, columns in self.columns.items()}

    def test_populated_upgrade_marks_old_policy_without_reprocessing_and_restores_verified_backup(self):
        backup_path = Path(self.temp.name) / 'fictional-preupgrade-backup.sqlite'
        source, target = sqlite3.connect(self.path), sqlite3.connect(backup_path)
        try:
            source.backup(target)
        finally:
            source.close()
            target.close()
        for path in (self.path, backup_path):
            ledger = Ledger(path)
            try:
                self.assertEqual(self.snapshot(ledger.db), self.before)
                self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0], schema.CURRENT_SCHEMA_VERSION)
                self.assertEqual(ledger.db.execute('SELECT interpretation_version FROM paypal_groups').fetchone()[0], 'paypal-csv-v1')
                self.assertEqual(ledger.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
                self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
            finally:
                ledger.db.close()

    def test_failed_upgrade_rolls_back_policy_column_and_version_then_retry_preserves_history(self):
        migrate = paypal_reprocessing.migrate
        def interrupted(db):
            migrate(db)
            raise RuntimeError('fictional policy migration interruption')
        with patch.object(paypal_reprocessing, 'migrate', side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, 'migration interruption'):
                Ledger(self.path)
        db = sqlite3.connect(self.path)
        try:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 12)
            self.assertNotIn('interpretation_version', [row[1] for row in db.execute('PRAGMA table_info(paypal_groups)')])
            self.assertEqual(self.snapshot(db), self.before)
        finally:
            db.close()
        ledger = Ledger(self.path)
        try:
            self.assertEqual(self.snapshot(ledger.db), self.before)
            self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
        finally:
            ledger.db.close()
