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

    def test_import_review_and_summary_over_http(self):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin}
        status, body = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2026-11-01,Food,-42.25\n', 'account': 'Test', 'mapping': {}}, headers)
        self.assertEqual(status, 200)
        token = json.loads(body)['token']
        self.assertEqual(self.request('POST', '/api/commit', {'token': token, 'selected': [0]}, headers)[0], 200)
        row = json.loads(self.request('GET', '/api/transactions')[1])[0]
        self.assertEqual(self.request('POST', '/api/update', {'id': row['id'], 'changes': {
            'kind': 'expense', 'category': 'Food', 'irregular': False, 'group_name': ''}}, headers)[0], 200)
        summary = json.loads(self.request('GET', '/api/summary?month=2026-11')[1])
        self.assertEqual(summary['total_cents'], 4225)

    def test_static_routes_do_not_expose_files(self):
        self.assertEqual(self.request('GET', '/')[0], 200)
        self.assertEqual(self.request('GET', '/money/ledger.py')[0], 404)
        self.assertEqual(self.request('GET', '/../../etc/passwd')[0], 404)
