import itertools
import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger
from money.paypal import parse
from test_paypal_workflow import paypal_csv, pp_row


class PayPalNativeTests(unittest.TestCase):
    @staticmethod
    def rows(currency='USD', amount='16.49'):
        return [
            pp_row('Express Checkout Payment', 'Completed', currency, '-' + amount,
                   name='Fictional Linden workshop', transaction_id='fictional-native-sale'),
            pp_row('General Card Deposit', 'Completed', currency, amount,
                   name='Fictional native issuer', transaction_id='fictional-native-funds'),
        ]

    def test_native_purchase_and_incoming_funds_need_no_fabricated_cad(self):
        for currency, amount, minor, precision in (
                ('USD', '16.49', 1649, 2), ('EUR', '18.63', 1863, 2),
                ('GBP', '14.27', 1427, 2), ('JPY', '2419', 2419, 0)):
            for ordered in itertools.permutations(self.rows(currency, amount)):
                with self.subTest(currency=currency):
                    group = parse(paypal_csv(ordered))['groups'][0]
                    self.assertEqual(group['status'], 'resolved', group['reason'])
                    self.assertEqual(group['kind'], 'purchase')
                    self.assertIsNone(group['amount_cents'])
                    self.assertEqual(group['native_currency'], currency)
                    self.assertEqual(group['native_amount_minor'], -minor)
                    self.assertEqual(group['valuation_status'], 'missing_cad')
                    self.assertEqual([(e['kind'], e['currency'], e['amount_minor'], e['precision'])
                                      for e in group['events']],
                                     [('purchase', currency, -minor, precision),
                                      ('funding', currency, minor, precision)])
                    self.assertTrue(all(e['amount_cents'] is None for e in group['events']))
                    self.assertEqual({n for e in group['events'] for n in e['evidence']},
                                     set(group['source_rows']))

    def test_native_authorization_must_still_agree_and_refunds_still_need_cad(self):
        rows = self.rows()
        rows.append(pp_row('General Authorization', 'Completed', 'USD', '-16.49',
                          name='Fictional Linden workshop', transaction_id='fictional-hold'))
        self.assertEqual(parse(paypal_csv(rows))['groups'][0]['status'], 'resolved')
        for changes in ({'Amount': '-16.48', 'Total': '-16.48'},
                        {'Name': 'Fictional unrelated merchant'}):
            conflict = [dict(r) for r in rows]
            conflict[-1].update(changes)
            self.assertEqual(parse(paypal_csv(conflict))['groups'][0]['status'], 'unresolved')
        refund = parse(paypal_csv([
            pp_row('Payment Refund', 'Completed', 'USD', '16.49')]))['groups'][0]
        self.assertEqual(refund['status'], 'unresolved')
        self.assertEqual(refund['problem_kind'], 'missing_cad_evidence')

    def test_native_funding_amount_currency_status_and_unknown_rows_are_checked(self):
        for changes in ({'Amount': '16.48', 'Total': '16.48'},
                        {'Currency': 'GBP'}, {'Status': 'Denied'}):
            rows = self.rows()
            rows[-1].update(changes)
            self.assertEqual(parse(paypal_csv(rows))['groups'][0]['status'], 'unresolved')
        rows = self.rows()
        rows.append(pp_row('Unknown bookkeeping', 'Completed', 'USD', '0'))
        self.assertEqual(parse(paypal_csv(rows))['groups'][0]['status'], 'unresolved')

    def test_import_overlap_and_reopen_retain_native_occurrence_and_original_rows(self):
        with tempfile.TemporaryDirectory(dir='/tmp/opencode') as directory:
            path = Path(directory) / 'fictional-native.sqlite'
            ledger = Ledger(path)
            try:
                account = ledger.create_account(
                    'Fictional native PayPal', 'a' * 32, 'paypal')['account']
                rows = self.rows()
                def commit(source):
                    preview = ledger.preview(source, account_id=account['id'],
                        mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
                    ledger.commit(preview['token'], list(range(len(preview['groups']))))
                    return preview
                preview = commit(paypal_csv(rows))
                group_id = preview['groups'][0]['id']
                self.assertEqual(preview['groups'][0]['native_currency'], 'USD')
                self.assertEqual(ledger.transactions(), [])
                events = [dict(row) for row in ledger.db.execute(
                    'SELECT * FROM paypal_native_events ORDER BY event_key')]
                self.assertEqual(len(events), 2)
                self.assertEqual({row['amount_minor'] for row in events}, {-1649, 1649})
                self.assertTrue(all(row['cad_amount_cents'] is None for row in events))
                group = ledger.paypal_group(group_id)
                self.assertEqual(group['status'], 'resolved')
                self.assertEqual(group['native_purchase']['currency'], 'USD')
                self.assertEqual(ledger.paypal_problems()['problems'][0]['problem_kind'],
                                 'missing_cad_evidence')
                self.assertTrue(ledger.report()['summary']['incomplete'])
                commit(paypal_csv(list(reversed(rows))))
                self.assertEqual([dict(row) for row in ledger.db.execute(
                    'SELECT * FROM paypal_native_events ORDER BY event_key')], events)
                self.assertEqual(len(ledger.paypal_group(group_id)['rows']), 4)
                self.assertEqual(ledger.transactions(), [])
                self.assertEqual(ledger.db.execute(
                    'SELECT count(*) FROM paypal_native_event_evidence').fetchone()[0], 4)
            finally:
                ledger.db.close()
            ledger = Ledger(path)
            try:
                self.assertEqual(ledger.transactions(), [])
                self.assertEqual(len(ledger.paypal_problems()['problems']), 1)
                self.assertEqual(ledger.db.execute(
                    'SELECT count(*) FROM paypal_native_events').fetchone()[0], 2)
            finally:
                ledger.db.close()
