import csv
import hashlib
import io
import tempfile
import time
import unittest
from pathlib import Path

from money.categorization import CATEGORIES
from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money import merchant_matching
from money.paypal import HEADERS


def paypal_csv(rows):
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=HEADERS)
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue()


def pp_row(kind, status, currency, amount, *, name='Fictional Cafe',
           date='11/24/2026', time='10:00:00', timezone='PST',
           transaction_id='fictional-id'):
    return dict(zip(HEADERS, [
        date, time, timezone, name, kind, status, currency, str(amount), '0',
        str(amount), '', '', '', transaction_id, '',
    ]))


def bank_csv(date, amount):
    return f'Date,Description,Amount\n{date},Fictional PayPal charge,{amount}\n'


class PayPalWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / 'fictional-paypal.sqlite'
        self.ledger = Ledger(self.db_path)
        self.addCleanup(self.ledger.db.close)
        self.paypal = self.ledger.create_account(
            'Fictional PayPal', 'a' * 32, 'paypal')['account']
        self.bank = self.ledger.create_account(
            'Fictional Bank', 'b' * 32)['account']

    def paypal_preview(self, source):
        return self.ledger.preview(source, account_id=self.paypal['id'],
                                   mapping={'adapter': 'paypal',
                                            'date_format': '%m/%d/%Y'})

    def commit_all(self, preview):
        return self.ledger.commit(preview['token'],
                                  list(range(len(preview['groups']))))

    def bank_transaction(self, date, amount):
        preview = self.ledger.preview(bank_csv(date, amount),
                                      account_id=self.bank['id'], mapping={
                                          'date': 'Date', 'description': 'Description',
                                          'amount': 'Amount', 'date_format': '%Y-%m-%d',
                                          'expense_positive': False, 'institution': 'Fictional Bank',
                                      })
        self.ledger.commit(preview['token'], [0])
        return next(row for row in self.ledger.transactions() if row['date'] == date)

    def classify_paypal_transfer(self, transaction):
        return self.ledger.update(transaction['id'], {
            'kind': 'paypal_transfer', 'category': 'Other',
            'irregular': False, 'group_name': '',
        }, expected={key: transaction[key] for key in
                     ('kind', 'category', 'irregular', 'group_name')},
           expected_review_version=transaction['review_version'])

    def test_adjusted_completed_authorization_counts_final_purchase_once_in_both_import_orders(self):
        for bank_first in (True, False):
            with self.subTest(bank_first=bank_first):
                ledger = Ledger(':memory:')
                try:
                    account = ledger.create_account(
                        'Fictional adjustment PayPal', 'c' * 32, 'paypal')['account']
                    def import_bank():
                        preview = ledger.preview(
                            bank_csv('2026-11-25', '-23.87'), 'Fictional adjustment bank', {})
                        ledger.commit(preview['token'], [0])
                        bank = next(row for row in ledger.transactions()
                                    if row['account'] == 'Fictional adjustment bank')
                        ledger.update(bank['id'], {
                            'kind': 'paypal_transfer', 'category': 'Transportation',
                            'irregular': False, 'group_name': ''})
                        return bank['id']
                    if bank_first:
                        bank_id = import_bank()
                    source = paypal_csv([
                        pp_row('Express Checkout Payment', 'Completed', 'CAD', '-23.87',
                               name='Fictional Juniper travel', transaction_id='fictional-final'),
                        pp_row('General Authorization', 'Completed', 'CAD', '-31.06',
                               name='Fictional Juniper travel', transaction_id='fictional-hold'),
                        pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '23.87',
                               transaction_id='fictional-funding'),
                    ])
                    preview = ledger.preview(source, account_id=account['id'],
                        mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
                    ledger.commit(preview['token'], [0])
                    if not bank_first:
                        bank_id = import_bank()
                    self.assertEqual(len(ledger.transactions()), 2)
                    self.assertEqual(ledger.report()['summary']['total_cents'], 2387)
                    group = ledger.paypal_group(preview['groups'][0]['id'])
                    self.assertEqual(group['funding_status'], 'matched')
                    self.assertEqual(group['matched_transaction_ids'], [bank_id])
                    self.assertEqual(len(group['rows']), 3)
                    self.assertEqual(ledger.paypal_problems()['problems'], [])
                finally:
                    ledger.db.close()

    def test_dedicated_account_and_preview_contract(self):
        source = paypal_csv([
            pp_row('PreApproved Payment Bill User Payment', 'Completed', 'CAD', '-19.95'),
            pp_row('Bank Deposit to PP Account ', 'Pending', 'CAD', '19.95'),
        ])
        preview = self.paypal_preview(source)
        self.assertEqual(preview['adapter'], 'paypal')
        self.assertEqual(preview['adapter_version'], 'paypal-csv-v1')
        self.assertEqual(preview['counts'], {
            'source_rows': 2, 'groups': 1, 'purchases': 1, 'refunds': 0,
            'funding': 1, 'bookkeeping': 0, 'unresolved': 0,
        })
        group = preview['groups'][0]
        self.assertEqual(set(group), {
            'id', 'date', 'time', 'timezone', 'status', 'kind', 'amount_cents',
            'description', 'source_rows', 'reason', 'rows',
        })
        self.assertEqual(group['status'], 'resolved')
        self.assertEqual(group['source_rows'], [2, 3])
        self.assertEqual(group['rows'][0]['headers'], list(HEADERS))
        self.assertEqual(group['amount_cents'], -1995)
        with self.assertRaisesRegex(ValueError, 'every preview group'):
            self.ledger.commit(preview['token'], [])
        result = self.commit_all(preview)
        self.assertEqual(result['group_ids'], [group['id']])
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 1995)
        self.assertEqual(len(self.ledger.transactions()), 1)

    def test_full_file_retention_is_not_reported_as_skipped_source_rows(self):
        source = paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-10.00'),
            pp_row('General Card Deposit', 'Completed', 'CAD', '10.00'),
        ])
        self.commit_all(self.paypal_preview(source))
        summary = self.ledger.report('2026-11')['summary']
        self.assertEqual(summary['omitted_count'], 0)
        self.assertEqual(summary['paypal_unresolved_count'], 0)
        unknown = paypal_csv([
            pp_row('Unsupported fictional activity', 'Completed', 'CAD', '-5.00',
                   time='11:00:00', transaction_id='fictional-unknown'),
        ])
        self.commit_all(self.paypal_preview(unknown))
        summary = self.ledger.report('2026-11')['summary']
        self.assertEqual(summary['omitted_count'], 0)
        self.assertEqual(summary['paypal_unresolved_count'], 1)

    def test_later_conversion_resolves_without_false_skipped_coverage(self):
        source = paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'JPY', '-1000'),
        ])
        self.commit_all(self.paypal_preview(source))
        self.assertEqual(self.ledger.report('2026-11')['summary']['omitted_count'], 0)
        later = paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'JPY', '-1000'),
            pp_row('General Currency Conversion', 'Completed', 'JPY', '1000',
                   transaction_id='fictional-jpy-conversion'),
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-10',
                   transaction_id='fictional-cad-conversion'),
        ])
        self.commit_all(self.paypal_preview(later))
        summary = self.ledger.report('2026-11')['summary']
        self.assertEqual(summary['omitted_count'], 0)
        self.assertEqual(summary['paypal_unresolved_count'], 0)

    def test_paypal_adapter_requires_explicit_dedicated_account(self):
        regular = self.ledger.create_account('Another fictional', 'c' * 32)['account']
        source = paypal_csv([pp_row('Express Checkout Payment', 'Completed', 'CAD', '-1.00')])
        with self.assertRaisesRegex(ValueError, 'dedicated PayPal'):
            self.ledger.preview(source, account_id=regular['id'],
                                mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        with self.assertRaisesRegex(ValueError, 'PayPal adapter'):
            self.ledger.preview('Date,Description,Amount\n2026-01-01,Cafe,-1.00\n',
                                account_id=self.paypal['id'], mapping={})

    def test_overlap_status_update_reuses_group_and_event(self):
        purchase = pp_row('Express Checkout Payment', 'Completed', 'CAD', '-12.00')
        funding_pending = pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '12.00')
        first = self.paypal_preview(paypal_csv([purchase, funding_pending]))
        group_id = first['groups'][0]['id']
        self.commit_all(first)
        self.assertEqual(len(self.ledger.transactions()), 1)
        funding_completed = dict(funding_pending, Type='General Card Deposit',
                                 Status='Completed')
        second = self.paypal_preview(paypal_csv([purchase, funding_completed]))
        self.assertEqual(second['groups'][0]['id'], group_id)
        self.commit_all(second)
        self.assertEqual(len(self.ledger.transactions()), 1)
        event = self.ledger.db.execute('''SELECT count(*) FROM paypal_events
            WHERE group_id=? AND kind='funding' AND settlement_eligible=1''',
            (group_id,)).fetchone()[0]
        self.assertEqual(event, 1)

    def test_pending_paypal_deposit_matches_completed_purchase_and_bank_posting(self):
        source = paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-10.00'),
            pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '10.00'),
        ])
        preview = self.paypal_preview(source)
        self.commit_all(preview)
        bank = self.bank_transaction('2026-11-25', '-10.00')
        self.classify_paypal_transfer(bank)
        current = next(row for row in self.ledger.transactions() if row['id'] == bank['id'])
        self.assertEqual(current['paypal_transfer_status'], 'matched')
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 1000)

    def test_bank_first_matches_pending_paypal_deposit_when_purchase_is_imported(self):
        bank = self.bank_transaction('2026-11-25', '-10.00')
        self.classify_paypal_transfer(bank)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == bank['id'])['paypal_transfer_status'], 'pending')
        self.commit_all(self.paypal_preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-10.00'),
            pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '10.00'),
        ])))
        current = next(row for row in self.ledger.transactions() if row['id'] == bank['id'])
        self.assertEqual(current['paypal_transfer_status'], 'matched')
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 1000)

    def test_denial_evidence_revokes_pending_deposit_funding_match(self):
        purchase = pp_row('Express Checkout Payment', 'Completed', 'CAD', '-10.00')
        deposit = pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '10.00')
        self.commit_all(self.paypal_preview(paypal_csv([purchase, deposit])))
        bank = self.bank_transaction('2026-11-25', '-10.00')
        self.classify_paypal_transfer(bank)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == bank['id'])['paypal_transfer_status'], 'matched')

        denial = pp_row(
            'Reversal of ACH Withdrawal Transaction', 'Denied', 'CAD', '-10.00')
        self.commit_all(self.paypal_preview(paypal_csv([purchase, deposit, denial])))
        current = next(row for row in self.ledger.transactions() if row['id'] == bank['id'])
        self.assertEqual(current['paypal_transfer_status'], 'pending')
        self.assertTrue(self.ledger.report()['summary']['incomplete'])

    def test_pending_withdrawal_is_not_match_eligible_from_bank_evidence_alone(self):
        withdrawal = pp_row('User Initiated Withdrawal', 'Pending', 'CAD', '-10.00')
        self.commit_all(self.paypal_preview(paypal_csv([withdrawal])))
        bank = self.bank_transaction('2026-11-25', '10.00')
        self.classify_paypal_transfer(bank)
        current = next(row for row in self.ledger.transactions() if row['id'] == bank['id'])
        self.assertEqual(current['paypal_transfer_status'], 'pending')

    def test_completed_card_withdrawal_does_not_suppress_refund_and_retains_all_sources(self):
        source = paypal_csv([
            pp_row('Payment Refund', 'Completed', 'CAD', '17.31', name='Fictional Pine refund',
                   transaction_id='fictional-refund-role'),
            pp_row('General Card Withdrawal', 'Completed', 'CAD', '-8.20',
                   transaction_id='fictional-card-withdrawal'),
        ])
        preview = self.paypal_preview(source)
        group_id = preview['groups'][0]['id']
        self.assertEqual(preview['groups'][0]['status'], 'resolved')
        self.commit_all(preview)
        refund = self.ledger.transactions()[0]
        self.assertEqual((refund['amount_cents'], refund['kind']), (1731, 'expense'))
        bank = self.bank_transaction('2026-11-25', '8.20')
        self.classify_paypal_transfer(bank)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == bank['id'])['paypal_transfer_status'], 'matched')
        self.assertEqual(self.ledger.report()['summary']['total_cents'], -1731)
        self.assertEqual(len(self.ledger.paypal_group(group_id)['rows']), 2)
        self.assertEqual(self.ledger.db.execute('SELECT source FROM imports WHERE id=?',
                                               (refund['import_id'],)).fetchone()[0], source)
        self.assertEqual(self.ledger.paypal_problems()['problems'], [])

    def test_purchase_authorization_and_conversions_keep_one_economic_transaction_after_overlap(self):
        payment = pp_row('Express Checkout Payment', 'Completed', 'USD', '-23.19',
                         name='Fictional Aspen goods', transaction_id='fictional-aspen-payment')
        rows = [payment,
            pp_row('General Currency Conversion', 'Completed', 'USD', '23.19',
                   transaction_id='fictional-usd-role'),
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-31.07',
                   transaction_id='fictional-cad-role'),
            pp_row('General Authorization', 'Completed', 'USD', '-23.19',
                   name='Fictional Aspen goods', transaction_id='fictional-aspen-hold')]
        preview = self.paypal_preview(paypal_csv(rows))
        group_id = preview['groups'][0]['id']
        self.commit_all(preview)
        first = self.ledger.transactions()[0]
        self.assertEqual(first['amount_cents'], -3107)
        reversed_preview = self.paypal_preview(paypal_csv(list(reversed(rows))))
        self.commit_all(reversed_preview)
        self.assertEqual(self.ledger.transactions(), [first])
        self.assertEqual(len(self.ledger.paypal_group(group_id)['rows']), 8)
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 3107)

    @staticmethod
    def converted_funding_rows():
        return [
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-11.11',
                   name='Fictional Maple atelier', transaction_id='fictional-maple-sale'),
            pp_row('General Currency Conversion', 'Completed', 'USD', '11.11',
                   transaction_id='fictional-maple-usd'),
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-15.43',
                   transaction_id='fictional-maple-cad'),
            pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '15.43',
                   transaction_id='fictional-maple-deposit'),
            pp_row('General Authorization', 'Completed', 'USD', '-11.11',
                   name='Fictional Maple atelier', transaction_id='fictional-maple-authorization'),
        ]

    def verify_converted_funding_order(self, bank_first):
        bank = None
        if bank_first:
            bank = self.bank_transaction('2026-12-01', '-15.43')
            self.classify_paypal_transfer(bank)
        preview = self.paypal_preview(paypal_csv(self.converted_funding_rows()))
        group_id = preview['groups'][0]['id']
        self.commit_all(preview)
        if not bank_first:
            bank = self.bank_transaction('2026-12-01', '-15.43')
            self.classify_paypal_transfer(bank)
        current = next(row for row in self.ledger.transactions() if row['id'] == bank['id'])
        self.assertEqual(current['paypal_transfer_status'], 'matched')
        merchant = next(row for row in self.ledger.transactions() if row['account'] == self.paypal['name'])
        self.assertEqual((merchant['date'], merchant['amount_cents']), ('2026-11-24', -1543))
        self.assertEqual(self.ledger.report(month='2026-11')['summary']['total_cents'], 1543)
        self.assertEqual(self.ledger.report(month='2026-12')['summary']['total_cents'], 0)
        self.assertEqual(len(self.ledger.paypal_group(group_id)['rows']), 5)
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM paypal_funding_matches').fetchone()[0], 1)

    def test_converted_pending_funding_matches_bank_first_at_inclusive_seven_day_boundary(self):
        self.verify_converted_funding_order(True)

    def test_converted_pending_funding_matches_paypal_first_at_inclusive_seven_day_boundary(self):
        self.verify_converted_funding_order(False)

    def test_converted_cad_funding_tie_and_wrong_foreign_numeric_bank_amount_stay_unmatched(self):
        self.commit_all(self.paypal_preview(paypal_csv(self.converted_funding_rows())))
        wrong = self.bank_transaction('2026-11-24', '-11.11')
        self.classify_paypal_transfer(wrong)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == wrong['id'])['paypal_transfer_status'], 'pending')
        earlier = self.bank_transaction('2026-11-23', '-15.43')
        self.classify_paypal_transfer(earlier)
        later = self.bank_transaction('2026-11-25', '-15.43')
        self.classify_paypal_transfer(later)
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertNotEqual(rows[earlier['id']]['paypal_transfer_status'], 'matched')
        self.assertNotEqual(rows[later['id']]['paypal_transfer_status'], 'matched')
        self.assertTrue(self.ledger.report()['summary']['incomplete'])
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM paypal_funding_matches').fetchone()[0], 0)

    def test_missing_cad_evidence_stays_unresolved_until_later_conversion_without_reimporting_payment(self):
        rows = self.converted_funding_rows()
        first = self.paypal_preview(paypal_csv([rows[0], rows[1], rows[3], rows[4]]))
        group_id = first['groups'][0]['id']
        self.assertEqual(first['groups'][0]['status'], 'unresolved')
        self.commit_all(first)
        bank = self.bank_transaction('2026-11-25', '-15.43')
        self.classify_paypal_transfer(bank)
        self.assertEqual(len(self.ledger.transactions()), 1)
        self.assertTrue(self.ledger.report()['summary']['incomplete'])
        self.commit_all(self.paypal_preview(paypal_csv([rows[2]])))
        self.assertEqual(len(self.ledger.transactions()), 2)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == bank['id'])['paypal_transfer_status'], 'matched')
        self.assertEqual(self.ledger.paypal_problems()['problems'], [])
        self.assertEqual(len(self.ledger.paypal_group(group_id)['rows']), 5)
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 1543)

    def test_later_conversion_evidence_resolves_cutoff_group_without_duplicate(self):
        payment = pp_row('Express Checkout Payment', 'Completed', 'USD', '-12.00')
        first = self.paypal_preview(paypal_csv([payment]))
        group_id = first['groups'][0]['id']
        self.assertEqual(first['groups'][0]['status'], 'resolved')
        self.assertEqual(first['groups'][0]['valuation_status'], 'missing_cad')
        self.commit_all(first)
        self.assertEqual(len(self.ledger.transactions()), 0)
        second = self.paypal_preview(paypal_csv([
            payment,
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-16.41'),
            pp_row('General Currency Conversion', 'Completed', 'USD', '12.00'),
        ]))
        self.assertEqual(second['groups'][0]['id'], group_id)
        self.commit_all(second)
        self.assertEqual(len(self.ledger.transactions()), 1)
        self.assertEqual(self.ledger.transactions()[0]['amount_cents'], -1641)
        self.assertEqual(self.ledger.paypal_problems()['problems'], [])

    def test_conversion_only_followup_keeps_cross_import_row_identity_and_multiline_source(self):
        purchase = pp_row('Express Checkout Payment', 'Completed', 'USD', '-12.00')
        purchase['Item Title'] = 'Fictional first line\nFictional second line'
        first = self.paypal_preview(paypal_csv([purchase]))
        group_id = first['groups'][0]['id']
        self.commit_all(first)
        self.assertEqual(len(self.ledger.transactions()), 0)

        second = self.paypal_preview(paypal_csv([
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-16.20'),
            pp_row('General Currency Conversion', 'Completed', 'USD', '12.00'),
        ]))
        self.assertEqual(second['groups'][0]['id'], group_id)
        self.commit_all(second)
        self.assertEqual(len(self.ledger.transactions()), 1)
        transaction = self.ledger.transactions()[0]
        self.assertEqual((transaction['amount_cents'], transaction['import_id'],
                          transaction['source_row']), (-1620, 1, 2))
        retained = self.ledger.paypal_group(group_id)['rows']
        self.assertEqual([(row['import_id'], row['source_row']) for row in retained],
                         [(1, 2), (2, 2), (2, 3)])
        self.assertEqual(retained[0]['values'][14],
                         'Fictional first line\nFictional second line')

    def test_overlapping_authorization_exports_deduplicate_context_but_retain_raw_rows(self):
        authorization = pp_row(
            'General Authorization', 'Pending', 'CAD', '-10.00',
            date='11/24/2026', time='09:00:00')
        authorization['Transaction ID'] = 'fictional-auth-1'
        void = pp_row(
            'Void of Authorization', 'Reversed', 'CAD', '-10.00',
            date='11/24/2026', time='10:00:00')
        void['Transaction ID'] = 'fictional-auth-1'
        other = pp_row(
            'Other', 'Completed', 'CAD', '-10.00',
            date='11/24/2026', time='10:00:00')
        other['Transaction ID'] = 'fictional-other-1'

        first = self.paypal_preview(paypal_csv([authorization, void, other]))
        self.assertEqual([group['status'] for group in first['groups']],
                         ['resolved', 'resolved'])
        group_id = first['groups'][1]['id']
        self.commit_all(first)

        extra_authorization = pp_row(
            'General Authorization', 'Pending', 'CAD', '-5.00',
            date='11/24/2026', time='12:00:00')
        extra_authorization['Transaction ID'] = 'fictional-auth-2'
        second = self.paypal_preview(paypal_csv([
            authorization, void, other, extra_authorization,
        ]))
        self.commit_all(second)
        detail = self.ledger.paypal_group(group_id)
        self.assertEqual((detail['status'], detail['kind']), ('resolved', 'bookkeeping'))
        self.assertEqual(len(detail['rows']), 4)

    def test_genuine_duplicate_authorizations_remain_ambiguous_after_export_deduplication(self):
        authorization = pp_row(
            'General Authorization', 'Pending', 'CAD', '-10.00',
            date='11/24/2026', time='09:00:00')
        authorization['Transaction ID'] = 'fictional-duplicate-auth'
        void = pp_row(
            'Void of Authorization', 'Reversed', 'CAD', '-10.00',
            date='11/24/2026', time='10:00:00')
        void['Transaction ID'] = 'fictional-duplicate-auth'
        other = pp_row(
            'Other', 'Completed', 'CAD', '-10.00',
            date='11/24/2026', time='10:00:00')
        other['Transaction ID'] = 'fictional-duplicate-other'
        preview = self.paypal_preview(paypal_csv([
            authorization, dict(authorization), void, other,
        ]))
        void_group = next(group for group in preview['groups']
                          if group['time'] == '10:00:00')
        self.assertEqual(void_group['status'], 'unresolved')

    def test_later_cross_timestamp_authorization_resolves_prior_unresolved_group(self):
        void = pp_row(
            'Void of Authorization', 'Reversed', 'CAD', '-10.00',
            date='11/24/2026', time='10:00:00')
        void['Transaction ID'] = 'fictional-late-auth'
        other = pp_row(
            'Other', 'Completed', 'CAD', '-10.00',
            date='11/24/2026', time='10:00:00')
        other['Transaction ID'] = 'fictional-late-other'
        first = self.paypal_preview(paypal_csv([void, other]))
        group_id = first['groups'][0]['id']
        self.assertEqual(first['groups'][0]['status'], 'unresolved')
        self.commit_all(first)

        authorization = pp_row(
            'General Authorization', 'Pending', 'CAD', '-10.00',
            date='11/24/2026', time='09:00:00')
        authorization['Transaction ID'] = 'fictional-late-auth'
        self.commit_all(self.paypal_preview(paypal_csv([authorization])))
        detail = self.ledger.paypal_group(group_id)
        self.assertEqual((detail['status'], detail['kind']), ('resolved', 'bookkeeping'))
        self.assertEqual(self.ledger.paypal_problems()['problems'], [])

    def test_paypal_merchant_rows_are_available_through_categorization_review(self):
        purchase = pp_row('Express Checkout Payment', 'Completed', 'CAD', '-12.00')
        self.commit_all(self.paypal_preview(paypal_csv([purchase])))

        class Adapter:
            model = 'fictional-paypal-review'

            def decide(self, evidence, *, decision):
                if decision == 'type':
                    return {'choice': 'expense'}
                return {'scores': {category: int(category == 'Dining')
                                   for category in CATEGORIES} | {'insufficient': -1}}

        jobs = CategorizationJobs(self.db_path, Adapter())
        self.addCleanup(jobs.close)
        started = jobs.start()
        for _ in range(300):
            result = jobs.job(started['id'])
            if result['status'] != 'running':
                break
            time.sleep(0.01)
        self.assertEqual(result['status'], 'complete')
        groups = jobs.groups()['groups']
        self.assertEqual(len(groups), 1)
        group = groups[0]
        self.assertEqual(group['description'], 'Fictional Cafe')
        jobs.approve('ledger', [{
            'group_id': group['id'], 'revision': group['revision'],
            'kind': 'expense', 'category': 'Dining',
        }], learn=True)

        transaction = self.ledger.transactions()[0]
        self.assertEqual((transaction['description'], transaction['kind'],
                          transaction['category'], transaction['amount_cents']),
                         ('Fictional Cafe', 'expense', 'Dining', -1200))
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM confirmed_category_rules WHERE source="ledger"'
        ).fetchone()[0], 1)
        rule = jobs.rules()['rules'][0]
        correction = jobs.preview_rule(
            'ledger', rule['id'], rule['revision'], 'update_category',
            category='Shopping')
        self.assertEqual(correction['protected_manual'], 1)

    def test_unresolved_problem_persists_and_import_status_uses_account_digest(self):
        source = paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-12.00'),
            pp_row('Other', 'Completed', 'USD', '12.00'),
        ])
        preview = self.paypal_preview(source)
        group = preview['groups'][0]
        self.assertEqual(group['status'], 'unresolved')
        self.commit_all(preview)
        problems = self.ledger.paypal_problems()['problems']
        self.assertEqual(problems[0]['id'], group['id'])
        self.assertEqual(problems[0]['source_rows'], [2, 3])
        detail = self.ledger.paypal_group(group['id'])
        self.assertEqual(len(detail['rows']), 2)
        self.assertEqual(detail['rows'][0]['values'][3], 'Fictional Cafe')
        digest = hashlib.sha256(
            (self.paypal['name'] + '\0' + source).encode()).hexdigest()
        self.assertEqual(self.ledger.import_status(self.paypal['id'], digest), {
            'finalized': True, 'import_id': 1, 'adapter': 'paypal',
            'group_ids': [group['id']],
        })
        self.assertEqual(self.ledger.paypal_group(group['id'])['status'], 'unresolved')

    def test_funding_uses_nearest_date_and_reconsiders_later_classification(self):
        source = paypal_csv([
            pp_row('Bank Deposit to PP Account', 'Completed', 'CAD', '10.00'),
        ])
        preview = self.paypal_preview(source)
        self.commit_all(preview)
        farther = self.bank_transaction('2026-11-26', '-10.00')
        self.classify_paypal_transfer(farther)
        self.assertEqual(self.ledger.transactions()[0]['paypal_transfer_status'], 'matched')
        closer = self.bank_transaction('2026-11-25', '-10.00')
        self.classify_paypal_transfer(closer)
        txs = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(txs[farther['id']]['paypal_transfer_status'], 'pending')
        self.assertEqual(txs[closer['id']]['paypal_transfer_status'], 'matched')
        self.assertGreater(txs[farther['id']]['review_version'], farther['review_version'] + 1)
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 1000)
        group = self.ledger.paypal_group(preview['groups'][0]['id'])
        self.assertEqual(group['funding_status'], 'matched')
        self.assertEqual(group['matched_transaction_ids'], [closer['id']])
        self.assertEqual(group['funding'][0]['matched_transaction_id'], closer['id'])
        self.assertEqual(group['funding'][0]['matched_account'], self.bank['name'])

    def test_farther_arrival_does_not_displace_existing_closest_match(self):
        self.commit_all(self.paypal_preview(paypal_csv([
            pp_row('Bank Deposit to PP Account', 'Completed', 'CAD', '10.00'),
        ])))
        closer = self.bank_transaction('2026-11-25', '-10.00')
        self.classify_paypal_transfer(closer)
        farther = self.bank_transaction('2026-11-26', '-10.00')
        self.classify_paypal_transfer(farther)
        txs = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(txs[closer['id']]['paypal_transfer_status'], 'matched')
        self.assertEqual(txs[farther['id']]['paypal_transfer_status'], 'pending')

    def test_bank_first_import_matches_when_paypal_funding_arrives(self):
        bank = self.bank_transaction('2026-11-25', '-10.00')
        self.classify_paypal_transfer(bank)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == bank['id'])['paypal_transfer_status'], 'pending')
        self.commit_all(self.paypal_preview(paypal_csv([
            pp_row('Bank Deposit to PP Account', 'Completed', 'CAD', '10.00'),
        ])))
        matched = next(row for row in self.ledger.transactions() if row['id'] == bank['id'])
        self.assertEqual(matched['paypal_transfer_status'], 'matched')
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 0)

    def test_bank_and_paypal_purchase_contribute_once_after_match(self):
        bank = self.bank_transaction('2026-11-24', '-10.00')
        self.classify_paypal_transfer(bank)
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 1000)
        self.commit_all(self.paypal_preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-10.00'),
            pp_row('Bank Deposit to PP Account', 'Completed', 'CAD', '10.00'),
        ])))
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 1000)
        self.assertEqual(len(self.ledger.transactions()), 2)
        bank_row = next(row for row in self.ledger.transactions() if row['id'] == bank['id'])
        self.assertEqual(bank_row['paypal_transfer_status'], 'matched')

    def test_date_window_is_inclusive_seven_calendar_days(self):
        self.commit_all(self.paypal_preview(paypal_csv([
            pp_row('Bank Deposit to PP Account', 'Completed', 'CAD', '10.00'),
        ])))
        inside = self.bank_transaction('2026-12-01', '-10.00')
        self.classify_paypal_transfer(inside)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == inside['id'])['paypal_transfer_status'], 'matched')
        outside = self.bank_transaction('2026-12-02', '-10.00')
        self.classify_paypal_transfer(outside)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == outside['id'])['paypal_transfer_status'], 'pending')

    def test_equal_nearest_bank_candidates_remain_unmatched_and_incomplete(self):
        source = paypal_csv([
            pp_row('Bank Deposit to PP Account', 'Completed', 'CAD', '10.00'),
        ])
        self.commit_all(self.paypal_preview(source))
        first = self.bank_transaction('2026-11-23', '-10.00')
        self.classify_paypal_transfer(first)
        second = self.bank_transaction('2026-11-25', '-10.00')
        self.classify_paypal_transfer(second)
        self.assertTrue(all(row['paypal_transfer_status'] == 'pending'
                            for row in self.ledger.transactions()))
        self.assertEqual(len(self.ledger.paypal_problems()['problems']), 1)
        summary = self.ledger.report()['summary']
        self.assertTrue(summary['incomplete'])
        self.assertGreaterEqual(summary['paypal_overlap_count'], 1)
        group_id = self.ledger.db.execute(
            'SELECT id FROM paypal_groups').fetchone()['id']
        detail = self.ledger.paypal_group(group_id)
        self.assertEqual(detail['funding_status'], 'unresolved')
        self.assertEqual(detail['matched_transaction_ids'], [])
        self.assertTrue(all(event['status'] == 'unresolved' for event in detail['funding']))

    def test_paypal_refund_is_posted_month_expense_offset(self):
        source = paypal_csv([
            pp_row('Payment Refund', 'Completed', 'CAD', '5.25', date='11/25/2026'),
        ])
        self.commit_all(self.paypal_preview(source))
        refund = self.ledger.transactions()[0]
        self.assertEqual((refund['date'], refund['amount_cents'], refund['kind']),
                         ('2026-11-25', 525, 'expense'))
        self.assertEqual(self.ledger.report()['summary']['total_cents'], -525)

    def test_paypal_merchant_reuses_confirmed_scoped_category_rule(self):
        core = merchant_matching.core('Fictional Cafe')
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO confirmed_category_rules
                (source,core,account_scope,institution_scope,country_scope,direction_scope,
                 source_type_scope,category,revision,active,matching_version,match_scope)
                VALUES('ledger',?,?,?,?,?,'Express Checkout Payment','Dining',1,1,?,'exact')''',
                (core, self.paypal['name'], 'PayPal', '', 'outflow',
                 merchant_matching.MATCHING_VERSION))
        self.commit_all(self.paypal_preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-5.00'),
        ])))
        purchase = self.ledger.transactions()[0]
        self.assertEqual(purchase['category'], 'Dining')
        self.assertEqual(purchase['classification_status'], 'accepted')
        self.assertIn('confirmed_category_rule', purchase['category_provenance'])

    def test_overlap_preserves_manual_category_decision(self):
        row = pp_row('Express Checkout Payment', 'Completed', 'CAD', '-5.00')
        first = self.paypal_preview(paypal_csv([row]))
        self.commit_all(first)
        purchase = self.ledger.transactions()[0]
        self.ledger.update(purchase['id'], {
            'kind': 'expense', 'category': 'Shopping',
            'irregular': False, 'group_name': '',
        }, expected={key: purchase[key] for key in
                     ('kind', 'category', 'irregular', 'group_name')},
           expected_review_version=purchase['review_version'])
        second = self.paypal_preview(paypal_csv([
            row,
            pp_row('General Card Deposit', 'Completed', 'CAD', '7.00',
                   date='11/25/2026'),
        ]))
        self.commit_all(second)
        self.assertEqual(len(self.ledger.transactions()), 1)
        saved = self.ledger.transactions()[0]
        self.assertEqual(saved['category'], 'Shopping')
        self.assertEqual(self.ledger.db.execute('''SELECT manual_override
            FROM classification_decisions WHERE transaction_id=?''',
            (purchase['id'],)).fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
