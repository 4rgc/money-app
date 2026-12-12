from test_reporting_http import HTTPFixture
from test_paypal_workflow import paypal_csv, pp_row


class InboxHTTPTests(HTTPFixture):
    def post(self, path, payload):
        status, result, _ = self.request('POST', path, payload)
        self.assertEqual(status, 200, result)
        return result

    def import_purchases(self, purchases, name='Fictional PayPal', op='1'):
        account = self.post('/api/accounts', {'name': name,
            'account_type': 'paypal', 'operation_id': op * 32})['account']
        rows = [pp_row('Express Checkout Payment', 'Completed', 'CAD', amount, name=name,
                       date=date, transaction_id=f'fictional-sale-{op}-{index}')
                for index, (name, amount, date) in enumerate(purchases)]
        preview = self.post('/api/preview', {'source': paypal_csv(rows), 'account_id': account['id'],
            'mapping': {'adapter': 'paypal', 'date_format': '%m/%d/%Y'}})
        self.post('/api/commit', {'token': preview['token'],
                                  'selected': list(range(len(preview['groups'])))})

    def inbox(self):
        status, result, _ = self.request('GET', '/api/inbox')
        self.assertEqual(status, 200, result)
        return result

    def test_empty_ledger_has_no_questions(self):
        self.assertEqual(self.inbox()['questions'], [])
        self.assertEqual(self.inbox()['count'], 0)

    def test_questions_sort_by_transactions_settled_then_cad_then_age(self):
        self.import_purchases([
            ('Fictional Pottery', '-10.00', '11/20/2026'), ('Fictional Pottery', '-5.00', '11/22/2026'),
            ('Fictional Cafe', '-30.00', '11/21/2026'), ('Fictional Books', '-30.00', '11/10/2026'),
            ('Fictional Kiosk', '-1.00', '11/05/2026')])
        found = self.inbox()
        self.assertEqual(found['count'], 4)
        self.assertEqual([q['description'] for q in found['questions']],
                         ['Fictional Pottery', 'Fictional Books', 'Fictional Cafe', 'Fictional Kiosk'])
        pottery = found['questions'][0]
        self.assertEqual((pottery['settles_count'], pottery['settles_cents'], pottery['date']),
                         (2, 1500, '2026-11-20'))
        self.assertEqual(pottery['account'], 'Fictional PayPal')

    def test_reading_the_inbox_stores_nothing_and_rejects_filters(self):
        self.import_purchases([('Fictional Cafe', '-30.00', '11/21/2026')])
        before = self.request('GET', '/api/transactions')[1]
        self.inbox()
        self.assertEqual(self.request('GET', '/api/transactions')[1], before)
        self.assertEqual(self.request('GET', '/api/inbox?limit=1')[0], 400)

    def test_a_categorized_purchase_asks_nothing(self):
        self.import_purchases([('Fictional Cafe', '-30.00', '11/21/2026')])
        row = next(r for r in self.request('GET', '/api/transactions')[1])
        self.post('/api/update', {'id': row['id'],
            'expected': {k: row[k] for k in ('kind', 'category', 'irregular', 'group_name')},
            'expected_review_version': row['review_version'],
            'changes': {'kind': 'expense', 'category': 'Dining', 'irregular': False, 'group_name': ''}})
        self.assertEqual(self.inbox()['count'], 0)

    def test_same_description_in_two_paypal_accounts_is_two_questions(self):
        self.import_purchases([('Fictional Cafe', '-30.00', '11/21/2026')])
        self.import_purchases([('Fictional Cafe', '-8.00', '11/22/2026')], 'Fictional PayPal two', '2')
        found = self.inbox()['questions']
        self.assertEqual([(q['account'], q['settles_count']) for q in found],
                         [('Fictional PayPal', 1), ('Fictional PayPal two', 1)])
