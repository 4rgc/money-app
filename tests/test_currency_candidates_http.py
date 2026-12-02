import http.client
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from money.conversion_rules import save_rule
from money.ledger import Ledger
from test_conversion_rules import rule, seed_rates
from test_currency_candidates import MAPPING
from test_paypal_workflow import paypal_csv, pp_row


class CurrencyCandidateHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        path = Path(cls.tmp.name) / 'fictional-candidates.sqlite'
        ledger = Ledger(path)
        ledger.automatic_currency_matching = False
        paypal = ledger.create_account('HTTP Fictional PayPal', 'a' * 32, 'paypal')['account']['id']
        card = ledger.create_account('HTTP Fictional Card', 'b' * 32)['account']['id']
        seed_rates(ledger.db)
        save_rule(ledger, **rule(card, '1' * 32, fee_percent='0'))
        preview = ledger.preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-10.00', date='01/04/2017', transaction_id='s'),
            pp_row('General Card Deposit', 'Completed', 'USD', '10.00', date='01/04/2017', transaction_id='f')]),
            account_id=paypal, mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        ledger.commit(preview['token'], [0])
        for number, cents in enumerate((1360, 1500), 1):
            charge = ledger.preview(f'Date,Description,Amount\n2017-01-04,Fictional charge {number},-{cents / 100:.2f}\n',
                                    account_id=card, mapping=MAPPING)
            ledger.commit(charge['token'], [0])
        row = ledger.db.execute("SELECT group_id,event_key FROM paypal_native_events WHERE kind='purchase'").fetchone()
        cls.group, cls.event = row['group_id'], row['event_key']
        ledger.db.close()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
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
        raise RuntimeError('Fictional candidate server did not start.')

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=5)
        cls.tmp.cleanup()

    def get(self, query):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            connection.request('GET', '/api/paypal/currency-candidates?' + query)
            response = connection.getresponse()
            return response.status, json.loads(response.read()), dict(response.getheaders())
        finally:
            connection.close()

    def test_ranked_snapshot_pages_and_rejections(self):
        base = f'group_id={self.group}&event_key={self.event}'
        status, first, headers = self.get(base + '&limit=1')
        self.assertEqual((status, headers['Cache-Control']), (200, 'no-store'))
        self.assertEqual((first['total'], len(first['items']), first['items'][0]['value_difference_minor']),
                         (2, 1, 0))
        self.assertEqual((first['outcome']['status'], first['outcome']['reasons']), ('automatic', []))
        status, second, _ = self.get(base + f"&offset=1&limit=1&snapshot_id={first['snapshot_id']}")
        self.assertEqual((status, second['items'][0]['rank'], second['items'][0]['qualifies']), (200, 2, False))
        self.assertEqual(self.get(base + '&snapshot_id=' + 'f' * 64)[0], 409)
        for query in ('', f'group_id={self.group}', base + '&limit=0', base + '&limit=101', base + '&extra=1',
                      base + '&offset=-1', f'group_id={"f" * 64}&event_key={self.event}'):
            with self.subTest(query=query):
                self.assertEqual(self.get(query)[0], 400)
