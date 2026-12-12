import unittest

from money.paypal import INTERPRETATION_VERSION, parse
import tempfile
from pathlib import Path

from money.ledger import Ledger
from test_paypal_workflow import paypal_csv, pp_row


def received(**kwargs):
    return pp_row('General Payment', 'Completed', 'CAD', '25.00',
                  name='Fictional Friend', **kwargs)


class ReceivedPersonalPaymentTests(unittest.TestCase):
    def test_completed_named_incoming_general_payment_is_a_received_payment(self):
        group = parse(paypal_csv([received()]))['groups'][0]
        self.assertEqual((group['status'], group['problem_kind']),
                         ('unresolved', 'personal_payment_received'))
        self.assertEqual((group['description'], group['amount_cents']),
                         ('Fictional Friend', 2500))
        self.assertEqual(group['events'], [])

    def test_foreign_received_payment_keeps_no_cad_amount(self):
        row = pp_row('General Payment', 'Completed', 'USD', '10.00', name='Fictional Friend')
        group = parse(paypal_csv([row]))['groups'][0]
        self.assertEqual(group['problem_kind'], 'personal_payment_received')
        self.assertIsNone(group['amount_cents'])

    def test_unsupported_shapes_stay_unreadable(self):
        for row in (
            pp_row('General Payment', 'Pending', 'CAD', '25.00', name='Fictional Friend'),
            pp_row('General Payment', 'Completed', 'CAD', '-25.00', name='Fictional Friend'),
            pp_row('General Payment', 'Completed', 'CAD', '25.00', name=''),
        ):
            group = parse(paypal_csv([row]))['groups'][0]
            self.assertEqual(group['problem_kind'], 'unsupported_lifecycle', row)

    def test_received_payment_with_other_rows_in_its_group_stays_unreadable(self):
        group = parse(paypal_csv([
            received(),
            pp_row('Bank Deposit to PP Account', 'Completed', 'CAD', '5.00'),
        ]))['groups'][0]
        self.assertEqual(group['problem_kind'], 'unsupported_lifecycle')

    def test_interpretation_version_was_bumped(self):
        self.assertEqual(INTERPRETATION_VERSION, 'paypal-evidence-roles-v5')


class ReceivedPaymentStoredTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ledger = Ledger(Path(self.tmp.name) / 'fictional-received.sqlite')
        self.addCleanup(self.ledger.db.close)
        self.paypal = self.ledger.create_account(
            'Fictional PayPal', 'a' * 32, 'paypal')['account']

    def paypal_preview(self, source):
        return self.ledger.preview(source, account_id=self.paypal['id'],
                                   mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})

    def commit_all(self, preview):
        return self.ledger.commit(preview['token'], list(range(len(preview['groups']))))

    def test_received_payment_after_multiline_row_reads_its_own_raw_row(self):
        earlier = pp_row('Express Checkout Payment', 'Completed', 'CAD', '-4.00',
                         time='09:00:00')
        earlier['Item Title'] = 'Fictional first line\nFictional second line\nthird'
        preview = self.paypal_preview(paypal_csv([earlier, received()]))
        self.commit_all(preview)
        problem = next(p for p in self.ledger.paypal_problems()['problems']
                       if p['problem_kind'] == 'personal_payment_received')
        group = self.ledger.paypal_group(problem['id'])
        self.assertEqual([row['source_row'] for row in group['rows']], [5])
        self.assertEqual(group['rows'][0]['values'][3], 'Fictional Friend')
        self.assertEqual(group['rows'][0]['values'][7], '25.00')
        self.assertEqual(self.ledger.transactions()[0]['amount_cents'], -400)

if __name__ == '__main__':
    unittest.main()
