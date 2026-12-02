import json
import tempfile
import time
import unittest
from pathlib import Path

from money import categorization
from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money.transfers import remember_type
from test_categorization_jobs import Adapter
from test_paypal_workflow import paypal_csv, pp_row


class BankPayPalDetectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/tmp/opencode')
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-detector.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(self.ledger.db.close)
        self.jobs = None
        self.sequence = 0

    def add(self, description, account='Fictional bank'):
        self.sequence += 1
        preview = self.ledger.preview(
            f'Date,Description,Amount\n2026-03-{self.sequence:02d},{description},-13.17\n',
            account, {})
        self.ledger.commit(preview['token'], [0])
        return max(self.ledger.transactions(), key=lambda row: row['id'])

    def run_job(self, adapter=None, source='ledger', sample_labels_path=None):
        if self.jobs:
            self.jobs.close()
        self.jobs = CategorizationJobs(self.path, adapter, sample_labels_path=sample_labels_path)
        self.addCleanup(self.jobs.close)
        started = self.jobs.start(source)
        for _ in range(500):
            state = self.jobs.job(started['id'])
            if state['status'] != 'running':
                return state
            time.sleep(.01)
        self.fail('Fictional detector job did not finish.')

    def test_literal_variants_propose_without_model_writes_or_matching_until_accepted(self):
        for description in ('PAYPAL * Fictional market', 'Card Purchase paypal Fictional Cafe',
                            'bank PayPal invoice', 'xpaypal*fictional'):
            self.add(description)
        raw = [tuple(row) for row in self.ledger.db.execute('SELECT id,source,mapping FROM imports')]
        before = self.ledger.transactions()
        adapter = Adapter()
        self.assertEqual(self.run_job(adapter)['status'], 'complete')
        self.assertEqual(adapter.calls, [])
        groups = self.jobs.groups()['groups']
        self.assertEqual(len(groups), 4)
        for group in groups:
            self.assertEqual(group['proposed_kind'], 'paypal_transfer')
            self.assertIsNone(group['proposed_category'])
            self.assertEqual(group['reason'], 'literal_bank_paypal')
            self.assertEqual(group['provenance']['bank_paypal_detector_version'],
                             categorization.BANK_PAYPAL_DETECTOR_VERSION)
        self.assertEqual(self.ledger.transactions(), before)
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM paypal_funding_matches').fetchone()[0], 0)
        group = groups[0]
        self.jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}],
                          learn=False)
        changed = [row for row in self.ledger.transactions() if row['transaction_type'] == 'paypal_transfer']
        self.assertEqual(len(changed), 1)
        self.assertEqual(changed[0]['amount_cents'], -1317)
        self.assertEqual(self.jobs.transaction_type_rules()['rules'], [])
        self.assertEqual([tuple(row) for row in self.ledger.db.execute('SELECT id,source,mapping FROM imports')], raw)

    def test_nonliteral_and_nonbank_sources_do_not_use_detector(self):
        for text in ('Fictional online processor', 'PAY PAL fictional', 'pаypаl fictional', 'ＰＡＹＰＡＬ fictional'):
            result = categorization.propose({'description': text}, allow_bank_paypal=True)
            self.assertNotEqual(result['proposed_kind'], 'paypal_transfer')
        result = categorization.propose({'description': 'PAYPAL * Fictional market'})
        self.assertNotEqual(result['proposed_kind'], 'paypal_transfer')
        account = self.ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']
        preview = self.ledger.preview(paypal_csv([pp_row('Express Checkout Payment', 'Completed', 'CAD', '-13.17',
            name='PAYPAL Fictional merchant')]), account_id=account['id'],
            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], [0])
        adapter = Adapter()
        self.assertEqual(self.run_job(adapter)['status'], 'complete')
        self.assertTrue(adapter.calls)
        self.assertNotIn('literal_bank_paypal', [group['reason'] for group in self.jobs.groups()['groups']])
        labels = Path(self.temp.name) / 'fictional-samples.csv'
        labels.write_text('evidence_id,description,location,country\nfictional-1,PAYPAL fictional sample,,CA\n')
        adapter = Adapter()
        self.assertEqual(self.run_job(adapter, source='samples', sample_labels_path=labels)['status'], 'complete')
        self.assertTrue(adapter.calls)
        self.assertNotIn('literal_bank_paypal', [group['reason'] for group in self.jobs.groups('samples')['groups']])

    def test_confirmed_type_manual_and_always_review_precede_literal_detection(self):
        manual = self.add('PAYPAL fictional manual')
        self.ledger.update(manual['id'], {'kind': 'expense', 'category': 'Dining', 'irregular': False, 'group_name': ''})
        with self.ledger.db:
            remember_type(self.ledger.db, 'PAYPAL fictional confirmed', '', '', 'expense')
        confirmed = self.add('PAYPAL fictional confirmed')
        self.assertIsNotNone(self.ledger.db.execute('SELECT type_rule_id FROM transactions WHERE id=?',
                                                   (confirmed['id'],)).fetchone()[0])
        self.add('PAYPAL fictional veto')
        from money.merchant_rules import save_rule
        with self.ledger.db:
            save_rule(self.ledger.db, scope='exact_description', value='PAYPAL fictional veto', always_review=True)
        adapter = Adapter()
        self.assertEqual(self.run_job(adapter)['status'], 'complete')
        groups = self.jobs.groups(status='all')['groups']
        self.assertNotIn('literal_bank_paypal', [group['reason'] for group in groups])
        self.assertTrue(any(group['reason'] == 'user_rule_requires_review' for group in groups))
        self.assertEqual(next(row for row in self.ledger.transactions() if row['id'] == manual['id'])['category'], 'Dining')
        self.assertTrue(all(decision != 'type' for _, decision in adapter.calls))

    def test_detector_version_invalidates_cached_proposals_and_preserves_learning_consent(self):
        self.add('PAYPAL * Fictional cache')
        self.assertEqual(self.run_job()['status'], 'complete')
        group = self.jobs.groups()['groups'][0]
        count = self.ledger.db.execute('SELECT count(*) FROM categorization_cache').fetchone()[0]
        from unittest.mock import patch
        with patch.object(categorization, 'BANK_PAYPAL_DETECTOR_VERSION', 'fictional-new-detector'):
            self.assertEqual(self.run_job()['status'], 'complete')
        self.assertGreater(self.ledger.db.execute('SELECT count(*) FROM categorization_cache').fetchone()[0], count)
        group = self.jobs.groups()['groups'][0]
        self.jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}], learn=True)
        self.assertEqual(self.jobs.transaction_type_rules()['rules'][0]['kind'], 'paypal_transfer')
        decisions = self.ledger.db.execute('SELECT category_provenance FROM classification_decisions').fetchall()
        self.assertTrue(all(json.loads(row[0]) for row in decisions))
