import sqlite3
import tempfile
import unittest
from pathlib import Path

from money import categorization, merchant_rules, schema, transfers
from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from test_categorization_jobs import Adapter

BANK = ('Date,Description,Sub-description,Amount\n'
        '2026-03-02,POS PURCHASE,Fictional Corner Cafe,-4.50\n'
        '2026-03-03,POS PURCHASE,,-9.00\n')
CHEQUING = ('Date,transaction_sub_type,payee,Amount\n'
            '2026-03-04,Interac purchase,Fictional PayPal *Pottery,-12.00\n')


class DetailsColumnTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-details.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(self.ledger.db.close)

    def import_rows(self, source, mapping, account='Fictional bank'):
        preview = self.ledger.preview(source, account, mapping)
        self.ledger.commit(preview['token'], list(range(len(preview['rows']))))
        return preview

    def test_details_are_previewed_stored_and_listed_under_the_description(self):
        preview = self.import_rows(BANK, {'details': 'Sub-description'})
        self.assertEqual([row['details'] for row in preview['rows']],
                         ['Fictional Corner Cafe', ''])
        stored = {row['source_row']: row for row in self.ledger.transactions()}
        self.assertEqual(stored[2]['details'], 'Fictional Corner Cafe')
        self.assertEqual(stored[3]['details'], '')
        self.assertEqual(stored[2]['description'], 'POS PURCHASE')

    def test_mapping_without_details_stores_empty_details(self):
        preview = self.import_rows(BANK, {})
        self.assertEqual({row['details'] for row in preview['rows']}, {''})
        self.assertEqual({row['details'] for row in self.ledger.transactions()}, {''})

    def test_chequing_export_maps_sub_type_as_description_and_payee_as_details(self):
        self.import_rows(CHEQUING, {'description': 'transaction_sub_type', 'details': 'payee'})
        row = self.ledger.transactions()[0]
        self.assertEqual((row['description'], row['details']),
                         ('Interac purchase', 'Fictional PayPal *Pottery'))

    def test_details_column_must_be_a_distinct_existing_column(self):
        for details in ('Description', 'Amount', 'Missing', 7):
            with self.subTest(details=details), self.assertRaises(ValueError):
                self.ledger.preview(BANK, 'Fictional bank', {'details': details})

    def test_details_are_refused_where_they_would_be_dropped(self):
        for mapping in ({'adapter': 'paypal', 'details': 'Sub-description'},
                        {'currency': 'USD', 'details': 'Sub-description'}):
            with self.subTest(mapping=mapping), self.assertRaises(ValueError):
                self.ledger.preview(BANK, 'Fictional bank', mapping)

    def test_raw_source_stays_byte_identical(self):
        self.import_rows(BANK, {'details': 'Sub-description'})
        self.assertEqual(self.ledger.db.execute('SELECT source FROM imports').fetchone()[0], BANK)

    def test_rule_on_details_categorizes_at_import(self):
        with self.ledger.db:
            merchant_rules.save_rule(self.ledger.db, scope='exact_description',
                                     value='Fictional Corner Cafe', category='Dining')
        self.import_rows(BANK, {'details': 'Sub-description'})
        by_row = {row['source_row']: row for row in self.ledger.transactions()}
        self.assertEqual(by_row[2]['category'], 'Dining')
        self.assertEqual(by_row[3]['category'], 'Uncategorized')

    def test_description_rule_wins_over_details_rule(self):
        with self.ledger.db:
            merchant_rules.save_rule(self.ledger.db, scope='exact_description',
                                     value='Fictional Corner Cafe', category='Dining')
            merchant_rules.save_rule(self.ledger.db, scope='exact_description',
                                     value='POS PURCHASE', category='Shopping')
        self.import_rows(BANK, {'details': 'Sub-description'})
        self.assertEqual({row['category'] for row in self.ledger.transactions()}, {'Shopping'})

    def test_type_rule_on_details_types_the_row(self):
        with self.ledger.db:
            transfers.remember_type(self.ledger.db, 'Fictional Corner Cafe', '', '', 'income')
        self.import_rows(BANK, {'details': 'Sub-description'})
        by_row = {row['source_row']: row for row in self.ledger.transactions()}
        self.assertEqual(by_row[2]['kind'], 'income')
        self.assertEqual(by_row[3]['kind'], 'expense')

    def test_paypal_mention_in_details_only_is_a_bank_paypal_candidate(self):
        found = categorization.propose(
            {'description': 'Interac purchase', 'details': 'Fictional PayPal *Pottery'},
            allow_bank_paypal=True)
        self.assertEqual(found['proposed_kind'], 'paypal_transfer')
        self.assertEqual(found['reason'], 'literal_bank_paypal')
        plain = categorization.propose(
            {'description': 'Interac purchase', 'details': 'Fictional Pottery'},
            allow_bank_paypal=True)
        self.assertNotEqual(plain['proposed_kind'], 'paypal_transfer')

    def test_review_job_flags_a_row_whose_details_mention_paypal(self):
        self.import_rows(CHEQUING, {'description': 'transaction_sub_type', 'details': 'payee'})
        jobs = CategorizationJobs(self.path, Adapter())
        self.addCleanup(jobs.close)
        started = jobs.start('ledger')
        for _ in range(500):
            if jobs.job(started['id'])['status'] != 'running':
                break
        groups = jobs.groups()['groups']
        self.assertEqual([g['reason'] for g in groups], ['literal_bank_paypal'])


class DetailsMigrationTests(unittest.TestCase):
    def test_populated_upgrade_keeps_rows_and_adds_empty_details_then_retries(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'fictional-v15.sqlite'
            ledger = Ledger(path)
            preview = ledger.preview(BANK, 'Fictional bank', {})
            ledger.commit(preview['token'], [0, 1])
            before = [tuple(r) for r in ledger.db.execute(
                'SELECT id,import_id,source_row,account,date,description,amount_cents,category '
                'FROM transactions ORDER BY id')]
            with ledger.db:
                ledger.db.execute('ALTER TABLE transactions DROP COLUMN details')
                ledger.db.execute('PRAGMA user_version=15')
            ledger.db.close()

            real = schema._migrate_details
            def interrupted(db):
                real(db)
                raise sqlite3.OperationalError('fictional interruption')
            schema._migrate_details = interrupted
            try:
                with self.assertRaises(sqlite3.OperationalError):
                    Ledger(path)
            finally:
                schema._migrate_details = real
            db = sqlite3.connect(path)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 15)
            self.assertNotIn('details', [c[1] for c in db.execute('PRAGMA table_info(transactions)')])
            db.close()

            ledger = Ledger(path)
            self.addCleanup(ledger.db.close)
            self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0], 16)
            after = [tuple(r) for r in ledger.db.execute(
                'SELECT id,import_id,source_row,account,date,description,amount_cents,category '
                'FROM transactions ORDER BY id')]
            self.assertEqual(after, before)
            self.assertEqual({r[0] for r in ledger.db.execute('SELECT details FROM transactions')}, {''})
            self.assertEqual(ledger.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')


if __name__ == '__main__':
    unittest.main()
