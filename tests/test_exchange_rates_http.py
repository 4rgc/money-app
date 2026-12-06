import http.client
import json
import tempfile
import threading
import unittest
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import Mock

from money.exchange_rates import BankOfCanadaProvider
from money.ledger import Ledger
from money.server import handler_for
from test_exchange_rates import ICSResponse, Response, ics, public_payload
from money.exchange_rates import HOLIDAY_URL


class ExchangeRateHTTPTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'fictional-rates.sqlite'
        Ledger(self.path).db.close()
        self.body = json.dumps(public_payload()).encode()
        self.fail_next = False

        def open_url(request, timeout):
            self.requests.append((request.full_url, timeout))
            if self.fail_next:
                raise OSError('fictional provider offline')
            if request.full_url == HOLIDAY_URL:
                return ICSResponse(ics(('fictional-day', '20170109T150000Z', 'Fictional Day', 'National holiday')))
            return Response(self.body)
        self.requests = []
        provider = BankOfCanadaProvider(clock=lambda: date(2017, 1, 9), open_url=open_url)
        self.app = HTTPServer(('127.0.0.1', 0), BaseHTTPRequestHandler)
        self.port = self.app.server_port
        self.origin = f'http://127.0.0.1:{self.port}'
        ready = threading.Event()

        def serve():
            ledger = Ledger(self.path)
            try:
                self.app.RequestHandlerClass = handler_for(
                    ledger, self.origin, rates_provider=provider,
                    rates_clock=lambda: datetime(2017, 1, 9, 18, tzinfo=timezone.utc))
                ready.set()
                self.app.serve_forever()
            finally:
                ledger.db.close()
        self.thread = threading.Thread(target=serve, daemon=True)
        self.thread.start()
        ready.wait(5)
        self.addCleanup(self.stop)

    def stop(self):
        self.app.shutdown()
        self.app.server_close()
        self.thread.join(timeout=2)

    def request(self, method, path, data=None, origin=True):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            headers = {'Origin': self.origin, 'Content-Type': 'application/json'} if data is not None else {}
            if not origin:
                headers.pop('Origin', None)
            connection.request(method, path, json.dumps(data) if data is not None else None, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read()), dict(response.getheaders())
        finally:
            connection.close()

    def test_status_reports_empty_then_refreshed_cache_without_network_on_read(self):
        status, empty, headers = self.request('GET', '/api/exchange-rates/status')
        self.assertEqual((status, empty['available'], empty['observation_count']), (200, False, 0))
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertEqual(self.requests, [])
        status, refreshed, _ = self.request('POST', '/api/exchange-rates/refresh', {})
        self.assertEqual(status, 200)
        self.assertEqual((refreshed['refreshed'], refreshed['changed'], refreshed['error']), (True, True, None))
        self.assertEqual(refreshed['checked_at'], '2017-01-09T18:00:00+00:00')
        self.assertEqual(refreshed['cache']['last_date'], '2017-01-06')
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(self.requests[1][0], HOLIDAY_URL)
        self.assertNotIn('?', self.requests[0][0].replace('?start_date=2017-01-01&end_date=2017-01-09', ''))
        self.assertEqual((refreshed['holidays']['refreshed'], refreshed['holidays']['error']), (True, None))
        self.assertEqual(refreshed['cache']['holiday_last_date'], '2017-01-09')
        self.assertNotIn('missing_publication_days', refreshed['cache'])
        self.assertEqual(self.request('GET', '/api/exchange-rates/status')[1]['batch_id'],
                         refreshed['cache']['batch_id'])
        again = self.request('POST', '/api/exchange-rates/refresh', {})[1]
        self.assertEqual((again['refreshed'], again['changed'], again['holidays']['changed']), (True, False, False))

    def test_failed_refresh_keeps_labeled_prior_cache(self):
        first = self.request('POST', '/api/exchange-rates/refresh', {})[1]
        self.fail_next = True
        status, failed, _ = self.request('POST', '/api/exchange-rates/refresh', {})
        self.assertEqual(status, 200)
        self.assertEqual((failed['refreshed'], failed['changed'], failed['checked_at']), (False, False, None))
        self.assertIn('Cached data was retained', failed['error'])
        self.assertEqual(failed['cache']['batch_id'], first['cache']['batch_id'])
        self.assertNotIn('fictional provider offline', json.dumps(failed))
        self.assertFalse(failed['holidays']['refreshed'])
        self.assertEqual(failed['cache']['holiday_last_date'], '2017-01-09')

    def test_failed_first_refresh_leaves_cache_unavailable(self):
        self.fail_next = True
        failed = self.request('POST', '/api/exchange-rates/refresh', {})[1]
        self.assertEqual((failed['refreshed'], failed['cache']['available']), (False, False))

    def test_routes_reject_bad_requests_and_cross_origin_writes(self):
        self.assertEqual(self.request('GET', '/api/exchange-rates/status?x=1')[0], 400)
        self.assertEqual(self.request('POST', '/api/exchange-rates/refresh', {'x': 1})[0], 400)
        self.assertEqual(self.request('POST', '/api/exchange-rates/refresh?x=1', {})[0], 400)
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        connection.request('POST', '/api/exchange-rates/refresh', '{}',
                           {'Origin': 'http://evil.example', 'Content-Type': 'application/json'})
        self.assertEqual(connection.getresponse().status, 403)
        connection.close()
        self.assertEqual(self.requests, [])


if __name__ == '__main__':
    unittest.main()
