import json
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path

from money import currency_storage, schema
from money.ledger import Ledger
from money.schema import migrate


_NEW_TABLES = {
    'transfer_pairs', 'confirmed_transaction_type_rules', 'paypal_groups',
    'paypal_group_evidence', 'paypal_events', 'paypal_funding_matches',
    'paypal_group_problems',
} | set(currency_storage.TABLES)
_NEW_TRANSACTION_COLUMNS = {
    'transfer_intent', 'type_rule_id', 'type_rule_revision',
    'type_rule_baseline_kind', 'paypal_transfer_intent',
}
_NEW_ACCOUNT_COLUMNS = {'account_type'}


def make_v7(path, with_legacy_transfer=True):
    ledger = Ledger(path)
    ledger.db.close()
    db = sqlite3.connect(path)
    for table in reversed(currency_storage.TABLES):
        db.execute(f'DROP TABLE IF EXISTS "{table}"')
    db.execute('DROP TRIGGER transfer_pair_insert_guard')
    db.execute('DROP TRIGGER transfer_pair_update_guard')
    db.execute('DROP TRIGGER accounts_type_immutable')
    for table in ('paypal_funding_matches', 'paypal_events', 'paypal_group_problems',
                  'paypal_group_evidence', 'paypal_groups'):
        db.execute(f'DROP TABLE {table}')
    db.execute('DROP TABLE transfer_pairs')
    db.execute('ALTER TABLE account_creation_receipts DROP COLUMN account_type')
    db.execute('ALTER TABLE accounts DROP COLUMN account_type')
    db.execute('ALTER TABLE transactions DROP COLUMN paypal_transfer_intent')
    for column in ('type_rule_baseline_kind', 'type_rule_revision', 'type_rule_id',
                   'transfer_intent'):
        db.execute(f'ALTER TABLE transactions DROP COLUMN {column}')
    db.execute('DROP TABLE confirmed_transaction_type_rules')
    db.execute('PRAGMA user_version=7')

    accounts = [
        (1, 'Fictional Chequing'),
        (2, 'Fictional Savings'),
        (3, 'Fictional Brokerage'),
    ]
    db.executemany('INSERT INTO accounts(id,name) VALUES(?,?)', accounts)
    imports = [
        (1, 'fictional-digest-1', accounts[0][1],
         'Date,Description,Amount\n2026-03-01,Fictional purchase,-25.00\n'
         '2026-03-02,Fictional deposit,100.00\n',
         '{"date":"Date","description":"Description","amount":"Amount"}', 1),
        (2, 'fictional-digest-2', accounts[1][1],
         'Date,Description,Amount\n2026-04-01,Fictional old transfer,-25.00\n'
         '2026-04-02,Fictional contribution,-50.00\n',
         '{"date":"Date","description":"Description","amount":"Amount"}', 2),
        (3, 'fictional-digest-3', accounts[2][1],
         'Date,Description,Amount\n2026-04-03,Fictional trade,-75.00\n',
         '{"date":"Date","description":"Description","amount":"Amount"}', 3),
    ]
    db.executemany(
        '''INSERT INTO imports(id,digest,account,source,mapping,account_id)
           VALUES(?,?,?,?,?,?)''', imports)
    transactions = [
        (1, 1, 2, accounts[0][1], '2026-03-01', 'Fictional purchase',
         -2500, 'Dining', 'expense', 0, '', 1),
        (2, 1, 3, accounts[0][1], '2026-03-02', 'Fictional deposit',
         10000, 'Uncategorized', 'income', 0, '', 1),
        (3, 2, 2, accounts[1][1], '2026-04-01', 'Fictional old transfer',
         -2500, 'Other', 'transfer' if with_legacy_transfer else 'expense',
         1, 'Fictional group', 2),
        (4, 2, 3, accounts[1][1], '2026-04-02', 'Fictional contribution',
         -5000, 'Uncategorized', 'contribution', 0, '', 2),
        (5, 3, 2, accounts[2][1], '2026-04-03', 'Fictional trade',
         -7500, 'Uncategorized', 'investment', 0, '', 3),
    ]
    db.executemany(
        '''INSERT INTO transactions
           (id,import_id,source_row,account,date,description,amount_cents,category,
            kind,irregular,group_name,account_id)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''', transactions)
    db.executemany(
        'INSERT INTO import_coverage(import_id,omitted_by_month) VALUES(?,?)',
        [(1, '{"2026-03":1}'), (2, '{"2026-04":2}'), (3, '{}')])
    db.execute('''INSERT INTO classification_decisions
        (transaction_id,status,merchant_source,merchant_id,merchant_name,
         merchant_provenance,category,category_provenance,normalization_version,
         rules_version,category_set_version,cache_key,manual_override)
        VALUES(1,'accepted','user','fictional-merchant','Fictional merchant',
               '{"source":"fictional"}','Dining','{"decision":"manual"}',
               'normalization-v1','rules-v1','categories-v1','fictional-cache',1)''')
    db.execute('''INSERT INTO confirmed_category_rules
        (id,source,core,account_scope,institution_scope,country_scope,direction_scope,
         source_type_scope,category,revision,active,matching_version,match_scope)
        VALUES(1,'ledger','','Fictional Chequing','Fictional Bank','CA','outflow',
               'purchase','Dining',3,1,'matching-v1','exact')''')
    db.execute('''INSERT INTO merchant_rules
        (id,match_kind,match_value,account_scope,institution_scope,merchant_source,
         merchant_id,category,always_review,normalization_version)
        VALUES(1,'exact_description','Fictional purchase','Fictional Chequing',
               'Fictional Bank','','','Dining',0,'normalization-v1')''')
    db.commit()
    db.close()
    return 3


def snapshot_v7(db):
    tables = {
        row[0] for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    } - _NEW_TABLES
    snapshot = {}
    for table in sorted(tables):
        columns = [row[1] for row in db.execute(f'PRAGMA table_info("{table}")')]
        if table == 'transactions':
            columns = [column for column in columns if column not in _NEW_TRANSACTION_COLUMNS]
        if table in ('accounts', 'account_creation_receipts'):
            columns = [column for column in columns if column not in _NEW_ACCOUNT_COLUMNS]
        quoted = ','.join(f'"{column}"' for column in columns)
        rows = db.execute(f'SELECT {quoted} FROM "{table}" ORDER BY rowid').fetchall()
        snapshot[table] = (tuple(columns), tuple(tuple(row) for row in rows))
    return snapshot


def legacy_report(db, month='', include_irregular=False):
    query = '''SELECT t.kind,t.category,t.amount_cents,t.irregular
        FROM transactions t'''
    parameters = ()
    if month:
        query += ' WHERE t.date LIKE ?'
        parameters = (month + '-%',)
    rows = db.execute(query, parameters).fetchall()
    categories = {}
    pending = []
    for row in rows:
        if row['kind'] == 'expense' and (include_irregular or not row['irregular']):
            categories[row['category']] = categories.get(row['category'], 0) - row['amount_cents']
        if row['kind'] == 'unreviewed' or (
                row['kind'] == 'expense' and row['category'] == 'Uncategorized'):
            pending.append(row)
    coverage = db.execute('''SELECT omitted_by_month FROM imports
        LEFT JOIN import_coverage ON imports.id=import_coverage.import_id''').fetchall()
    omitted = unknown = 0
    for (value,) in coverage:
        if value is None:
            unknown += 1
        else:
            counts = json.loads(value)
            omitted += counts.get(month, 0) if month else sum(counts.values())
    return {
        'categories': categories,
        'total_cents': sum(categories.values()),
        'unreviewed_count': len(pending),
        'omitted_count': omitted,
        'category_review_count': sum(
            row['kind'] == 'expense' and row['category'] == 'Uncategorized'
            for row in rows),
        'unknown_import_count': unknown,
        'mode': 'actual',
    }


class TransferMigrationTests(unittest.TestCase):
    def tempdir(self):
        return tempfile.TemporaryDirectory(dir='/tmp/opencode')

    def test_populated_v7_upgrade_preserves_all_legacy_rows_rules_and_reports(self):
        with self.tempdir() as temp:
            path = Path(temp) / 'before.sqlite'
            legacy_transfer_id = make_v7(path)
            db = sqlite3.connect(path)
            db.row_factory = sqlite3.Row
            before_rows = snapshot_v7(db)
            before_reports = {
                (month, irregular): legacy_report(db, month, irregular)
                for month in ('', '2026-03', '2026-04')
                for irregular in (False, True)
            }
            db.close()

            ledger = Ledger(path)
            db = ledger.db
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],
                             schema.CURRENT_SCHEMA_VERSION)
            self.assertEqual(snapshot_v7(db), before_rows)
            self.assertEqual(db.execute('SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)
            self.assertEqual(db.execute(
                'SELECT transfer_intent FROM transactions WHERE id=?',
                (legacy_transfer_id,)).fetchone()[0], 0)
            old_transfer = next(
                row for row in ledger.transactions() if row['id'] == legacy_transfer_id)
            self.assertEqual(old_transfer['transfer_status'], 'legacy')
            self.assertEqual(old_transfer['transaction_type'], 'transfer')
            for (month, irregular), expected in before_reports.items():
                summary = ledger.report(month, irregular)['summary']
                self.assertEqual({key: summary[key] for key in expected}, expected,
                                 (month, irregular))
                self.assertEqual(summary['paypal_unresolved_count'], 0)
                self.assertEqual(summary['paypal_overlap_count'], 0)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            reopened = Ledger(path)
            self.assertEqual(snapshot_v7(reopened.db), before_rows)
            self.assertEqual(reopened.db.execute(
                'SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)
            reopened.db.close()
            ledger.db.close()

    def test_private_v7_backup_restore_upgrades_with_same_preserved_rows(self):
        with self.tempdir() as temp:
            original = Path(temp) / 'original.sqlite'
            backup = Path(temp) / 'private-fictional-backup.sqlite'
            restored = Path(temp) / 'restored.sqlite'
            make_v7(original)
            shutil.copy2(original, backup)
            db = sqlite3.connect(backup)
            expected = snapshot_v7(db)
            db.close()

            for path in (original, restored):
                if path == restored:
                    shutil.copy2(backup, restored)
                ledger = Ledger(path)
                self.assertEqual(snapshot_v7(ledger.db), expected)
                self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0],
                                 schema.CURRENT_SCHEMA_VERSION)
                self.assertEqual(ledger.db.execute(
                    'SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)
                ledger.db.close()

    def test_migration_failure_rolls_back_all_v7_data_and_retry_succeeds(self):
        with self.tempdir() as temp:
            path = Path(temp) / 'retry.sqlite'
            make_v7(path)
            db = sqlite3.connect(path)
            before_rows = snapshot_v7(db)

            def deny_trigger(action, arg1, arg2, database, trigger):
                if action == sqlite3.SQLITE_CREATE_TRIGGER:
                    return sqlite3.SQLITE_DENY
                return sqlite3.SQLITE_OK

            db.set_authorizer(deny_trigger)
            with self.assertRaises(sqlite3.DatabaseError):
                migrate(db)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 7)
            self.assertEqual(snapshot_v7(db), before_rows)
            columns = {row[1] for row in db.execute('PRAGMA table_info(transactions)')}
            self.assertNotIn('transfer_intent', columns)
            self.assertIsNone(db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='transfer_pairs'"
            ).fetchone())
            db.set_authorizer(None)
            migrate(db)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],
                             schema.CURRENT_SCHEMA_VERSION)
            self.assertEqual(snapshot_v7(db), before_rows)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            db.close()


if __name__ == '__main__':
    unittest.main()
