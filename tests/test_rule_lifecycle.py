import tempfile
import time
import unittest
from pathlib import Path

from money.categorization_jobs import CategorizationJobs, Conflict
from money.ledger import Ledger
from money.planning import Planning
from money.transfers import remember_type
from test_categorization_merchant_learning import Adapter


class RuleLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/tmp/opencode')
        self.path = Path(self.temp.name) / 'fictional.sqlite'
        self.ledger = Ledger(self.path)
        self.jobs = CategorizationJobs(self.path, Adapter())
        self.sequence = 0

    def tearDown(self):
        self.jobs.close()
        self.ledger.db.close()
        self.temp.cleanup()

    def add(self, description='Fictional lifecycle market'):
        self.sequence += 1
        preview = self.ledger.preview(
            f'Date,Description,Amount\n2026-03-{self.sequence:02d},{description},-13.17\n',
            'Fictional account', {})
        self.ledger.commit(preview['token'], [0])
        return max(self.ledger.transactions(), key=lambda row: row['id'])

    def learn(self):
        job = self.jobs.start()
        for _ in range(500):
            state = self.jobs.job(job['id'])
            if state['status'] != 'running':
                self.assertEqual(state['status'], 'complete')
                break
            time.sleep(.01)
        else:
            self.fail('Fictional categorization did not finish.')
        group = self.jobs.groups()['groups'][0]
        self.jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}],
                          learn=True)
        return self.jobs.rules()['rules'][0]

    def test_delete_category_rule_preserves_audit_manual_source_and_exact_receipt(self):
        manual = self.add()
        rule = self.learn()
        derived = self.add()
        source = self.ledger.transaction_source(derived['id'])
        preview = self.jobs.preview_rule('ledger', rule['id'], rule['revision'], 'delete')
        self.assertEqual(preview['affected_automatic'], 1)
        self.assertGreaterEqual(preview['protected_manual'], 1)
        self.assertEqual(len(self.jobs.rules()['rules']), 1)
        saved = self.jobs.change_rule(
            'ledger', rule['id'], rule['revision'], 'delete', preview['preview_token'],
            operation_id='a' * 32)
        self.assertTrue(saved['deleted'])
        self.assertEqual(self.jobs.rules()['rules'], [])
        audit = self.jobs.rules(include_deleted=True)['rules'][0]
        self.assertEqual((audit['id'], audit['revision'], audit['active'], audit['deleted']),
                         (rule['id'], rule['revision'] + 1, 0, 1))
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(rows[manual['id']]['category'], 'Groceries')
        self.assertEqual(rows[derived['id']]['category'], 'Uncategorized')
        self.assertEqual(self.ledger.transaction_source(derived['id']), source)
        self.assertEqual(rows[derived['id']]['amount_cents'], -1317)
        receipt = Planning(self.ledger).operation('a' * 32)
        self.assertEqual(receipt['status'], 'saved')
        self.assertEqual(receipt['receipt'], saved['receipt'])
        self.jobs.close()
        self.jobs = CategorizationJobs(self.path, Adapter())
        self.assertEqual(self.jobs.rules()['rules'], [])
        self.assertEqual(Planning(self.ledger).operation('a' * 32), receipt)
        self.assertEqual(self.add()['category'], 'Uncategorized')
        with self.assertRaises(Conflict):
            self.jobs.preview_rule('ledger', rule['id'], rule['revision'] + 1, 'update_category',
                                   category='Dining')

    def test_delete_global_type_rule_restores_derived_kind_and_allows_new_identity(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional lifecycle market', '', '', 'transfer')
        derived = self.add()
        self.assertEqual(derived['transaction_type'], 'transfer')
        rule = self.jobs.transaction_type_rules()['rules'][0]
        preview = self.jobs.preview_transaction_type_rule(rule['id'], rule['revision'], 'delete')
        self.assertEqual(preview['impacts']['derived'], 1)
        saved = self.jobs.update_transaction_type_rule(
            rule['id'], rule['revision'], 'delete', preview['preview_token'],
            operation_id='b' * 32)
        self.assertEqual(self.jobs.transaction_type_rules()['rules'], [])
        row = next(row for row in self.ledger.transactions() if row['id'] == derived['id'])
        self.assertEqual(row['transaction_type'], 'expense')
        self.assertEqual(row['amount_cents'], -1317)
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['receipt'], saved['receipt'])
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional lifecycle market', '', '', 'income')
        new = self.jobs.transaction_type_rules()['rules'][0]
        self.assertNotEqual(new['id'], rule['id'])
        audit = self.jobs.transaction_type_rules(include_deleted=True)['rules']
        retired = next(row for row in audit if row['id'] == rule['id'])
        self.assertEqual((retired['deleted'], retired['active'], retired['kind']), (1, 0, 'transfer'))

    def test_category_can_be_explicitly_learned_again_without_resurrecting_deleted_rule(self):
        self.add()
        rule = self.learn()
        preview = self.jobs.preview_rule('ledger', rule['id'], rule['revision'], 'delete')
        self.jobs.change_rule('ledger', rule['id'], rule['revision'], 'delete',
                              preview['preview_token'], operation_id='e' * 32)
        self.add()
        fresh = self.learn()
        self.assertNotEqual(fresh['id'], rule['id'])
        retired = next(row for row in self.jobs.rules(include_deleted=True)['rules']
                       if row['id'] == rule['id'])
        self.assertEqual((retired['active'], retired['deleted'], retired['revision']), (0, 1, 2))

    def test_cancel_and_stale_deletion_preserve_rule_and_later_manual_correction(self):
        self.add()
        rule = self.learn()
        derived = self.add()
        preview = self.jobs.preview_rule('ledger', rule['id'], rule['revision'], 'delete')
        self.assertEqual(self.jobs.rules()['rules'][0], rule)
        self.ledger.update(derived['id'], {'kind': 'expense', 'category': 'Dining',
                                          'irregular': False, 'group_name': ''})
        with self.assertRaises(Conflict):
            self.jobs.change_rule('ledger', rule['id'], rule['revision'], 'delete',
                                  preview['preview_token'], operation_id='f' * 32)
        self.assertEqual(self.jobs.rules()['rules'][0], rule)
        current = next(row for row in self.ledger.transactions() if row['id'] == derived['id'])
        self.assertEqual(current['category'], 'Dining')
        self.assertEqual(Planning(self.ledger).operation('f' * 32)['status'], 'absent')

    def test_sample_delete_rejects_changed_source_and_does_not_write_ledger(self):
        import hashlib
        labels = Path(self.temp.name) / 'fictional-labels.csv'
        labels.write_text('evidence_id,description,location,country\n'
                          'fictional-1,Fictional sample market,,CA\n')
        self.jobs.close()
        self.jobs = CategorizationJobs(self.path, Adapter(), sample_labels_path=labels)
        job = self.jobs.start('samples')
        for _ in range(500):
            if self.jobs.job(job['id'])['status'] != 'running':
                break
            time.sleep(.01)
        group = self.jobs.groups(source='samples')['groups'][0]
        self.jobs.approve('samples', [{'group_id': group['id'], 'revision': group['revision']}],
                          learn=True)
        rule = self.jobs.rules('samples')['rules'][0]
        preview = self.jobs.preview_rule('samples', rule['id'], rule['revision'], 'delete')
        original = labels.read_bytes()
        labels.write_bytes(original + b'fictional-2,Fictional second market,,CA\n')
        with self.assertRaises(Conflict):
            self.jobs.change_rule('samples', rule['id'], rule['revision'], 'delete',
                                  preview['preview_token'], operation_id='1' * 32)
        labels.write_bytes(original)
        self.assertEqual(rule['source_hash'], hashlib.sha256(original).hexdigest())
        saved = self.jobs.change_rule('samples', rule['id'], rule['revision'], 'delete',
                                      preview['preview_token'], operation_id='1' * 32)
        self.assertTrue(saved['deleted'])
        self.assertEqual(self.jobs.rules('samples')['rules'], [])
        self.assertEqual(self.ledger.transactions(), [])
        self.assertEqual(labels.read_bytes(), original)

    def test_inspection_separates_actual_provenance_from_matches_and_rejects_stale_pages(self):
        manual = self.add()
        rule = self.learn()
        derived = self.add()
        corrected = self.add()
        self.ledger.update(corrected['id'], {'kind': 'expense', 'category': 'Dining',
                                            'irregular': False, 'group_name': ''})
        calls = len(self.jobs.adapter.calls)
        before = self.ledger.transactions()
        data_version = self.ledger.db.execute('PRAGMA data_version').fetchone()[0]
        applied = self.jobs.rule_transactions('category', rule['id'], rule['revision'])
        self.assertEqual([item['transaction_id'] for item in applied['items']], [derived['id']])
        matches = self.jobs.rule_transactions('category', rule['id'], rule['revision'],
                                              view='matches', limit=1)
        self.assertEqual(matches['total'], 3)
        self.assertEqual(matches['counts']['applied'], 1)
        self.assertEqual(matches['counts']['protected'], 2)
        self.assertTrue(matches['items'][0]['protected'])
        preview = self.jobs.preview_rule('ledger', rule['id'], rule['revision'], 'delete')
        self.assertEqual(matches['preview_impacts'], {
            'pending': preview['affected_pending'], 'derived': preview['affected_automatic'],
            'protected': preview['protected_manual']})
        second = self.jobs.rule_transactions('category', rule['id'], rule['revision'],
            view='matches', offset=1, limit=1, snapshot_id=matches['snapshot_id'])
        self.assertNotEqual(second['items'][0]['transaction_id'], matches['items'][0]['transaction_id'])
        self.assertEqual(self.ledger.transactions(), before)
        self.assertEqual(len(self.jobs.adapter.calls), calls)
        self.assertEqual(self.ledger.db.execute('PRAGMA data_version').fetchone()[0], data_version)
        self.ledger.update(derived['id'], {'kind': 'expense', 'category': 'Home',
                                          'irregular': False, 'group_name': ''})
        with self.assertRaises(Conflict):
            self.jobs.rule_transactions('category', rule['id'], rule['revision'],
                view='matches', offset=2, limit=1, snapshot_id=matches['snapshot_id'])
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == manual['id'])['category'], 'Groceries')

    def test_type_inspection_uses_current_provenance_and_global_scope(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional lifecycle market', '', '', 'transfer')
        derived = self.add()
        manual = self.add()
        self.ledger.update(manual['id'], {'kind': 'expense', 'category': 'Dining',
                                         'irregular': False, 'group_name': ''})
        rule = self.jobs.transaction_type_rules()['rules'][0]
        applied = self.jobs.rule_transactions('type', rule['id'], rule['revision'])
        self.assertEqual([row['transaction_id'] for row in applied['items']], [derived['id']])
        matches = self.jobs.rule_transactions('type', rule['id'], rule['revision'], view='matches')
        self.assertEqual(matches['total'], 2)
        self.assertEqual(matches['counts']['protected'], 1)
        preview = self.jobs.preview_transaction_type_rule(rule['id'], rule['revision'], 'delete')
        self.assertEqual(matches['preview_impacts'], preview['impacts'])
        self.assertEqual(matches['items'][0]['reason'], 'Protected manual or linked decision.')

    def test_sample_inspection_exposes_only_hash_bound_evidence_not_ledger_purchases(self):
        labels = Path(self.temp.name) / 'fictional-inspection.csv'
        labels.write_text('evidence_id,description,location,country\n'
                          'fictional-inspection,Fictional sample market,,CA\n')
        self.add('Fictional sample market')
        self.jobs.close()
        self.jobs = CategorizationJobs(self.path, Adapter(), sample_labels_path=labels)
        job = self.jobs.start('samples')
        for _ in range(500):
            if self.jobs.job(job['id'])['status'] != 'running':
                break
            time.sleep(.01)
        else:
            self.fail('Fictional sample categorization did not finish.')
        group = self.jobs.groups(source='samples')['groups'][0]
        self.jobs.approve('samples', [{'group_id': group['id'], 'revision': group['revision']}],
                          learn=True)
        rule = self.jobs.rules('samples')['rules'][0]
        before = self.ledger.transactions()
        inspected = self.jobs.rule_transactions('category', rule['id'], rule['revision'],
                                                source='samples', view='matches')
        self.assertEqual(inspected['total'], 1)
        self.assertEqual(inspected['source_hash'], rule['source_hash'])
        self.assertEqual(inspected['counts']['applied'], 0)
        item = inspected['items'][0]
        self.assertEqual((item['record_kind'], item['evidence_id']),
                         ('sample_evidence', 'fictional-inspection'))
        self.assertIsNone(item['transaction_id'])
        self.assertIsNone(item['amount_cents'])
        self.assertTrue(item['protected'])
        self.assertEqual(self.ledger.transactions(), before)
        labels.write_text(labels.read_text() + 'fictional-new,Fictional other,,CA\n')
        with self.assertRaises(Conflict):
            self.jobs.rule_transactions('category', rule['id'], rule['revision'],
                source='samples', view='matches', snapshot_id=inspected['snapshot_id'])

    def test_match_inspection_respects_branches_accounts_direction_and_alias_exclusions(self):
        self.add()
        rule = self.learn()
        branch = self.add('Fictional lifecycle market North')
        preview = self.ledger.preview(
            'Date,Description,Amount\n2026-04-01,Fictional lifecycle market South,-1.00\n',
            'Fictional different account', {})
        self.ledger.commit(preview['token'], [0])
        preview = self.ledger.preview(
            'Date,Description,Amount\n'
            '2026-04-02,Fictional lifecycle market South,1.00\n'
            '2026-04-03,Fictional lifecycle markets North,-1.00\n',
            'Fictional account', {})
        self.ledger.commit(preview['token'], [0, 1])
        exact = self.jobs.rule_transactions('category', rule['id'], rule['revision'], view='matches')
        self.assertEqual(exact['total'], 1)
        preview = self.jobs.preview_rule('ledger', rule['id'], rule['revision'], 'update_scope',
                                         match_scope='branches')
        self.jobs.change_rule('ledger', rule['id'], rule['revision'], 'update_scope',
                              preview['preview_token'], match_scope='branches')
        rule = self.jobs.rules()['rules'][0]
        branches = self.jobs.rule_transactions('category', rule['id'], rule['revision'], view='matches')
        self.assertEqual(branches['total'], 2)
        self.assertEqual([row['transaction_id'] for row in branches['items'] if row['eligible']],
                         [branch['id']])
        alias = rule['aliases'][0]
        preview = self.jobs.preview_rule('ledger', rule['id'], rule['revision'], 'exclude_alias',
                                         alias_id=alias['id'])
        self.jobs.change_rule('ledger', rule['id'], rule['revision'], 'exclude_alias',
                              preview['preview_token'], alias_id=alias['id'])
        rule = self.jobs.rules()['rules'][0]
        excluded = self.jobs.rule_transactions('category', rule['id'], rule['revision'], view='matches')
        self.assertEqual([row['transaction_id'] for row in excluded['items']], [branch['id']])

    def test_application_pagination_keeps_all_distinct_purchases_and_exact_signed_amounts(self):
        self.add()
        rule = self.learn()
        source = 'Date,Description,Amount\n' + '\n'.join(
            f'2026-04-{index % 28 + 1:02d},Fictional lifecycle market,-1.01'
            for index in range(151))
        preview = self.ledger.preview(source, 'Fictional account', {})
        self.ledger.commit(preview['token'], list(range(151)))
        first = self.jobs.rule_transactions('category', rule['id'], rule['revision'], limit=17)
        self.assertEqual(first['total'], 151)
        identifiers, total = set(), 0
        for offset in range(0, 151, 17):
            page = self.jobs.rule_transactions('category', rule['id'], rule['revision'],
                offset=offset, limit=17, snapshot_id=first['snapshot_id'])
            self.assertLessEqual(len(page['items']), 17)
            self.assertEqual(page['total'], 151)
            identifiers.update(row['transaction_id'] for row in page['items'])
            total += sum(row['amount_cents'] for row in page['items'])
        self.assertEqual(len(identifiers), 151)
        self.assertEqual(total, -15251)
