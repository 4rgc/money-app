import unittest

from test_paypal_http import PayPalHTTPFixture
from test_paypal_workflow import paypal_csv, pp_row


class NativeCurrencyHTTPTests(PayPalHTTPFixture, unittest.TestCase):
    def test_native_paypal_http_retains_usd_and_reports_missing_cad_separately(self):
        status, created = self.request('POST', '/api/accounts', {
            'name': 'Fictional native HTTP PayPal', 'operation_id': 'a' * 32,
            'account_type': 'paypal'})
        self.assertEqual(status, 200)
        source = paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-16.49',
                   name='Fictional Linden workshop'),
            pp_row('General Card Deposit', 'Completed', 'USD', '16.49'),
        ])
        status, preview = self.request('POST', '/api/preview', {
            'source': source, 'account_id': created['account']['id'],
            'mapping': {'adapter': 'paypal', 'date_format': '%m/%d/%Y'}})
        self.assertEqual(status, 200)
        self.assertEqual(preview['groups'][0]['native_amount_minor'], -1649)
        self.assertEqual(preview['groups'][0]['valuation_status'], 'missing_cad')
        self.assertEqual(self.request('POST', '/api/commit', {
            'token': preview['token'], 'selected': [0]})[0], 200)
        group_id = preview['groups'][0]['id']
        status, group = self.request('GET', f'/api/paypal/groups?id={group_id}')
        self.assertEqual(status, 200)
        self.assertEqual(group['status'], 'resolved')
        self.assertEqual(group['native_purchase']['currency'], 'USD')
        self.assertIsNone(group['amount_cents'])
        self.assertEqual(group['transaction_ids'], [])
        status, problems = self.request('GET', '/api/paypal/problems')
        self.assertEqual(status, 200)
        self.assertEqual(next(p for p in problems['problems'] if p['id'] == group_id)['problem_kind'],
                         'missing_cad_evidence')

    def test_native_bank_http_import_never_invents_a_cad_value_without_a_rate(self):
        status, created = self.request('POST', '/api/accounts', {
            'name': 'Fictional native HTTP card', 'operation_id': 'b' * 32})
        self.assertEqual(status, 200)
        status, preview = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2026-11-24,Fictional native HTTP,-16.49\n',
            'account_id': created['account']['id'], 'mapping': {'currency': 'USD'}})
        self.assertEqual(status, 200)
        self.assertEqual(preview['rows'][0]['amount_minor'], -1649)
        self.assertIsNone(preview['rows'][0]['amount_cents'])
        self.assertEqual(self.request('POST', '/api/commit', {
            'token': preview['token'], 'selected': [0]}), (200, {'imported': 1}))
        status, transactions = self.request('GET', '/api/transactions')
        self.assertEqual(status, 200)
        rows = [row for row in transactions if row['account'] == created['account']['name']]
        self.assertEqual([(r['amount_cents'], r['cad_basis'], r['original_currency'], r['original_amount_minor'])
                          for r in rows], [(0, 'unavailable', 'USD', -1649)])

    def test_historical_source_currency_http_requires_exact_preview_and_confirmation(self):
        status, created = self.request('POST', '/api/accounts', {
            'name': 'Fictional historical HTTP card', 'operation_id': 'c' * 32})
        self.assertEqual(status, 200)
        status, preview = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2026-11-25,Fictional historical HTTP,-16.49\n',
            'account_id': created['account']['id'], 'mapping': {}})
        self.assertEqual(status, 200)
        self.request('POST', '/api/commit', {'token': preview['token'], 'selected': [0]})
        _, transactions = self.request('GET', '/api/transactions')
        transaction = next(row for row in transactions if row['account'] == created['account']['name'])
        data = {'transaction_id': transaction['id'], 'currency': 'USD', 'include_manual': False}
        self.assertEqual(self.request('POST', '/api/currency/source/preview', dict(data, extra=True))[0], 400)
        status, preview = self.request('POST', '/api/currency/source/preview', data)
        self.assertEqual(status, 200)
        self.assertEqual(preview['native_after']['currency'], 'USD')
        self.assertIsNone(preview['cad_value_cents_after'])
        confirmation = dict(data, preview_token=preview['preview_token'],
                            operation_id='d' * 32, confirm=False)
        self.assertEqual(self.request('POST', '/api/currency/source', confirmation)[0], 400)
        confirmation['confirm'] = True
        status, saved = self.request('POST', '/api/currency/source', confirmation)
        self.assertEqual(status, 200)
        self.assertEqual(saved['receipt']['kind'], 'source_currency')
        self.assertEqual(self.request('POST', '/api/currency/source', confirmation)[0], 409)
        status, operation = self.request(
            'GET', '/api/planning/operations?operation_id=' + confirmation['operation_id'])
        self.assertEqual(status, 200)
        self.assertEqual(operation['receipt'], saved['receipt'])
