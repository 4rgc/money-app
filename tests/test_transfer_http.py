import http.client
import json
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path


class TransferHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.db = Path(cls.temp.name) / 'fictional.sqlite'
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
        cls.origin = f'http://127.0.0.1:{cls.port}'
        cls.process = subprocess.Popen(
            [sys.executable, '-m', 'money.server', '--port', str(cls.port), '--db', str(cls.db)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=.1):
                    break
            except OSError:
                time.sleep(.02)
        else:
            raise RuntimeError('Server did not start')

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.temp.cleanup()

    def setUp(self):
        # Separate process per test DB keeps the HTTP tests independent.
        self.process.terminate()
        self.process.wait(timeout=5)
        self.db = Path(self.temp.name) / f'{self.id().split(".")[-1]}.sqlite'
        self.process = subprocess.Popen(
            [sys.executable, '-m', 'money.server', '--port', str(self.port), '--db', str(self.db)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', self.port), timeout=.1):
                    break
            except OSError:
                time.sleep(.02)

    def tearDown(self):
        self.process.terminate()
        self.process.wait(timeout=5)

    def request(self, method, path, data=None):
        headers = {'Host': f'127.0.0.1:{self.port}'}
        if data is not None:
            headers.update({'Origin': self.origin, 'Content-Type': 'application/json'})
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        conn.request(method, path, json.dumps(data) if data is not None else None, headers)
        response = conn.getresponse()
        result = response.status, response.read()
        conn.close()
        return result

    def import_one(self, account, amount, description):
        status, body = self.request('POST', '/api/preview', {
            'source': f'Date,Description,Amount\n2026-03-01,{description},{amount}\n',
            'account': account, 'mapping': {}})
        self.assertEqual(status, 200, body.decode())
        token = json.loads(body)['token']
        self.assertEqual(self.request('POST', '/api/commit',
                                      {'token': token, 'selected': [0]})[0], 200)

    def test_transfer_list_is_full_transaction_shape_and_update_is_revision_checked(self):
        self.import_one('Checking', '-9.25', 'Fictional movement')
        row = json.loads(self.request('GET', '/api/transactions')[1])[0]
        self.assertIn('review_version', row)
        changes = {'kind': 'transfer', 'category': 'Other',
                   'irregular': False, 'group_name': ''}
        status, body = self.request('POST', '/api/update', {
            'id': row['id'], 'expected': {key: row[key] for key in changes},
            'expected_review_version': row['review_version'], 'changes': changes})
        self.assertEqual(status, 200, body.decode())
        saved = json.loads(body)
        self.assertEqual(saved['review']['kind'], 'expense')
        self.assertEqual(saved['transaction_type'], 'transfer')
        self.assertEqual(saved['transfer_status'], 'unpaired')
        listed = json.loads(self.request('GET', '/api/transfers')[1])
        self.assertEqual(listed[0], json.loads(self.request('GET', '/api/transactions')[1])[0])
        status, _ = self.request('POST', '/api/update', {
            'id': row['id'], 'expected': {key: row[key] for key in changes},
            'expected_review_version': row['review_version'], 'changes': changes})
        self.assertEqual(status, 409)

    def test_update_legacy_compatibility_and_versioned_reclassification(self):
        self.import_one('Unpaired', '-4.00', 'Unpaired movement')
        unpaired = json.loads(self.request('GET', '/api/transactions')[1])[0]
        transfer = {'kind': 'transfer', 'category': 'Other',
                    'irregular': False, 'group_name': ''}
        status, body = self.request('POST', '/api/update', {
            'id': unpaired['id'], 'expected': {key: unpaired[key] for key in transfer},
            'expected_review_version': unpaired['review_version'], 'changes': transfer})
        self.assertEqual(status, 200, body.decode())
        confirmed = json.loads(body)
        status, body = self.request('POST', '/api/update', {
            'id': unpaired['id'],
            'expected': {'kind': 'expense', 'category': 'Other',
                         'irregular': False, 'group_name': ''},
            'changes': {'kind': 'expense', 'category': 'Dining',
                        'irregular': False, 'group_name': ''}})
        self.assertEqual(status, 200, body.decode())
        self.assertEqual(json.loads(body)['transfer_status'], 'unpaired')

        self.import_one('Debit', '-5.00', 'Paired movement')
        self.import_one('Credit', '5.00', 'Paired movement')
        rows = {row['account']: row for row in json.loads(
            self.request('GET', '/api/transactions')[1]) if row['description'] == 'Paired movement'}
        for row in rows.values():
            fields = {'kind': 'transfer', 'category': 'Other',
                      'irregular': False, 'group_name': ''}
            status, body = self.request('POST', '/api/update', {
                'id': row['id'], 'expected': {key: row[key] for key in fields},
                'expected_review_version': row['review_version'], 'changes': fields})
            self.assertEqual(status, 200, body.decode())
        paired = {row['account']: row for row in json.loads(
            self.request('GET', '/api/transactions')[1]) if row['description'] == 'Paired movement'}
        self.assertEqual(paired['Debit']['transfer_status'], 'paired')
        self.assertEqual(paired['Credit']['transfer_status'], 'paired')

        debit = paired['Debit']
        status, body = self.request('POST', '/api/update', {
            'id': debit['id'],
            'expected': {'kind': 'expense', 'category': 'Other',
                         'irregular': False, 'group_name': ''},
            'changes': {'kind': 'expense', 'category': 'Travel',
                        'irregular': False, 'group_name': ''}})
        self.assertEqual(status, 200, body.decode())
        after_legacy = {row['account']: row for row in json.loads(
            self.request('GET', '/api/transactions')[1]) if row['description'] == 'Paired movement'}
        self.assertEqual(after_legacy['Debit']['transfer_status'], 'paired')
        self.assertEqual(after_legacy['Credit']['paired_transaction_id'], debit['id'])

        debit = after_legacy['Debit']
        status, body = self.request('POST', '/api/update', {
            'id': debit['id'],
            'expected': {'kind': 'expense', 'category': 'Travel',
                         'irregular': False, 'group_name': ''},
            'expected_review_version': debit['review_version'],
            'changes': {'kind': 'expense', 'category': 'Dining',
                        'irregular': False, 'group_name': ''}})
        self.assertEqual(status, 200, body.decode())
        after_explicit = {row['account']: row for row in json.loads(
            self.request('GET', '/api/transactions')[1]) if row['description'] == 'Paired movement'}
        self.assertIsNone(after_explicit['Debit']['transfer_status'])
        self.assertEqual(after_explicit['Credit']['transfer_status'], 'unpaired')
        self.assertGreater(after_explicit['Credit']['review_version'],
                           after_legacy['Credit']['review_version'])

        status, _ = self.request('POST', '/api/update', {
            'id': unpaired['id'], 'expected': {'kind': 'income', 'category': 'Other',
                                               'irregular': False, 'group_name': ''},
            'expected_review_version': confirmed['review_version'],
            'changes': transfer})
        self.assertEqual(status, 409)
        status, _ = self.request('POST', '/api/update', {
            'id': unpaired['id'], 'expected': {'kind': 'expense', 'category': 'Dining',
                                               'irregular': False, 'group_name': ''},
            'expected_review_version': 'not-a-version',
            'changes': transfer})
        self.assertEqual(status, 400)

    def test_type_rule_endpoints_are_ledger_scoped_and_revision_bound(self):
        self.import_one('Checking', '-1.00', 'Fictional rule')
        db = sqlite3.connect(self.db)
        cursor = db.execute('''INSERT INTO confirmed_transaction_type_rules
            (description,account_scope,institution_scope,kind,direction_scope)
            VALUES('fictional rule','Checking','','transfer','outflow')''')
        rule_id = cursor.lastrowid
        db.execute('''UPDATE transactions SET type_rule_id=?,type_rule_revision=1,
            type_rule_baseline_kind='expense' ''', (rule_id,))
        db.commit()
        db.close()
        rules = json.loads(self.request('GET', '/api/transaction-type-rules')[1])['rules']
        self.assertEqual(rules[0]['direction_scope'], 'outflow')
        payload = {'rule_id': rule_id, 'revision': 1,
                   'action': 'update_type', 'kind': 'investment'}
        status, response = self.request('POST', '/api/transaction-type-rules/preview', payload)
        self.assertEqual(status, 200, response.decode())
        preview = json.loads(response)
        self.assertEqual(preview['impacts'], {'pending': 0, 'derived': 1, 'protected': 0})
        status, response = self.request('POST', '/api/transaction-type-rules/update',
                                        {**payload, 'preview_token': preview['preview_token']})
        self.assertEqual(status, 200, response.decode())
        self.assertEqual(json.loads(response)['revision'], 2)
        saved = json.loads(self.request('GET', '/api/transactions')[1])[0]
        self.assertEqual(saved['kind'], 'investment')

    def test_type_rule_http_preview_and_update_accept_paypal_transfer(self):
        self.import_one('Checking', '-10.00', 'Fictional PayPal funding')
        db = sqlite3.connect(self.db)
        rule_id = db.execute('''INSERT INTO confirmed_transaction_type_rules
            (description,account_scope,institution_scope,kind,direction_scope)
            VALUES('fictional paypal funding','Checking','','expense','outflow')''').lastrowid
        db.execute('''UPDATE transactions SET type_rule_id=?,type_rule_revision=1,
            type_rule_baseline_kind='expense' ''', (rule_id,))
        db.commit()
        db.close()

        payload = {'rule_id': rule_id, 'revision': 1,
                   'action': 'update_type', 'kind': 'paypal_transfer'}
        status, response = self.request(
            'POST', '/api/transaction-type-rules/preview', payload)
        self.assertEqual(status, 200, response.decode())
        preview = json.loads(response)
        status, response = self.request('POST', '/api/transaction-type-rules/update',
                                        {**payload, 'preview_token': preview['preview_token']})
        self.assertEqual(status, 200, response.decode())
        saved = json.loads(self.request('GET', '/api/transactions')[1])[0]
        self.assertEqual((saved['kind'], saved['transaction_type'],
                          saved['paypal_transfer_status'], saved['category']),
                         ('expense', 'paypal_transfer', 'pending', 'Other'))


if __name__ == '__main__':
    unittest.main()
