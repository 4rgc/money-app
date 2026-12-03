"""Category-only review saves against fictional persisted proposal membership."""
import json
import threading
import uuid
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

from money.categorization_jobs import CategorizationJobs, Conflict
import test_review_transactions as review_transactions


class ReviewCategoryTests(unittest.TestCase):
    fields = review_transactions.ReviewTransactionsTests.fields
    setUp = review_transactions.ReviewTransactionsTests.setUp
    serve = review_transactions.ReviewTransactionsTests.serve
    stop_server = review_transactions.ReviewTransactionsTests.stop_server
    import_text = review_transactions.ReviewTransactionsTests.import_text
    run_job = review_transactions.ReviewTransactionsTests.run_job
    snapshot = review_transactions.ReviewTransactionsTests.snapshot
    route = '/api/categorization/transaction-category'
    request = review_transactions.ReviewTransactionsTests.request

    def payload(self, member=None, **changes):
        member = member or self.expected[0]
        return {
            'group_id': self.group['id'], 'revision': self.group['revision'],
            'transaction_id': member['id'], 'review_version': member['review_version'],
            'category': 'Dining', 'operation_id': uuid.uuid4().hex, **changes}

    def post(self, payload):
        request = Request(self.origin + self.route, json.dumps(payload).encode(),
                          headers={'Content-Type': 'application/json', 'Origin': self.origin})
        try:
            response = urlopen(request)
        except HTTPError as error:
            response = error
        with response:
            return response.status, json.loads(response.read())

    def test_two_individual_categories_then_group_learning_protects_manual(self):
        first, second = self.expected[:2]
        request = self.payload(first)
        status, receipt = self.post(request)
        self.assertEqual(status, 200, receipt)
        self.assertEqual(receipt, {
            'transaction_id': first['id'], 'category': 'Dining', 'kind': 'expense',
            'review_version': 1, 'manual_override': True,
            'operation_id': request['operation_id'], 'group_id': self.group['id'],
            'group_revision': 2, 'remaining': 22})
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM confirmed_category_rules').fetchone()[0], 0)
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM merchant_rules').fetchone()[0], 0)
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM exact_description_mappings').fetchone()[0], 0)
        status, receipt = self.post(self.payload(second, revision=2, category='Health'))
        self.assertEqual(status, 200, receipt)
        page = self.jobs.group_transactions(self.group['id'], 3, limit=100)
        self.assertEqual(page['total'], 21)
        self.assertNotIn(first['id'], [row['id'] for row in page['transactions']])
        self.assertNotIn(second['id'], [row['id'] for row in page['transactions']])
        self.jobs.approve('ledger', [{'group_id': self.group['id'], 'revision': 3}],
                          learn=True, remember_exact=True)
        self.assertEqual(self.jobs.transaction_category(first['id'])['category'], 'Dining')
        self.assertEqual(self.jobs.transaction_category(second['id'])['category'], 'Health')
        for row in page['transactions']:
            self.assertEqual(self.jobs.transaction_category(row['id'])['category'], 'Groceries')
        self.assertEqual(self.ledger.db.execute(
            'SELECT category FROM confirmed_category_rules').fetchone()[0], 'Groceries')
        self.assertEqual(self.ledger.db.execute(
            'SELECT category FROM exact_description_mappings').fetchone()[0], 'Groceries')

    def test_category_only_preserves_all_other_fields_and_merchant_evidence(self):
        member = self.expected[0]
        with self.ledger.db:
            self.ledger.db.execute(
                "UPDATE transactions SET irregular=1,group_name='Fictional trip' WHERE id=?",
                (member['id'],))
            self.ledger.db.execute('''INSERT INTO classification_decisions
                (transaction_id,status,merchant_source,merchant_id,merchant_name,
                 merchant_confidence,merchant_provenance,category_confidence,
                 normalization_version,rules_version,category_set_version)
                VALUES(?,'review','user','fictional-id','Fictional Market',0.75,
                       '{"fictional":"retained"}',0.25,'test','test','test')''', (member['id'],))
        before = dict(self.ledger.db.execute(
            'SELECT * FROM transactions WHERE id=?', (member['id'],)).fetchone())
        imports = [tuple(row) for row in self.ledger.db.execute('SELECT * FROM imports')]
        decision = self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE transaction_id=?', (member['id'],)).fetchone()
        self.jobs.save_transaction_category(**self.payload(member))
        after = dict(self.ledger.db.execute(
            'SELECT * FROM transactions WHERE id=?', (member['id'],)).fetchone())
        self.assertEqual(after, dict(before, category='Dining', review_version=1))
        self.assertEqual([tuple(row) for row in self.ledger.db.execute('SELECT * FROM imports')], imports)
        saved = dict(self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE transaction_id=?', (member['id'],)).fetchone())
        self.assertEqual(saved['status'], 'accepted')
        self.assertIsNone(saved['category_confidence'])
        self.assertEqual(saved['manual_override'], 1)
        if decision:
            for key in decision.keys():
                if key.startswith('merchant'):
                    self.assertEqual(saved[key], decision[key])

    def test_stale_wrong_group_and_wrong_member_are_atomic(self):
        other = next(row for row in self.ledger.transactions()
                     if row['description'] == 'Fictional Excluded Shop')
        invalid = [
            self.payload(group_id='0' * 64),
            self.payload(transaction_id=other['id']),
            self.payload(revision=2),
            self.payload(review_version=1),
        ]
        self.run_job('samples')
        sample = self.jobs.groups('samples')['groups'][0]
        invalid.append(self.payload(group_id=sample['id'], revision=sample['revision']))
        before = self.snapshot()
        for request in invalid:
            with self.subTest(request=request):
                status, body = self.post(request)
                self.assertEqual(status, 409, body)
                self.assertEqual(self.snapshot(), before)

    def test_strict_request_types_and_exact_keys(self):
        invalid = [dict(self.payload(), **{key: value}) for key, value in (
            ('source', 'ledger'), ('learn', True), ('type', 'expense'),
            ('kind', 'income'), ('remember_exact', True), ('irregular', True),
            ('revision', True), ('revision', 0), ('revision', 2**53),
            ('transaction_id', 2**53), ('transaction_id', True),
            ('review_version', -1), ('review_version', True), ('review_version', 2**53),
            ('category', 'Uncategorized'), ('category', 'dining'), ('category', {}),
            ('operation_id', 'A' * 32), ('operation_id', '0' * 31),
            ('group_id', 'A' * 64))]
        for key in self.payload():
            missing = self.payload()
            del missing[key]
            invalid.append(missing)
        before = self.snapshot()
        for request in invalid:
            with self.subTest(request=request):
                status, body = self.post(request)
                self.assertEqual(status, 400, body)
                self.assertEqual(self.snapshot(), before)

    def test_duplicate_and_other_tab_old_revision_are_noops(self):
        request = self.payload()
        self.jobs.save_transaction_category(**request)
        before = self.snapshot()
        for duplicate in (request, self.payload(self.expected[1]),
                          self.payload(self.expected[1], revision=2,
                                       operation_id=request['operation_id'])):
            status, body = self.post(duplicate)
            self.assertEqual(status, 409, body)
            self.assertEqual(self.snapshot(), before)

    def test_simultaneous_tabs_commit_only_one_revision(self):
        barrier = threading.Barrier(2)
        outcomes = []

        def save(request):
            barrier.wait(timeout=3)
            try:
                outcomes.append(self.jobs.save_transaction_category(**request))
            except Conflict:
                outcomes.append('conflict')

        tabs = [threading.Thread(target=save, args=(self.payload(member),))
                for member in self.expected[:2]]
        for tab in tabs:
            tab.start()
        for tab in tabs:
            tab.join(timeout=3)
            self.assertFalse(tab.is_alive())
        self.assertEqual(outcomes.count('conflict'), 1)
        self.assertEqual(sum(isinstance(outcome, dict) for outcome in outcomes), 1)
        self.assertEqual(self.jobs.group_transactions(self.group['id'], 2)['total'], 22)

    def test_prunes_changed_members_without_overwriting_and_deletes_last(self):
        target, changed, *others = self.expected
        for member in [changed, *others]:
            row = next(row for row in self.ledger.transactions() if row['id'] == member['id'])
            self.ledger.update(member['id'], {
                'kind': row['kind'], 'category': 'Shopping',
                'irregular': True, 'group_name': 'Fictional manual'})
        receipt = self.jobs.save_transaction_category(**self.payload(target))
        self.assertEqual(receipt['remaining'], 0)
        self.assertEqual(receipt['group_revision'], 2)
        self.assertIsNone(self.ledger.db.execute(
            'SELECT 1 FROM categorization_proposals WHERE group_key=?',
            (self.group['id'],)).fetchone())
        for member in [changed, *others]:
            self.assertEqual(self.jobs.transaction_category(member['id'])['category'], 'Shopping')
        saved = json.loads(self.ledger.db.execute(
            'SELECT category_provenance FROM classification_decisions WHERE transaction_id=?',
            (target['id'],)).fetchone()[0])
        self.assertEqual(saved['decision']['proposed_category'], 'Groceries')

    def test_preexisting_manual_or_mismatching_target_is_not_saved(self):
        for update in (
                "UPDATE transactions SET kind='transfer' WHERE id=?",
                "UPDATE transactions SET category='Other' WHERE id=?",
                'UPDATE transactions SET review_version=review_version+1 WHERE id=?'):
            with self.subTest(update=update):
                member = self.expected.pop()
                with self.ledger.db:
                    self.ledger.db.execute(update, (member['id'],))
                before = self.snapshot()
                with self.assertRaises(Conflict):
                    self.jobs.save_transaction_category(**self.payload(member))
                self.assertEqual(self.snapshot(), before)
        member = self.expected[0]
        self.ledger.update(member['id'], {
            'kind': 'expense', 'category': 'Uncategorized', 'irregular': False, 'group_name': ''})
        with self.ledger.db:
            self.ledger.db.execute(
                'UPDATE transactions SET review_version=0 WHERE id=?',
                (member['id'],))
        before = self.snapshot()
        with self.assertRaises(Conflict):
            self.jobs.save_transaction_category(**self.payload(member))
        self.assertEqual(self.snapshot(), before)

    def test_reconciliation_marker_survives_reopen_and_reads_never_mutate(self):
        request = self.payload()
        self.jobs.save_transaction_category(**request)
        reopened = CategorizationJobs(self.path)
        self.addCleanup(reopened.close)
        before = self.snapshot()
        status, state = self.request(f"transaction_id={request['transaction_id']}")
        self.assertEqual(status, 200, state)
        self.assertEqual(state, {
            'transaction_id': request['transaction_id'], 'category': 'Dining', 'kind': 'expense',
            'review_version': 1, 'manual_override': True, 'operation_id': request['operation_id']})
        self.assertEqual(reopened.transaction_category(request['transaction_id']), state)
        self.jobs.group_transactions(self.group['id'], 2)
        self.assertEqual(self.snapshot(), before)
        with self.assertRaises(Conflict):
            reopened.save_transaction_category(**request)

    def test_state_query_is_strict_and_does_not_trust_arbitrary_token(self):
        member = self.expected[0]
        with self.ledger.db:
            self.ledger.db.execute(
                '''INSERT INTO classification_decisions
                (transaction_id,status,category_provenance,normalization_version,
                 rules_version,category_set_version) VALUES(?,'review',?,'test','test','test')''',
                (member['id'], json.dumps({'operation_id': uuid.uuid4().hex})))
        before = self.snapshot()
        status, state = self.request(f"transaction_id={member['id']}")
        self.assertEqual(status, 200)
        self.assertIsNone(state['operation_id'])
        self.assertIs(state['manual_override'], False)
        for query in ('', 'transaction_id=0', 'transaction_id=-1', 'transaction_id=true',
                      'transaction_id=1.0', f"transaction_id={2**53}",
                      'transaction_id=999999', 'transaction_id=1&source=ledger',
                      'transaction_id=1&transaction_id=1', 'id=1'):
            with self.subTest(query=query):
                status, body = self.request(query)
                self.assertEqual(status, 400, body)
        self.assertEqual(self.snapshot(), before)

    def test_unrelated_malformed_provenance_does_not_block_save_or_duplicate_check(self):
        unrelated = next(row for row in self.ledger.transactions()
                         if row['description'] == 'Fictional Excluded Shop')
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO classification_decisions
                (transaction_id,status,category_provenance,normalization_version,
                 rules_version,category_set_version)
                VALUES(?,'review','{invalid legacy JSON','test','test','test')''',
                (unrelated['id'],))
        before = dict(self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE transaction_id=?',
            (unrelated['id'],)).fetchone())
        request = self.payload()
        status, receipt = self.post(request)
        self.assertEqual(status, 200, receipt)
        snapshot = self.snapshot()
        status, body = self.post(request)
        self.assertEqual(status, 409, body)
        self.assertEqual(self.snapshot(), snapshot)
        self.assertEqual(dict(self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE transaction_id=?',
            (unrelated['id'],)).fetchone()), before)

    def test_malformed_and_nonobject_provenance_reads_return_null_without_writes(self):
        member = self.expected[0]
        self.jobs.save_transaction_category(**self.payload(member))
        for provenance in ('{invalid legacy JSON', '', 'null', '[]', '["operation_id"]',
                           '"legacy text"', '42', 'true'):
            with self.subTest(provenance=provenance):
                with self.ledger.db:
                    self.ledger.db.execute('''UPDATE classification_decisions
                        SET category_provenance=? WHERE transaction_id=?''',
                        (provenance, member['id']))
                before = self.snapshot()
                status, state = self.request(f"transaction_id={member['id']}")
                self.assertEqual(status, 200, state)
                self.assertEqual(state, {
                    'transaction_id': member['id'], 'category': 'Dining', 'kind': 'expense',
                    'review_version': 1, 'manual_override': True, 'operation_id': None})
                self.assertEqual(self.jobs.transaction_category(member['id']), state)
                self.assertEqual(self.snapshot(), before)

    def test_nonexpense_category_save_does_not_create_spending(self):
        for kind in ('income', 'transfer', 'investment', 'contribution', 'unreviewed'):
            with self.subTest(kind=kind):
                description = f'Fictional {kind}'
                self.import_text(f'Date,Description,Amount\n2026-03-01,{description},-100.00\n')
                with self.ledger.db:
                    self.ledger.db.execute('UPDATE transactions SET kind=? WHERE description=?',
                                           (kind, description))
                self.run_job()
                group = next(group for group in self.jobs.groups()['groups']
                             if group['description'] == description)
                member = self.jobs.group_transactions(group['id'], group['revision'])['transactions'][0]
                before = self.ledger.summary()
                with patch.object(self.jobs.adapter, 'decide', side_effect=AssertionError('No model')):
                    receipt = self.jobs.save_transaction_category(
                        **self.payload(member, group_id=group['id'], revision=group['revision']))
                self.assertEqual(receipt['kind'], kind)
                self.assertEqual(receipt['remaining'], 0)
                self.assertEqual(self.ledger.summary(), before)

    def test_worker_started_before_save_cannot_replace_corrected_proposal(self):
        entered = threading.Event()
        release = threading.Event()
        from money import categorization
        original = categorization.propose

        def paused(*args, **kwargs):
            entered.set()
            if not release.wait(3):
                raise AssertionError('Fictional worker was not released')
            return original(*args, **kwargs)

        with self.ledger.db:
            self.ledger.db.execute('DELETE FROM categorization_cache')
        with patch('money.categorization.propose', side_effect=paused):
            job = self.jobs.start()
            self.assertTrue(entered.wait(3))
            try:
                receipt = self.jobs.save_transaction_category(**self.payload())
            finally:
                release.set()
            self.jobs._thread.join(timeout=3)
            self.assertFalse(self.jobs._thread.is_alive())
        self.assertEqual(self.jobs.job(job['id'])['status'], 'complete')
        group = next(group for group in self.jobs.groups()['groups']
                     if group['id'] == self.group['id'])
        self.assertEqual(group['revision'], receipt['group_revision'])
        self.assertEqual(group['occurrences'], receipt['remaining'])
        self.assertEqual(self.jobs.transaction_category(self.expected[0]['id'])['category'], 'Dining')


if __name__ == '__main__':
    unittest.main()
