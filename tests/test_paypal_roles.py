import itertools
import unittest

from money.paypal import parse
from test_paypal_workflow import paypal_csv, pp_row


class PayPalRoleTests(unittest.TestCase):
    def group(self, rows):
        parsed = parse(paypal_csv(rows))
        self.assertEqual(len(parsed['groups']), 1)
        group = parsed['groups'][0]
        self.assertEqual(group['evidence'], list(range(2, len(rows) + 2)))
        self.assertEqual(len(group['rows']), len(rows))
        return group

    def test_refund_and_completed_card_withdrawal_are_independent_economic_roles(self):
        for withdrawal, cents in (('-17.31', -1731), ('-8.20', -820)):
            rows = [
                pp_row('Payment Refund', 'Completed', 'CAD', '17.31', name='Fictional Pine refund',
                       transaction_id='fictional-refund-role'),
                pp_row('General Card Withdrawal', 'Completed', 'CAD', withdrawal, name='Fictional card movement',
                       transaction_id='fictional-withdrawal-role'),
            ]
            for ordered in itertools.permutations(rows):
                with self.subTest(withdrawal=withdrawal, first=ordered[0]['Type']):
                    group = self.group(ordered)
                    self.assertEqual(group['status'], 'resolved')
                    self.assertEqual(group['kind'], 'refund')
                    self.assertEqual(group['amount_cents'], 1731)
                    self.assertEqual([(event['kind'], event['amount_cents']) for event in group['events']],
                                     [('refund', 1731), ('funding', cents)])
                    self.assertTrue(group['events'][1]['settlement_eligible'])

    def test_completed_authorization_can_accompany_a_purchase_with_different_role_ids(self):
        for status in ('Pending', 'Completed'):
            rows = [
                pp_row('Express Checkout Payment', 'Completed', 'CAD', '-28.41',
                       name='Fictional Fir studio', transaction_id='fictional-sale-role'),
                pp_row('General Authorization', status, 'CAD', '-28.41',
                       name='Fictional Fir studio', transaction_id='fictional-hold-role'),
                pp_row('General Card Deposit', 'Pending', 'CAD', '28.41',
                       name='Fictional funding issuer', transaction_id='fictional-funding-role'),
            ]
            for ordered in itertools.permutations(rows):
                group = self.group(ordered)
                self.assertEqual(group['status'], 'resolved', group['reason'])
                self.assertEqual(group['amount_cents'], -2841)
                self.assertEqual(sum(event['kind'] == 'purchase' for event in group['events']), 1)
                self.assertEqual(sum(event['kind'] == 'bookkeeping' for event in group['events']), 1)
                self.assertEqual({number for event in group['events'] for number in event['evidence']},
                                 set(group['evidence']))

    def test_converted_purchase_authorization_uses_source_currency_not_guessed_cad(self):
        rows = [
            pp_row('PreApproved Payment Bill User Payment', 'Completed', 'JPY', '-2183',
                   name='Fictional Cedar works', transaction_id='fictional-foreign-sale'),
            pp_row('General Currency Conversion', 'Completed', 'JPY', '2183',
                   name='Fictional conversion', transaction_id='fictional-foreign-leg'),
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-20.39',
                   name='Fictional conversion', transaction_id='fictional-cad-leg'),
            pp_row('General Authorization', 'Completed', 'JPY', '-2183',
                   name='Fictional Cedar works', transaction_id='fictional-foreign-hold'),
        ]
        for ordered in itertools.permutations(rows):
            group = self.group(ordered)
            self.assertEqual(group['status'], 'resolved', group['reason'])
            self.assertEqual(group['amount_cents'], -2039)
            self.assertEqual(sum(event['kind'] == 'purchase' for event in group['events']), 1)

    def adjusted_authorization_rows(self, authorization='-16.52'):
        return [
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-23.87',
                   name='Fictional Juniper travel', transaction_id='fictional-final-sale'),
            pp_row('General Authorization', 'Completed', 'CAD', authorization,
                   name='Fictional Juniper travel', transaction_id='fictional-initial-hold'),
            pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '23.87',
                   name='Fictional issuer', transaction_id='fictional-final-funding'),
        ]

    def test_final_cad_purchase_and_funding_can_differ_from_completed_authorization(self):
        for amount in ('-16.52', '-31.06'):
            for funding_status in ('Pending', 'Completed'):
                for funding_type in ('Bank Deposit to PP Account', 'General Card Deposit'):
                    rows = self.adjusted_authorization_rows(amount)
                    rows[-1].update(Status=funding_status, Type=funding_type)
                    for ordered in itertools.permutations(rows):
                        with self.subTest(amount=amount, funding_status=funding_status,
                                          funding_type=funding_type):
                            group = self.group(ordered)
                            self.assertEqual(group['status'], 'resolved', group['reason'])
                            self.assertEqual(group['amount_cents'], -2387)
                            self.assertEqual(
                                [(event['kind'], event['amount_cents']) for event in group['events']],
                                [('purchase', -2387), ('funding', 2387), ('bookkeeping', None)])
                            self.assertEqual(
                                {n for event in group['events'] for n in event['evidence']},
                                set(group['evidence']))

    def test_changed_authorization_requires_unique_completed_cad_merchant_and_exact_funding(self):
        variants = []
        variants.append(self.adjusted_authorization_rows()[:-1])
        for changes in (
                {'Name': ''}, {'Name': 'Fictional different merchant'},
                {'Currency': 'USD'}, {'Status': 'Pending'}, {'Status': 'Denied'},
                {'Amount': '16.52', 'Total': '16.52'}):
            rows = self.adjusted_authorization_rows()
            rows[1].update(changes)
            variants.append(rows)
        for changes in (
                {'Amount': '23.86', 'Total': '23.86'},
                {'Currency': 'USD'}, {'Status': 'Denied'},
                {'Type': 'General Card Withdrawal', 'Amount': '-23.87', 'Total': '-23.87'}):
            rows = self.adjusted_authorization_rows()
            rows[-1].update(changes)
            variants.append(rows)
        for index in (0, 1, 2):
            rows = self.adjusted_authorization_rows()
            rows.append(dict(rows[index], **{'Transaction ID': 'fictional-competing-row'}))
            variants.append(rows)
        rows = self.adjusted_authorization_rows()
        rows.append(pp_row('Unknown bookkeeping', 'Completed', 'CAD', '0'))
        variants.append(rows)
        for index, rows in enumerate(variants):
            for ordered in (rows, list(reversed(rows))):
                with self.subTest(variant=index):
                    group = self.group(ordered)
                    self.assertEqual(group['status'], 'unresolved')
                    self.assertEqual(group['events'], [])

    def test_authorization_conflicts_and_unknown_evidence_are_not_globally_ignored(self):
        payment = pp_row('Express Checkout Payment', 'Completed', 'CAD', '-28.41',
                         name='Fictional Fir studio', transaction_id='fictional-sale')
        for changes in ({'Total': '-28.40', 'Amount': '-28.40'}, {'Currency': 'USD'},
                        {'Name': 'Fictional other merchant'}, {'Status': 'Denied'},
                        {'Total': '28.41', 'Amount': '28.41'}, {'Type': 'Unknown bookkeeping'}):
            authorization = pp_row('General Authorization', 'Completed', 'CAD', '-28.41',
                                   name='Fictional Fir studio', transaction_id='fictional-hold')
            authorization.update(changes)
            group = self.group([payment, authorization])
            self.assertEqual(group['status'], 'unresolved')
            self.assertEqual(group['events'], [])

    def test_foreign_only_purchase_and_funding_never_invent_a_cad_cost(self):
        group = self.group([
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-23.19'),
            pp_row('General Card Deposit', 'Completed', 'USD', '23.19'),
            pp_row('General Authorization', 'Completed', 'USD', '-23.19'),
        ])
        self.assertEqual(group['status'], 'resolved')
        self.assertIsNone(group['amount_cents'])
        self.assertEqual(group['native_currency'], 'USD')
        self.assertEqual(group['valuation_status'], 'missing_cad')

    def test_pending_cad_funding_uses_derived_cad_cost_not_raw_foreign_units(self):
        rows = [
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-11.11',
                   name='Fictional Maple atelier', transaction_id='fictional-foreign-event'),
            pp_row('General Currency Conversion', 'Completed', 'USD', '11.11',
                   transaction_id='fictional-usd-conversion'),
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-15.43',
                   transaction_id='fictional-cad-conversion'),
            pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '15.43',
                   transaction_id='fictional-pending-funding'),
        ]
        group = self.group(rows)
        self.assertEqual(group['status'], 'resolved')
        funding = next(event for event in group['events'] if event['kind'] == 'funding')
        self.assertTrue(funding['settlement_eligible'])
        self.assertEqual(funding['amount_cents'], 1543)
        rows[-1]['Amount'] = rows[-1]['Total'] = '11.11'
        conflict = self.group(rows)
        self.assertEqual(conflict['status'], 'unresolved')
        self.assertEqual(conflict['events'], [])

    def test_foreign_purchase_can_have_an_exact_evidenced_cad_authorization_without_guessing_rates(self):
        rows = [
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-11.11',
                   name='Fictional Maple atelier', transaction_id='fictional-usd-event'),
            pp_row('General Currency Conversion', 'Completed', 'USD', '11.11'),
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-15.43'),
            pp_row('General Authorization', 'Completed', 'CAD', '-15.43',
                   name='Fictional Maple atelier', transaction_id='fictional-cad-hold'),
        ]
        group = self.group(rows)
        self.assertEqual(group['status'], 'resolved', group['reason'])
        self.assertEqual(group['amount_cents'], -1543)
        rows[-1]['Amount'] = rows[-1]['Total'] = '-15.42'
        self.assertEqual(self.group(rows)['status'], 'unresolved')
        rows[-1]['Amount'] = rows[-1]['Total'] = '-15.43'
        no_conversion = self.group([rows[0], rows[-1]])
        self.assertEqual(no_conversion['status'], 'unresolved')
        self.assertEqual(no_conversion['problem_kind'], 'missing_cad_evidence')
