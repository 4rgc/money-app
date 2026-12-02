import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import schema


def version_eight_database(path):
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    schema._apply(db, schema._FOUNDATION_TABLES, 1, schema._validate_foundation)
    schema._apply(db, schema._CATEGORIZATION_TABLES, 2)
    schema._apply(db, schema._RULE_TABLES, 3, lambda conn: schema._migrate_legacy_rules(conn))
    schema._apply(db, (), 4, schema._migrate_categorization_jobs)
    schema._apply(db, (), 5, schema._migrate_confirmed_categories)
    schema._apply(db, (), 6, schema._migrate_confirmed_categories)
    schema._apply(db, (), 7, schema._migrate_accounts)
    schema._apply(db, (), 8, schema._migrate_transfers)
    with db:
        db.execute('INSERT INTO accounts(name) VALUES(?)', ('Fictional legacy',))
        account_id = db.execute('SELECT id FROM accounts').fetchone()[0]
        batch = db.execute('''INSERT INTO imports(digest,account,source,mapping,account_id)
            VALUES(?,?,?,?,?)''', ('fictional-digest', 'Fictional legacy',
            'Date,Description,Amount\n2026-01-01,Fictional,-1.00\n',
            json.dumps({'date': 'Date', 'description': 'Description', 'amount': 'Amount'}),
            account_id)).lastrowid
        db.execute('INSERT INTO import_coverage VALUES(?,?)', (batch, '{}'))
        db.execute('''INSERT INTO transactions(import_id,source_row,account,date,description,
            amount_cents,account_id) VALUES(?,?,?,?,?,?,?)''',
            (batch, 2, 'Fictional legacy', '2026-01-01', 'Fictional', -100, account_id))
    return db


class PayPalSchemaTests(unittest.TestCase):
    def test_schema_nine_populated_upgrade_rolls_back_and_retries(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'fictional-v8.sqlite'
            db = version_eight_database(path)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 8)
            original = schema._migrate_paypal

            def fail_after_schema_changes(conn):
                original(conn)
                raise RuntimeError('fictional migration fault')

            with patch.object(schema, '_migrate_paypal', fail_after_schema_changes):
                with self.assertRaisesRegex(RuntimeError, 'fictional migration fault'):
                    schema.migrate(db)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 8)
            self.assertNotIn('account_type', {
                row['name'] for row in db.execute('PRAGMA table_info(accounts)')})
            self.assertNotIn('paypal_groups', {
                row[0] for row in db.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'")})

            schema.migrate(db)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],
                             schema.CURRENT_SCHEMA_VERSION)
            account = db.execute('SELECT name,account_type FROM accounts').fetchone()
            self.assertEqual(tuple(account), ('Fictional legacy', 'regular'))
            transaction = db.execute('''SELECT account,date,description,amount_cents
                FROM transactions''').fetchone()
            self.assertEqual(tuple(transaction),
                             ('Fictional legacy', '2026-01-01', 'Fictional', -100))
            db.close()
            reopened = sqlite3.connect(path)
            self.assertEqual(reopened.execute('PRAGMA user_version').fetchone()[0],
                             schema.CURRENT_SCHEMA_VERSION)
            self.assertEqual(reopened.execute('SELECT count(*) FROM paypal_groups').fetchone()[0], 0)
            reopened.close()

    def test_schema_nine_adds_paypal_transfer_type_rule_without_losing_references(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'fictional-v8.sqlite'
            db = version_eight_database(path)
            with db:
                old_rule_id = db.execute('''INSERT INTO confirmed_transaction_type_rules
                    (description,account_scope,kind)
                    VALUES('fictional prior rule','Fictional legacy','transfer')''').lastrowid
                db.execute('UPDATE transactions SET type_rule_id=?,type_rule_revision=1,'
                           'type_rule_baseline_kind=kind', (old_rule_id,))
            original = schema._migrate_paypal_transfer_type

            def fail_after_rebuild(conn):
                original(conn)
                raise RuntimeError('fictional PayPal migration fault')

            with patch.object(schema, '_migrate_paypal_transfer_type', fail_after_rebuild):
                with self.assertRaisesRegex(RuntimeError, 'fictional PayPal migration fault'):
                    schema.migrate(db)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 8)
            self.assertEqual(db.execute(
                'SELECT id,kind FROM confirmed_transaction_type_rules').fetchone()['id'],
                old_rule_id)
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute('''INSERT INTO confirmed_transaction_type_rules
                    (description,kind) VALUES('fictional rejected kind','paypal_transfer')''')
            db.rollback()

            schema.migrate(db)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], schema.CURRENT_SCHEMA_VERSION)
            db.execute('''INSERT INTO confirmed_transaction_type_rules
                (description,account_scope,kind)
                VALUES('fictional paypal rule','Fictional legacy','paypal_transfer')''')
            self.assertEqual(db.execute(
                'SELECT count(*) FROM confirmed_transaction_type_rules').fetchone()[0], 2)
            self.assertEqual(db.execute(
                'SELECT type_rule_id FROM transactions').fetchone()[0], old_rule_id)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            db.close()


if __name__ == '__main__':
    unittest.main()
