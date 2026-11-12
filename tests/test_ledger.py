import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger


class ImportTests(unittest.TestCase):
    def test_preview_is_not_committed_and_money_is_exact(self):
        with tempfile.TemporaryDirectory() as d:
            ledger = Ledger(Path(d) / 'test.db')
            preview = ledger.preview('Date,Description,Amount\n2026-01-02,Food,-10.01\n', 'Amex', {})
            self.assertEqual(ledger.transactions(), [])
            ledger.commit(preview['token'], [0])
            self.assertEqual(ledger.transactions()[0]['amount_cents'], -1001)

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
        for amount in ('NaN', 'Infinity', '1.001', 'oops', '1e3', '"1,2"'):
            with self.assertRaises(ValueError):
                self.l.preview('Date,Description,Amount\n2026-01-01,Shop,-2\n2026-01-02,Bad,' + amount + '\n', 'Amex', {})
        self.assertEqual(self.l.transactions(), [])

    def test_tsv_positive_expenses_and_explicit_date_format(self):
        self.add('When\tMerchant\tValue\n02/03/2026\tShop\t12.50\n',
                 {'date': 'When', 'description': 'Merchant', 'amount': 'Value',
                  'date_format': '%d/%m/%Y', 'expense_positive': True})
        row = self.l.transactions()[0]
        self.assertEqual((row['date'], row['amount_cents']), ('2026-03-02', -1250))

    def test_regular_totals_exclude_trips_transfers_trades_and_unreviewed(self):
        self.add('Date,Description,Amount\n2026-01-01,Grocer,-100\n2026-01-02,Japan food,-200\n2026-01-03,Card payment,-400\n2026-01-04,ETF,-500\n2026-01-05,Unknown,-600\n')
        values = {'Grocer': ('expense', False), 'Japan food': ('expense', True),
                  'Card payment': ('transfer', False), 'ETF': ('investment', False)}
        for row in self.l.transactions():
            if row['description'] in values:
                kind, irregular = values[row['description']]
                self.l.update(row['id'], dict(kind=kind, irregular=irregular, category='Food', group_name=''))
        self.assertEqual(self.l.summary('2026-01')['total_cents'], 10000)
        self.assertEqual(self.l.summary('2026-01', True)['total_cents'], 30000)
        self.assertEqual(self.l.summary('2026-01')['unreviewed_count'], 1)
        self.assertEqual(self.l.summary('2026-02')['total_cents'], 0)
        self.l.db.close()
        self.l = Ledger(self.path)
        self.assertEqual(len(self.l.transactions()), 5)

    def test_invalid_selection_is_atomic(self):
        p = self.l.preview('Date,Description,Amount\n2026-01-01,Shop,-20\n', 'Amex', {})
        with self.assertRaises(ValueError):
            self.l.commit(p['token'], [0, 4])
        self.assertEqual(self.l.transactions(), [])
