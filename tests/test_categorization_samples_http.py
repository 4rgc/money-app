"""Persisted sample-category review through the real HTTP API and local model adapter."""
import json
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.request import Request, urlopen

from money.categorization import CategoryDecisionAdapter
from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money.server import handler_for


class ModelHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        request = self.rfile.read(int(self.headers['Content-Length']))
        body = {'choices': [{'text': 'A'}]}
        if b'Decision: category.' in request:
            body = {'choices': [{'text': 'D', 'logprobs': {'content': [{
                'top_logprobs': [{'token': chr(65 + i), 'logprob': 4 if i == 4 else 0}
                                 for i in range(10)]}]}}]}
        payload = json.dumps(body).encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


class CategorizationSamplesHTTPTests(unittest.TestCase):
    def test_sample_category_only_approval_persists_and_never_creates_ledger_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / 'ledger.sqlite'
            samples = root / 'samples.csv'
            samples.write_text(
                'evidence_id,description,location,country,source_type,amount_direction\n'
                'fictional-id,Fictional Grocer,Example City,CA,Card Purchase,unknown\n',
                encoding='utf-8')
            original = samples.read_bytes()
            model = HTTPServer(('127.0.0.1', 0), ModelHandler)
            threading.Thread(target=model.serve_forever, daemon=True).start()
            adapter = CategoryDecisionAdapter(
                f'http://127.0.0.1:{model.server_port}/v1/completions')
            ledger = Ledger(db_path)
            jobs = CategorizationJobs(db_path, adapter, samples)
            app = HTTPServer(('127.0.0.1', 0), BaseHTTPRequestHandler)
            origin = f'http://127.0.0.1:{app.server_port}'
            app.RequestHandlerClass = handler_for(ledger, origin, categorization=jobs)
            threading.Thread(target=app.serve_forever, daemon=True).start()

            def request(method, route, payload=None):
                data = json.dumps(payload).encode() if payload is not None else None
                headers = {'Origin': origin, 'Content-Type': 'application/json'} if data else {}
                req = Request(origin + route, data=data, headers=headers, method=method)
                with urlopen(req) as response:
                    return json.loads(response.read())

            try:
                started = request('POST', '/api/categorization/start',
                                  {'source': 'samples', 'limit': 10})
                for _ in range(300):
                    job = request('GET', '/api/categorization/job?id=' + started['id'])
                    if job['status'] != 'running':
                        break
                    time.sleep(.01)
                self.assertEqual(job['status'], 'complete', job)
                group = request('GET', '/api/categorization/groups?source=samples')['groups'][0]
                self.assertEqual(group['proposed_category'], 'Groceries')
                request('POST', '/api/categorization/approve', {
                    'source': 'samples',
                    'selections': [{'group_id': group['id'], 'revision': group['revision'],
                                    'category': 'Health'}]})
                jobs.close()
                ledger.db.close()

                jobs = CategorizationJobs(db_path, adapter, samples)
                ledger = Ledger(db_path)
                app.RequestHandlerClass = handler_for(ledger, origin, categorization=jobs)
                saved = request('GET', '/api/categorization/groups?source=samples&status=approved')
                self.assertEqual(saved['total'], 1)
                self.assertEqual(ledger.transactions(), [])
                self.assertEqual(ledger.db.execute(
                    'SELECT count(*) FROM sample_category_decisions WHERE category=?',
                    ('Health',)).fetchone()[0], 1)
                self.assertEqual(samples.read_bytes(), original)
            finally:
                jobs.close()
                app.shutdown()
                app.server_close()
                model.shutdown()
                model.server_close()


if __name__ == '__main__':
    unittest.main()
