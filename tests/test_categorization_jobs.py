import csv
import hashlib
import json
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from pathlib import Path

from money.categorization_jobs import CategorizationJobs, Conflict
from money.ledger import Ledger
from money.categorization import CATEGORIES
from money import categorization
from money.merchant_decision import DecisionRejected


class Adapter:
    model = 'fictional-test-model'
    def __init__(self): self.calls = []
    def decide(self, evidence, *, decision):
        self.calls.append((evidence.copy(), decision))
        if decision == 'type': return {'choice':'expense'}
        return {'scores': {**{c: (4 if c == 'Groceries' else 0) for c in CATEGORIES}, 'insufficient':-2}}


class CategorizationJobsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'ledger.sqlite'
        self.ledger = Ledger(self.path)
        self.adapter = Adapter()

    def tearDown(self):
        self.doCleanups()
        self.ledger.db.close()
        self.tmp.cleanup()

    def import_rows(self, text):
        p = self.ledger.preview(text, 'fictional account', {})
        self.ledger.commit(p['token'], list(range(len(p['rows']))))

    def immutable_evidence(self):
        return (
            [tuple(row) for row in self.ledger.db.execute(
                'SELECT id,source,mapping FROM imports ORDER BY id')],
            [tuple(row) for row in self.ledger.db.execute(
                'SELECT id,import_id,source_row,amount_cents FROM transactions ORDER BY id')],
        )

    @staticmethod
    def wait(jobs, ident):
        for _ in range(300):
            result = jobs.job(ident)
            if result['status'] != 'running': return result
            time.sleep(.01)
        raise AssertionError('job did not finish')

    def test_grouped_proposals_manual_approval_and_raw_amount_immutability(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Test Market,-125\n2026-01-02,Test Market,-250\n')
        raw = self.ledger.db.execute('select source from imports').fetchone()[0]
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start(limit=10)
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        page = jobs.groups()
        self.assertEqual(page['total'], 1)
        group = page['groups'][0]
        self.assertEqual(group['occurrences'], 2)
        self.assertEqual(group['proposed_category'], 'Groceries')
        jobs.approve('ledger', [{'group_id':group['id'],'revision':group['revision']}])
        rows = self.ledger.transactions()
        self.assertEqual(sorted(r['amount_cents'] for r in rows), [-25000, -12500])
        self.assertEqual({r['category'] for r in rows}, {'Groceries'})
        self.assertEqual(self.ledger.db.execute('select source from imports').fetchone()[0], raw)
        decisions = self.ledger.db.execute(
            'SELECT manual_override,status,category_provenance FROM classification_decisions'
        ).fetchall()
        self.assertEqual(len(decisions), 2)
        self.assertTrue(all(r['manual_override'] and r['status'] == 'accepted'
                            for r in decisions))
        self.assertTrue(all(json.loads(r['category_provenance'])['approval'] == 'explicit_user'
                            for r in decisions))
        jobs.close()

    def test_approved_group_reproposes_only_new_same_evidence_transactions(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Fictional Stream,-10\n')
        jobs = CategorizationJobs(self.path, self.adapter)
        first = jobs.start()
        self.wait(jobs, first['id'])
        initial = jobs.groups()['groups'][0]
        jobs.approve('ledger', [{'group_id': initial['id'], 'revision': initial['revision']}])
        old = self.ledger.transactions()[0]
        self.import_rows('Date,Description,Amount\n2026-02-01,Fictional Stream,-12\n')
        second = jobs.start()
        self.wait(jobs, second['id'])
        renewed = jobs.groups()['groups'][0]
        self.assertEqual(renewed['id'], initial['id'])
        self.assertEqual(renewed['revision'], initial['revision'] + 1)
        self.assertEqual(renewed['occurrences'], 1)
        rows = sorted(self.ledger.transactions(), key=lambda row: row['date'])
        self.assertEqual(rows[0]['category'], old['category'])
        self.assertEqual(rows[1]['category'], 'Uncategorized')
        self.assertEqual(self.ledger.db.execute(
            'select manual_override from classification_decisions where transaction_id=?',
            (old['id'],)).fetchone()[0], 1)
        jobs.close()

    def test_review_edit_during_blocked_inference_is_not_overwritten(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Blocked Shop,-10\n')
        entered, release = threading.Event(), threading.Event()
        class Blocking(Adapter):
            def decide(self, evidence, *, decision):
                entered.set(); release.wait(2)
                return super().decide(evidence, decision=decision)
        jobs = CategorizationJobs(self.path, Blocking())
        started = jobs.start()
        self.assertTrue(entered.wait(1))
        self.assertEqual(jobs.info()['active_job']['id'], started['id'])
        self.assertEqual(jobs.groups()['total'], 0)
        self.assertEqual(jobs.job(started['id'])['status'], 'running')
        row = self.ledger.transactions()[0]
        self.ledger.update(row['id'], {'kind':'expense','category':'Food','irregular':False,'group_name':''})
        release.set()
        self.wait(jobs, started['id'])
        self.assertEqual(self.ledger.transactions()[0]['category'], 'Food')
        self.assertTrue(self.ledger.db.execute('select manual_override from classification_decisions where transaction_id=?',(row['id'],)).fetchone()[0])
        jobs.close()

    def test_cache_same_evidence_reused_and_account_context_distinct(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Repeat Shop,-1\n2026-01-02,Repeat Shop,-2\n')
        jobs = CategorizationJobs(self.path, self.adapter)
        first = jobs.start(); self.wait(jobs, first['id'])
        first_count = len(self.adapter.calls)
        self.assertEqual(first_count, 2)  # one type and one category decision for the grouped evidence
        second = jobs.start(); self.wait(jobs, second['id'])
        self.assertEqual(len(self.adapter.calls), first_count)
        jobs.close()

    def test_persistent_cache_isolated_by_account_and_sample_source_hash(self):
        text = 'Date,Description,Amount\n2026-01-01,Repeat Shop,-1\n'
        for account in ('fictional-a', 'fictional-b'):
            preview = self.ledger.preview(text, account, {})
            self.ledger.commit(preview['token'], [0])
        original = self.immutable_evidence()
        sample = Path(self.tmp.name) / 'fictional-cache.csv'
        sample.write_text(
            'evidence_id,description,location,country,amount_direction\n'
            'one,Repeat Shop,,,outflow\n', encoding='utf-8')
        jobs = CategorizationJobs(self.path, self.adapter, sample)
        self.addCleanup(jobs.close)
        self.assertEqual(self.wait(jobs, jobs.start()['id'])['status'], 'complete')
        self.assertEqual(len(self.adapter.calls), 4)
        jobs.close()
        jobs = CategorizationJobs(self.path, self.adapter, sample)
        self.addCleanup(jobs.close)
        self.wait(jobs, jobs.start()['id'])
        self.assertEqual(len(self.adapter.calls), 4)
        self.wait(jobs, jobs.start('samples')['id'])
        self.assertEqual(len(self.adapter.calls), 6)
        self.wait(jobs, jobs.start('samples')['id'])
        self.assertEqual(len(self.adapter.calls), 6)
        sample.write_text(sample.read_text().replace('one,', 'two,'), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'source changed'):
            jobs.start('samples')
        self.assertEqual(len(self.adapter.calls), 6)
        self.assertEqual(self.immutable_evidence(), original)

    def test_each_category_cache_dependency_invalidates_independently(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Version Shop,-1\n')
        original = self.immutable_evidence()
        jobs = CategorizationJobs(self.path, self.adapter)
        self.addCleanup(jobs.close)
        self.wait(jobs, jobs.start()['id'])
        self.assertEqual(len(self.adapter.calls), 2)
        dependencies = (
            (self.adapter, 'model', 'fictional-model-v2', 'model_version'),
            (categorization, 'PROMPT_VERSION', 'fictional-prompt-v2', 'prompt_version'),
            (categorization, 'CATEGORY_SET_VERSION', 'fictional-categories-v2', 'category_set_version'),
            (categorization, 'NORMALIZATION_VERSION', 'fictional-normalization-v2', 'normalization_version'),
        )
        for target, attribute, value, provenance_key in dependencies:
            with self.subTest(dependency=attribute):
                before = len(self.adapter.calls)
                with patch.object(target, attribute, value):
                    self.assertEqual(self.wait(jobs, jobs.start()['id'])['status'], 'complete')
                    self.assertEqual(len(self.adapter.calls), before + 2)
                    group = jobs.groups()['groups'][0]
                    self.assertEqual(group['provenance'][provenance_key], value)
                    self.wait(jobs, jobs.start()['id'])
                    self.assertEqual(len(self.adapter.calls), before + 2)
                self.assertEqual(self.immutable_evidence(), original)

    def test_invalid_model_response_is_not_cached_and_can_be_retried(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Retry Shop,-1\n')
        class RetryAdapter(Adapter):
            model = 'fictional-retry-model'
            def __init__(self):
                super().__init__()
                self.attempts = 0
            def decide(self, evidence, *, decision):
                self.attempts += 1
                if self.attempts == 1:
                    raise DecisionRejected('fictional malformed response')
                return super().decide(evidence, decision=decision)

        adapter = RetryAdapter()
        jobs = CategorizationJobs(self.path, adapter)
        first = jobs.start()
        self.assertEqual(self.wait(jobs, first['id'])['status'], 'complete')
        self.assertEqual(jobs.groups(status='exceptions')['total'], 1)
        second = jobs.start()
        self.assertEqual(self.wait(jobs, second['id'])['status'], 'complete')
        self.assertEqual(adapter.attempts, 3)  # invalid type retried, then category
        self.assertEqual(jobs.groups(status='proposed')['total'], 1)
        jobs.close()

    def test_job_counters_count_ready_and_exception_groups_exclusively(self):
        self.import_rows(
            'Date,Description,Amount\n'
            '2026-01-01,Ready Shop,-1\n'
            '2026-01-02,Known Transfer,-2\n'
            '2026-01-03,Unknown Category,-3\n'
            '2026-01-04,Invalid Protocol,-4\n'
            '2026-01-05,Unknown Kind,-5\n')
        class Mixed(Adapter):
            model = 'fictional-mixed-counter-model'
            def decide(self, evidence, *, decision):
                description = evidence['description']
                if decision == 'type':
                    if description == 'Known Transfer':
                        return {'choice': 'transfer'}
                    if description == 'Unknown Kind':
                        return {'choice': 'fictional-kind'}
                    if description == 'Invalid Protocol':
                        raise DecisionRejected('fictional rejected response')
                    return {'choice': 'expense'}
                if description == 'Unknown Category':
                    return {'scores': {**{category: 0 for category in CATEGORIES},
                                       'insufficient': 4}}
                return super().decide(evidence, decision=decision)

        jobs = CategorizationJobs(self.path, Mixed())
        started = jobs.start()
        result = self.wait(jobs, started['id'])
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(result['total'], 5)
        self.assertEqual(result['completed'], 5)
        self.assertEqual(result['proposed'], 2)
        self.assertEqual(result['exceptions'], 3)
        self.assertEqual(jobs.groups(status='proposed')['total'], 2)
        self.assertEqual(jobs.groups(status='exceptions')['total'], 3)
        jobs.close()

    def test_samples_are_readonly_and_saved_judgments_are_separate(self):
        sample = Path(self.tmp.name) / 'review.csv'
        fields = ['evidence_id','country','description','location','source_file','source_row','merchant_id','merchant_group_id','label_status','category','category_status']
        with sample.open('w', newline='', encoding='utf-8') as f:
            writer=csv.DictWriter(f,fieldnames=fields); writer.writeheader()
            writer.writerow(dict(evidence_id='fictional-id',country='CA',description='Sample Cafe',location='Fictional Town',source_file='fictional.csv',source_row='2',merchant_id='',merchant_group_id='',label_status='pending',category='',category_status='pending'))
        original=sample.read_bytes()
        jobs=CategorizationJobs(self.path,self.adapter,sample)
        started=jobs.start('samples'); self.wait(jobs,started['id'])
        group=jobs.groups('samples')['groups'][0]
        jobs.approve('samples',[{'group_id':group['id'],'revision':group['revision']}])
        self.assertEqual(sample.read_bytes(),original)
        self.assertEqual(self.ledger.transactions(),[])
        self.assertEqual(self.ledger.db.execute('select count(*) from sample_category_decisions').fetchone()[0],1)
        judgment = json.loads(self.ledger.db.execute(
            'select judgment from sample_category_decisions').fetchone()[0])
        self.assertEqual(judgment['category'], group['proposed_category'])
        self.assertIsNone(judgment['kind'])
        again=jobs.start('samples'); self.assertEqual(self.wait(jobs,again['id'])['status'],'complete')
        self.assertEqual(jobs.groups('samples','approved')['total'],1)
        self.assertEqual(json.loads(self.ledger.db.execute(
            'select judgment from sample_category_decisions').fetchone()[0]),judgment)
        jobs.close()

    def test_info_exposes_current_sample_fingerprint_and_reopen_preserves_it(self):
        sample = Path(self.tmp.name) / 'fictional-review.csv'
        sample.write_text(
            'evidence_id,description,location,country\n'
            'fictional-id,Fictional Cafe,Fictional Town,CA\n',
            encoding='utf-8')
        expected_hash = hashlib.sha256(sample.read_bytes()).hexdigest()

        jobs = CategorizationJobs(self.path, self.adapter, sample)
        self.assertEqual(jobs.info()['sources']['samples']['source_hash'], expected_hash)
        jobs.close()

        reopened = CategorizationJobs(self.path, self.adapter, sample)
        self.assertEqual(reopened.info()['sources']['samples']['source_hash'], expected_hash)
        reopened.close()

    def test_info_reports_null_sample_fingerprint_when_samples_are_unconfigured(self):
        jobs = CategorizationJobs(self.path, self.adapter)
        self.assertIsNone(jobs.info()['sources']['samples']['source_hash'])
        jobs.close()

    def test_approval_during_blocked_sample_rerun_is_not_overwritten(self):
        sample = Path(self.tmp.name) / 'review.csv'
        sample.write_text(
            'evidence_id,description,location,country\n'
            'fictional-id,Sample Cafe,Fictional Town,CA\n',
            encoding='utf-8')
        original = sample.read_bytes()
        jobs = CategorizationJobs(self.path, self.adapter, sample)
        first = jobs.start('samples')
        self.assertEqual(self.wait(jobs, first['id'])['status'], 'complete')
        group = jobs.groups('samples')['groups'][0]

        entered, release = threading.Event(), threading.Event()
        class Blocking(Adapter):
            model = 'different-fictional-test-model'
            def decide(self, evidence, *, decision):
                entered.set()
                release.wait(2)
                return super().decide(evidence, decision=decision)
        jobs.adapter = Blocking()
        rerun = jobs.start('samples')
        self.assertTrue(entered.wait(1))
        category = group['proposed_category']
        jobs.approve('samples', [{'group_id': group['id'],
                                  'revision': group['revision'],
                                  'category': category}])
        saved = self.ledger.db.execute(
            'SELECT source_hash,category,judgment FROM sample_category_decisions'
        ).fetchone()
        release.set()
        self.assertEqual(self.wait(jobs, rerun['id'])['status'], 'complete')
        proposal = jobs.groups('samples', 'approved')['groups'][0]
        self.assertEqual(proposal['status'], 'approved')
        self.assertEqual(jobs.groups('samples', 'proposed')['total'], 0)
        current = self.ledger.db.execute(
            'SELECT source_hash,category,judgment FROM sample_category_decisions'
        ).fetchone()
        self.assertEqual(tuple(current), tuple(saved))
        self.assertEqual(sample.read_bytes(), original)
        jobs.close()

    def test_approval_selection_is_atomic_on_stale_revision(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Shop A,-1\n2026-01-02,Shop B,-2\n')
        jobs=CategorizationJobs(self.path,self.adapter); started=jobs.start(); self.wait(jobs,started['id'])
        groups=jobs.groups()['groups']
        self.ledger.update(self.ledger.transactions()[0]['id'],{'kind':'expense','category':'Food','irregular':False,'group_name':''})
        with self.assertRaises(Conflict):
            jobs.approve('ledger',[{'group_id':g['id'],'revision':g['revision']} for g in groups])
        self.assertEqual(self.ledger.transactions()[1]['category'],'Uncategorized')
        jobs.close()

    def test_same_description_different_direction_does_not_share_group(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Same Shop,-1\n2026-01-02,Same Shop,1\n')
        jobs=CategorizationJobs(self.path,self.adapter)
        started=jobs.start(); self.wait(jobs,started['id'])
        groups=jobs.groups()['groups']
        self.assertEqual(len(groups),2)
        self.assertEqual({call[0]['amount_direction'] for call in self.adapter.calls},
                         {'outflow','inflow'})
        jobs.close()

    def test_sample_source_change_blocks_approval_and_preserves_saved_rows(self):
        sample=Path(self.tmp.name)/'review.csv'
        sample.write_text('evidence_id,description,location,country,source_type,amount_direction\n'
                          'id-1,Sample Store,Example City,CA,,unknown\n',encoding='utf-8')
        jobs=CategorizationJobs(self.path,self.adapter,sample)
        started=jobs.start('samples'); self.wait(jobs,started['id'])
        group=jobs.groups('samples')['groups'][0]
        sample.write_text(sample.read_text(encoding='utf-8')+'id-2,Another Store,Example City,CA,,unknown\n',encoding='utf-8')
        with self.assertRaises(Conflict):
            jobs.approve('samples',[{'group_id':group['id'],'revision':group['revision'],
                                     'category':group['proposed_category']}])
        self.assertEqual(self.ledger.db.execute('select count(*) from sample_category_decisions').fetchone()[0],0)
        jobs.close()

    def test_second_instance_does_not_stop_or_duplicate_live_worker(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Blocked Shop,-10\n')
        entered, release=threading.Event(),threading.Event()
        class Blocking(Adapter):
            def decide(self,evidence,*,decision):
                entered.set(); release.wait(2)
                return super().decide(evidence,decision=decision)
        jobs=CategorizationJobs(self.path,Blocking())
        started=jobs.start(); self.assertTrue(entered.wait(1))
        other=CategorizationJobs(self.path,self.adapter)
        self.assertEqual(other.info()['active_job']['id'],started['id'])
        with self.assertRaises(ValueError):
            other.start()
        release.set(); self.assertEqual(self.wait(jobs,started['id'])['status'],'complete')
        jobs.close(); other.close()

    def test_offline_model_stops_after_first_exception_and_exposes_exception_view(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Offline A,-1\n2026-01-02,Offline B,-2\n')
        class Offline:
            model='offline'
            calls=0
            def decide(self,evidence,*,decision):
                self.calls += 1
                raise OSError('offline')
        adapter=Offline(); jobs=CategorizationJobs(self.path,adapter)
        started=jobs.start(); result=self.wait(jobs,started['id'])
        self.assertEqual(result['status'],'failed')
        self.assertEqual(adapter.calls,1)
        self.assertEqual(jobs.groups(status='exceptions')['total'],1)
        self.assertEqual(jobs.info()['sources']['ledger']['exceptions'],1)
        jobs.close()

    def test_confirmed_unpaired_transfer_remains_expense_and_is_not_reclassified(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Internal Move,-100\n')
        row=self.ledger.transactions()[0]
        self.ledger.update(row['id'],{'kind':'transfer','category':'Uncategorized',
                                      'irregular':False,'group_name':''})
        jobs=CategorizationJobs(self.path,self.adapter)
        started=jobs.start(); self.assertEqual(started['total'],0)
        self.assertEqual(self.wait(jobs,started['id'])['status'],'complete')
        self.assertEqual(self.adapter.calls,[])
        report=self.ledger.report()
        self.assertEqual(report['summary']['total_cents'],10000)
        saved = self.ledger.transactions()[0]
        self.assertEqual((saved['kind'], saved['transaction_type'], saved['transfer_status']),
                         ('expense', 'transfer', 'unpaired'))
        jobs.close()

    def test_model_proposed_transfer_can_be_approved_as_unpaired_expense(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Fictional Internal Move,-100\n')
        class TransferAdapter(Adapter):
            def decide(self, evidence, *, decision):
                return {'choice': 'transfer'} if decision == 'type' else super().decide(evidence, decision=decision)
        jobs = CategorizationJobs(self.path, TransferAdapter())
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        group = jobs.groups()['groups'][0]
        self.assertEqual(group['proposed_kind'], 'transfer')
        self.assertIsNone(group['proposed_category'])
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}])
        saved = self.ledger.transactions()[0]
        self.assertEqual((saved['kind'], saved['transaction_type']), ('expense', 'transfer'))
        self.assertEqual(saved['category'], 'Other')
        self.assertEqual(self.ledger.report()['summary']['total_cents'], 10000)
        jobs.close()

    def test_review_can_learn_paypal_transfer_with_existing_consent_and_reuse_it(self):
        self.import_rows(
            'Date,Description,Amount\n'
            '2026-01-01,Fictional PayPal settlement,-10\n'
            '2026-01-02,Fictional PayPal settlement Online,-12\n'
            '2026-01-03,Fictional PayPal settlement Debit,-14\n'
            '2026-01-04,Fictional PayPal settlement POS,-16\n')
        rows = self.ledger.transactions()
        manual_id = next(row['id'] for row in rows if row['date'] == '2026-01-04')
        self.ledger.update(manual_id, {
            'kind': 'expense', 'category': 'Dining',
            'irregular': False, 'group_name': '',
        })
        class ExpenseAdapter(Adapter):
            def decide(self, evidence, *, decision):
                return {'choice': 'expense'} if decision == 'type' else super().decide(
                    evidence, decision=decision)
        jobs = CategorizationJobs(self.path, ExpenseAdapter())
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups()['groups']
        group = next(item for item in groups
                     if item['description'] == 'Fictional PayPal settlement')
        excluded = next(item for item in groups
                        if item['description'] == 'Fictional PayPal settlement Debit')
        result = jobs.approve(
            'ledger', [{'group_id': group['id'], 'revision': group['revision'],
                        'kind': 'paypal_transfer'}],
            learn=True, match_scope='branches',
            exclude_groups=[{'group_id': excluded['id'], 'revision': excluded['revision']}])
        self.assertEqual(result['approved'], 1)
        saved = {row['date']: row for row in self.ledger.transactions()}
        original = saved['2026-01-01']
        self.assertEqual((original['kind'], original['transaction_type'],
                          original['paypal_transfer_status'], original['category']),
                         ('expense', 'paypal_transfer', 'pending', 'Other'))
        rule = next(item for item in jobs.transaction_type_rules()['rules']
                    if item['kind'] == 'paypal_transfer')
        self.assertEqual((rule['account_scope'], rule['description']),
                         ('fictional account', 'fictional paypal settlement'))
        self.assertEqual(rule['match_scope'], 'branches')
        self.assertEqual((saved['2026-01-02']['transaction_type'],
                          saved['2026-01-02']['paypal_transfer_status']),
                         ('paypal_transfer', 'pending'))
        self.assertNotEqual(saved['2026-01-03']['transaction_type'], 'paypal_transfer')
        self.assertEqual((saved['2026-01-04']['transaction_type'],
                          saved['2026-01-04']['category']), ('expense', 'Dining'))
        remaining_groups = jobs.groups()['groups']
        self.assertEqual([item['id'] for item in remaining_groups], [excluded['id']])
        preview = self.ledger.preview(
            'Date,Description,Amount\n2026-01-05,Fictional PayPal settlement Reload,-10\n',
            'fictional account', {})
        self.ledger.commit(preview['token'], [0])
        later_id = next(row['id'] for row in self.ledger.transactions()
                        if row['date'] == '2026-01-05')
        later = next(row for row in self.ledger.transactions() if row['id'] == later_id)
        self.assertEqual((later['transaction_type'], later['paypal_transfer_status']),
                         ('paypal_transfer', 'pending'))
        jobs.close()

    def test_uncategorized_expense_is_reported_as_incomplete_review(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Unclear Purchase,-100\n')
        report=self.ledger.report(only_pending=True)
        self.assertEqual(report['summary']['category_review_count'],1)
        self.assertEqual(report['summary']['unreviewed_count'],1)
        self.assertEqual(len(report['transactions']),1)

    def test_unknown_type_is_exception_and_cannot_be_approved_unresolved(self):
        self.import_rows('Date,Description,Amount\n2026-01-01,Unknown Purchase,-100\n')
        class Uncertain(Adapter):
            def decide(self, evidence, *, decision):
                return {'choice': 'insufficient'} if decision == 'type' else super().decide(evidence, decision=decision)
        jobs = CategorizationJobs(self.path, Uncertain())
        started = jobs.start()
        self.wait(jobs, started['id'])
        self.assertEqual(jobs.groups(status='exceptions')['total'], 1)
        group = jobs.groups(status='pending')['groups'][0]
        with self.assertRaisesRegex(ValueError, 'transaction type'):
            jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision'],
                                     'kind': 'unreviewed'}])
        jobs.close()


if __name__ == '__main__': unittest.main()
