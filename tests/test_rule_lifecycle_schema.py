import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import rule_lifecycle, schema
from money.ledger import Ledger
from money.planning import migrate_planning
from money.recurring import migrate_recurring_history
from test_paypal_schema import version_eight_database


class RuleLifecycleMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/tmp/opencode')
        self.path = Path(self.temp.name) / 'fictional-schema11.sqlite'
        db = version_eight_database(self.path)
        db.execute('PRAGMA foreign_keys=OFF')
        schema._apply(db, (), 9, schema._migrate_paypal)
        db.execute('PRAGMA foreign_keys=ON')
        schema._apply(db, (), 10, migrate_planning)
        schema._apply(db, (), 11, migrate_recurring_history)
        with db:
            category = db.execute('''INSERT INTO confirmed_category_rules
                (source,core,category,matching_version) VALUES
                ('ledger','fictional preserved market','Dining','merchant-core-v2')''').lastrowid
            db.execute('''INSERT INTO confirmed_merchant_aliases(source,rule_id,description,core)
                VALUES('ledger',?,'Fictional preserved market','fictional preserved market')''', (category,))
            type_rule = db.execute('''INSERT INTO confirmed_transaction_type_rules(description,kind)
                VALUES('fictional preserved market','expense')''').lastrowid
            db.execute('UPDATE transactions SET type_rule_id=?,type_rule_revision=1 WHERE id=(SELECT min(id) FROM transactions)',
                       (type_rule,))
        self.columns = {row[0]: [column[1] for column in db.execute(f'PRAGMA table_info("{row[0]}")')]
                        for row in db.execute(
                            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        self.before = self.snapshot(db)
        self.before_schema = [tuple(row) for row in db.execute(
            "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type,name")]
        db.close()

    def tearDown(self):
        self.temp.cleanup()

    def snapshot(self, db):
        return {table: [tuple(row) for row in db.execute(
            'SELECT ' + ','.join('"' + column + '"' for column in columns)
            + ' FROM "' + table + '" ORDER BY rowid')]
            for table, columns in self.columns.items()}

    def test_populated_upgrade_and_backup_preserve_all_old_values_and_references(self):
        backup = Path(self.temp.name) / 'fictional-pre-upgrade-backup.sqlite'
        origin, destination = sqlite3.connect(self.path), sqlite3.connect(backup)
        try:
            origin.backup(destination)
        finally:
            origin.close()
            destination.close()
        ledger = Ledger(self.path)
        try:
            self.assertEqual(self.snapshot(ledger.db), self.before)
            self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0],
                             schema.CURRENT_SCHEMA_VERSION)
            self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
            for table in ('confirmed_category_rules', 'confirmed_transaction_type_rules'):
                self.assertEqual({row[0] for row in ledger.db.execute(f'SELECT deleted FROM {table}')}, {0})
        finally:
            ledger.db.close()
        restored = Ledger(backup)
        try:
            self.assertEqual(self.snapshot(restored.db), self.before)
            self.assertEqual(restored.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
            self.assertEqual(restored.db.execute('PRAGMA foreign_key_check').fetchall(), [])
        finally:
            restored.db.close()

    def test_failure_rolls_back_tables_indexes_triggers_and_version_then_retry_succeeds(self):
        migrate = rule_lifecycle.migrate
        def fail_after_rebuild(db):
            migrate(db)
            raise RuntimeError('fictional retirement migration interruption')
        with patch.object(rule_lifecycle, 'migrate', side_effect=fail_after_rebuild):
            with self.assertRaisesRegex(RuntimeError, 'retirement migration interruption'):
                Ledger(self.path)
        db = sqlite3.connect(self.path)
        try:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 11)
            self.assertEqual(self.snapshot(db), self.before)
            self.assertEqual(list(db.execute(
                "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type,name")),
                self.before_schema)
        finally:
            db.close()
        ledger = Ledger(self.path)
        try:
            self.assertEqual(self.snapshot(ledger.db), self.before)
            self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
        finally:
            ledger.db.close()
