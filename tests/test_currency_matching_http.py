import http.client
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from money.conversion_rules import save_rule
from money.ledger import Ledger
from test_conversion_rules import rule, seed_rates
from test_currency_candidates import MAPPING
from test_paypal_workflow import paypal_csv, pp_row


class CurrencyMatchingHTTPTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'fictional-matching-http.sqlite'
        ledger = Ledger(self.path)
        ledger.automatic_currency_matching = False
        paypal = ledger.create_account('HTTP Fictional PayPal', 'a' * 32, 'paypal')['account']['id']
        self.card = ledger.create_account('HTTP Fictional Card', 'b' * 32)['account']['id']
        seed_rates(ledger.db)
        save_rule(ledger, **rule(self.card, '1' * 32, fee_percent='0'))
        preview = ledger.preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-10.00', date='01/04/2017', transaction_id='s'),
            pp_row('General Card Deposit', 'Completed', 'USD', '10.00', date='01/04/2017', transaction_id='f')]),
            account_id=paypal, mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        ledger.commit(preview['token'], [0])
        self.charge(ledger, 1500)
        row = ledger.db.execute("SELECT group_id,event_key FROM paypal_native_events WHERE kind='purchase'").fetchone()
        self.group, self.event = row['group_id'], row['event_key']
        ledger.db.close()
        self.start()
        self.addCleanup(self.stop)

    def charge(self, ledger, cents):
        preview = ledger.preview(f'Date,Description,Amount\n2017-01-04,Fictional charge {cents},-{cents / 100:.2f}\n',
                                 account_id=self.card, mapping=MAPPING)
        ledger.commit(preview['token'], [0])

    def start(self):
        self.process = subprocess.Popen([sys.executable, '-m', 'money.server', '--port', '0',
                                         '--db', str(self.path)], stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, text=True)
        match = re.search(r'http://127.0.0.1:([0-9]+)', self.process.stdout.readline())
        if not match:
            self.stop()
            raise RuntimeError('Fictional matching server did not start.')
        self.port = int(match.group(1))
        self.origin = f'http://127.0.0.1:{self.port}'

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=5)
        self.process.stdout.close()
        self.process.stderr.close()

    def request(self, method, path, data=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        headers = {'Origin': self.origin, 'Content-Type': 'application/json'} if data is not None else {}
        try:
            connection.request(method, path, json.dumps(data) if data is not None else None, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def selection(self, consent=False):
        item = self.request('GET', f'/api/paypal/currency-candidates?group_id={self.group}&event_key={self.event}')[1]['items'][0]
        return {'group_id': self.group, 'event_key': self.event, 'source_id': item['charge']['source_id'],
                'transaction_id': item['charge']['transaction_id'], 'include_protected': consent}

    def rows(self):
        db = Ledger(self.path).db
        try:
            return {table: [tuple(row) for row in db.execute(f'SELECT * FROM {table} ORDER BY rowid')]
                    for table in ('transactions', 'currency_sources', 'paypal_currency_matches',
                                  'paypal_native_events', 'planning_receipts')}
        finally:
            db.close()

    def test_preview_confirm_lost_reply_restart_and_repeat(self):
        fields = self.selection()
        before = self.rows()
        status, preview = self.request('POST', '/api/paypal/currency-match/preview', fields)
        self.assertEqual((status, preview['authority'], preview['value_difference_minor']), (200, 'manual', 140))
        self.assertEqual(self.rows(), before)
        payload = dict(fields, preview_token=preview['preview_token'], operation_id='d' * 32, confirm=True)
        self.assertEqual(self.request('GET', '/api/paypal/currency-match/operations?operation_id=' + 'd' * 32)[1]['status'],
                         'absent')
        status, saved = self.request('POST', '/api/paypal/currency-match', payload)
        self.assertEqual((status, saved['receipt']['kind']), (200, 'paypal_currency_match'))
        self.assertEqual(self.request('POST', '/api/paypal/currency-match', payload)[0], 409)
        self.assertEqual(len(self.rows()['paypal_currency_matches']), 1)
        self.stop()
        self.start()
        status, operation = self.request('GET', '/api/paypal/currency-match/operations?operation_id=' + 'd' * 32)
        self.assertEqual((status, operation['status'], operation['receipt']), (200, 'saved', saved['receipt']))
        self.assertEqual(self.request('POST', '/api/paypal/currency-match', payload)[0], 409)
        self.assertEqual(self.request('POST', '/api/paypal/currency-match', dict(payload, operation_id='e' * 32))[0], 409)
        status, current = self.request('GET', f'/api/paypal/currency-candidates?group_id={self.group}&event_key={self.event}')
        self.assertEqual(current['outcome']['reasons'], ['matched'])
        self.assertEqual(self.request('GET', '/api/paypal/reconciliation/operations?operation_id=' + 'd' * 32)[0], 200)

    def test_later_import_invalidates_the_preview_and_rolls_back_over_http(self):
        fields = self.selection()
        preview = self.request('POST', '/api/paypal/currency-match/preview', fields)[1]
        ledger = Ledger(self.path)
        ledger.automatic_currency_matching = False
        self.charge(ledger, 1360)
        ledger.db.close()
        before = self.rows()
        payload = dict(fields, preview_token=preview['preview_token'], operation_id='d' * 32, confirm=True)
        self.assertEqual(self.request('POST', '/api/paypal/currency-match', payload)[0], 409)
        self.assertEqual(self.rows(), before)
        self.assertEqual(self.request('GET', '/api/paypal/currency-match/operations?operation_id=' + 'd' * 32)[1]['status'],
                         'absent')

    def test_protected_consent_is_reported_by_preview_and_bad_requests_are_rejected(self):
        fields = self.selection()
        db = Ledger(self.path).db
        with db:
            db.execute('''INSERT OR REPLACE INTO classification_decisions
                (transaction_id,status,normalization_version,rules_version,category_set_version,manual_override)
                VALUES(?,'accepted','fictional','fictional','fictional',1)''', (fields['transaction_id'],))
        db.close()
        status, blocked = self.request('POST', '/api/paypal/currency-match/preview', fields)
        self.assertEqual((status, blocked['blocked']), (200, True))
        status, allowed = self.request('POST', '/api/paypal/currency-match/preview', dict(fields, include_protected=True))
        self.assertEqual((status, allowed['protected_consent']), (200, True))
        payload = dict(fields, include_protected=True, preview_token=allowed['preview_token'],
                       operation_id='d' * 32, confirm=True)
        self.assertEqual(self.request('POST', '/api/paypal/currency-match', dict(payload, include_protected=False))[0], 409)
        for bad in (dict(payload, confirm=False), dict(payload, extra=1), dict(payload, source_id=True),
                    dict(payload, include_protected='yes'), {k: v for k, v in payload.items() if k != 'event_key'}):
            self.assertEqual(self.request('POST', '/api/paypal/currency-match', bad)[0], 400, bad)
        self.assertEqual(self.request('GET', '/api/paypal/currency-match/operations')[0], 400)
        self.assertEqual(self.request('GET', '/api/paypal/currency-match/operations?operation_id=x')[0], 400)
        self.assertEqual(self.request('POST', '/api/paypal/currency-match', payload)[0], 200)

    def test_native_charge_original_row_is_readable_from_its_converted_transaction(self):
        self.stop()
        ledger = Ledger(self.path)
        ledger.automatic_currency_matching = False
        usd = ledger.create_account('HTTP Fictional USD card', 'e' * 32)['account']['id']
        save_rule(ledger, **rule(usd, '2' * 32, billing_currency='USD', fee_percent='0'))
        preview = ledger.preview('Date,Description,Amount\n2017-01-04,Fictional USD cafe,-11.00\n',
                                 account_id=usd, mapping=dict(MAPPING, currency='USD'))
        ledger.commit(preview['token'], [0])
        ledger.db.close()
        self.start()
        items = self.request('GET', f'/api/paypal/currency-candidates?group_id={self.group}&event_key={self.event}')[1]['items']
        native = next(item['charge'] for item in items if item['charge']['currency'] == 'USD')
        self.assertIsNotNone(native['transaction_id'])
        before = self.rows()
        status, source = self.request('GET', f"/api/imports/source?import_id={native['import_id']}&source_row={native['source_row']}")
        self.assertEqual((status, source['account'], source['values']), (200, 'HTTP Fictional USD card', ['2017-01-04', 'Fictional USD cafe', '-11.00']))
        self.assertEqual(self.rows(), before)
        for query in (f"import_id={native['import_id']}&source_row=99", 'import_id=999&source_row=2',
                      f"import_id={native['import_id']}", f"import_id=0&source_row=2",
                      f"import_id={native['import_id']}&source_row=2&extra=1", 'import_id=x&source_row=2'):
            self.assertIn(self.request('GET', '/api/imports/source?' + query)[0], (400, 404, 503), query)
        self.assertEqual(self.request('GET', f"/api/imports/source?import_id=999&source_row=2")[0], 404)
        self.assertEqual(self.request('GET', f"/api/imports/source?import_id={native['import_id']}&source_row=99")[0], 503)


if __name__ == '__main__':
    unittest.main()
