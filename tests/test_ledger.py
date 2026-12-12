import json
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger, TransactionSourceNotFound, TransactionSourceUnavailable
from money.schema import CURRENT_SCHEMA_VERSION


class ImportTests(unittest.TestCase):
    def test_preview_is_not_committed_and_money_is_exact(self):
        with tempfile.TemporaryDirectory() as d:
            ledger = Ledger(Path(d) / 'test.db')
            preview = ledger.preview('Date,Description,Amount\n2026-01-02,Food,-10.01\n', 'Amex', {})
            self.assertEqual(ledger.transactions(), [])
            ledger.commit(preview['token'], [0])
            self.assertEqual((ledger.transactions()[0]['amount_cents'], ledger.transactions()[0]['kind']),
                             (-1001, 'expense'))


class TransactionSourceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ledger = Ledger(Path(self.tmp.name) / 'source.db')

    def tearDown(self):
        self.ledger.db.close()
        self.tmp.cleanup()

    def test_original_cells_and_mapping_are_preserved_without_writes(self):
        for delimiter in (',', '\t'):
            with self.subTest(delimiter=delimiter):
                source = ('\ufeff' + delimiter.join(['When', 'Merchant', 'Value', ' Extra ']) + '\r\n'
                          + delimiter.join([' 02/03/2026 ', '"  Café\r\n東京 ""shop""  "',
                                            ' +12.50 ', '" note\r\ncontinued "']) + '\r\n'
                          + delimiter.join(['03/03/2026', ' Second ', '1.00', ' tail ']) + '\r\n')
                mapping = {'date': 'When', 'description': 'Merchant', 'amount': 'Value',
                           'date_format': '%d/%m/%Y', 'expense_positive': True,
                           'institution': 'Fictional issuer'}
                account = 'CSV account' if delimiter == ',' else 'TSV account'
                preview = self.ledger.preview(source, account, mapping)
                self.ledger.commit(preview['token'], [0, 1])
                rows = sorted((row for row in self.ledger.transactions() if row['account'] == account),
                              key=lambda row: row['source_row'])
                self.assertEqual([row['source_row'] for row in rows], [2, 5])
                self.ledger.update(rows[0]['id'], {
                    'kind': 'transfer', 'category': 'Other', 'irregular': True, 'group_name': 'Trip',
                })
                before = list(self.ledger.db.iterdump())
                changes = self.ledger.db.total_changes
                evidence = self.ledger.transaction_source(rows[0]['id'])
                self.assertEqual(evidence, {
                    'transaction_id': rows[0]['id'], 'import_id': rows[0]['import_id'],
                    'account': account, 'source_row': 2,
                    'headers': ['When', 'Merchant', 'Value', ' Extra '],
                    'values': [' 02/03/2026 ', '  Café\r\n東京 "shop"  ', ' +12.50 ',
                               ' note\r\ncontinued '],
                    'mapping': mapping,
                })
                self.assertEqual(self.ledger.transaction_source(rows[1]['id'])['values'],
                                 ['03/03/2026', ' Second ', '1.00', ' tail '])
                self.assertEqual(self.ledger.db.total_changes, changes)
                self.assertEqual(list(self.ledger.db.iterdump()), before)
                self.assertEqual(self.ledger.db.execute(
                    'SELECT source FROM imports WHERE id=?', (rows[0]['import_id'],)).fetchone()[0],
                    source)

    def test_missing_and_unsafe_ids(self):
        with self.assertRaisesRegex(TransactionSourceNotFound, '^Transaction not found\\.$'):
            self.ledger.transaction_source(2**53 - 1)
        for identifier in (True, False, 1.0, '1', None, [], 0, -1, 2**53, 2**63):
            with self.subTest(identifier=identifier), self.assertRaisesRegex(
                    ValueError, '^Transaction ID must be a positive safe integer\\.$'):
                self.ledger.transaction_source(identifier)

    def test_legacy_failures_do_not_expose_source_or_parser_details(self):
        preview = self.ledger.preview('Date,Description,Amount\n2026-01-01,Shop,-1\n', 'Test', {})
        self.ledger.commit(preview['token'], [0])
        row = self.ledger.transactions()[0]
        mapping = self.ledger.db.execute('SELECT mapping FROM imports').fetchone()[0]
        for source, retained_mapping, source_row in (
            ('PRIVATE HEADER\nsecret row', mapping, 2),
            ('Date,Description,Amount\n2026-01-01,"PRIVATE unclosed,-1\n', mapping, 2),
            ('Date,Description,Amount\n2026-01-01,Shop,-1\n', mapping, 99),
            ('PRIVATE', 'not json PRIVATE', 2),
            ('PRIVATE', '[]', 2),
            ('PRIVATE', '{"date":[],"description":"Description","amount":"Amount"}', 2),
            ('PRIVATE', '{}', 2),
        ):
            with self.subTest(source_row=source_row, mapping=retained_mapping):
                with self.ledger.db:
                    self.ledger.db.execute('UPDATE imports SET source=?,mapping=?',
                                           (source, retained_mapping))
                    self.ledger.db.execute('UPDATE transactions SET source_row=?', (source_row,))
                before = list(self.ledger.db.iterdump())
                with self.assertRaisesRegex(TransactionSourceUnavailable,
                                            '^Original source evidence is unavailable\\.$'):
                    self.ledger.transaction_source(row['id'])
                self.assertEqual(list(self.ledger.db.iterdump()), before)


class SchemaMigrationTests(unittest.TestCase):
    @staticmethod
    def create_legacy_database(path):
        source = 'Date,Description,Amount\n2026-01-01,Restaurant,-42.55\n'
        mapping = json.dumps({
            'date': 'Date', 'description': 'Description', 'amount': 'Amount',
            'date_format': '%Y-%m-%d', 'expense_positive': False,
        })
        db = sqlite3.connect(path)
        db.executescript('''
            CREATE TABLE imports (
                id INTEGER PRIMARY KEY, digest TEXT UNIQUE NOT NULL,
                account TEXT NOT NULL, source TEXT NOT NULL, mapping TEXT NOT NULL);
            CREATE TABLE import_coverage (
                import_id INTEGER PRIMARY KEY REFERENCES imports(id),
                omitted_by_month TEXT);
            CREATE TABLE transactions (
                id INTEGER PRIMARY KEY, import_id INTEGER NOT NULL REFERENCES imports(id),
                source_row INTEGER NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL,
                description TEXT NOT NULL, amount_cents INTEGER NOT NULL,
                category TEXT NOT NULL DEFAULT 'Uncategorized',
                kind TEXT NOT NULL DEFAULT 'unreviewed',
                irregular INTEGER NOT NULL DEFAULT 0, group_name TEXT NOT NULL DEFAULT '');
        ''')
        db.execute('INSERT INTO imports VALUES(?,?,?,?,?)',
                   (1, 'legacy-digest', 'Amex', source, mapping))
        db.execute('INSERT INTO import_coverage VALUES(?,?)', (1, '{}'))
        db.execute('INSERT INTO transactions VALUES(?,?,?,?,?,?,?,?,?,?,?)', (
            1, 1, 2, 'Amex', '2026-01-01', 'Restaurant', -4255,
            'Dining', 'expense', 1, 'Japan trip',
        ))
        db.commit()
        db.close()

    def test_populated_unversioned_database_and_backup_upgrade_without_data_changes(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'legacy.sqlite'
            backup = Path(folder) / 'pre-migration-backup.sqlite'
            self.create_legacy_database(path)
            shutil.copyfile(path, backup)

            expected_transaction = {
                'id': 1, 'import_id': 1, 'source_row': 2, 'account': 'Amex',
                'date': '2026-01-01', 'description': 'Restaurant',
                'amount_cents': -4255, 'category': 'Dining', 'kind': 'expense',
                'irregular': True, 'group_name': 'Japan trip',
                'review_version': 0, 'transaction_type': 'expense',
                'transfer_status': None, 'paired_transaction_id': None,
            }
            expected_source = 'Date,Description,Amount\n2026-01-01,Restaurant,-42.55\n'

            upgraded = Ledger(path)
            self.assertEqual(upgraded.db.execute('PRAGMA user_version').fetchone()[0],
                             CURRENT_SCHEMA_VERSION)
            self.assertEqual(upgraded.transactions(), [expected_transaction])
            saved_import = upgraded.db.execute(
                'SELECT account,source,mapping FROM imports WHERE id=1'
            ).fetchone()
            self.assertEqual((saved_import['account'], saved_import['source']),
                             ('Amex', expected_source))
            self.assertEqual(json.loads(saved_import['mapping'])['expense_positive'], False)
            tables = {row[0] for row in upgraded.db.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )}
            self.assertTrue({'user_merchants', 'merchant_rules', 'classification_decisions'} <= tables)
            self.assertEqual(upgraded.db.execute('PRAGMA foreign_keys').fetchone()[0], 1)
            self.assertEqual(upgraded.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
            upgraded.db.close()

            restored = Ledger(backup)
            self.assertEqual(restored.transactions(), [expected_transaction])
            self.assertEqual(restored.db.execute('PRAGMA user_version').fetchone()[0],
                             CURRENT_SCHEMA_VERSION)
            self.assertEqual(restored.db.execute(
                'SELECT source FROM imports WHERE id=1'
            ).fetchone()[0], expected_source)
            restored.db.close()

    def test_newer_database_version_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'future.sqlite'
            db = sqlite3.connect(path)
            db.execute(f'PRAGMA user_version = {CURRENT_SCHEMA_VERSION + 1}')
            db.close()
            with self.assertRaisesRegex(sqlite3.DatabaseError, 'newer than supported'):
                Ledger(path)

    def test_v3_database_migrates_review_revision_and_job_stores_atomically(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'v3.sqlite'
            db = sqlite3.connect(path)
            db.executescript('''
                CREATE TABLE imports(id INTEGER PRIMARY KEY,digest TEXT UNIQUE NOT NULL,
                    account TEXT NOT NULL,source TEXT NOT NULL,mapping TEXT NOT NULL);
                CREATE TABLE import_coverage(import_id INTEGER PRIMARY KEY,omitted_by_month TEXT);
                CREATE TABLE transactions(id INTEGER PRIMARY KEY,import_id INTEGER NOT NULL,
                    source_row INTEGER NOT NULL,account TEXT NOT NULL,date TEXT NOT NULL,
                    description TEXT NOT NULL,amount_cents INTEGER NOT NULL,
                    category TEXT NOT NULL DEFAULT 'Uncategorized',kind TEXT NOT NULL DEFAULT 'unreviewed',
                    irregular INTEGER NOT NULL DEFAULT 0,group_name TEXT NOT NULL DEFAULT '');
                CREATE TABLE user_merchants(id INTEGER PRIMARY KEY,canonical_name TEXT NOT NULL,
                    country TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
                CREATE TABLE merchant_rules(id INTEGER PRIMARY KEY,match_kind TEXT NOT NULL,
                    match_value TEXT NOT NULL,account_scope TEXT NOT NULL DEFAULT '',
                    institution_scope TEXT NOT NULL DEFAULT '',merchant_source TEXT NOT NULL DEFAULT '',
                    merchant_id TEXT NOT NULL DEFAULT '',category TEXT NOT NULL DEFAULT '',
                    always_review INTEGER NOT NULL DEFAULT 0,normalization_version TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
                CREATE TABLE classification_decisions(transaction_id INTEGER PRIMARY KEY,status TEXT NOT NULL,
                    merchant_source TEXT NOT NULL DEFAULT '',merchant_id TEXT NOT NULL DEFAULT '',
                    merchant_name TEXT NOT NULL DEFAULT '',merchant_confidence REAL,
                    merchant_provenance TEXT NOT NULL DEFAULT '{}',category TEXT NOT NULL DEFAULT 'Uncategorized',
                    category_confidence REAL,category_provenance TEXT NOT NULL DEFAULT '{}',
                    normalization_version TEXT NOT NULL,rules_version TEXT NOT NULL,
                    merchant_index_version TEXT NOT NULL DEFAULT '',merchant_prompt_version TEXT NOT NULL DEFAULT '',
                    category_prompt_version TEXT NOT NULL DEFAULT '',model_version TEXT NOT NULL DEFAULT '',
                    category_set_version TEXT NOT NULL,cache_key TEXT NOT NULL DEFAULT '',
                    manual_override INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
                CREATE TABLE exact_description_mappings(id INTEGER PRIMARY KEY,normalized_description TEXT NOT NULL,
                    normalization_version TEXT NOT NULL,account_scope TEXT NOT NULL DEFAULT '',
                    institution_scope TEXT NOT NULL DEFAULT '',merchant_source TEXT NOT NULL DEFAULT '',
                    merchant_id TEXT NOT NULL DEFAULT '',category TEXT NOT NULL DEFAULT '',
                    always_review INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE merchant_scope_rules(id INTEGER PRIMARY KEY,merchant_source TEXT NOT NULL,
                    merchant_id TEXT NOT NULL,account_scope TEXT NOT NULL DEFAULT '',
                    institution_scope TEXT NOT NULL DEFAULT '',category TEXT NOT NULL DEFAULT '',
                    always_review INTEGER NOT NULL DEFAULT 0);
                PRAGMA user_version=3;
            ''')
            db.execute("INSERT INTO imports VALUES(1,'digest','Checking','private-source','{}')")
            db.execute("INSERT INTO transactions(id,import_id,source_row,account,date,description,amount_cents,category,kind) VALUES(1,1,2,'Checking','2026-01-01','Fictional',-123,'Food','expense')")
            db.commit()
            db.close()
            upgraded = Ledger(path)
            self.assertEqual(upgraded.db.execute('PRAGMA user_version').fetchone()[0], CURRENT_SCHEMA_VERSION)
            self.assertEqual(tuple(upgraded.db.execute(
                'SELECT category,review_version FROM transactions').fetchone()), ('Food', 0))
            tables = {r[0] for r in upgraded.db.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertTrue({'categorization_proposals','categorization_cache',
                             'categorization_jobs','sample_category_decisions'} <= tables)
            upgraded.db.close()


class AccountingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'ledger.db'
        self.l = Ledger(self.path)

    def tearDown(self):
        self.l.db.close()
        self.tmp.cleanup()

    def add(self, source, mapping=None):
        p = self.l.preview(source, 'Amex', mapping or {})
        self.l.commit(p['token'], list(range(len(p['rows']))))
        return p

    def test_same_file_cannot_be_replayed(self):
        source = 'Date,Description,Amount\n2026-01-01,Shop,-20\n'
        self.add(source)
        p = self.l.preview(source, 'Amex', {})
        self.assertTrue(p['already_imported'])
        with self.assertRaises(ValueError):
            self.l.commit(p['token'], [0])
        self.assertEqual(len(self.l.transactions()), 1)

    def test_identical_purchases_in_one_file_are_preserved_overlap_is_reviewable(self):
        self.add('Date,Description,Amount\n2026-01-01,Bus,-3\n2026-01-01,Bus,-3\n')
        p = self.l.preview('Date,Description,Amount\n2026-01-01,Bus,-3\n2026-01-02,Food,-10\n', 'Amex', {})
        self.assertTrue(p['rows'][0]['possible_duplicate'])
        self.assertFalse(p['rows'][1]['possible_duplicate'])
        self.l.commit(p['token'], [1])
        self.assertEqual(len(self.l.transactions()), 3)

    def test_invalid_row_aborts_whole_preview(self):
        for amount in ('NaN', 'Infinity', '1.001', 'oops', '1e3', '"1,2"', '1$2', '$$12'):
            with self.assertRaises(ValueError):
                self.l.preview('Date,Description,Amount\n2026-01-01,Shop,-2\n2026-01-02,Bad,' + amount + '\n', 'Amex', {})
        self.assertEqual(self.l.transactions(), [])

    def test_tsv_positive_expenses_and_explicit_date_format(self):
        self.add('When\tMerchant\tValue\n02/03/2026\tShop\t12.50\n'
                 '03/03/2026\tDeposit\t-25.00\n04/03/2026\tZero\t0\n',
                 {'date': 'When', 'description': 'Merchant', 'amount': 'Value',
                  'date_format': '%d/%m/%Y', 'expense_positive': True})
        rows = {row['description']: row for row in self.l.transactions()}
        self.assertEqual((rows['Shop']['date'], rows['Shop']['amount_cents'], rows['Shop']['kind']),
                         ('2026-03-02', -1250, 'expense'))
        self.assertEqual((rows['Deposit']['amount_cents'], rows['Deposit']['kind']), (2500, 'income'))
        self.assertEqual((rows['Zero']['amount_cents'], rows['Zero']['kind']), (0, 'unreviewed'))
        self.l.update(rows['Shop']['id'], {
            'kind': 'transfer', 'category': 'Uncategorized', 'irregular': False, 'group_name': '',
        })
        updated = next(row for row in self.l.transactions() if row['description'] == 'Shop')
        self.assertEqual((updated['amount_cents'], updated['kind'],
                          updated['transaction_type'], updated['transfer_status']),
                         (-1250, 'expense', 'transfer', 'unpaired'))
        self.assertEqual(self.l.db.execute('SELECT review_version FROM transactions WHERE id=?',
                                           (rows['Shop']['id'],)).fetchone()[0],
                         updated['review_version'])
        self.assertGreaterEqual(updated['review_version'], 1)

    def test_regular_totals_include_unpaired_transfers_and_exclude_trips_trades_unreviewed(self):
        self.add('Date,Description,Amount\n2026-01-01,Grocer,-100\n2026-01-02,Japan food,-200\n2026-01-03,Card payment,-400\n2026-01-04,ETF,-500\n2026-01-05,Unknown,-600\n')
        values = {'Grocer': ('expense', False), 'Japan food': ('expense', True),
                  'Card payment': ('transfer', False), 'ETF': ('investment', False),
                  'Unknown': ('unreviewed', False)}
        for row in self.l.transactions():
            if row['description'] in values:
                kind, irregular = values[row['description']]
                self.l.update(row['id'], dict(kind=kind, irregular=irregular, category='Food', group_name=''))
        self.assertEqual(self.l.summary('2026-01')['total_cents'], 50000)
        self.assertEqual(self.l.summary('2026-01', True)['total_cents'], 70000)
        self.assertEqual(self.l.summary('2026-01')['unreviewed_count'], 1)
        self.assertEqual(self.l.summary('2026-02')['total_cents'], 0)

    def test_restore_copied_database_retains_review_and_import_history(self):
        source = 'Date,Description,Amount\n2026-01-01,Restaurant,-42.55\n'
        self.add(source)
        original = self.l.transactions()[0]
        self.l.update(original['id'], {
            'kind': 'expense', 'category': 'Food', 'irregular': True, 'group_name': 'Japan trip',
        })
        expected = self.l.transactions()
        self.l.db.close()
        backup = Path(self.tmp.name) / 'backup.sqlite'
        shutil.copyfile(self.path, backup)
        self.l = Ledger(backup)
        self.assertEqual(self.l.transactions(), expected)
        self.assertEqual(self.l.summary('2026-01')['total_cents'], 0)
        self.assertEqual(self.l.summary('2026-01', True)['categories'], {'Food': 4255})
        self.assertTrue(self.l.preview(source, 'Amex', {})['already_imported'])

    def test_invalid_selection_is_atomic(self):
        p = self.l.preview('Date,Description,Amount\n2026-01-01,Shop,-20\n', 'Amex', {})
        with self.assertRaises(ValueError):
            self.l.commit(p['token'], [0, 4])
        self.assertEqual(self.l.transactions(), [])

    def test_malformed_csv_cannot_swallow_later_rows(self):
        for source, line in [
            ('Date,Description,Amount,"Notes\n', 1),
            ('Date,Description,Amount,Notes\n2026-01-01,Shop,-20,"unclosed\n2026-01-02,Bus,-3,ok\n', 2),
        ]:
            with self.subTest(line=line), self.assertRaisesRegex(ValueError, f'Row {line}: malformed'):
                self.l.preview(source, 'Amex', {})
        self.assertEqual(self.l.transactions(), [])

    def test_source_row_tracks_physical_line_and_quoted_tab_does_not_select_tsv(self):
        preview = self.add('Date,Description,Amount,"Notes\tExtra"\r'
                           '2026-01-01,Shop,-20,"line one\rline two"\r'
                           '\r2026-01-02,Bus,-3,ok\r')
        self.assertEqual([row['source_row'] for row in preview['rows']], [2, 5])

    def test_new_commit_requires_fresh_preview_even_across_connections(self):
        first = 'Date,Description,Amount\n2026-01-01,Shop,-20\n'
        overlap = first + '2026-01-02,Bus,-3\n'
        stale = self.l.preview(overlap, 'Amex', {})
        self.assertFalse(stale['rows'][0]['possible_duplicate'])
        other = Ledger(self.path)
        try:
            unrelated = self.l.preview(first, 'Checking', {})
            p = other.preview(first, 'Amex', {})
            other.commit(p['token'], [0])
            with self.assertRaisesRegex(ValueError, 'changed since preview'):
                self.l.commit(stale['token'], [0, 1])
            self.l.commit(unrelated['token'], [0])
            fresh = self.l.preview(overlap, 'Amex', {})
            self.assertTrue(fresh['rows'][0]['possible_duplicate'])
            self.l.commit(fresh['token'], [0, 1])
            self.assertEqual(len(self.l.transactions()), 4)
        finally:
            other.db.close()

    def test_bom_is_compatible_with_existing_replay_detection(self):
        source = 'Date,Description,Amount\n2026-01-01,Café,-20\n'
        self.add(source)
        self.assertTrue(self.l.preview('\ufeff' + source, 'Amex', {})['already_imported'])

    def test_invalid_month_cannot_silently_return_empty_report(self):
        with self.assertRaisesRegex(ValueError, 'YYYY-MM'):
            self.l.summary('2026-1')

    def test_preview_response_cannot_change_commit(self):
        source = 'Date,Description,Amount\n2026-01-01,Shop,-12.34\n'
        preview = self.l.preview(source, 'Amex', {})
        preview['rows'][0]['amount_cents'] = -999
        preview['rows'].append(preview['rows'][0])
        with self.assertRaisesRegex(ValueError, 'valid, distinct'):
            self.l.commit(preview['token'], [1])
        self.l.commit(preview['token'], [0])
        self.assertEqual(self.l.transactions()[0]['amount_cents'], -1234)

    def test_partial_import_coverage_survives_review_and_legacy_migration(self):
        source = ('Date,Description,Amount\n2026-01-01,Shop,-20\n'
                  '2026-01-02,Bus,-3\n2026-02-01,Shop,-50\n')
        preview = self.l.preview(source, 'Amex', {})
        self.l.commit(preview['token'], [0])
        self.l.update(self.l.transactions()[0]['id'], {
            'kind': 'expense', 'category': 'Food', 'irregular': False, 'group_name': '',
        })
        self.assertEqual(self.l.summary('2026-01')['unreviewed_count'], 0)
        self.assertEqual(self.l.summary('2026-01')['omitted_count'], 1)
        self.assertEqual(self.l.summary('2026-02')['omitted_count'], 1)
        self.assertEqual(self.l.summary('2026-03')['omitted_count'], 0)
        self.assertEqual(self.l.summary()['omitted_count'], 2)

        # Older databases retain original statements and accepted rows, but have no coverage table.
        self.l.db.execute('DROP TABLE import_coverage')
        self.l.db.execute('PRAGMA user_version = 0')
        self.l.db.close()
        self.l = Ledger(self.path)
        self.assertEqual(self.l.summary('2026-01')['omitted_count'], 1)
        self.assertEqual(self.l.summary()['omitted_count'], 2)
        self.assertEqual(self.l.summary()['total_cents'], 2000)

    def test_import_omissions_helper_reports_every_import(self):
        self.assertEqual(self.l.import_omissions(), [])
        preview = self.l.preview('Date,Description,Amount\n2026-01-01,Shop,-20\n2026-02-01,Shop,-50\n',
                                 'Amex', {})
        self.l.commit(preview['token'], [0])
        self.assertEqual([json.loads(item) for item in self.l.import_omissions()], [{'2026-02': 1}])
        self.l.db.execute('DELETE FROM import_coverage')
        self.assertEqual(self.l.import_omissions(), [None])

    def test_csv_rejects_bare_quotes_and_accepts_large_unmapped_field(self):
        with self.assertRaisesRegex(ValueError, 'Row 2: malformed'):
            self.l.preview('Date,Description,Amount\n2026-01-01,Coffee"Shop,-12.34\n', 'Amex', {})
        memo = 'a' * 131_073
        preview = self.l.preview(f'Date,Description,Amount,Notes\n2026-01-01,Shop,-12.34,{memo}\n', 'Amex', {})
        self.assertEqual(preview['rows'][0]['amount_cents'], -1234)

    def test_dialect_uses_records_when_both_headers_match(self):
        source = ('Date,Description,Amount,"Notes\tDate\tDescription\tAmount\tMore"\n'
                  '2026-01-02,Shop,-1,ok\n')
        preview = self.l.preview(source, 'Amex', {})
        self.assertEqual(preview['rows'][0]['amount_cents'], -100)
