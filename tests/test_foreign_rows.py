import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import foreign_rows
from money.ledger import Ledger
from money.reporting import Reporting
from test_conversion_rules import seed_rates
import test_currency_candidates as base

SOURCE = 'Date,Description,Amount\n2017-01-04,Fictional USD lunch,-20.00\n2017-01-07,Fictional USD refund,5.00\n'


class ForeignRowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-foreign.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(lambda: self.ledger.db.close())
        self.db = self.ledger.db
        self.account = self.ledger.create_account('Fictional USD account', 'a' * 32)['account']

    def load(self, source=SOURCE):
        preview = self.ledger.preview(source, account_id=self.account['id'], mapping={'currency': 'USD'})
        self.ledger.commit(preview['token'], list(range(len(preview['rows']))))
        return {row['description']: row for row in self.ledger.transactions()}

    def test_row_keeps_original_amount_and_counts_at_the_rate_of_its_day(self):
        seed_rates(self.db, '1.36')
        rows = self.load()
        lunch, refund = rows['Fictional USD lunch'], rows['Fictional USD refund']
        self.assertEqual((lunch['amount_cents'], lunch['kind']), (-2720, 'expense'))
        self.assertEqual((lunch['original_currency'], lunch['original_amount_minor']), ('USD', -2000))
        self.assertEqual((lunch['cad_basis'], lunch['cad_rate_date']), ('converted', '2017-01-04'))
        self.assertEqual((refund['amount_cents'], refund['kind']), (680, 'income'))
        self.assertEqual(refund['cad_rate_date'], '2017-01-06')
        source = self.db.execute('SELECT * FROM currency_sources WHERE transaction_id=?',
                                 (lunch['id'],)).fetchone()
        self.assertEqual((source['currency'], source['amount_minor']), ('USD', -2000))
        self.assertEqual(self.ledger.report('2017-01')['summary']['total_cents'], 2720)

    def test_rules_and_categories_apply_to_the_converted_row(self):
        seed_rates(self.db, '1.36')
        row = self.load()['Fictional USD lunch']
        self.ledger.update(row['id'], {'kind': 'expense', 'category': 'Dining',
                                       'irregular': False, 'group_name': ''})
        saved = self.ledger.transactions()
        self.assertEqual(next(r['category'] for r in saved if r['id'] == row['id']), 'Dining')

    def test_missing_rate_is_disclosed_never_guessed_and_filled_in_when_it_arrives(self):
        rows = self.load()
        lunch = rows['Fictional USD lunch']
        self.assertEqual((lunch['amount_cents'], lunch['cad_basis']), (0, 'unavailable'))
        self.assertEqual(lunch['original_amount_minor'], -2000)
        self.assertEqual(self.ledger.report('2017-01')['summary']['total_cents'], 0)
        seed_rates(self.db, '1.36')
        self.assertEqual(foreign_rows.revalue(self.ledger), 2)
        lunch = next(r for r in self.ledger.transactions() if r['id'] == lunch['id'])
        self.assertEqual((lunch['amount_cents'], lunch['kind'], lunch['cad_basis']),
                         (-2720, 'expense', 'converted'))
        self.assertEqual(foreign_rows.revalue(self.ledger), 0)

    def test_rules_apply_when_a_late_rate_fills_in_an_untouched_row(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Fictional USD lunch',
                                       category='Dining', account='Fictional USD account')
        first = self.load()['Fictional USD lunch']
        self.assertEqual((first['category'], first['cad_basis']), ('Uncategorized', 'unavailable'))
        seed_rates(self.db, '1.36')
        foreign_rows.revalue(self.ledger)
        rows = {row['description']: row for row in self.ledger.transactions()}
        lunch = rows['Fictional USD lunch']
        self.assertEqual((lunch['amount_cents'], lunch['category'], lunch['cad_basis']),
                         (-2720, 'Dining', 'converted'))
        self.assertEqual(len(rows), 2)

    def test_a_late_rate_keeps_the_choices_made_on_a_row(self):
        row = self.load()['Fictional USD lunch']
        self.ledger.update(row['id'], {'kind': 'expense', 'category': 'Groceries',
                                       'irregular': False, 'group_name': ''})
        seed_rates(self.db, '1.36')
        foreign_rows.revalue(self.ledger)
        kept = next(r for r in self.ledger.transactions() if r['id'] == row['id'])
        self.assertEqual((kept['amount_cents'], kept['category']), (-2720, 'Groceries'))

    def test_a_row_other_records_point_to_is_updated_in_place_not_deleted(self):
        row = self.load()['Fictional USD lunch']
        seed_rates(self.db, '1.36')
        with patch.object(foreign_rows, '_referenced', return_value=True):
            foreign_rows.revalue(self.ledger)
        kept = next(r for r in self.ledger.transactions() if r['id'] == row['id'])
        self.assertEqual((kept['amount_cents'], kept['cad_basis']), (-2720, 'converted'))

    def test_missing_rates_make_the_report_incomplete_even_after_review(self):
        row = self.load()['Fictional USD lunch']
        self.ledger.update(row['id'], {'kind': 'expense', 'category': 'Dining',
                                       'irregular': False, 'group_name': ''})
        summary = self.ledger.report('2017-01')['summary']
        self.assertEqual((summary['foreign_rate_unavailable_count'], summary['incomplete']), (2, True))

    def test_rows_stored_before_the_migration_become_transactions_on_open(self):
        seed_rates(self.db, '1.36')
        self.load()
        with self.db:
            self.db.execute('UPDATE currency_sources SET transaction_id=NULL')
            self.db.execute('DELETE FROM transactions')
        self.db.close()
        reopened = Ledger(self.path)
        self.addCleanup(reopened.db.close)
        rows = {row['description']: row for row in reopened.transactions()}
        self.assertEqual(rows['Fictional USD lunch']['amount_cents'], -2720)
        self.assertEqual(reopened.db.execute(
            'SELECT count(*) FROM currency_sources WHERE transaction_id IS NULL').fetchone()[0], 0)
        reopened.db.close()
        again = Ledger(self.path)
        self.addCleanup(again.db.close)
        self.assertEqual(len(again.transactions()), 2)


class ForeignRowPayPalTests(unittest.TestCase):
    setUp = base.CurrencyCandidateTests.setUp
    purchase = base.CurrencyCandidateTests.purchase

    def test_paypal_usd_purchase_funded_from_the_usd_account_counts_once(self):
        key = self.purchase()
        preview = self.ledger.preview('Date,Description,Amount\n2017-01-04,Fictional PayPal USD charge,-10.00\n',
                                      account_id=self.visa, mapping={'currency': 'USD'})
        self.ledger.commit(preview['token'], [0])
        row = next(r for r in self.ledger.transactions() if r['account'] == 'Fictional USD Visa')
        self.assertEqual((row['amount_cents'], row['cad_basis']), (-1360, 'converted'))
        self.assertEqual(self.ledger.report('2017-01')['summary']['total_cents'], 1360)
        self.assertEqual(self.ledger.db.execute(
            'SELECT cad_amount_cents FROM paypal_native_events WHERE group_id=? AND event_key=?',
            key).fetchone()[0], None)


if __name__ == '__main__':
    unittest.main()
