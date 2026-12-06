"""Persisted categorization flow through real HTTP endpoints and a loopback model stub."""
import json
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.request import Request, urlopen

from money.categorization import CategoryDecisionAdapter, CATEGORIES
from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money.server import handler_for


class ModelHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        request = self.rfile.read(int(self.headers['Content-Length']))
        body = {'choices': [{'text': 'A'}]}
        if b'Decision: category.' in request:
            body = {'choices': [{'text': 'D', 'logprobs': {'content': [
                {'top_logprobs': [{'token': chr(65+i), 'logprob': 4 if category == 'Groceries' else 0}
                                  for i, category in enumerate((*CATEGORIES, 'insufficient'))]}]}}]}
        payload = json.dumps(body).encode()
        self.send_response(200); self.send_header('Content-Length', str(len(payload)))
        self.end_headers(); self.wfile.write(payload)
    def log_message(self, *_): pass


class CategorizationIntegrationTests(unittest.TestCase):
    def test_http_approval_survives_reopen_and_samples_are_separate(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'ledger.sqlite'
            model = HTTPServer(('127.0.0.1', 0), ModelHandler)
            model_thread = threading.Thread(target=model.serve_forever, daemon=True); model_thread.start()
            adapter = CategoryDecisionAdapter(f'http://127.0.0.1:{model.server_port}/v1/completions')
            ledger = Ledger(path); jobs = CategorizationJobs(path, adapter)
            app = HTTPServer(('127.0.0.1', 0), BaseHTTPRequestHandler)
            origin = f'http://127.0.0.1:{app.server_port}'
            app.RequestHandlerClass = handler_for(ledger, origin, categorization=jobs)
            app_thread = threading.Thread(target=app.serve_forever, daemon=True); app_thread.start()

            def call(method, route, payload=None):
                data = json.dumps(payload).encode() if payload is not None else None
                headers = {'Origin': origin, 'Content-Type': 'application/json'} if data else {}
                req = Request(origin + route, data=data, headers=headers, method=method)
                with urlopen(req) as response: return json.loads(response.read())

            try:
                csv_text = 'Date,Description,Amount,Sub-description,Type of Transaction\n2026-01-01,Fictional Market,-12.00,Example City,Card Purchase\n2026-01-02,Fictional Market,-5.00,Example City,Card Purchase\n'
                preview = ledger.preview(csv_text, 'fictional', {})
                ledger.commit(preview['token'], [0, 1])
                raw_before = ledger.db.execute('select source from imports').fetchone()[0]
                started = call('POST', '/api/categorization/start', {'source': 'ledger', 'limit': 10})
                for _ in range(300):
                    job = call('GET', '/api/categorization/job?id=' + started['id'])
                    if job['status'] != 'running': break
                    time.sleep(.01)
                self.assertEqual(job['status'], 'complete', job)
                groups = call('GET', '/api/categorization/groups')['groups']
                self.assertEqual(len(groups), 1)
                self.assertEqual(groups[0]['occurrences'], 2)
                call('POST', '/api/categorization/approve', {'source': 'ledger', 'selections': [
                    {'group_id': groups[0]['id'], 'revision': groups[0]['revision']}]})
                jobs.close(); jobs = CategorizationJobs(path, adapter)
                ledger.db.close(); ledger = Ledger(path)
                app.RequestHandlerClass = handler_for(ledger, origin, categorization=jobs)
                rows = ledger.transactions()
                self.assertEqual({row['category'] for row in rows}, {'Groceries'})
                self.assertEqual(ledger.db.execute('select source from imports').fetchone()[0], raw_before)
                self.assertEqual(ledger.report()['summary']['total_cents'], 1700)
                self.assertEqual(call('GET', '/api/categorization/info')['sources']['ledger']['accepted'], 1)
            finally:
                jobs.close(); app.shutdown(); app.server_close(); model.shutdown(); model.server_close()


if __name__ == '__main__': unittest.main()
