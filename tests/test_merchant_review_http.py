import csv
import http.client
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from money.merchant_index import create_index


def make_index(path):
    def row(sid, name, country, locality):
        return {
            'source_id': sid, 'feature_version': 1, 'canonical_name': name,
            'names_json': json.dumps({'primary': name}), 'brand_json': '{}',
            'brand_wikidata': '', 'country': country, 'address_freeform': '',
            'locality': locality, 'region': '', 'postcode': '', 'basic_category': '',
            'taxonomy_json': '{}', 'confidence': None, 'operating_status': '',
            'sources_json': '[]',
        }
    create_index(path, [row('fable-market', 'Fable Market', 'CA', 'Fableton'),
                        row('kumo-cafe', 'Kumo Cafe', 'JP', 'Kumocity')],
                 {'overture_release': 'fictional-test-index'})


class MerchantReviewHTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder = Path(self.temp.name)
        self.labels = self.folder / 'labels.csv'
        with self.labels.open('w', newline='', encoding='utf-8') as stream:
            writer = csv.DictWriter(stream, fieldnames=[
                'evidence_id', 'country', 'description', 'location', 'source_file',
                'source_row', 'merchant_id', 'merchant_group_id', 'label_status',
                'category', 'category_status',
            ])
            writer.writeheader()
            for number, country, description, location in [
                (1, 'CA', 'Fable Market #7', 'Fableton'),
                (2, 'CA', 'Fable Market #7', 'Fableton'),
                (3, 'JP', 'Kumo Cafe', 'Kumocity'),
                (4, 'CA', 'Fictional unknown', ''),
            ]:
                writer.writerow(dict(evidence_id=f'fictional-{number}', country=country,
                    description=description, location=location, source_file='fictional.csv',
                    source_row=str(number), merchant_id='', merchant_group_id='',
                    label_status='pending', category='', category_status='pending'))
        self.index = self.folder / 'index.sqlite'
        make_index(self.index)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        self.origin = f'http://127.0.0.1:{self.port}'
        self.process = subprocess.Popen([
            sys.executable, '-m', 'money.server', '--port', str(self.port),
            '--db', str(self.folder / 'ledger.sqlite'),
            '--review-labels', str(self.labels), '--review-db', str(self.folder / 'review.sqlite'),
            '--merchant-index', str(self.index),
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', self.port), timeout=.1):
                    break
            except OSError:
                time.sleep(.02)
        else:
            self.fail('Merchant review server did not start.')
        self.headers = {'Content-Type': 'application/json', 'Origin': self.origin}

    def tearDown(self):
        self.process.terminate()
        self.process.wait(timeout=5)
        self.temp.cleanup()

    def request(self, method, path, data=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        body = json.dumps(data) if data is not None else None
        connection.request(method, path, body, headers or {})
        response = connection.getresponse()
        status, payload = response.status, response.read()
        connection.close()
        return status, payload

    def json(self, method, path, data=None, headers=None):
        status, body = self.request(method, path, data, headers)
        return status, json.loads(body)

    def test_grouped_review_confirm_persists_and_export_is_gold_only(self):
        status, groups = self.json('GET', '/api/merchant-review/groups?country=CA&status=pending')
        self.assertEqual(status, 200)
        group = next(item for item in groups['groups'] if item['description'] == 'Fable Market #7')
        self.assertEqual(group['occurrences'], 2)
        _, options = self.json('GET', '/api/merchant-review/options?id=' + group['id'])
        self.assertEqual(options['candidates'][0]['canonical_name'], 'Fable Market')
        selected = options['candidates'][0]
        self.assertEqual(self.json('POST', '/api/merchant-review/decide', {
            'group_id': group['id'], 'expected_revision': options['revision'],
            'action': 'confirm_candidate', 'candidate_id': selected['id'],
            'snapshot': options['snapshot'],
        }, self.headers)[0], 200)
        _, persisted = self.json('GET', '/api/merchant-review/groups?country=CA&status=confirmed')
        self.assertEqual(persisted['groups'][0]['id'], group['id'])
        status, exported = self.request('GET', '/api/merchant-review/export')
        self.assertEqual(status, 200)
        text = exported.decode()
        self.assertEqual(text.count('confirmed'), 2)
        self.assertIn('pending', text)
        self.assertNotIn('Fictional unknown', text.splitlines()[0])

    def test_uncertain_is_not_gold_and_stale_revision_and_snapshot_conflict(self):
        _, listing = self.json('GET', '/api/merchant-review/groups?status=pending')
        group = next(item for item in listing['groups'] if item['description'] == 'Kumo Cafe')
        _, options = self.json('GET', '/api/merchant-review/options?id=' + group['id'])
        self.assertEqual(self.json('POST', '/api/merchant-review/decide', {
            'group_id': group['id'], 'expected_revision': options['revision'], 'action': 'uncertain',
        }, self.headers)[0], 200)
        stale, _ = self.request('POST', '/api/merchant-review/decide', {
            'group_id': group['id'], 'expected_revision': options['revision'],
            'action': 'confirm_candidate', 'candidate_id': options['candidates'][0]['id'],
            'snapshot': options['snapshot'],
        }, self.headers)
        self.assertEqual(stale, 409)
        _, exported = self.request('GET', '/api/merchant-review/export')
        self.assertNotIn(b'Kumo Cafe', b'\n'.join(
            line for line in exported.splitlines() if b',confirmed,' in line))

    def test_country_pagination_invalid_ids_and_cross_origin_write(self):
        _, page = self.json('GET', '/api/merchant-review/groups?country=CA&status=all&limit=1&offset=0')
        self.assertEqual(page['total'], 2)
        self.assertEqual(len(page['groups']), 1)
        self.assertEqual(self.json('GET', '/api/merchant-review/groups?country=JP&status=all')[1]['total'], 1)
        self.assertEqual(self.json('GET', '/api/merchant-review/options?id=not-a-real-id')[0], 400)
        status, _ = self.request('POST', '/api/merchant-review/decide', {},
                                 {'Content-Type': 'application/json', 'Origin': 'https://attacker.invalid'})
        self.assertEqual(status, 403)
        self.assertEqual(self.request('GET', '/api/merchant-review/options?path=/etc/passwd')[0], 400)
        status, payload = self.request('POST', '/api/merchant-review/export', {}, self.headers)
        self.assertEqual(status, 200)
        self.assertTrue(payload.startswith(b'evidence_id,country,description'))
        self.assertEqual(self.request('POST', '/api/merchant-review/export', {}, {})[0], 403)

    def test_indexless_review_is_visible_but_has_no_candidates(self):
        process = self.process
        process.terminate()
        process.wait(timeout=5)
        self.process = subprocess.Popen([
            sys.executable, '-m', 'money.server', '--port', str(self.port),
            '--db', str(self.folder / 'ledger2.sqlite'),
            '--review-labels', str(self.labels), '--review-db', str(self.folder / 'review2.sqlite'),
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', self.port), timeout=.1):
                    break
            except OSError:
                time.sleep(.02)
        _, info = self.json('GET', '/api/merchant-review/info')
        self.assertFalse(info['index_status']['available'])
        _, groups = self.json('GET', '/api/merchant-review/groups?status=pending')
        _, options = self.json('GET', '/api/merchant-review/options?id=' + groups['groups'][0]['id'])
        self.assertEqual(options['candidates'], [])

    def test_workspace_cannot_open_prepared_labels_as_budget_database(self):
        original = self.labels.read_bytes()
        result = subprocess.run([
            sys.executable, '-m', 'money.server', '--port', '0', '--db', str(self.labels),
            '--review-labels', str(self.labels), '--review-db', str(self.folder / 'other.sqlite'),
        ], capture_output=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'must use separate paths', result.stderr)
        self.assertEqual(self.labels.read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
