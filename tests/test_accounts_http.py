import http.client
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path


class AccountHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
        cls.origin = f'http://127.0.0.1:{cls.port}'
        cls.process = subprocess.Popen([
            sys.executable, '-m', 'money.server', '--port', str(cls.port),
            '--db', str(Path(cls.tmp.name) / 'fictional-accounts.sqlite'),
        ], stdout=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=.1):
                    return
            except OSError:
                time.sleep(.02)
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.tmp.cleanup()
        raise RuntimeError('Fictional account server did not start.')

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.tmp.cleanup()

    def request(self, method, path, data=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            default_headers = {'Origin': self.origin, 'Content-Type': 'application/json'} if data is not None else {}
            connection.request(method, path, json.dumps(data) if data is not None else None,
                               default_headers if headers is None else headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read()), dict(response.getheaders())
        finally:
            connection.close()

    def test_creation_listing_receipt_existing_conflict_and_id_import_contract(self):
        token = '1' * 32
        status, created, headers = self.request('POST', '/api/accounts',
                                               {'name': 'HTTP Fictional Card', 'operation_id': token})
        self.assertEqual(status, 200)
        self.assertEqual(created['status'], 'created')
        self.assertEqual(created['operation_id'], token)
        account = created['account']
        self.assertEqual(set(account), {'id', 'name', 'account_type'})
        self.assertEqual(account['account_type'], 'regular')
        self.assertIs(type(account['id']), int)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertEqual(self.request('GET', '/api/accounts/creation?operation_id=' + token)[:2],
                         (200, {'operation_id': token, 'account': account}))
        self.assertEqual(self.request('POST', '/api/accounts',
                                     {'name': 'HTTP Fictional Card', 'operation_id': token})[:2],
                         (200, created))
        status, duplicate, _ = self.request('POST', '/api/accounts', {
            'name': 'HTTP Fictional Card', 'operation_id': '2' * 32})
        self.assertEqual((status, duplicate),
                         (200, {'status': 'exists', 'account': account, 'operation_id': None}))
        self.assertEqual(self.request('GET', '/api/accounts/creation?operation_id=' + '2' * 32)[:2],
                         (200, {'operation_id': '2' * 32, 'account': None}))
        self.assertEqual(self.request('GET', '/api/accounts/creation?operation_id=' + '3' * 32)[:2],
                         (200, {'operation_id': '3' * 32, 'account': None}))
        self.assertEqual(self.request('POST', '/api/accounts',
                                     {'name': 'Different', 'operation_id': token})[0], 409)
        source = 'Date,Description,Amount\n2026-01-01,PRIVATE FICTIONAL PURCHASE,-1.23\n'
        status, preview, _ = self.request('POST', '/api/preview',
                                          {'source': source, 'account_id': account['id'], 'mapping': {}})
        self.assertEqual(status, 200)
        self.assertEqual(set(preview), {'token', 'rows', 'already_imported', 'covers'})
        self.assertEqual(preview['rows'][0]['account'], account['name'])
        self.assertEqual(self.request('POST', '/api/commit',
                                     {'token': preview['token'], 'selected': [0]})[:2],
                         (200, {'imported': 1}))
        status, listing, headers = self.request('GET', '/api/accounts')
        self.assertEqual(status, 200)
        self.assertEqual(set(listing), {'accounts'})
        self.assertIn(account, listing['accounts'])
        self.assertTrue(all(set(item) == {'id', 'name', 'account_type'}
                            for item in listing['accounts']))
        self.assertNotIn('PRIVATE FICTIONAL PURCHASE', json.dumps(listing))
        self.assertEqual(headers['Cache-Control'], 'no-store')
        status, replay, _ = self.request('POST', '/api/preview',
                                        {'source': source, 'account': account['name'], 'mapping': {}})
        self.assertEqual(status, 200)
        self.assertTrue(replay['already_imported'])
        self.assertEqual(self.request('POST', '/api/commit',
                                     {'token': replay['token'], 'selected': [0]})[0], 400)

    def test_lost_creation_reply_reconciles_only_the_exact_operation(self):
        token = '4' * 32
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            connection.request('POST', '/api/accounts',
                               json.dumps({'name': 'Lost reply fictional', 'operation_id': token}),
                               {'Origin': self.origin, 'Content-Type': 'application/json'})
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
        finally:
            connection.close()
        status, receipt, _ = self.request('GET', '/api/accounts/creation?operation_id=' + token)
        self.assertEqual(status, 200)
        self.assertEqual(receipt['account']['name'], 'Lost reply fictional')
        self.assertEqual(self.request('GET', '/api/accounts/creation?operation_id=' + '5' * 32)[:2],
                         (200, {'operation_id': '5' * 32, 'account': None}))
        status, duplicate, _ = self.request('POST', '/api/accounts', {
            'name': 'Lost reply fictional', 'operation_id': '5' * 32})
        self.assertEqual(status, 200)
        self.assertEqual(duplicate['status'], 'exists')
        self.assertEqual(duplicate['account'], receipt['account'])
        self.assertIsNone(duplicate['operation_id'])
        self.assertIsNone(self.request('GET', '/api/accounts/creation?operation_id=' + '5' * 32)[1]['account'])

    def test_strict_account_validation_and_preview_destination_errors(self):
        for data in ({}, {'name': 'Fictional'}, {'name': '', 'operation_id': 'a' * 32},
                     {'name': 'Fictional', 'operation_id': 'A' * 32},
                     {'name': 'Fictional', 'operation_id': 'a' * 31},
                     {'name': 'Fictional', 'operation_id': 'a' * 32, 'extra': True}):
            with self.subTest(data=data):
                self.assertEqual(self.request('POST', '/api/accounts', data)[0], 400)
        for query in ('', 'operation_id', 'operation_id=', 'operation_id=' + 'A' * 32,
                      'operation_id=' + 'a' * 32 + '&operation_id=' + 'b' * 32,
                      'operation_id=' + 'a' * 32 + '&extra=1',
                      'unknown=' + 'a' * 32, 'operation_id=%FF'):
            with self.subTest(query=query):
                self.assertEqual(self.request('GET', '/api/accounts/creation?' + query)[0], 400)
        self.assertEqual(self.request('GET', '/api/accounts?history=1')[0], 400)
        self.assertEqual(self.request('POST', '/api/accounts?extra=1',
                                     {'name': 'Fictional', 'operation_id': 'a' * 32})[0], 400)
        account = self.request('POST', '/api/accounts',
                               {'name': 'HTTP destination validation', 'operation_id': '6' * 32})[1]['account']
        source = 'Date,Description,Amount\n2026-01-01,Fictional,-1\n'
        for identifier in (None, True, False, '1', 1.0, 0, -1, 2**53, 999999):
            with self.subTest(identifier=identifier):
                self.assertEqual(self.request('POST', '/api/preview', {
                    'source': source, 'account_id': identifier, 'mapping': {}})[0], 400)
        for name in (None, '', 'Different', account['name'].lower()):
            with self.subTest(name=name):
                self.assertEqual(self.request('POST', '/api/preview', {
                    'source': source, 'account_id': account['id'], 'account': name, 'mapping': {}})[0], 400)
        self.assertEqual(self.request('POST', '/api/preview', {
            'source': source, 'account_id': account['id'], 'account': account['name'], 'mapping': {}})[0], 200)

    def test_account_routes_retain_loopback_and_same_origin_security(self):
        for path in ('/api/accounts', '/api/accounts/creation?operation_id=' + 'a' * 32):
            for headers in ({'Host': 'attacker.example'}, {'Sec-Fetch-Site': 'cross-site'}):
                with self.subTest(path=path, headers=headers):
                    self.assertEqual(self.request('GET', path, headers=headers)[0], 403)
        payload = {'name': 'Forbidden fictional', 'operation_id': '7' * 32}
        for headers in ({}, {'Content-Type': 'application/json'},
                        {'Origin': 'https://attacker.example', 'Content-Type': 'application/json'},
                        {'Origin': self.origin, 'Content-Type': 'text/plain'},
                        {'Origin': self.origin, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site'},
                        {'Origin': self.origin, 'Content-Type': 'application/json', 'Host': 'attacker.example'}):
            with self.subTest(headers=headers):
                self.assertEqual(self.request('POST', '/api/accounts', payload, headers)[0], 403)
        self.assertIsNone(self.request('GET', '/api/accounts/creation?operation_id=' + '7' * 32)[1]['account'])


if __name__ == '__main__':
    unittest.main()
