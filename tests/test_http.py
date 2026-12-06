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

    def test_transaction_source_returns_only_requested_original_row(self):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin}
        source = ('\ufeffWhen\tMerchant\tValue\tNotes\n'
                  ' 02/03/2026 \t"  Fictional\nshop  "\t +12.50 \t" extra\tcell "\n'
                  '03/03/2026\tUNSELECTED SECRET\t99\tOTHER ROW\n')
        mapping = {'date': 'When', 'description': 'Merchant', 'amount': 'Value',
                   'date_format': '%d/%m/%Y', 'expense_positive': True,
                   'institution': 'Fictional institution'}
        status, body = self.request('POST', '/api/preview', {
            'source': source, 'account': 'Source HTTP', 'mapping': mapping}, headers)
        self.assertEqual(status, 200)
        self.assertEqual(self.request('POST', '/api/commit', {
            'token': json.loads(body)['token'], 'selected': [0]}, headers)[0], 200)
        row = next(row for row in json.loads(self.request('GET', '/api/transactions')[1])
                   if row['account'] == 'Source HTTP')
        path = '/api/transactions/source?id=' + str(row['id'])
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            connection.request('GET', path)
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader('Content-Type'), 'application/json')
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            self.assertEqual(response.getheader('X-Content-Type-Options'), 'nosniff')
            body = response.read()
        finally:
            connection.close()
        self.assertEqual(json.loads(body), {
            'transaction_id': row['id'], 'import_id': row['import_id'], 'account': 'Source HTTP',
            'source_row': 2, 'headers': ['When', 'Merchant', 'Value', 'Notes'],
            'values': [' 02/03/2026 ', '  Fictional\nshop  ', ' +12.50 ', ' extra\tcell '],
            'mapping': mapping,
        })
        self.assertNotIn(b'UNSELECTED SECRET', body)
        self.assertNotIn(b'OTHER ROW', body)
        self.assertEqual(self.request('GET', path, headers={'Host': 'attacker.example'})[0], 403)
        self.assertEqual(self.request('GET', path, headers={'Sec-Fetch-Site': 'cross-site'})[0], 403)
        self.assertEqual(self.request('POST', path, {}, headers)[0], 404)
        self.assertEqual(next(saved for saved in json.loads(self.request('GET', '/api/transactions')[1])
                              if saved['id'] == row['id']), row)

    def test_transaction_source_strict_query_errors(self):
        for query in ('', 'id', 'id=', 'id=0', 'id=-1', 'id=true', 'id=1.0', 'id=1e0',
                      'id=%2B1', 'id=%201', 'id=%EF%BC%91', 'id=9007199254740992',
                      'id=1&id=2', 'id=1&unknown=2', 'unknown=1', 'id=%FF'):
            with self.subTest(query=query):
                status, body = self.request('GET', '/api/transactions/source?' + query)
                self.assertEqual(status, 400)
                self.assertEqual(json.loads(body), {'error': 'Provide one positive safe transaction ID.'})
        status, body = self.request('GET', '/api/transactions/source?id=9007199254740991')
        self.assertEqual((status, json.loads(body)), (404, {'error': 'Transaction not found.'}))

    def test_legacy_transaction_source_unavailable_is_safe(self):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin}
        status, body = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2026-01-01,Legacy,-1\n',
            'account': 'Legacy source HTTP', 'mapping': {}}, headers)
        self.assertEqual(status, 200)
        self.assertEqual(self.request('POST', '/api/commit', {
            'token': json.loads(body)['token'], 'selected': [0]}, headers)[0], 200)
        row = next(row for row in json.loads(self.request('GET', '/api/transactions')[1])
                   if row['account'] == 'Legacy source HTTP')
        with sqlite3.connect(Path(self.temp.name) / 'test.db') as db:
            db.execute('UPDATE imports SET source=? WHERE id=?',
                       ('PRIVATE HEADER\nPRIVATE SOURCE', row['import_id']))
        status, body = self.request('GET', '/api/transactions/source?id=' + str(row['id']))
        self.assertEqual((status, json.loads(body)),
                         (503, {'error': 'Original source evidence is unavailable.'}))
        self.assertNotIn(b'PRIVATE', body)

    def test_categorization_api_is_present_without_merchant_index(self):
        status, payload = self.request('GET', '/api/categorization/info')
        self.assertEqual(status, 200)
        info = json.loads(payload)
        self.assertEqual(set(info['categories']), {
            'Dining', 'Home', 'Health', 'Entertainment', 'Groceries', 'Transportation',
            'Shopping', 'Utilities', 'Other',
        })
        status, payload = self.request('POST', '/api/categorization/start',
            {'source': 'ledger', 'limit': 1},
            {'Content-Type': 'application/json', 'Origin': self.origin})
        self.assertEqual(status, 202)
        job_id = json.loads(payload)['id']
        status, payload = self.request('GET', '/api/categorization/job?id=' + job_id)
        self.assertEqual(status, 200)
        self.assertIn(json.loads(payload)['status'], ('running', 'complete', 'failed'))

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
            'source': 'Date,Description,Amount\n2026-12-01,Food,-15\n2026-12-02,Other,0\n',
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

    def test_report_rejects_invalid_or_repeated_filters(self):
        for query in ('all=maybe', 'pending=', 'month=2026-01&month=2026-02', 'unknown=1', 'all'):
            with self.subTest(query=query):
                self.assertEqual(self.request('GET', '/api/report?' + query)[0], 400)
        self.assertEqual(self.request('GET', '/api/report?month=&all=0&pending=1')[0], 200)

    def test_invalid_transaction_ids_are_rejected_without_updates(self):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin}
        status, body = self.request('POST', '/api/preview', {
            'source': 'Date,Description,Amount\n2025-01-01,Shop,-10\n',
            'account': 'ID test', 'mapping': {}}, headers)
        self.assertEqual(status, 200)
        self.assertEqual(self.request('POST', '/api/commit', {
            'token': json.loads(body)['token'], 'selected': [0]}, headers)[0], 200)
        row = json.loads(self.request('GET', '/api/report?month=2025-01')[1])['transactions'][0]
        expected = self.review_fields(row)
        for invalid in (True, float(row['id']), str(row['id']), 0, -1, 2**63, None, []):
            with self.subTest(invalid=invalid):
                status, _ = self.request('POST', '/api/update', {
                    'id': invalid, 'expected': expected, 'changes': {**expected, 'kind': 'expense'},
                }, headers)
                self.assertEqual(status, 400)
        report = json.loads(self.request('GET', '/api/report?month=2025-01')[1])
        self.assertEqual(report['transactions'], [row])


class StartupTests(unittest.TestCase):
    def test_invalid_category_timeout_has_no_storage_side_effects(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'new-dir' / 'test.db'
            for value in ('0', '-1', '61', 'nan', 'inf'):
                with self.subTest(value=value):
                    result = subprocess.run([
                        sys.executable, '-m', 'money.server', '--category-timeout', value,
                        '--db', str(database),
                    ], capture_output=True, text=True, timeout=5)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn('--category-timeout must be greater than zero', result.stderr)
                    self.assertFalse(database.parent.exists())

    def test_invalid_port_has_no_storage_side_effects(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'new-dir' / 'test.db'
            result = subprocess.run([sys.executable, '-m', 'money.server', '--port', '65536',
                                     '--db', str(database)], capture_output=True, text=True, timeout=5)
            self.assertEqual(result.returncode, 2)
            self.assertIn('--port must be between 0 and 65535', result.stderr)
            self.assertFalse(database.parent.exists())
