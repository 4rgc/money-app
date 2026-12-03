import tempfile
import unittest
from pathlib import Path

from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money.transfers import remember_type


class TransactionTypeRuleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'fictional.db'
        self.ledger = Ledger(self.path)
        self.jobs = CategorizationJobs(self.path)

    def tearDown(self):
        self.jobs.close()
        self.ledger.db.close()
        self.temp.cleanup()

    def add(self, date='2026-03-01', amount='-12.00'):
        preview = self.ledger.preview(
            f'Date,Description,Amount\n{date},Fictional type,{amount}\n',
            'Checking', {})
        self.ledger.commit(preview['token'], [0])
        return self.ledger.db.execute('SELECT max(id) FROM transactions').fetchone()[0]

    def test_confirmed_type_rule_reuses_normalized_type_and_keeps_category_independent(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking', '', 'transfer')
        transaction_id = self.add()
        row = next(row for row in self.ledger.transactions() if row['id'] == transaction_id)
        self.assertEqual((row['kind'], row['transaction_type'], row['category']),
                         ('expense', 'transfer', 'Other'))
        rules = self.jobs.transaction_type_rules()['rules']
        self.assertEqual({key: rules[0][key] for key in (
            'description', 'account_scope', 'institution_scope', 'kind',
            'active', 'revision', 'match_scope')},
            {'description': 'fictional type', 'account_scope': 'Checking',
             'institution_scope': '', 'kind': 'transfer', 'active': 1,
              'revision': 1, 'match_scope': 'exact'})

    def test_confirmed_paypal_transfer_type_is_saved_and_reused_for_bank_rows(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking',
                          '', 'paypal_transfer', direction_scope='outflow')
        transaction_id = self.add()
        row = next(row for row in self.ledger.transactions() if row['id'] == transaction_id)
        self.assertEqual((row['kind'], row['transaction_type'], row['paypal_transfer_status'],
                          row['category']),
                         ('expense', 'paypal_transfer', 'pending', 'Other'))

    def test_saved_paypal_transfer_rule_cannot_reclassify_paypal_account_events(self):
        import csv
        import io
        from money.paypal import HEADERS

        paypal = self.ledger.create_account(
            'Fictional dedicated PayPal', 'd' * 32, 'paypal')['account']
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', '', '',
                          'paypal_transfer')
        output = io.StringIO()
        writer = csv.DictWriter(output, fieldnames=HEADERS)
        writer.writeheader()
        writer.writerow(dict(zip(HEADERS, [
            '03/01/2026', '09:00:00', 'UTC', 'Fictional type',
            'Express Checkout Payment', 'Completed', 'CAD', '-12.00', '0.00',
            '-12.00', '', '', '', 'fictional-paypal-event', '',
        ])))
        preview = self.ledger.preview(
            output.getvalue(), account_id=paypal['id'],
            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], [0])
        row = next(row for row in self.ledger.transactions() if row['account'] == paypal['name'])
        self.assertEqual(row['transaction_type'], 'expense')
        self.assertIsNone(row.get('paypal_transfer_status'))

    def test_direction_scoped_type_rules_do_not_reclassify_opposite_sign(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking', '', 'transfer',
                          direction_scope='outflow')
        self.add()
        positive = self.add('2026-03-02', '12.00')
        row = next(row for row in self.ledger.transactions() if row['id'] == positive)
        self.assertEqual((row['kind'], row['transaction_type']), ('income', 'income'))
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking', '', 'transfer',
                          direction_scope='inflow')
        later = self.add('2026-03-03', '12.00')
        row = next(row for row in self.ledger.transactions() if row['id'] == later)
        self.assertEqual((row['kind'], row['transaction_type']), ('expense', 'transfer'))

    def test_type_rule_correction_stages_all_candidates_before_pairing(self):
        outgoing_preview = self.ledger.preview(
            'Date,Description,Amount\n2026-03-01,Existing outgoing,-10.00\n',
            'Existing account', {})
        self.ledger.commit(outgoing_preview['token'], [0])
        outgoing = self.ledger.transactions()[0]
        self.ledger.update(outgoing['id'], {
            'kind': 'transfer', 'category': 'Other',
            'irregular': False, 'group_name': '',
        })

        with self.ledger.db:
            remember_type(self.ledger.db, 'Incoming movement', 'Destination', '',
                          'investment', direction_scope='inflow')
        incoming_preview = self.ledger.preview(
            'Date,Description,Amount\n'
            '2026-03-02,Incoming movement,10.00\n'
            '2026-03-03,Incoming movement,10.00\n',
            'Destination', {})
        self.ledger.commit(incoming_preview['token'], [0, 1])
        rule = next(rule for rule in self.jobs.transaction_type_rules()['rules']
                    if rule['description'] == 'incoming movement')
        preview = self.jobs.preview_transaction_type_rule(
            rule['id'], rule['revision'], 'update_type', 'transfer')
        result = self.jobs.update_transaction_type_rule(
            rule['id'], rule['revision'], 'update_type',
            preview['preview_token'], 'transfer')
        self.assertEqual(result['kind'], 'transfer')
        rows = self.ledger.transactions()
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(row['transfer_status'] == 'unpaired' for row in rows))
        self.assertEqual(sorted(row['amount_cents'] for row in rows),
                         [-1000, 1000, 1000])
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)

    def test_saved_type_rule_can_be_corrected_to_paypal_transfer(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking', '', 'expense',
                          direction_scope='outflow')
        first = self.add()
        rows = self.ledger.transactions()
        self.assertEqual(rows[0]['id'], first)
        rule = self.jobs.transaction_type_rules()['rules'][0]
        preview = self.jobs.preview_transaction_type_rule(
            rule['id'], rule['revision'], 'update_type', 'paypal_transfer')
        result = self.jobs.update_transaction_type_rule(
            rule['id'], rule['revision'], 'update_type',
            preview['preview_token'], 'paypal_transfer')
        self.assertEqual(result['kind'], 'paypal_transfer')
        saved = self.ledger.transactions()[0]
        self.assertEqual((saved['kind'], saved['transaction_type'],
                          saved['paypal_transfer_status'], saved['category']),
                         ('expense', 'paypal_transfer', 'pending', 'Other'))

    def test_learned_type_reuses_for_off_limit_pending_rows_before_category_cascade(self):
        from money.categorization import CATEGORIES
        from money.categorization_jobs import CategorizationJobs

        incoming_preview = self.ledger.preview(
            'Date,Description,Amount\n2026-03-01,Existing incoming,2.00\n',
            'Other account', {})
        self.ledger.commit(incoming_preview['token'], [0])
        incoming_id = self.ledger.transactions()[0]['id']
        self.ledger.update(incoming_id, {
            'kind': 'transfer', 'category': 'Other',
            'irregular': False, 'group_name': '',
        })
        pending_preview = self.ledger.preview(
            'Date,Description,Amount\n'
            '2026-03-02,Fictional recurring transfer,-1.00\n'
            '2026-03-03,Fictional recurring transfer,-2.00\n',
            'Checking', {})
        self.ledger.commit(pending_preview['token'], [0, 1])
        rows = self.ledger.transactions()
        first_id = next(row['id'] for row in rows
                        if row['date'] == '2026-03-02')
        later_id = next(row['id'] for row in rows
                        if row['date'] == '2026-03-03')

        class Adapter:
            model = 'fictional-type-reuse'
            calls = []
            def decide(self, evidence, *, decision):
                self.calls.append(decision)
                if decision == 'type':
                    return {'choice': 'expense'}
                return {'scores': {**{category: 0 for category in CATEGORIES},
                                   'insufficient': -1}}

        adapter = Adapter()
        jobs = CategorizationJobs(self.path, adapter)
        try:
            started = jobs.start(limit=1)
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
            }], learn=True)
            calls_after_learning = list(adapter.calls)

            rerun = jobs.start(limit=10)
            self.assertEqual(rerun['total'], 0)
            self.assertEqual(adapter.calls, calls_after_learning)
        finally:
            jobs.close()

        saved = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual((saved[first_id]['transaction_type'],
                          saved[first_id]['transfer_status']), ('transfer', 'unpaired'))
        self.assertEqual((saved[later_id]['transaction_type'], saved[later_id]['category'],
                          saved[later_id]['transfer_status'],
                          saved[later_id]['paired_transaction_id']),
                         ('transfer', 'Other', 'paired', incoming_id))
        self.assertEqual(saved[incoming_id]['paired_transaction_id'], later_id)

        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        reopened = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(reopened[later_id]['transfer_status'], 'paired')
        self.assertEqual(reopened[incoming_id]['paired_transaction_id'], later_id)

    def test_saved_expense_type_continues_category_review_without_type_inference(self):
        from money.categorization import CATEGORIES
        from money.categorization_jobs import CategorizationJobs

        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking', '', 'expense',
                          direction_scope='outflow')
        transaction_id = self.add()

        class Adapter:
            model = 'fictional-expense-type-review'
            calls = []
            def decide(self, evidence, *, decision):
                self.calls.append(decision)
                if decision == 'type':
                    return {'choice': 'income'}
                return {'scores': {**{category: (4 if category == 'Groceries' else 0)
                                      for category in CATEGORIES},
                                   'insufficient': -1}}

        adapter = Adapter()
        jobs = CategorizationJobs(self.path, adapter)
        try:
            started = jobs.start(limit=10)
            for _ in range(300):
                result = jobs.job(started['id'])
                if result['status'] != 'running':
                    break
                import time
                time.sleep(.01)
            saved = next(row for row in self.ledger.transactions()
                         if row['id'] == transaction_id)
            group = jobs.groups()['groups'][0]
        finally:
            jobs.close()
        self.assertEqual(adapter.calls, ['category'])
        self.assertEqual((saved['kind'], saved['transaction_type'], saved['category']),
                         ('expense', 'expense', 'Uncategorized'))
        self.assertIsNotNone(self.ledger.db.execute(
            'SELECT type_rule_id FROM transactions WHERE id=?', (transaction_id,)).fetchone()[0])
        self.assertEqual(group['proposed_kind'], 'expense')
        self.assertEqual(group['proposed_category'], 'Groceries')

    def test_category_only_rule_does_not_change_provisional_income_type(self):
        from money.categorization import CATEGORIES
        from money.categorization_jobs import CategorizationJobs
        from money.merchant_matching import MATCHING_VERSION, core

        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO confirmed_category_rules
                (source,core,account_scope,direction_scope,category,matching_version)
                VALUES('ledger',?,'Checking','inflow','Groceries',?)''',
                (core('Fictional type'), MATCHING_VERSION))
        transaction_id = self.add('2026-03-02', '12.00')

        class Adapter:
            model = 'fictional-income-review'
            def decide(self, evidence, *, decision):
                if decision == 'type':
                    return {'choice': 'income'}
                return {'scores': {**{category: 0 for category in CATEGORIES},
                                   'insufficient': -1}}

        jobs = CategorizationJobs(self.path, Adapter())
        try:
            started = jobs.start(limit=10)
            for _ in range(300):
                result = jobs.job(started['id'])
                if result['status'] != 'running':
                    break
                import time
                time.sleep(.01)
        finally:
            jobs.close()
        saved = next(row for row in self.ledger.transactions()
                     if row['id'] == transaction_id)
        self.assertEqual((saved['kind'], saved['transaction_type'], saved['category']),
                         ('income', 'income', 'Uncategorized'))

    def test_learned_type_rescan_preserves_explicitly_excluded_groups(self):
        from money.categorization import CATEGORIES
        from money.categorization_jobs import CategorizationJobs

        preview = self.ledger.preview(
            'Date,Description,Amount,Location\n'
            '2026-03-01,Fictional shared pattern,-1.00,Fictional North\n'
            '2026-03-02,Fictional shared pattern,-2.00,Fictional South\n'
            '2026-03-03,Fictional shared pattern,-3.00,Fictional East\n',
            'Checking', {})
        self.ledger.commit(preview['token'], [0, 1, 2])

        class Adapter:
            model = 'fictional-exclusion-review'
            def decide(self, evidence, *, decision):
                if decision == 'type':
                    return {'choice': 'expense'}
                return {'scores': {**{category: 0 for category in CATEGORIES},
                                   'insufficient': -1}}

        jobs = CategorizationJobs(self.path, Adapter())
        try:
            started = jobs.start(limit=10)
            for _ in range(300):
                result = jobs.job(started['id'])
                if result['status'] != 'running':
                    break
                import time
                time.sleep(.01)
            groups = jobs.groups(status='pending')['groups']
            self.assertEqual(len(groups), 3)
            selected = next(group for group in groups if group['location'] == 'Fictional North')
            excluded = next(group for group in groups if group['location'] == 'Fictional South')
            auto_reused = next(group for group in groups if group['location'] == 'Fictional East')
            selected_id = jobs.group_transactions(
                selected['id'], selected['revision'])['transactions'][0]['id']
            excluded_id = jobs.group_transactions(
                excluded['id'], excluded['revision'])['transactions'][0]['id']
            auto_reused_id = jobs.group_transactions(
                auto_reused['id'], auto_reused['revision'])['transactions'][0]['id']
            before_transaction = tuple(self.ledger.db.execute('''SELECT kind,category,irregular,
                group_name,review_version,type_rule_id,type_rule_revision,
                type_rule_baseline_kind,transfer_intent,amount_cents
                FROM transactions WHERE id=?''', (excluded_id,)).fetchone())
            before_proposal = self.ledger.db.execute('''SELECT revision,baseline,status
                FROM categorization_proposals WHERE source='ledger' AND group_key=?''',
                (excluded['id'],)).fetchone()
            jobs.approve('ledger', [{
                'group_id': selected['id'], 'revision': selected['revision'],
                'kind': 'transfer', 'category': 'Other',
            }], learn=True, exclude_groups=[{
                'group_id': excluded['id'], 'revision': excluded['revision'],
            }])
            after_transaction = tuple(self.ledger.db.execute('''SELECT kind,category,irregular,
                group_name,review_version,type_rule_id,type_rule_revision,
                type_rule_baseline_kind,transfer_intent,amount_cents
                FROM transactions WHERE id=?''', (excluded_id,)).fetchone())
            after_proposal = self.ledger.db.execute('''SELECT revision,baseline,status
                FROM categorization_proposals WHERE source='ledger' AND group_key=?''',
                (excluded['id'],)).fetchone()
            rows = {row['id']: row for row in self.ledger.transactions()}
            self.assertEqual((rows[selected_id]['transaction_type'],
                              rows[selected_id]['category']),
                             ('transfer', 'Other'))
            self.assertEqual((rows[auto_reused_id]['transaction_type'],
                              rows[auto_reused_id]['category']),
                             ('transfer', 'Other'))
            self.assertEqual(after_transaction, before_transaction)
            self.assertEqual(tuple(after_proposal), tuple(before_proposal))
            self.assertIn(excluded['id'], {
                group['id'] for group in jobs.groups(status='pending')['groups']})
        finally:
            jobs.close()

    def test_type_rule_preview_corrects_derived_rows_but_protects_manual_rows(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking', '', 'transfer')
        derived = self.add()
        manual = self.add('2026-03-02')
        self.ledger.update(manual, {'kind': 'transfer', 'category': 'Dining',
                                    'irregular': False, 'group_name': ''})
        rule = self.jobs.transaction_type_rules()['rules'][0]
        preview = self.jobs.preview_transaction_type_rule(
            rule['id'], rule['revision'], 'update_type', 'investment')
        self.assertEqual(preview['impacts'], {'pending': 0, 'derived': 1, 'protected': 1})
        result = self.jobs.update_transaction_type_rule(
            rule['id'], rule['revision'], 'update_type', preview['preview_token'], 'investment')
        self.assertEqual(result, {'rule_id': rule['id'], 'revision': 2,
                                  'action': 'update_type', 'kind': 'investment', 'active': 1})
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(rows[derived]['kind'], 'investment')
        self.assertEqual(rows[manual]['transaction_type'], 'transfer')
        self.assertEqual(rows[manual]['category'], 'Dining')

        preview = self.jobs.preview_transaction_type_rule(
            rule['id'], 2, 'disable')
        self.jobs.update_transaction_type_rule(
            rule['id'], 2, 'disable', preview['preview_token'])
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(rows[derived]['kind'], 'expense')
        self.assertEqual(rows[derived]['category'], 'Other')
        self.assertEqual(rows[manual]['transaction_type'], 'transfer')

    def test_changed_baseline_invalidates_type_rule_preview(self):
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional type', 'Checking', '', 'investment')
        transaction_id = self.add()
        rule = self.jobs.transaction_type_rules()['rules'][0]
        preview = self.jobs.preview_transaction_type_rule(
            rule['id'], rule['revision'], 'update_type', 'income')
        self.ledger.update(transaction_id, {'kind': 'expense', 'category': 'Dining',
                                            'irregular': False, 'group_name': ''})
        with self.assertRaisesRegex(ValueError, 'Affected transactions changed'):
            self.jobs.update_transaction_type_rule(
                rule['id'], rule['revision'], 'update_type',
                preview['preview_token'], 'income')


if __name__ == '__main__':
    unittest.main()
