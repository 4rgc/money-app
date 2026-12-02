import tempfile
import unittest
from pathlib import Path

from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger, ReviewConflict


class TransferWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.ledger = Ledger(Path(self.temp.name) / 'fictional.db')

    def tearDown(self):
        self.ledger.db.close()
        self.temp.cleanup()

    def add(self, account, amount, description='Possible move', date='2026-02-01'):
        source = f'Date,Description,Amount\n{date},{description},{amount / 100:.2f}\n'
        preview = self.ledger.preview(source, account, {})
        self.ledger.commit(preview['token'], [0])
        return self.ledger.db.execute('SELECT max(id) FROM transactions').fetchone()[0]

    @staticmethod
    def transfer_fields(category='Other'):
        return {'kind': 'transfer', 'category': category,
                'irregular': False, 'group_name': ''}

    def classify(self, transaction_id, category='Other'):
        self.ledger.update(transaction_id, self.transfer_fields(category))

    def test_unpaired_transfers_are_editable_expense_or_offset_not_income(self):
        debit = self.add('Chequing', -1250)
        credit = self.add('Credit', 400)
        self.classify(debit)
        self.classify(credit)
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(rows[debit]['kind'], 'expense')
        self.assertEqual(rows[debit]['transaction_type'], 'transfer')
        self.assertEqual(rows[debit]['transfer_status'], 'unpaired')
        self.assertEqual(rows[credit]['transaction_type'], 'transfer')
        self.assertEqual(self.ledger.report(include_irregular=True)['summary']['categories'],
                         {'Other': 850})
        self.assertEqual({row['id'] for row in self.ledger.review_transfers()}, {debit, credit})
        self.ledger.update(credit, self.transfer_fields('Dining'))
        self.assertEqual(self.ledger.report(include_irregular=True)['summary']['categories'],
                         {'Other': 1250, 'Dining': -400})
        self.assertIn(credit, {row['id'] for row in self.ledger.review_transfers()})

    def test_unique_pair_in_either_import_order_and_pair_correction(self):
        first = self.add('Savings', 2350)
        self.classify(first, 'Groceries')
        before_pair = next(row for row in self.ledger.transactions() if row['id'] == first)
        second = self.add('Chequing', -2350)
        self.classify(second, 'Other')
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(rows[first]['transfer_status'], 'paired')
        self.assertEqual(rows[second]['paired_transaction_id'], first)
        self.assertGreater(rows[first]['review_version'], before_pair['review_version'])
        self.assertEqual(self.ledger.review_transfers(), [])
        self.assertEqual(self.ledger.report(include_irregular=True)['summary']['total_cents'], 0)
        with self.assertRaises(ReviewConflict):
            self.ledger.update(first, self.transfer_fields('Groceries'),
                expected={'kind': before_pair['kind'], 'category': before_pair['category'],
                          'irregular': before_pair['irregular'],
                          'group_name': before_pair['group_name']},
                expected_review_version=before_pair['review_version'])
        # Reclassifying one leg unpairs both and preserves the other leg's category.
        paired = next(row for row in self.ledger.transactions() if row['id'] == second)
        self.ledger.update(second, {'kind': 'expense', 'category': 'Transportation',
                                   'irregular': False, 'group_name': ''},
            expected={'kind': paired['kind'], 'category': paired['category'],
                      'irregular': paired['irregular'], 'group_name': paired['group_name']},
            expected_review_version=paired['review_version'])
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(rows[first]['transfer_status'], 'unpaired')
        self.assertEqual(rows[first]['category'], 'Groceries')
        self.assertIsNone(rows[second]['transfer_status'])

    def test_same_account_and_collisions_do_not_pair(self):
        debit = self.add('Chequing', -500)
        credit = self.add('Chequing', 500)
        self.classify(debit)
        self.classify(credit)
        debit_two = self.add('Savings', -700)
        debit_three = self.add('Cash', -700)
        positive = self.add('Investment account', 700)
        for transaction_id in (debit_two, debit_three, positive):
            self.classify(transaction_id)
        self.assertEqual(len(self.ledger.review_transfers()), 5)
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)

    def test_pairing_requires_unique_match_from_both_legs(self):
        scenarios = (
            (('Out A', -1000), ('Out B', -1000), ('In A', 1000)),
            (('In A', 1000), ('In B', 1000), ('Out A', -1000)),
        )
        for index, scenario in enumerate(scenarios):
            with self.subTest(scenario=index):
                pair_count_before = self.ledger.db.execute(
                    'SELECT count(*) FROM transfer_pairs').fetchone()[0]
                entries = [self.add(account, amount, f'Ambiguous {index} {account}')
                           for account, amount in scenario]
                versions = {row['id']: row['review_version'] for row in self.ledger.transactions()}
                for transaction_id in entries:
                    self.classify(transaction_id)
                classified_versions = {
                    row['id']: row['review_version'] for row in self.ledger.transactions()
                    if row['id'] in entries
                }
                # Editing an already-confirmed candidate must not turn an ambiguous
                # history into a first-come, first-served match.
                self.ledger.update(entries[0], self.transfer_fields('Dining'))
                rows = {row['id']: row for row in self.ledger.transactions()}
                self.assertTrue(all(rows[transaction_id]['transfer_status'] == 'unpaired'
                                    for transaction_id in entries))
                self.assertTrue(all(rows[transaction_id]['amount_cents'] == scenario[position][1]
                                    for position, transaction_id in enumerate(entries)))
                self.assertTrue(all(rows[transaction_id]['review_version'] >= versions[transaction_id]
                                    for transaction_id in entries))
                self.assertEqual(rows[entries[0]]['review_version'],
                                 classified_versions[entries[0]] + 2)
                self.assertTrue(all(rows[transaction_id]['review_version'] ==
                                    classified_versions[transaction_id]
                                    for transaction_id in entries[1:]))
                self.assertEqual(self.ledger.db.execute(
                    'SELECT count(*) FROM transfer_pairs').fetchone()[0], pair_count_before)

    def test_import_batch_marks_all_saved_transfer_candidates_before_pairing(self):
        debit = self.add('Existing debit', -1000, 'Fictional outgoing')
        self.classify(debit)
        with self.ledger.db:
            from money.transfers import remember_type
            remember_type(self.ledger.db, 'Fictional incoming', 'Destination', '',
                          'transfer')
        preview = self.ledger.preview(
            'Date,Description,Amount\n'
            '2026-02-02,Fictional incoming,10.00\n'
            '2026-02-02,Fictional incoming,10.00\n',
            'Destination', {})
        self.ledger.commit(preview['token'], [0, 1])
        rows = self.ledger.transactions()
        matching = [row for row in rows if row['description'] in
                    ('Fictional outgoing', 'Fictional incoming')]
        self.assertEqual(len(matching), 3)
        self.assertTrue(all(row['transfer_status'] == 'unpaired' for row in matching))
        self.assertEqual({row['amount_cents'] for row in matching}, {-1000, 1000})
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)

    def test_approval_batch_marks_all_group_members_before_pairing(self):
        debit = self.add('Existing debit', -1000, 'Approved outgoing')
        self.classify(debit)
        credit_a = self.add('Destination', 1000, 'Approved incoming')
        credit_b = self.add('Destination', 1000, 'Approved incoming', '2026-02-02')

        class Adapter:
            model = 'fictional-approval-batch'
            def decide(self, evidence, *, decision):
                if decision == 'type':
                    return {'choice': 'income'}
                return {'scores': {**{category: 0 for category in
                                     ('Dining', 'Home', 'Health', 'Entertainment', 'Groceries',
                                      'Transportation', 'Shopping', 'Utilities', 'Other')},
                                   'insufficient': -1}}

        jobs = CategorizationJobs(
            self.ledger.db.execute('PRAGMA database_list').fetchone()[2], Adapter())
        try:
            started = jobs.start()
            for _ in range(300):
                result = jobs.job(started['id'])
                if result['status'] != 'running':
                    break
                import time
                time.sleep(.01)
            group = jobs.groups()['groups'][0]
            jobs.approve('ledger', [{
                'group_id': group['id'], 'revision': group['revision'],
                'kind': 'transfer', 'category': 'Other',
            }])
        finally:
            jobs.close()
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual({rows[item]['transfer_status'] for item in (debit, credit_a, credit_b)},
                         {'unpaired'})
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)

    def test_legacy_shaped_expense_save_preserves_transfer_intent_but_versioned_expense_clears(self):
        unpaired = self.add('Unpaired account', -1200, 'Unpaired movement')
        self.classify(unpaired)
        row = next(row for row in self.ledger.transactions() if row['id'] == unpaired)
        legacy = self.ledger.update(unpaired, {
            'kind': 'expense', 'category': 'Dining',
            'irregular': False, 'group_name': '',
        }, expected={'kind': row['kind'], 'category': row['category'],
                     'irregular': row['irregular'], 'group_name': row['group_name']})
        self.assertEqual((legacy['transfer_status'], legacy['transaction_type']),
                         ('unpaired', 'transfer'))

        debit = self.add('Paired debit', -1500, 'Paired movement')
        credit = self.add('Paired credit', 1500, 'Paired movement')
        self.classify(debit)
        self.classify(credit)
        before = {row['id']: row for row in self.ledger.transactions()}
        legacy_pair = self.ledger.update(debit, {
            'kind': 'expense', 'category': 'Travel',
            'irregular': False, 'group_name': '',
        }, expected={'kind': before[debit]['kind'], 'category': before[debit]['category'],
                     'irregular': before[debit]['irregular'],
                     'group_name': before[debit]['group_name']})
        after_legacy = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual((legacy_pair['transfer_status'], legacy_pair['paired_transaction_id']),
                         ('paired', credit))
        self.assertEqual(after_legacy[credit]['paired_transaction_id'], debit)
        self.assertEqual(after_legacy[credit]['amount_cents'], 1500)

        explicit = self.ledger.update(debit, {
            'kind': 'expense', 'category': 'Dining',
            'irregular': False, 'group_name': '',
        }, expected={'kind': after_legacy[debit]['kind'],
                     'category': after_legacy[debit]['category'],
                     'irregular': after_legacy[debit]['irregular'],
                     'group_name': after_legacy[debit]['group_name']},
           expected_review_version=after_legacy[debit]['review_version'])
        final = {row['id']: row for row in self.ledger.transactions()}
        self.assertIsNone(explicit['transfer_status'])
        self.assertEqual(final[credit]['transfer_status'], 'unpaired')
        self.assertGreater(final[credit]['review_version'],
                           after_legacy[credit]['review_version'])
        self.assertEqual(final[debit]['amount_cents'], -1500)

    def test_versioned_conflicts_and_missing_ids_remain_conservative(self):
        transaction_id = self.add('CAS account', -600, 'CAS movement')
        self.classify(transaction_id)
        row = next(row for row in self.ledger.transactions() if row['id'] == transaction_id)
        fields = {'kind': 'expense', 'category': 'Other',
                  'irregular': False, 'group_name': ''}
        with self.assertRaises(ReviewConflict):
            self.ledger.update(transaction_id, fields, expected={
                'kind': 'expense', 'category': 'stale',
                'irregular': False, 'group_name': '',
            }, expected_review_version=row['review_version'])
        with self.assertRaises(ReviewConflict):
            self.ledger.update(transaction_id, fields,
                              expected_review_version=row['review_version'] - 1)
        with self.assertRaises(ValueError):
            self.ledger.update(transaction_id, fields, expected_review_version=-1)
        with self.assertRaises(ValueError):
            self.ledger.update(999999, fields)
        saved = next(row for row in self.ledger.transactions() if row['id'] == transaction_id)
        self.assertEqual((saved['transfer_status'], saved['category']),
                         ('unpaired', row['category']))

    def test_legacy_confirmed_transfer_reporting_is_not_reinterpreted(self):
        transaction_id = self.add('Old account', -730)
        with self.ledger.db:
            self.ledger.db.execute("UPDATE transactions SET kind='transfer' WHERE id=?",
                                   (transaction_id,))
        row = self.ledger.transactions()[0]
        self.assertEqual(row['transfer_status'], 'legacy')
        self.assertEqual(row['transaction_type'], 'transfer')
        self.assertEqual(self.ledger.report(include_irregular=True)['summary']['total_cents'], 0)
        self.assertEqual(self.ledger.db.execute(
            'SELECT transfer_intent FROM transactions WHERE id=?', (transaction_id,)).fetchone()[0], 0)
        result = self.ledger.update(transaction_id, self.transfer_fields('Dining'),
            expected={'kind': 'transfer', 'category': row['category'],
                      'irregular': row['irregular'], 'group_name': row['group_name']},
            expected_review_version=row['review_version'])
        self.assertEqual(result['transfer_status'], 'legacy')
        self.assertEqual(self.ledger.summary(include_irregular=True)['total_cents'], 0)

    def test_saved_type_reuse_and_conflicting_collision_abstains(self):
        original = self.add('Chequing', -880, 'Remembered move')
        with self.ledger.db:
            from money.transfers import remember_type
            remember_type(self.ledger.db, 'Remembered move', 'Chequing', '', 'transfer')
        later = self.add('Chequing', -880, 'Remembered move', '2026-02-02')
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == later)['transaction_type'], 'transfer')
        self.assertNotEqual(original, later)

    def test_positive_sign_default_remains_user_confirmable_as_transfer(self):
        outgoing = self.add('Savings', -4217, 'Account movement')
        self.classify(outgoing)
        incoming = self.add('Checking', 4217, 'Account movement')
        before = next(row for row in self.ledger.transactions() if row['id'] == incoming)
        self.assertEqual((before['kind'], before['transaction_type']), ('income', 'income'))

        class ProposalAdapter:
            model = 'fictional-transfer-proposal'
            def decide(self, evidence, *, decision):
                if decision == 'type':
                    return {'choice': 'income'}
                return {'scores': {**{category: 0 for category in
                                     ('Dining', 'Home', 'Health', 'Entertainment', 'Groceries',
                                      'Transportation', 'Shopping', 'Utilities', 'Other')},
                                   'insufficient': -1}}

        jobs = CategorizationJobs(self.ledger.db.execute('PRAGMA database_list').fetchone()[2],
                                  ProposalAdapter())
        try:
            started = jobs.start()
            for _ in range(300):
                result = jobs.job(started['id'])
                if result['status'] != 'running':
                    break
                import time
                time.sleep(.01)
            self.assertEqual(next(row for row in self.ledger.transactions()
                                  if row['id'] == incoming)['transfer_status'], None)
            proposal = jobs.groups()['groups'][0]
            jobs.approve('ledger', [{
                'group_id': proposal['id'], 'revision': proposal['revision'],
                'kind': 'transfer', 'category': 'Other',
            }])
        finally:
            jobs.close()
        saved = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(saved[incoming]['transfer_status'], 'paired')
        self.assertEqual(saved[outgoing]['paired_transaction_id'], incoming)
        self.assertEqual(self.ledger.report(include_irregular=True)['summary']['total_cents'], 0)


if __name__ == '__main__':
    unittest.main()
