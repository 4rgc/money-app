import csv
import hashlib
import http.client
import io
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from money.paypal import HEADERS


def statement():
    row = dict(zip(HEADERS, [
        '11/24/2026', '10:00:00', 'PST', 'Fictional Shop',
        'Express Checkout Payment', 'Completed', 'CAD', '-4.50', '0', '-4.50',
        '', '', '', 'fictional-transaction', '',
    ]))
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=HEADERS)
    writer.writeheader()
    writer.writerow(row)
    return output.getvalue()


class PayPalHTTPFixture:
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
        cls.origin = f'http://127.0.0.1:{cls.port}'
        cls.process = subprocess.Popen([
            sys.executable, '-m', 'money.server', '--port', str(cls.port),
            '--db', str(Path(cls.tmp.name) / 'fictional-paypal-http.sqlite'),
        ], stdout=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=.1):
                    return
            except OSError:
                time.sleep(.02)
        cls.process.terminate()
        cls.process.wait(timeout=5)
        raise RuntimeError('Fictional PayPal server failed to start.')

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.tmp.cleanup()

    def request(self, method, path, data=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            headers = {}
            body = None
            if data is not None:
                headers = {'Origin': self.origin, 'Content-Type': 'application/json'}
                body = json.dumps(data)
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()


class PayPalHTTPTests(PayPalHTTPFixture, unittest.TestCase):
    def test_paypal_account_preview_commit_status_and_group_source(self):
        source = statement()
        account_status, created = self.request('POST', '/api/accounts', {
            'name': 'Fictional PayPal HTTP', 'operation_id': '1' * 32,
            'account_type': 'paypal',
        })
        self.assertEqual(account_status, 200)
        account = created['account']
        self.assertEqual(account['account_type'], 'paypal')
        preview_status, preview = self.request('POST', '/api/preview', {
            'source': source, 'account_id': account['id'],
            'mapping': {'adapter': 'paypal', 'date_format': '%m/%d/%Y'},
        })
        self.assertEqual(preview_status, 200)
        self.assertEqual(preview['adapter'], 'paypal')
        group_id = preview['groups'][0]['id']
        commit_status, committed = self.request('POST', '/api/commit', {
            'token': preview['token'], 'selected': [0],
        })
        self.assertEqual(commit_status, 200)
        self.assertEqual(committed['group_ids'], [group_id])
        digest = hashlib.sha256((account['name'] + '\0' + source).encode()).hexdigest()
        status, recovery = self.request(
            'GET', f'/api/imports/status?account_id={account["id"]}&digest={digest}')
        self.assertEqual(status, 200)
        self.assertEqual(recovery, {
            'finalized': True, 'import_id': 1, 'adapter': 'paypal', 'group_ids': [group_id],
        })
        detail_status, detail = self.request('GET', f'/api/paypal/groups?id={group_id}')
        self.assertEqual(detail_status, 200)
        self.assertEqual(detail['id'], group_id)
        self.assertEqual(detail['rows'][0]['headers'], list(HEADERS))
        self.assertEqual(detail['rows'][0]['values'][3], 'Fictional Shop')
        self.assertEqual(self.request('GET', '/api/paypal/problems'), (200, {'problems': []}))

    def test_paypal_account_creation_operation_binds_account_type(self):
        self.assertEqual(self.request('POST', '/api/accounts', {
            'name': 'Bound fictional account', 'operation_id': '2' * 32,
            'account_type': 'paypal',
        })[0], 200)
        status, conflict = self.request('POST', '/api/accounts', {
            'name': 'Bound fictional account', 'operation_id': '2' * 32,
            'account_type': 'regular',
        })
        self.assertEqual(status, 409)
        self.assertIn('different request', conflict['error'])

    def test_unresolved_problem_endpoints_are_read_only_and_return_contract(self):
        source = io.StringIO()
        writer = csv.DictWriter(source, fieldnames=HEADERS)
        writer.writeheader()
        writer.writerow(dict(zip(HEADERS, [
            '11/24/2026', '10:00:00', 'PST', 'Fictional Unknown',
            'Other', 'Completed', 'CAD', '-4.50', '0', '-4.50',
            '', '', '', 'fictional-unknown', '',
        ])))
        account_status, created = self.request('POST', '/api/accounts', {
            'name': 'Fictional Problem Account', 'operation_id': '3' * 32,
            'account_type': 'paypal',
        })
        self.assertEqual(account_status, 200)
        status, preview = self.request('POST', '/api/preview', {
            'source': source.getvalue(), 'account_id': created['account']['id'],
            'mapping': {'adapter': 'paypal', 'date_format': '%m/%d/%Y'},
        })
        self.assertEqual(status, 200)
        group_id = preview['groups'][0]['id']
        self.request('POST', '/api/commit', {'token': preview['token'], 'selected': [0]})
        status, listed = self.request('GET', '/api/paypal/problems')
        self.assertEqual(status, 200)
        problem = next(item for item in listed['problems'] if item['id'] == group_id)
        self.assertEqual(set(problem), {
            'id', 'revision', 'reason', 'summary', 'account', 'date', 'source_rows', 'problem_kind', 'condition',
        })
        status, detail = self.request('GET', f'/api/paypal/groups?id={group_id}')
        self.assertEqual(status, 200)
        self.assertEqual(set(detail), {
            'id', 'revision', 'status', 'kind', 'reason', 'summary', 'account', 'date',
            'time', 'timezone', 'amount_cents', 'transaction_ids', 'funding',
            'funding_status', 'matched_transaction_ids', 'source_rows', 'rows', 'problem_kind', 'interpretation_version',
        })
        self.assertEqual(detail['status'], 'unresolved')
        self.assertEqual(detail['problem_kind'], 'unsupported_lifecycle')


if __name__ == '__main__':
    unittest.main()
