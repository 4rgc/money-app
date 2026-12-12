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

    def seed_unreadable(self):
        import sys
        import subprocess
        self.process.terminate()
        self.process.wait(timeout=5)
        env = {'PYTHONPATH': ':'.join(['.', 'tests']), 'PATH': '/usr/bin:/bin'}
        subprocess.run([sys.executable, 'frontend/tests/support/seed_legacy_paypal.py', str(self.path),
                        ], check=True, env=env, capture_output=True)
        self.start_backend()

    def test_unreadable_group_becomes_one_read_only_question_with_plain_rows(self):
        self.seed_unreadable()
        found = self.inbox()
        self.assertEqual(found['count'], 1)
        question = found['questions'][0]
        self.assertEqual((question['kind'], question['title']),
                         ('unreadable', "We couldn't read this PayPal activity"))
        self.assertEqual(question['account'], 'Fictional legacy PayPal')
        self.assertEqual(question['reason'], 'Unsupported legacy authorization combination.')
        self.assertEqual(question['settles_count'], 2)
        self.assertEqual([(r['type'], r['name'], r['amount'], r['currency'], r['status']) for r in question['rows']],
                         [('Express Checkout Payment', 'Fictional Hazel goods', '-13.17', 'CAD', 'Completed'),
                          ('General Authorization', 'Fictional Hazel goods', '-13.17', 'CAD', 'Completed')])
        self.assertTrue(question['id'].startswith('unreadable:'))

    def relabel_group(self, kind, reason):
        import sqlite3
        db = sqlite3.connect(self.path)
        db.execute('UPDATE paypal_groups SET problem_kind=?', (kind,))
        db.execute('UPDATE paypal_group_problems SET reason=?', (reason,))
        db.commit()
        db.close()

    def test_missing_cad_and_funding_ties_are_not_unreadable(self):
        self.seed_unreadable()
        self.relabel_group('missing_cad_evidence', 'Foreign purchase has no CAD value.')
        self.assertEqual(self.inbox()['count'], 0)
        self.relabel_group('conflicting_relationships',
                           'PayPal funding relationships conflict under the nearest-date policy.')
        self.assertEqual(self.inbox()['count'], 0)

    def test_a_group_whose_retained_rows_cannot_be_read_still_asks_once(self):
        import sqlite3
        self.seed_unreadable()
        db = sqlite3.connect(self.path)
        db.execute("UPDATE imports SET source='not a statement'")
        db.commit()
        db.close()
        question = self.inbox()['questions'][0]
        self.assertEqual((question['rows'], question['settles_count']), ([], 2))
