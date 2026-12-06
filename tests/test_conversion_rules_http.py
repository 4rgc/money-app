import http.client
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from money.ledger import Ledger
from test_conversion_rules import rule, seed_rates


class ConversionRuleHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        path = Path(cls.tmp.name) / 'fictional-rules.sqlite'
        ledger = Ledger(path)
        cls.account = ledger.create_account('HTTP Fictional Amex', 'a' * 32)['account']['id']
        cls.paypal = ledger.create_account('HTTP Fictional PayPal', 'b' * 32, 'paypal')['account']['id']
        seed_rates(ledger.db)
        ledger.db.close()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
        cls.origin = f'http://127.0.0.1:{cls.port}'
        cls.process = subprocess.Popen([sys.executable, '-m', 'money.server', '--port', str(cls.port),
                                        '--db', str(path)], stdout=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=.1):
                    return
            except OSError:
                time.sleep(.02)
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.tmp.cleanup()
        raise RuntimeError('Fictional rule server did not start.')

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.tmp.cleanup()

    def request(self, method, path, data=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            headers = {'Origin': self.origin, 'Content-Type': 'application/json'} if data is not None else {}
            connection.request(method, path, json.dumps(data) if data is not None else None, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read()), dict(response.getheaders())
        finally:
            connection.close()

    def test_save_read_expect_and_stale_save_over_http(self):
        base = f'/api/accounts/conversion-rules?account_id={self.account}'
        status, empty, headers = self.request('GET', base)
        self.assertEqual((status, empty['rules'], empty['history']), (200, [], None))
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertEqual(self.request('GET', '/api/accounts/expected-charge?account_id=%d'
                                      '&date=2017-01-04&currency=USD&amount_minor=-1234' % self.account
                                      )[1]['reason'], 'no_rule')
        status, saved, _ = self.request('POST', '/api/accounts/conversion-rules',
                                        rule(self.account, '1' * 32))
        self.assertEqual(status, 200)
        first = saved['result']
        self.assertEqual((first['revision'], first['fee_multiplier']), (1, '1.025'))
        self.assertEqual(self.request('GET', base)[1]['rules'], [first])
        status, expected, _ = self.request('GET', '/api/accounts/expected-charge?account_id=%d'
            '&date=2017-01-07&currency=USD&amount_minor=-1234&precision=2' % self.account)
        self.assertEqual((status, expected['status'], expected['expected_amount_minor'],
                          expected['rate_date'], expected['used_preceding_business_day']),
                         (200, 'available', -1720, '2017-01-06', True))
        self.assertEqual((expected['rule_id'], expected['rule_revision']), (first['rule_id'], 1))
        edit = rule(self.account, '2' * 32, rule_id=first['rule_id'], expected_revision=1,
                    fee_percent='3', rounding='down')
        self.assertEqual(self.request('POST', '/api/accounts/conversion-rules', edit)[0], 200)
        stale = dict(edit, operation_id='3' * 32)
        status, error, _ = self.request('POST', '/api/accounts/conversion-rules', stale)
        self.assertEqual(status, 409)
        self.assertIn('changed', error['error'])
        status, listing, _ = self.request('GET', base + '&include_history=1')
        self.assertEqual([item['revision'] for item in listing['history']], [1, 2])
        self.assertEqual(self.request('GET', '/api/planning/operations?operation_id=' + '2' * 32)[0], 200)

    def test_http_validation_rejects_bad_requests(self):
        for query in ('', 'account_id=0', 'account_id=999', f'account_id={self.account}&include_history=2',
                      f'account_id={self.account}&extra=1', f'account_id={self.account}&account_id=1'):
            with self.subTest(query=query):
                self.assertEqual(self.request('GET', '/api/accounts/conversion-rules?' + query)[0], 400)
        for query in ('account_id=%d&date=2017-01-04&currency=USD&amount_minor=0' % self.account,
                      'account_id=%d&date=2017-1-4&currency=USD&amount_minor=-1' % self.account,
                      'account_id=%d&date=2017-01-04&currency=USD&amount_minor=1.5' % self.account,
                      'account_id=%d&date=2017-01-04&currency=USD' % self.account):
            with self.subTest(query=query):
                self.assertEqual(self.request('GET', '/api/accounts/expected-charge?' + query)[0], 400)
        for data in (dict(rule(self.account, '4' * 32), fee_percent='2.55555'),
                     dict(rule(self.account, '4' * 32), extra=True),
                     rule(self.paypal, '4' * 32)):
            with self.subTest(data=data):
                self.assertEqual(self.request('POST', '/api/accounts/conversion-rules', data)[0], 400)
        self.assertEqual(self.request('POST', f'/api/accounts/conversion-rules?x=1',
                                      rule(self.account, '4' * 32))[0], 400)


if __name__ == '__main__':
    unittest.main()
