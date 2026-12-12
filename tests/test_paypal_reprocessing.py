import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import paypal
from money.ledger import Ledger
from money.paypal_reprocessing import PayPalReprocessing
from money.planning import Conflict, Planning
from money.reporting import Reporting
from test_paypal_workflow import paypal_csv, pp_row


def import_legacy_group(ledger, account, rows):
    original = paypal.interpret_group
    def legacy(stamp, members, lifecycle_rows=None):
        result = original(stamp, members, lifecycle_rows)
        return dict(result, status='unresolved', kind='unresolved', events=[],
                    amount_cents=None, reason='Unsupported legacy authorization combination.')
    with patch.object(paypal, 'interpret_group', side_effect=legacy), \
            patch.object(paypal, 'INTERPRETATION_VERSION', 'fictional-legacy-policy'):
        preview = ledger.preview(paypal_csv(rows), account_id=account['id'],
            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        ledger.commit(preview['token'], [0])
    return preview['groups'][0]['id']


class PayPalReprocessingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-reprocessing.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(lambda: self.ledger.db.close())
        self.account = self.ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']
        self.service = PayPalReprocessing(self.ledger, 'fictional-workspace')

    def old_group(self, missing_cad=False, rows=None):
        rows = rows or [
            pp_row('Express Checkout Payment', 'Completed', 'USD' if missing_cad else 'CAD', '-13.17',
                   name='Fictional Hazel goods', transaction_id='fictional-hazel-sale'),
            pp_row('General Authorization', 'Completed', 'USD' if missing_cad else 'CAD', '-13.17',
                   name='Fictional Hazel goods', transaction_id='fictional-hazel-hold'),
        ]
        return import_legacy_group(self.ledger, self.account, rows)

    def raw(self):
        return [tuple(row) for row in self.ledger.db.execute('SELECT * FROM imports ORDER BY id')]

    def apply(self, preview, identifier='b' * 32):
        return self.service.apply(group_ids=preview['group_ids'],
            interpretation_version=preview['interpretation_version'],
            preview_token=preview['preview_token'], operation_id=identifier, confirm=True)

    def test_preview_is_read_only_then_exact_operation_resolves_old_evidence_without_reupload(self):
        group = self.old_group()
        raw, before = self.raw(), self.ledger.paypal_group(group)
        reporting = Reporting(self.ledger, 'fictional-workspace')
        report_before = reporting.dashboard('2026-11')
        preview = self.service.preview([group])
        self.assertEqual(self.ledger.transactions(), [])
        self.assertEqual(self.ledger.paypal_group(group), before)
        self.assertEqual(preview['resolved'], 1)
        self.assertEqual(preview['remaining'], 0)
        saved = self.apply(preview)
        self.assertEqual(saved['result']['resolved'], 1)
        self.assertEqual(saved['receipt']['kind'], 'paypal_reprocess')
        self.assertEqual(self.raw(), raw)
        transaction = self.ledger.transactions()[0]
        self.assertEqual((transaction['date'], transaction['amount_cents']), ('2026-11-24', -1317))
        self.assertEqual(self.ledger.paypal_problems(), {'problems': []})
        self.assertEqual(len(self.ledger.paypal_group(group)['rows']), 2)
        with self.assertRaises(Conflict):
            reporting.transactions('2026-11', snapshot_id=report_before['snapshot_id'])
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['receipt'], saved['receipt'])
        with self.assertRaises(Conflict):
            self.apply(preview)
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        self.service = PayPalReprocessing(self.ledger, 'fictional-workspace')
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['receipt'], saved['receipt'])
        repeated = self.apply(self.service.preview([group]), 'c' * 32)
        self.assertEqual(repeated['result']['processed'], 0)
        self.assertEqual(repeated['result']['unchanged'], 1)
        self.assertEqual(self.ledger.transactions(), [transaction])
        self.assertEqual(self.raw(), raw)

    def test_missing_cad_stays_unresolved_and_repeat_never_guesses_cost_or_duplicates_problem(self):
        group = self.old_group(missing_cad=True)
        first = self.apply(self.service.preview([group]))
        self.assertEqual(first['result']['remaining'], 1)
        self.assertEqual(first['result']['resolved'], 0)
        problem = self.ledger.paypal_problems()['problems'][0]
        self.assertIn('CAD', problem['reason'])
        self.assertEqual(problem['problem_kind'], 'missing_cad_evidence')
        self.apply(self.service.preview([group]), 'c' * 32)
        self.assertEqual(self.ledger.paypal_problems()['problems'], [problem])
        self.assertEqual(self.ledger.transactions(), [])
        self.assertTrue(self.ledger.report()['summary']['incomplete'])

    def test_v2_authorization_conflict_can_be_explicitly_reprocessed_once(self):
        rows = [
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-23.87',
                   name='Fictional Juniper travel', transaction_id='fictional-final-sale'),
            pp_row('General Authorization', 'Completed', 'CAD', '-16.52',
                   name='Fictional Juniper travel', transaction_id='fictional-initial-hold'),
            pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '23.87',
                   transaction_id='fictional-final-funding'),
        ]
        with patch.object(paypal, 'INTERPRETATION_VERSION', 'paypal-evidence-roles-v2'), \
                patch.object(paypal, '_authorization_agrees', return_value=False):
            preview = self.ledger.preview(paypal_csv(rows), account_id=self.account['id'],
                mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
            self.ledger.commit(preview['token'], [0])
        group = preview['groups'][0]['id']
        before, raw = self.ledger.paypal_group(group), self.raw()
        preview = self.service.preview([group])
        self.assertEqual(preview['processed'], 1)
        self.assertEqual(preview['resolved'], 1)
        self.assertEqual(preview['created_transactions'], 1)
        self.assertEqual(self.ledger.paypal_group(group), before)
        self.assertEqual(self.ledger.transactions(), [])
        self.apply(preview)
        transaction = self.ledger.transactions()[0]
        self.assertEqual(transaction['amount_cents'], -2387)
        self.assertEqual(self.raw(), raw)
        self.assertEqual(self.ledger.paypal_problems()['problems'], [])
        self.assertEqual(len(self.ledger.paypal_group(group)['rows']), 3)
        repeated = self.apply(self.service.preview([group]), 'c' * 32)
        self.assertEqual(repeated['result']['processed'], 0)
        self.assertEqual(self.ledger.transactions(), [transaction])

    def test_stale_preview_rejects_manual_and_workspace_or_policy_changes_without_receipt(self):
        group = self.old_group()
        preview = self.service.preview([group])
        other = PayPalReprocessing(self.ledger, 'fictional-other-workspace')
        with self.assertRaises(Conflict):
            other.apply(group_ids=[group], interpretation_version=preview['interpretation_version'],
                preview_token=preview['preview_token'], operation_id='d' * 32, confirm=True)
        with patch.object(paypal, 'INTERPRETATION_VERSION', 'fictional-newer-policy'):
            with self.assertRaises(Conflict):
                self.apply(preview)
        bank = self.ledger.preview('Date,Description,Amount\n2026-11-25,Fictional bank PayPal,-13.17\n',
                                   'Fictional bank', {})
        self.ledger.commit(bank['token'], [0])
        row = self.ledger.transactions()[0]
        self.ledger.update(row['id'], {'kind': 'paypal_transfer', 'category': 'Other',
                                      'irregular': False, 'group_name': ''})
        with self.assertRaises(Conflict):
            self.apply(preview)
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['status'], 'absent')
        self.assertEqual(len(self.ledger.transactions()), 1)

    def test_failure_rolls_back_events_relationships_problems_policy_and_receipt_before_retry(self):
        group = self.old_group()
        preview = self.service.preview([group])
        before, raw = self.ledger.paypal_group(group), self.raw()
        with patch.object(Ledger, '_reconcile_paypal_funding_locked',
                          side_effect=RuntimeError('fictional reprocessing interruption')):
            with self.assertRaisesRegex(RuntimeError, 'reprocessing interruption'):
                self.apply(preview)
        self.assertEqual(self.ledger.paypal_group(group), before)
        self.assertEqual(self.raw(), raw)
        self.assertEqual(self.ledger.transactions(), [])
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['status'], 'absent')
        self.assertEqual(self.apply(preview)['result']['resolved'], 1)

    def test_preview_and_confirmation_validate_bounded_exact_scope(self):
        group = self.old_group()
        for scope in ([], [group, group], ['unknown'], [1], [group] * 101):
            with self.subTest(scope=scope), self.assertRaises(ValueError):
                self.service.preview(scope)
        preview = self.service.preview([group])
        with self.assertRaises(ValueError):
            self.service.apply(group_ids=[group], interpretation_version=preview['interpretation_version'],
                preview_token=preview['preview_token'], operation_id='e' * 32, confirm=False)

    def linked_legacy_refund(self):
        refund = pp_row('Payment Refund', 'Completed', 'CAD', '13.17',
                        name='Fictional Hazel refund', transaction_id='fictional-refund')
        preview = self.ledger.preview(paypal_csv([refund]), account_id=self.account['id'],
            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], [0])
        incoming = self.ledger.transactions()[0]
        source = self.ledger.preview('Date,Description,Amount\n2026-10-01,Fictional original,-20.00\n',
                                     'Fictional bank', {})
        self.ledger.commit(source['token'], [0])
        original = max(self.ledger.transactions(), key=lambda row: row['id'])
        self.ledger.update(original['id'], {'kind': 'expense', 'category': 'Shopping',
            'irregular': False, 'group_name': ''})
        original = next(row for row in self.ledger.transactions() if row['id'] == original['id'])
        allocation = Planning(self.ledger).save_reimbursement(
            incoming_transaction_id=incoming['id'], expected_revision=0,
            expected_review_version=incoming['review_version'], operation_id='f' * 32,
            remainder_kind='expense', allocations=[{'expense_transaction_id': original['id'],
                'expected_review_version': original['review_version'], 'amount_cents': 1317}])
        group = self.old_group(rows=[refund,
            pp_row('General Card Withdrawal', 'Completed', 'CAD', '-13.17',
                   transaction_id='fictional-refund-withdrawal')])
        return group, incoming, original, allocation

    def test_existing_manual_refund_identity_and_linked_allocation_survive_reprocessing(self):
        group, incoming, original, allocation = self.linked_legacy_refund()
        before = self.ledger.transactions()
        self.apply(self.service.preview([group]))
        self.assertEqual(self.ledger.transactions(), before)
        self.assertEqual(Planning(self.ledger).reimbursements(incoming['id'])['reimbursements'][0]['allocations'],
            [{'expense_transaction_id': original['id'], 'amount_cents': 1317}])
        self.assertEqual(Planning(self.ledger).operation('f' * 32)['receipt'], allocation['receipt'])

    def test_changed_purchase_description_rebinds_to_the_existing_transaction(self):
        rows = [pp_row('Express Checkout Payment', 'Completed', 'CAD', '-13.17',
                       name='Fictional Hazel goods', transaction_id='fictional-hazel-sale')]
        preview = self.ledger.preview(paypal_csv(rows), account_id=self.account['id'],
            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], [0])
        group = preview['groups'][0]['id']
        before = self.ledger.transactions()
        self.assertEqual(len(before), 1)
        old_key = self.ledger.db.execute(
            "SELECT event_key FROM paypal_events WHERE group_id=? AND kind='purchase'",
            (group,)).fetchone()[0]
        original = paypal.interpret_group
        def renamed(stamp, members, lifecycle_rows=None):
            result = original(stamp, members, lifecycle_rows)
            events = [dict(e, description='Fictional Hazel goods renamed')
                      if e['kind'] == 'purchase' else e for e in result['events']]
            return dict(result, events=events)
        with patch.object(paypal, 'interpret_group', side_effect=renamed), \
                patch.object(paypal, 'INTERPRETATION_VERSION', 'fictional-next-policy'):
            self.apply(self.service.preview([group]))
        after = self.ledger.transactions()
        self.assertEqual([(t['id'], t['amount_cents']) for t in after],
                         [(t['id'], t['amount_cents']) for t in before])
        events = self.ledger.db.execute(
            "SELECT event_key,transaction_id,description FROM paypal_events WHERE group_id=? AND kind='purchase'",
            (group,)).fetchall()
        self.assertEqual(len(events), 1)
        self.assertNotEqual(events[0]['event_key'], old_key)
        self.assertEqual(events[0]['transaction_id'], before[0]['id'])
        self.assertEqual(events[0]['description'], 'Fictional Hazel goods renamed')

    def test_changed_purchase_is_not_rebound_when_two_earlier_purchases_share_its_amount(self):
        rows = [pp_row('Express Checkout Payment', 'Completed', 'CAD', '-13.17',
                       name='Fictional Hazel goods', transaction_id='fictional-hazel-sale')]
        preview = self.ledger.preview(paypal_csv(rows), account_id=self.account['id'],
            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], [0])
        group = preview['groups'][0]['id']
        row = dict(self.ledger.db.execute(
            "SELECT * FROM paypal_events WHERE group_id=? AND kind='purchase'", (group,)).fetchone())
        self.ledger.db.execute('''INSERT INTO paypal_events
            (group_id,event_key,kind,amount_cents,description,date,transaction_id,settlement_eligible)
            VALUES(?,?,?,?,?,?,NULL,0)''',
            (group, 'f' * 64, 'purchase', row['amount_cents'], 'Fictional earlier twin', row['date']))
        self.ledger.db.commit()
        event = {'kind': 'purchase', 'amount_cents': row['amount_cents'],
                 'description': 'Fictional Hazel goods renamed', 'date': row['date']}
        self.ledger.db.execute('BEGIN IMMEDIATE')
        self.assertIsNone(self.ledger._rebind_purchase_key(group, 'e' * 64, event, [event]))
        self.ledger.db.rollback()
        keys = {r[0] for r in self.ledger.db.execute(
            "SELECT event_key FROM paypal_events WHERE group_id=? AND kind='purchase'", (group,))}
        self.assertEqual(keys, {row['event_key'], 'f' * 64})

    def test_concurrent_allocation_change_conflicts_instead_of_reprocessing_a_stale_linked_baseline(self):
        group, incoming, original, _ = self.linked_legacy_refund()
        preview = self.service.preview([group])
        rows = {row['id']: row for row in self.ledger.transactions()}
        Planning(self.ledger).save_reimbursement(
            incoming_transaction_id=incoming['id'], expected_revision=1,
            expected_review_version=rows[incoming['id']]['review_version'], operation_id='e' * 32,
            remainder_kind='expense', allocations=[{'expense_transaction_id': original['id'],
                'expected_review_version': rows[original['id']]['review_version'], 'amount_cents': 1200}])
        before = self.ledger.transactions()
        with self.assertRaises(Conflict):
            self.apply(preview)
        self.assertEqual(self.ledger.transactions(), before)
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['status'], 'absent')
        self.assertEqual(Planning(self.ledger).reimbursements(incoming['id'])['reimbursements'][0]['allocations'],
                         [{'expense_transaction_id': original['id'], 'amount_cents': 1200}])
