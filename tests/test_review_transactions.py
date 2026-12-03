"""Read-only transaction drill-down for one persisted categorization proposal."""
import json
import sqlite3
import tempfile
import threading
import time
import unittest
from contextlib import closing
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

from money.categorization import CATEGORIES
from money.categorization_jobs import CategorizationJobs, Conflict
from money.ledger import Ledger
from money.server import handler_for


class FictionalAdapter:
    model = 'fictional-review-transactions-model'

    def decide(self, evidence, *, decision):
        if decision == 'type':
            return {'choice': 'expense'}
        return {'scores': {
            **{category: 4 if category == 'Groceries' else 0 for category in CATEGORIES},
            'insufficient': -2}}


class ReviewTransactionsTests(unittest.TestCase):
    fields = {'id', 'import_id', 'source_row', 'date', 'amount_cents',
              'account', 'description', 'category', 'kind', 'review_version',
              'manual_override'}
    route = '/api/categorization/transactions'

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'fictional.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(self.ledger.db.close)
        self.sample = Path(self.tmp.name) / 'fictional-samples.csv'
        self.sample.write_text(
            'evidence_id,description,location,country\n'
            'fictional-sample-only,Fictional Market,Fictional Town,CA\n',
            encoding='utf-8')
        self.jobs = CategorizationJobs(self.path, FictionalAdapter(), self.sample)
        self.addCleanup(self.jobs.close)

        # Unsorted dates, exact cents and identical same-file purchases are intentional.
        rows = ['Date,Description,Amount,Time,Notes']
        for index in range(23):
            day = (index * 7) % 11 + 1
            amount = '-12.37' if index < 2 else f'-{index + 1}.03'
            if index < 2:
                day = 4
            rows.append(f'2026-01-{day:02},Fictional Market,{amount},09:42:17,retained-only-{index}')
        rows.append('2026-01-31,Fictional Excluded Shop,-999.99,23:01:02,excluded-only')
        self.import_text('\n'.join(rows) + '\n', 'Fictional checking')
        self.import_text(
            'Date,Description,Amount\n2026-01-31,Fictional Market,-888.88\n',
            'Fictional credit')
        self.expected = [
            {key: (0 if key == 'review_version' else False if key == 'manual_override'
                   else row[key]) for key in self.fields}
            for row in self.ledger.transactions()
            if row['account'] == 'Fictional checking'
            and row['description'] == 'Fictional Market']
        self.expected.sort(key=lambda row: (row['date'], row['id']), reverse=True)
        self.run_job()
        self.group = next(
            group for group in self.jobs.groups()['groups']
            if group['description'] == 'Fictional Market'
            and group['occurrences'] == 23)
        self.app = HTTPServer(('127.0.0.1', 0), BaseHTTPRequestHandler)
        self.origin = f'http://127.0.0.1:{self.app.server_port}'
        self.thread = threading.Thread(target=self.serve, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)

    def serve(self):
        # Ledger connections belong to their serving thread, just as in production.
        ledger = Ledger(self.path)
        try:
            self.app.RequestHandlerClass = handler_for(
                ledger, self.origin, categorization=self.jobs)
            self.app.serve_forever()
        finally:
            ledger.db.close()

    def stop_server(self):
        self.app.shutdown()
        self.app.server_close()
        self.thread.join(timeout=2)

    def import_text(self, text, account='Fictional checking'):
        preview = self.ledger.preview(text, account, {})
        self.ledger.commit(preview['token'], list(range(len(preview['rows']))))

    def run_job(self, source='ledger'):
        started = self.jobs.start(source)
        for _ in range(300):
            result = self.jobs.job(started['id'])
            if result['status'] != 'running':
                self.assertEqual(result['status'], 'complete', result)
                return
            time.sleep(.01)
        self.fail('Fictional categorization job did not complete')

    def request(self, query, route=None):
        try:
            response = urlopen(self.origin + (route or self.route) + '?' + query)
        except HTTPError as error:
            response = error
        with response:
            return response.status, json.loads(response.read())

    def query(self, suffix=''):
        return (f"group_id={self.group['id']}&revision={self.group['revision']}"
                + suffix)

    def snapshot(self):
        # Reopen the persisted store, including raw imports and every derived review field.
        with closing(sqlite3.connect(self.path)) as db:
            return '\n'.join(db.iterdump())

    def test_http_default_page_is_bounded_exact_and_ordered(self):
        status, body = self.request(self.query())
        self.assertEqual(status, 200, body)
        self.assertEqual(body, {
            'group_id': self.group['id'], 'revision': self.group['revision'],
            'offset': 0, 'total': 23, 'transactions': self.expected[:20]})
        status, tail = self.request(self.query('&offset=20&limit=20'))
        self.assertEqual(status, 200, tail)
        self.assertEqual(tail['transactions'], self.expected[20:])
        self.assertEqual(tail['total'], 23)
        self.assertEqual(tail['offset'], 20)
        combined = body['transactions'] + tail['transactions']
        self.assertEqual(len({row['id'] for row in combined}), 23)
        self.assertEqual(sum(row['amount_cents'] == -1237 for row in combined), 2)
        for row in combined:
            self.assertEqual(set(row), self.fields)
        self.assertNotIn('retained-only', json.dumps(body))
        self.assertNotIn('fictional-sample-only', json.dumps(body))

    def test_service_pages_use_baseline_not_current_description_matches(self):
        self.import_text(
            'Date,Description,Amount\n2026-02-01,Fictional Market,-777.77\n')
        before = self.snapshot()
        result = self.jobs.group_transactions(
            self.group['id'], self.group['revision'], offset=0, limit=100)
        self.assertEqual(result, {
            'group_id': self.group['id'], 'revision': self.group['revision'],
            'offset': 0, 'total': 23, 'transactions': self.expected})
        self.assertEqual(self.snapshot(), before)
        empty = self.jobs.group_transactions(
            self.group['id'], self.group['revision'], offset=23, limit=1)
        self.assertEqual(empty['transactions'], [])
        self.assertEqual(empty['total'], 23)
        self.assertEqual(empty['offset'], 23)

    def test_reading_approved_members_and_original_row_does_not_mutate_store(self):
        self.jobs.approve('ledger', [{
            'group_id': self.group['id'], 'revision': self.group['revision']}])
        before = self.snapshot()
        sample_before = self.sample.read_bytes()
        status, body = self.request(self.query('&limit=100'))
        self.assertEqual(status, 200, body)
        self.assertEqual(body['transactions'], [
            dict(row, category='Groceries', review_version=1, manual_override=True)
            for row in self.expected])
        member = next(row for row in body['transactions'] if row['source_row'] == 2)
        status, source = self.request(
            f"id={member['id']}", route='/api/transactions/source')
        self.assertEqual(status, 200, source)
        self.assertIn('09:42:17', json.dumps(source))
        self.assertIn('retained-only-0', json.dumps(source))
        self.assertNotIn('retained-only-1', json.dumps(source))
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.sample.read_bytes(), sample_before)

    def test_unknown_sample_only_and_stale_revision_are_rejected_readonly(self):
        self.run_job('samples')
        sample_group = self.jobs.groups('samples')['groups'][0]
        before = self.snapshot()
        for group_id, revision, expected_status in (
                ('0' * 64, 1, 400),
                (sample_group['id'], sample_group['revision'], 400),
                (self.group['id'], self.group['revision'] + 1, 409)):
            with self.subTest(group_id=group_id, revision=revision):
                status, body = self.request(f'group_id={group_id}&revision={revision}')
                self.assertEqual(status, expected_status, body)
                self.assertIn('error', body)
        with self.assertRaises(Conflict):
            self.jobs.group_transactions(self.group['id'], self.group['revision'] + 1)
        for group_id in ('0' * 64, sample_group['id']):
            with self.assertRaises(ValueError):
                self.jobs.group_transactions(group_id, 1)
        self.assertEqual(self.snapshot(), before)

    def test_http_rejects_missing_duplicate_unknown_and_invalid_query_fields(self):
        valid = self.query()
        invalid = [
            '', f"group_id={self.group['id']}", 'revision=1',
            'group_id=&revision=1', 'group_id=not-a-group&revision=1',
            'group_id=' + 'a' * 63 + '&revision=1',
            'group_id=' + 'g' * 64 + '&revision=1',
            valid + '&source=ledger', valid + '&source=samples',
            valid + '&unknown=value', valid + '&raw=true',
            valid + f"&group_id={self.group['id']}",
            valid + '&revision=1', valid + '&offset=0&offset=1',
            valid + '&limit=20&limit=1',
            valid + '&offset=-1', valid + '&offset=1.5',
            valid + '&offset=', valid + '&limit=0',
            valid + '&limit=101', valid + '&limit=-1',
            valid + '&limit=1.5', valid + '&limit=', valid + '&limit=true',
        ]
        invalid.extend(f"group_id={self.group['id']}&revision={revision}"
                       for revision in ('0', '-1', '', '1.5', 'true'))
        before = self.snapshot()
        for query in invalid:
            with self.subTest(query=query):
                status, body = self.request(query)
                self.assertEqual(status, 400, body)
                self.assertIn('error', body)
        self.assertEqual(self.snapshot(), before)

    def test_service_rejects_invalid_bounds_and_non_integer_values(self):
        before = self.snapshot()
        for options in (
                {'offset': -1}, {'offset': 0.5}, {'offset': True},
                {'limit': 0}, {'limit': 101}, {'limit': 1.5}, {'limit': True},
                {'revision': 0}, {'revision': True}, {'revision': '1'}):
            arguments = {'group_id': self.group['id'],
                         'revision': self.group['revision'], **options}
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.jobs.group_transactions(**arguments)
        self.assertEqual(self.snapshot(), before)


if __name__ == '__main__':
    unittest.main()
