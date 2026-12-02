import http.client
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest


class HTTPFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/tmp/opencode')
        self.path = Path(self.temp.name) / 'fictional-http.sqlite'
        self.workspace = None
        self.start_backend()

    def start_backend(self):
        self.process = subprocess.Popen([sys.executable, '-m', 'money.server', '--port', '0',
                                         '--db', str(self.path)], stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, text=True)
        line = self.process.stdout.readline()
        match = re.search(r'http://127.0.0.1:([0-9]+)', line)
        if not match:
            self.process.terminate()
            self.process.wait(timeout=5)
            raise RuntimeError('Fictional HTTP server did not start.')
        self.port = int(match.group(1))
        self.origin = f'http://127.0.0.1:{self.port}'

    def restart_backend(self):
        self.process.terminate()
        self.process.wait(timeout=5)
        self.process.stdout.close()
        self.process.stderr.close()
        self.start_backend()

    def tearDown(self):
        self.process.terminate()
        self.process.wait(timeout=5)
        self.process.stdout.close()
        self.process.stderr.close()
        self.temp.cleanup()

    def request(self, method, path, data=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        default = {'Origin': self.origin, 'Content-Type': 'application/json'} if data is not None else {}
        if self.workspace is not None:
            default['X-Money-Workspace'] = self.workspace
        try:
            connection.request(method, path, json.dumps(data) if data is not None else None,
                               default if headers is None else headers)
            response = connection.getresponse()
            content = response.read()
            value = json.loads(content) if response.getheader('Content-Type') == 'application/json' else content
            return response.status, value, dict(response.getheaders())
        finally:
            connection.close()

    def add(self, when='2026-11-01', amount='-10.01', account='Fictional HTTP card'):
        status, preview, _ = self.request('POST', '/api/preview', {
            'source': f'Date,Description,Amount\n{when},Fictional cafe,{amount}\n',
            'account': account, 'mapping': {}})
        self.assertEqual(status, 200)
        self.assertEqual(self.request('POST', '/api/commit', {'token': preview['token'], 'selected': [0]})[0], 200)
        rows = self.request('GET', '/api/transactions')[1]
        return max(rows, key=lambda row: row['id'])


class ReportingHTTPTests(HTTPFixture):
    def test_dashboard_drilldown_budget_receipt_and_security(self):
        row = self.add()
        status, dashboard, headers = self.request('GET', '/api/dashboard?month=2026-11&all=1&basis=actual')
        self.assertEqual(status, 200)
        self.assertEqual(dashboard['total_cents'], 1001)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        status, details, _ = self.request('GET', '/api/dashboard/transactions?month=2026-11&regularity=all'
                                         '&snapshot_id=' + dashboard['snapshot_id'])
        self.assertEqual(status, 200)
        self.assertEqual(details['items'][0]['transaction_id'], row['id'])
        self.assertEqual(details['total_cents'], dashboard['total_cents'])
        payload = {'month': '2027-01', 'expected_revision': 0, 'operation_id': '1' * 32,
                   'planned_income_cents': 650000, 'category_targets': {'Dining': 50000}}
        status, saved, _ = self.request('POST', '/api/budgets', payload)
        self.assertEqual(status, 200)
        self.assertEqual(saved['result']['planned_capacity_cents'], 600000)
        self.assertEqual(saved['receipt']['result'], saved['result'])
        self.assertEqual(self.request('GET', '/api/planning/operations?operation_id=' + '1' * 32)[1],
                         {'status': 'saved', 'receipt': saved['receipt']})
        self.assertEqual(self.request('POST', '/api/budgets', payload)[0], 409)
        read = self.request('GET', '/api/budgets?month=2027-01&basis=actual')[1]
        self.assertEqual({key: read[key] for key in saved['result']}, saved['result'])
        self.assertEqual(read['comparison']['targeted_spending_cents'], 0)
        self.assertEqual(self.request('POST', '/api/budgets', dict(payload, operation_id='2' * 32),
            headers={'Origin': 'https://outside.invalid', 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.request('GET', '/api/dashboard?month=2026-11&month=2026-10')[0], 400)
        self.assertEqual(self.request('GET', '/api/dashboard?month=2026-11&basis=forecast')[0], 400)
        self.assertEqual(self.request('GET', '/api/dashboard')[0], 400)
        self.assertEqual(self.request('GET', '/api/plans/groups?unknown=1')[0], 400)
        self.assertEqual(self.request('GET', '/api/recurring?month=2026-11')[1]['bills'], [])

    def test_group_recurring_and_reimbursement_public_readback(self):
        original = self.add('2026-07-31', '-120.01')
        changes = {'kind': 'expense', 'category': 'Dining', 'irregular': False, 'group_name': ''}
        self.assertEqual(self.request('POST', '/api/update', {'id': original['id'], 'changes': changes,
            'expected': {key: original[key] for key in changes},
            'expected_review_version': original['review_version']})[0], 200)
        recurring = {'id': None, 'expected_revision': 0, 'operation_id': 'a' * 32,
                     'name': 'Fictional subscription', 'section': 'subscription', 'cadence': 'yearly',
                     'amount_cents': 12001, 'anchor_date': '2026-07-31', 'category': 'Dining',
                     'status': 'active', 'transaction_ids': [original['id']]}
        status, saved, _ = self.request('POST', '/api/recurring', recurring)
        self.assertEqual(status, 200)
        read = self.request('GET', '/api/recurring?month=2027-07')[1]
        self.assertEqual(read['subscriptions'][0], saved['result'])
        self.assertEqual(read['upcoming_estimates'][0]['status'], 'estimate')
        group = {'id': None, 'expected_revision': 0, 'operation_id': 'b' * 32,
                 'name': 'Fictional future trip', 'start_year': 2027, 'planned_cents': 120000, 'complete': False}
        status, saved, _ = self.request('POST', '/api/plans/groups', group)
        self.assertEqual(status, 200)
        self.assertEqual(self.request('GET', '/api/plans/groups')[1], {'groups': [saved['result']]})
        incoming = self.add('2026-08-01', '20.00')
        refund = {'incoming_transaction_id': incoming['id'], 'expected_review_version': incoming['review_version'],
                  'expected_revision': 0, 'operation_id': 'c' * 32, 'remainder_kind': 'income',
                  'allocations': [{'expense_transaction_id': original['id'],
                                   'expected_review_version': original['review_version'] + 1,
                                   'amount_cents': 2000}]}
        status, saved, _ = self.request('POST', '/api/reimbursements', refund)
        self.assertEqual(status, 200)
        self.assertEqual(self.request('GET', '/api/reimbursements?incoming_transaction_id='
                                     + str(incoming['id']))[1]['reimbursements'][0]['revision'], 1)
        self.assertEqual(self.request('GET', '/api/dashboard?month=2026-07&basis=prorated')[1]['total_cents'], 834)
