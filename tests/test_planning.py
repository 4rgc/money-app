import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from money.ledger import Ledger
from money.planning import Conflict, Planning, migrate_planning
from money.reporting import Reporting
from money.schema import CURRENT_SCHEMA_VERSION, migrate


class PlanningFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'fictional.sqlite'
        self.ledger = Ledger(self.path)
        self.plans = Planning(self.ledger)
        self.counter = 0

    def tearDown(self):
        self.ledger.db.close()
        self.temp.cleanup()

    def op(self):
        self.counter += 1
        return f'{self.counter:032x}'

    def add(self, when, cents, category='Dining', irregular=False, group='', kind='expense',
            account='Fictional card', description='Fictional merchant'):
        sign = '-' if cents < 0 else ''
        source = (f'Date,Description,Amount\n{when},{description},'
                  f'{sign}{abs(cents) // 100}.{abs(cents) % 100:02d}\n')
        preview = self.ledger.preview(source, account, {})
        self.ledger.commit(preview['token'], [0])
        identifier = self.ledger.db.execute('SELECT max(id) FROM transactions').fetchone()[0]
        self.ledger.update(identifier, {'kind': kind, 'category': category,
                                      'irregular': irregular, 'group_name': group})
        return identifier

    def budget_payload(self, selected='2027-01'):
        return {'month': selected, 'expected_revision': 0, 'operation_id': self.op(),
                'planned_income_cents': None, 'category_targets': {'Dining': 0}}

    def group_payload(self, complete=False):
        return {'id': None, 'expected_revision': 0, 'operation_id': self.op(), 'name': 'Fictional trip',
                'start_year': 2027, 'planned_cents': 240001, 'complete': complete}

    def refund_payload(self, incoming, original, cents):
        versions = {row['id']: row['review_version'] for row in self.ledger.transactions()}
        return {'incoming_transaction_id': incoming, 'expected_review_version': versions[incoming],
                'expected_revision': 0, 'operation_id': self.op(), 'remainder_kind': 'expense',
                'allocations': [{'expense_transaction_id': original,
                                 'expected_review_version': versions[original], 'amount_cents': cents}]}


class BudgetTests(PlanningFixture):
    def test_optional_values_persist_and_receipt_recovers_exact_operation(self):
        empty = self.plans.budget('2027-01')
        self.assertIsNone(empty['planned_capacity_cents'])
        self.assertEqual(empty['category_targets'], {})
        payload = self.budget_payload()
        saved = self.plans.save_budget(**payload)
        self.assertEqual(saved['result']['category_targets'], {'Dining': 0})
        self.assertEqual(saved['result']['revision'], 1)
        receipt = self.plans.operation(payload['operation_id'])
        self.assertEqual(receipt['receipt'], saved['receipt'])
        self.assertEqual(receipt['receipt']['result'], saved['result'])
        with self.assertRaises(Conflict):
            self.plans.save_budget(**payload)
        with self.assertRaises(Conflict):
            self.plans.save_budget(**dict(payload, planned_income_cents=1))
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        self.plans = Planning(self.ledger)
        self.assertEqual(self.plans.budget('2027-01'), saved['result'])
        self.assertEqual(self.plans.operation('f' * 32), {'status': 'absent', 'receipt': None})

    def test_cas_and_copy_source_revision_are_atomic(self):
        source = self.plans.save_budget(**self.budget_payload('2026-12'))['result']
        payload = self.budget_payload()
        payload['copy_from'] = {'month': '2026-12', 'revision': source['revision']}
        newer = self.budget_payload('2026-12')
        newer.update(expected_revision=1, planned_income_cents=100)
        self.plans.save_budget(**newer)
        with self.assertRaises(Conflict):
            self.plans.save_budget(**payload)
        self.assertEqual(self.plans.budget('2027-01')['revision'], 0)
        self.assertEqual(self.plans.operation(payload['operation_id'])['status'], 'absent')

    def test_safe_integer_and_category_validation(self):
        for change in ({'planned_income_cents': True}, {'category_targets': {'Unknown': 1}},
                       {'category_targets': {'Dining': -1}}, {'expected_revision': 1.0},
                       {'month': '2027-13'}, {'operation_id': 'not-an-operation'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.plans.save_budget(**dict(self.budget_payload(), **change))


class ReimbursementTests(PlanningFixture):
    def test_partial_offset_inherits_original_month_category_and_regularity(self):
        original = self.add('2026-01-31', -10000, irregular=True, group='Fictional trip')
        incoming = self.add('2026-02-03', 6000, category='Other', kind='income')
        before = self.ledger.transaction_source(incoming)
        payload = self.refund_payload(incoming, original, 4000)
        saved = self.plans.save_reimbursement(**payload)
        self.assertEqual(saved['result']['review_version'], payload['expected_review_version'] + 1)
        reporting = Reporting(self.ledger)
        january = reporting.dashboard('2026-01', True)
        february = reporting.dashboard('2026-02', True)
        self.assertEqual(january['total_cents'], 6000)
        self.assertEqual(february['total_cents'], -2000)
        self.assertEqual(self.ledger.report('2026-01', True)['summary']['total_cents'], 6000)
        self.assertEqual(self.ledger.report('2026-02', True)['summary']['total_cents'], -2000)
        self.assertEqual(reporting.dashboard('2026-01')['total_cents'], 0)
        self.assertEqual(self.ledger.transaction_source(incoming), before)
        details = reporting.transactions('2026-01', regularity='all')['items']
        refund = next(item for item in details if item['origin'] == 'reimbursement')
        self.assertEqual((refund['category'], refund['source_date']), ('Dining', '2026-02-03'))
        self.assertEqual(refund['original_expense_transaction_id'], original)

    def test_capacity_and_stale_versions_roll_back_without_receipt(self):
        original = self.add('2026-01-01', -100)
        first = self.add('2026-02-01', 70, account='Fictional first')
        second = self.add('2026-02-02', 70, account='Fictional second')
        self.plans.save_reimbursement(**self.refund_payload(first, original, 70))
        payload = self.refund_payload(second, original, 40)
        with self.assertRaisesRegex(ValueError, 'remaining amount'):
            self.plans.save_reimbursement(**payload)
        self.assertEqual(self.plans.operation(payload['operation_id'])['status'], 'absent')
        payload['allocations'][0]['amount_cents'] = 30
        payload['allocations'][0]['expected_review_version'] = 999
        with self.assertRaises(Conflict):
            self.plans.save_reimbursement(**payload)

    def test_linked_edits_guard_and_explicit_unlink(self):
        original = self.add('2026-01-01', -100)
        incoming = self.add('2026-02-01', 100)
        saved = self.plans.save_reimbursement(**self.refund_payload(incoming, original, 100))['result']
        for identifier in (original, incoming):
            with self.assertRaises(Conflict):
                self.ledger.update(identifier, {'kind': 'expense', 'category': 'Other',
                                               'irregular': False, 'group_name': ''})
        unlink = {'incoming_transaction_id': incoming, 'expected_review_version': saved['review_version'],
                  'expected_revision': 1, 'operation_id': self.op(), 'allocations': [],
                  'remainder_kind': 'unreviewed'}
        self.plans.save_reimbursement(**unlink)
        self.assertEqual(Reporting(self.ledger).dashboard('2026-01')['total_cents'], 100)
        self.assertEqual(Reporting(self.ledger).dashboard('2026-02')['coverage']['unreviewed_count'], 1)
        self.ledger.update(original, {'kind': 'expense', 'category': 'Other',
                                     'irregular': False, 'group_name': ''})
        self.ledger.update(incoming, {'kind': 'income', 'category': 'Other',
                                     'irregular': False, 'group_name': ''})
        self.assertEqual(Reporting(self.ledger).dashboard('2026-02')['total_cents'], 0)

    def test_transfer_cannot_be_allocated_and_positive_sign_does_not_guess_refund(self):
        original = self.add('2026-01-01', -100, kind='transfer')
        incoming = self.add('2026-02-01', 100, kind='income')
        self.assertEqual(Reporting(self.ledger).dashboard('2026-02')['total_cents'], 0)
        with self.assertRaisesRegex(ValueError, 'non-transfer'):
            self.plans.save_reimbursement(**self.refund_payload(incoming, original, 100))

    def test_confirmed_link_protects_original_from_later_automatic_type_reuse(self):
        from money.categorization_jobs import CategorizationJobs
        from money.transfers import remember_type
        original = self.add('2026-01-01', -100)
        incoming = self.add('2026-02-01', 50)
        with self.ledger.db:
            self.ledger.db.execute('UPDATE classification_decisions SET manual_override=0 WHERE transaction_id=?',
                                   (original,))
        self.plans.save_reimbursement(**self.refund_payload(incoming, original, 50))
        with self.ledger.db:
            remember_type(self.ledger.db, 'Fictional merchant', 'Fictional card', '', 'transfer')
        jobs = CategorizationJobs(self.path)
        try:
            jobs.start()
            self.assertTrue(jobs.quiesce())
            row = next(item for item in self.ledger.transactions() if item['id'] == original)
            self.assertEqual(row['transaction_type'], 'expense')
            self.assertEqual(Reporting(self.ledger).dashboard('2026-01')['total_cents'], 50)
        finally:
            jobs.close()

    def test_candidate_pagination_retains_linked_original_baselines_outside_page(self):
        originals = [self.add('2026-01-01', -100, description=f'Fictional original {index}')
                     for index in range(150)]
        incoming = self.add('2026-12-01', 100, description='Fictional late incoming')
        saved = self.plans.save_reimbursement(**self.refund_payload(incoming, originals[0], 50))['result']
        first = self.plans.reimbursements(incoming, offset=0, limit=100)
        second = self.plans.reimbursements(incoming, offset=100, limit=100)
        self.assertEqual((first['candidate_total'], first['candidate_offset'], first['candidate_limit']), (150, 0, 100))
        self.assertEqual(len(second['candidates']), 50)
        self.assertNotIn(originals[0], {row['id'] for row in first['candidates']})
        linked = first['linked_originals'][0]
        self.assertEqual(linked['id'], originals[0])
        self.assertEqual((linked['allocated_cents'], linked['available_cents']), (50, 100))
        update = {'incoming_transaction_id': incoming, 'expected_review_version': saved['review_version'],
                  'expected_revision': 1, 'operation_id': self.op(), 'remainder_kind': 'expense',
                  'allocations': [{'expense_transaction_id': linked['id'],
                                   'expected_review_version': linked['review_version'], 'amount_cents': 50}]}
        self.assertEqual(self.plans.save_reimbursement(**update)['result']['revision'], 2)


class PlanningMigrationTests(PlanningFixture):
    def test_v9_paypal_false_omissions_correct_but_generic_partial_coverage_survives(self):
        from test_paypal_workflow import paypal_csv, pp_row
        source = ('Date,Description,Amount\n2026-11-01,Fictional retained,-1.00\n'
                  '2026-11-02,Fictional omitted,-2.00\n')
        preview = self.ledger.preview(source, 'Fictional partial account', {})
        self.ledger.commit(preview['token'], [0])
        generic = self.ledger.db.execute('SELECT max(id) FROM imports').fetchone()[0]
        account = self.ledger.create_account('Fictional migrated PayPal', self.op(), 'paypal')['account']
        source = paypal_csv([pp_row('Express Checkout Payment', 'Completed', 'CAD', '-10.00'),
                             pp_row('General Card Deposit', 'Completed', 'CAD', '10.00')])
        preview = self.ledger.preview(source, account_id=account['id'],
                                      mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], [0])
        paypal = self.ledger.db.execute('SELECT max(id) FROM imports').fetchone()[0]
        db = self.ledger.db
        db.execute('DROP TRIGGER planning_relationship_review_guard')
        for table in ('recurring_price_history', 'planning_receipts', 'monthly_budgets',
                      'irregular_plans', 'reimbursement_allocations', 'reimbursement_sets',
                      'recurring_charges', 'recurring_obligations'):
            db.execute(f'DROP TABLE {table}')
        db.execute("UPDATE import_coverage SET omitted_by_month=? WHERE import_id=?",
                   (json.dumps({'2026-11': 1}), paypal))
        db.execute('PRAGMA user_version=9')
        db.commit()
        before = {table: [tuple(row) for row in db.execute(f'SELECT * FROM {table}')] for table in
                  ('imports', 'transactions', 'classification_decisions', 'accounts', 'paypal_group_evidence')}
        migrate(db)
        self.assertEqual(db.execute('SELECT omitted_by_month FROM import_coverage WHERE import_id=?',
                                    (paypal,)).fetchone()[0], '{}')
        self.assertEqual(json.loads(db.execute('SELECT omitted_by_month FROM import_coverage WHERE import_id=?',
                                               (generic,)).fetchone()[0]), {'2026-11': 1})
        self.assertEqual(self.ledger.report('2026-11')['summary']['omitted_count'], 1)
        self.assertEqual(self.ledger.report('2026-11')['summary']['total_cents'], 1100)
        for table, rows in before.items():
            self.assertEqual([tuple(row) for row in db.execute(f'SELECT * FROM {table}')], rows)

    def test_populated_v9_upgrade_preserves_all_original_tables_and_retry(self):
        self.add('2026-01-01', -123)
        db = self.ledger.db
        db.execute('DROP TRIGGER planning_relationship_review_guard')
        tables = ('planning_receipts', 'monthly_budgets', 'irregular_plans',
                  'reimbursement_allocations', 'reimbursement_sets', 'recurring_charges',
                  'recurring_obligations')
        db.execute('PRAGMA foreign_keys=OFF')
        for table in tables:
            db.execute(f'DROP TABLE {table}')
        db.execute('PRAGMA user_version=9')
        db.commit()
        before = {table: [tuple(row) for row in db.execute(f'SELECT * FROM {table}')]
                  for table in ('transactions', 'imports', 'classification_decisions', 'accounts')}
        def fail(connection):
            migrate_planning(connection)
            raise RuntimeError('fictional injected failure')
        with patch('money.planning.migrate_planning', fail), self.assertRaises(RuntimeError):
            migrate(db)
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 9)
        self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='monthly_budgets'").fetchone())
        migrate(db)
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], CURRENT_SCHEMA_VERSION)
        for table, values in before.items():
            self.assertEqual([tuple(row) for row in db.execute(f'SELECT * FROM {table}')], values)
        self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])


class CombinedWriterTests(PlanningFixture):
    def combined(self, payload, other, category, version):
        def save():
            edit = self.ledger.update_in_transaction(
                other, {'kind': 'expense', 'category': category, 'irregular': False, 'group_name': ''},
                expected_review_version=version)
            return {'edit': edit['review_version'],
                    'reimbursement': self.plans.save_reimbursement_in_transaction(**payload)}
        return self.plans.mutate('review_and_reimbursement', payload, save)

    def setup_rows(self):
        original = self.add('2026-01-01', -100)
        incoming = self.add('2026-02-01', 70, category='Other', kind='income')
        other = self.add('2026-02-02', -500, category='Dining')
        version = self.ledger.db.execute('SELECT review_version FROM transactions WHERE id=?',
                                         (other,)).fetchone()[0]
        return original, incoming, other, version

    def category(self, identifier):
        return self.ledger.db.execute('SELECT category FROM transactions WHERE id=?',
                                      (identifier,)).fetchone()[0]

    def test_two_writers_commit_together_with_one_receipt(self):
        original, incoming, other, version = self.setup_rows()
        payload = self.refund_payload(incoming, original, 70)
        saved = self.combined(payload, other, 'Groceries', version)
        self.assertEqual(self.category(other), 'Groceries')
        self.assertEqual(saved['result']['reimbursement']['revision'], 1)
        self.assertEqual(self.plans.operation(payload['operation_id'])['status'], 'saved')

    def test_failure_in_second_writer_rolls_back_the_first(self):
        original, incoming, other, version = self.setup_rows()
        payload = self.refund_payload(incoming, original, 70)
        payload['allocations'][0]['expected_review_version'] = 999
        with self.assertRaises(Conflict):
            self.combined(payload, other, 'Groceries', version)
        self.assertEqual(self.category(other), 'Dining')
        self.assertEqual(self.plans.operation(payload['operation_id'])['status'], 'absent')
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM reimbursement_sets').fetchone()[0], 0)

    def test_in_transaction_writers_refuse_to_open_their_own(self):
        with self.assertRaises(RuntimeError):
            self.ledger.update_in_transaction(1, {})
        with self.assertRaises(RuntimeError):
            self.plans.save_reimbursement_in_transaction()
