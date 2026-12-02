import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger


class RefundOffsetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.ledger = Ledger(Path(self.temp.name) / 'fictional.db')

    def tearDown(self):
        self.ledger.db.close()
        self.temp.cleanup()

    def add(self, account, date, cents):
        sign = '-' if cents < 0 else ''
        amount = f'{sign}{abs(cents) // 100}.{abs(cents) % 100:02d}'
        source = f'Date,Description,Amount\n{date},Fictional purchase,{amount}\n'
        preview = self.ledger.preview(source, account, {})
        self.ledger.commit(preview['token'], [0])
        return self.ledger.db.execute('SELECT max(id) FROM transactions').fetchone()[0]

    def expense(self, transaction_id, category='Dining'):
        self.ledger.update(transaction_id, {
            'kind': 'expense', 'category': category,
            'irregular': False, 'group_name': '',
        })

    def test_full_and_partial_positive_refunds_offset_exact_cents(self):
        for refund, expected in ((100, 0), (40, 60)):
            with self.subTest(refund=refund):
                expense = self.add(f'Expense {refund}', '2026-01-12', -100)
                positive = self.add(f'Refund {refund}', '2026-01-20', refund)
                self.expense(expense)
                self.expense(positive)
                self.assertEqual(self.ledger.report('2026-01', include_irregular=True)
                                 ['summary']['categories'].get('Dining', 0), expected)
                self.assertEqual(self.ledger.db.execute(
                    'SELECT amount_cents FROM transactions WHERE id=?', (positive,)
                ).fetchone()[0], refund)
                self.assertEqual(next(row for row in self.ledger.transactions()
                                      if row['id'] == positive)['kind'], 'expense')

    def test_refund_offsets_posted_month_only_and_positive_income_is_not_inferred(self):
        original = self.add('January', '2026-01-31', -100)
        posted = self.add('February', '2026-02-02', 40)
        self.expense(original)
        self.assertEqual(self.ledger.report('2026-02', include_irregular=True)
                         ['summary']['total_cents'], 0)
        # A positive sign remains income until explicitly classified as Expense.
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == posted)['kind'], 'income')
        self.expense(posted)
        self.assertEqual(self.ledger.report('2026-01', include_irregular=True)
                         ['summary']['total_cents'], 100)
        self.assertEqual(self.ledger.report('2026-02', include_irregular=True)
                         ['summary']['categories'], {'Dining': -40})
        self.assertEqual(self.ledger.transaction_source(posted)['values'][-1], '0.40')


if __name__ == '__main__':
    unittest.main()
