import http.client
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path


class HTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            cls.port = s.getsockname()[1]
        cls.origin = f'http://127.0.0.1:{cls.port}'
        cls.process = subprocess.Popen([sys.executable, '-m', 'money.server', '--port', str(cls.port),
            '--db', str(Path(cls.temp.name) / 'test.db')], stdout=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=.1):
                    return
            except OSError:
                time.sleep(.02)
        cls.process.terminate()
        raise RuntimeError('Server did not start')

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.temp.cleanup()

    def request(self, method, path, data=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        body = json.dumps(data) if data is not None else None
        connection.request(method, path, body, headers or {})
        response = connection.getresponse()
        status, payload = response.status, response.read()
        connection.close()
        return status, payload

    def test_cross_origin_and_invalid_host_rejected(self):
        status, _ = self.request('POST', '/api/preview', {},
            {'Content-Type': 'application/json', 'Origin': 'https://attacker.example'})
        self.assertEqual(status, 403)
        self.assertEqual(self.request('GET', '/api/transactions', headers={'Host': 'attacker.example'})[0], 403)
        self.assertEqual(self.request('GET', '/api/transactions', headers={'Sec-Fetch-Site': 'cross-site'})[0], 403)

    @staticmethod
    def review_fields(row):
        return dict(kind=row['kind'], category=row['category'], irregular=bool(row['irregular']),
                    group_name=row['group_name'])

    def test_import_review_and_summary_over_http(self):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin}
        status, body = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2026-11-01,Food,-42.25\n', 'account': 'Test', 'mapping': {}}, headers)
        self.assertEqual(status, 200)
        token = json.loads(body)['token']
        self.assertEqual(self.request('POST', '/api/commit', {'token': token, 'selected': [0]}, headers)[0], 200)
        row = json.loads(self.request('GET', '/api/transactions')[1])[0]
        self.assertEqual(self.request('POST', '/api/update', {'id': row['id'], 'expected': self.review_fields(row), 'changes': {
            'kind': 'expense', 'category': 'Food', 'irregular': False, 'group_name': ''}}, headers)[0], 200)
        summary = json.loads(self.request('GET', '/api/summary?month=2026-11')[1])
        self.assertEqual(summary['total_cents'], 4225)

    def test_static_routes_do_not_expose_files(self):
        self.assertEqual(self.request('GET', '/')[0], 200)
        self.assertEqual(self.request('GET', '/money/ledger.py')[0], 404)
        self.assertEqual(self.request('GET', '/../../etc/passwd')[0], 404)

    def test_stalled_body_does_not_block_following_requests(self):
        with socket.create_connection(('127.0.0.1', self.port), timeout=4) as stalled:
            stalled.sendall((
                f'POST /api/preview HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\n'
                f'Origin: {self.origin}\r\nContent-Type: application/json\r\n'
                'Content-Length: 20\r\n\r\n{'
            ).encode())
            self.assertEqual(stalled.recv(1), b'')
        self.assertEqual(self.request('GET', '/')[0], 200)

    def test_report_month_and_pending_filter_keep_summary_consistent(self):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin}
        status, body = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2026-12-01,Food,-15\n2026-12-02,Other,-5\n',
            'account': 'Report test', 'mapping': {}}, headers)
        self.assertEqual(status, 200)
        token = json.loads(body)['token']
        self.assertEqual(self.request('POST', '/api/commit', {'token': token, 'selected': [0, 1]}, headers)[0], 200)
        rows = json.loads(self.request('GET', '/api/report?month=2026-12')[1])['transactions']
        expense = next(row for row in rows if row['description'] == 'Food')
        self.assertEqual(self.request('POST', '/api/update', {'id': expense['id'], 'expected': self.review_fields(expense), 'changes': {
            'kind': 'expense', 'category': 'Food', 'irregular': True, 'group_name': 'Trip'}}, headers)[0], 200)
        report = json.loads(self.request('GET', '/api/report?month=2026-12&all=1&pending=1')[1])
        self.assertEqual(report['summary']['total_cents'], 1500)
        self.assertEqual(report['summary']['unreviewed_count'], 1)
        self.assertEqual([row['description'] for row in report['transactions']], ['Other'])

    def test_stale_review_cannot_overwrite_newer_classification(self):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin}
        status, body = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2026-10-01,Shop,-50\n',
            'account': 'Conflict test', 'mapping': {}}, headers)
        self.assertEqual(status, 200)
        token = json.loads(body)['token']
        self.assertEqual(self.request('POST', '/api/commit', {'token': token, 'selected': [0]}, headers)[0], 200)
        report = json.loads(self.request('GET', '/api/report?month=2026-10')[1])
        row = report['transactions'][0]
        baseline = self.review_fields(row)
        update = {'id': row['id'], 'expected': baseline}
        saved = {**baseline, 'kind': 'expense', 'category': 'Food'}
        self.assertEqual(self.request('POST', '/api/update', {**update, 'changes': saved}, headers)[0], 200)
        stale = {**baseline, 'group_name': 'Trip'}
        self.assertEqual(self.request('POST', '/api/update', {**update, 'changes': stale}, headers)[0], 409)
        self.assertEqual(self.request('POST', '/api/update', {'id': row['id'], 'changes': stale}, headers)[0], 400)
        report = json.loads(self.request('GET', '/api/report?month=2026-10')[1])
        self.assertEqual(report['summary']['categories'], {'Food': 5000})
        self.assertEqual(self.review_fields(report['transactions'][0]), saved)
