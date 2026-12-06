from test_reporting_http import HTTPFixture
from test_paypal_workflow import paypal_csv, pp_row


class PayPalCADFundingHTTPTests(HTTPFixture):
    def post(self, path, payload):
        status, result, _ = self.request('POST', path, payload)
        self.assertEqual(status, 200, result)
        return result

    def test_converted_pending_funding_matches_once_in_both_http_import_orders(self):
        for bank_first in (True, False):
            with self.subTest(bank_first=bank_first):
                suffix = 'first' if bank_first else 'last'
                paypal = self.post('/api/accounts', {'name': f'Fictional PayPal {suffix}',
                    'account_type': 'paypal', 'operation_id': ('1' if bank_first else '2') * 32})['account']
                bank = self.post('/api/accounts', {'name': f'Fictional bank {suffix}',
                    'operation_id': ('3' if bank_first else '4') * 32})['account']
                amount, foreign = ('15.43', '11.11') if bank_first else ('31.07', '23.19')
                source = paypal_csv([
                    pp_row('Express Checkout Payment', 'Completed', 'USD', '-' + foreign,
                           name=f'Fictional {suffix} store', transaction_id=f'fictional-sale-{suffix}'),
                    pp_row('General Currency Conversion', 'Completed', 'USD', foreign),
                    pp_row('General Currency Conversion', 'Completed', 'CAD', '-' + amount),
                    pp_row('General Card Deposit', 'Pending', 'CAD', amount),
                    pp_row('General Authorization', 'Completed', 'USD', '-' + foreign,
                           name=f'Fictional {suffix} store', transaction_id=f'fictional-auth-{suffix}'),
                ])
                def import_paypal():
                    preview = self.post('/api/preview', {'source': source, 'account_id': paypal['id'],
                        'mapping': {'adapter': 'paypal', 'date_format': '%m/%d/%Y'}})
                    self.assertEqual(preview['groups'][0]['status'], 'resolved')
                    self.post('/api/commit', {'token': preview['token'], 'selected': [0]})
                    return preview['groups'][0]['id']
                def import_bank():
                    preview = self.post('/api/preview', {'source':
                        f'Date,Description,Amount\n2026-11-25,Fictional bank PayPal {suffix},-{amount}\n',
                        'account_id': bank['id'], 'mapping': {}})
                    self.post('/api/commit', {'token': preview['token'], 'selected': [0]})
                    row = next(row for row in self.request('GET', '/api/transactions')[1]
                               if row['account'] == bank['name'])
                    self.post('/api/update', {'id': row['id'],
                        'expected': {key: row[key] for key in ('kind', 'category', 'irregular', 'group_name')},
                        'expected_review_version': row['review_version'],
                        'changes': {'kind': 'paypal_transfer', 'category': 'Other',
                                    'irregular': False, 'group_name': ''}})
                if bank_first:
                    import_bank()
                    group_id = import_paypal()
                else:
                    group_id = import_paypal()
                    import_bank()
                rows = self.request('GET', '/api/transactions')[1]
                bank_row = next(row for row in rows if row['account'] == bank['name'])
                self.assertEqual(bank_row['paypal_transfer_status'], 'matched')
                merchant = next(row for row in rows if row['account'] == paypal['name'])
                self.assertEqual(merchant['date'], '2026-11-24')
                detail = self.request('GET', f'/api/paypal/groups?id={group_id}')[1]
                self.assertEqual(len(detail['rows']), 5)
                self.assertEqual(len([row for row in rows if row['account'] == paypal['name']]), 1)
                self.assertEqual(self.request('GET', '/api/paypal/problems')[1], {'problems': []})
                replay = self.post('/api/preview', {'source': source, 'account_id': paypal['id'],
                    'mapping': {'adapter': 'paypal', 'date_format': '%m/%d/%Y'}})
                self.assertTrue(replay['already_imported'])
                self.assertEqual(self.request('POST', '/api/commit',
                    {'token': replay['token'], 'selected': [0]})[0], 400)
