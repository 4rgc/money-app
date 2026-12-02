import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money.ledger import Ledger
from money import merchant_matching, merchant_rules, transfers
from money.paypal_reconciliation import PayPalReconciliation
from money.planning import Conflict, Planning
from test_paypal_workflow import paypal_csv, pp_row


class PayPalReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/tmp/opencode')
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-reconciliation.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(lambda: self.ledger.db.close())
        self.account = self.ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']
        self.service = PayPalReconciliation(self.ledger, 'fictional-workspace')

    def bank(self, date='2026-11-25', description='PAYPAL * Fictional Cedar Books'):
        preview = self.ledger.preview(
            f'Date,Description,Amount\n{date},{description},-17.43\n', 'Fictional bank', {})
        self.ledger.commit(preview['token'], [0])
        return max(self.ledger.transactions(), key=lambda row: row['id'])['id']

    def purchase(self, date='11/24/2026', time='10:11:12'):
        rows = [
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-17.43',
                   name='Fictional Cedar Books', transaction_id=f'fictional-sale-{time}'),
            pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '17.43',
                   transaction_id=f'fictional-funding-{time}'),
        ]
        for row in rows:
            row['Date'], row['Time'] = date, time
        preview = self.ledger.preview(paypal_csv(rows), account_id=self.account['id'],
            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], list(range(len(preview['groups']))))
        return preview['groups'][0]['id']

    def categorized(self, manual=False):
        with self.ledger.db:
            merchant_rules.save_rule(self.ledger.db, scope='exact_description',
                value='PAYPAL * Fictional Cedar Books', account='Fictional bank', category='Shopping')
            transfers.remember_type(self.ledger.db, 'PAYPAL * Fictional Cedar Books',
                                   'Fictional bank', '', 'expense')
        bank = self.bank()
        if manual:
            self.ledger.update(bank, {'kind': 'expense', 'category': 'Shopping',
                                     'irregular': False, 'group_name': ''})
        return bank

    def preview(self, bank, **options):
        return self.service.preview(bank, include_manual=False, remember=False, **options)

    def apply(self, preview, operation='b' * 32):
        return self.service.apply(bank_id=preview['bank']['id'],
            include_manual=preview['include_manual'], remember=preview['remember'],
            preview_token=preview['preview_token'], operation_id=operation, confirm=True)

    def snapshot(self):
        return '\n'.join(self.ledger.db.iterdump())

    def test_rule_derived_expense_preview_is_read_only_then_counts_purchase_once_with_category(self):
        bank = self.categorized()
        self.purchase()
        before = self.snapshot()
        inventory = self.service.inventory()
        self.assertEqual(inventory['total'], 1)
        preview = self.preview(bank)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(preview['before_cents'], 3486)
        self.assertEqual(preview['after_cents'], 1743)
        self.assertEqual(preview['merchant_after']['category'], 'Shopping')
        raw = [tuple(row) for row in self.ledger.db.execute('SELECT * FROM imports')]
        result = self.apply(preview)
        self.assertEqual(result['receipt']['kind'], 'paypal_reconcile')
        rows = {row['id']: row for row in self.ledger.transactions()}
        self.assertEqual(rows[bank]['transaction_type'], 'paypal_transfer')
        self.assertEqual(rows[bank]['category'], 'Shopping')
        self.assertEqual(rows[preview['merchant']['id']]['category'], 'Shopping')
        self.assertEqual(raw, [tuple(row) for row in self.ledger.db.execute('SELECT * FROM imports')])
        self.assertEqual(self.service.inventory()['total'], 0)
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['receipt'], result['receipt'])
        with self.assertRaises(Conflict):
            self.apply(preview)
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['receipt'], result['receipt'])

    def test_protected_bank_needs_specific_consent_and_protected_merchant_conflict_is_not_overwritten(self):
        bank = self.categorized(manual=True)
        self.purchase()
        with self.assertRaisesRegex(Conflict, 'manual'):
            self.preview(bank)
        preview = self.service.preview(bank, include_manual=True, remember=False)
        self.ledger.update(preview['merchant']['id'], {'kind': 'expense', 'category': 'Dining',
            'irregular': False, 'group_name': ''})
        before = self.snapshot()
        with self.assertRaisesRegex(Conflict, 'merchant'):
            self.service.preview(bank, include_manual=True, remember=False)
        self.assertEqual(before, self.snapshot())

    def test_complete_pool_ties_never_choose_selected_bank_arbitrarily(self):
        bank = self.categorized()
        self.bank(description='PAYPAL * Fictional second bank candidate')
        self.purchase()
        self.assertIn('ambiguous', self.service.inventory()['items'][0]['reason'].lower())
        with self.assertRaises(Conflict):
            self.preview(bank)

    def test_missing_funding_and_missing_category_remain_explained(self):
        bank = self.bank()
        self.assertIn('funding', self.service.inventory()['items'][0]['reason'].lower())
        self.purchase()
        with self.assertRaisesRegex(Conflict, 'category'):
            self.preview(bank)

    def test_stale_workspace_rules_and_review_baselines_and_failure_rollback(self):
        bank = self.categorized()
        self.purchase()
        preview = self.preview(bank)
        other = PayPalReconciliation(self.ledger, 'fictional-other')
        with self.assertRaises(Conflict):
            other.apply(bank_id=bank, include_manual=False, remember=False,
                preview_token=preview['preview_token'], operation_id='c' * 32, confirm=True)
        before = self.snapshot()
        with patch.object(Ledger, '_reconcile_paypal_funding_locked', side_effect=RuntimeError('fictional failure')):
            with self.assertRaises(RuntimeError):
                self.apply(preview)
        self.assertEqual(before, self.snapshot())
        with self.ledger.db:
            self.ledger.db.execute("UPDATE confirmed_transaction_type_rules SET revision=revision+1")
        with self.assertRaises(Conflict):
            self.apply(preview)

    def test_future_exact_reuse_both_import_orders_preserves_other_rules(self):
        bank = self.categorized()
        self.purchase()
        preview = self.service.preview(bank, include_manual=False, remember=True)
        self.apply(preview)
        for bank_first, date, time in [(True, '11/27/2026', '11:12:13'),
                                       (False, '11/29/2026', '12:13:14')]:
            if bank_first:
                next_bank = self.bank(date='2026-11-27')
            self.purchase(date=date, time=time)
            if not bank_first:
                next_bank = self.bank(date='2026-11-29')
            rows = {row['id']: row for row in self.ledger.transactions()}
            self.assertEqual(rows[next_bank]['transaction_type'], 'paypal_transfer')
            self.assertIsNotNone(self.ledger.db.execute(
                'SELECT 1 FROM paypal_funding_matches WHERE transaction_id=?', (next_bank,)).fetchone())
            purchases = [row for row in rows.values() if row['account'] == self.account['name']]
            self.assertTrue(all(row['category'] == 'Shopping' for row in purchases))
        self.assertEqual(self.ledger.db.execute('SELECT category FROM exact_description_mappings '
            "WHERE account_scope='Fictional bank'").fetchone()[0], 'Shopping')

    def test_inventory_pages_are_bounded_and_snapshot_bound(self):
        self.categorized()
        first = self.service.inventory(limit=1)
        self.bank(description='PAYPAL * Fictional later')
        with self.assertRaises(Conflict):
            self.service.inventory(snapshot_id=first['snapshot_id'])
        for limit in (0, 101, True):
            with self.assertRaises(ValueError):
                self.service.inventory(limit=limit)

    def test_linked_bank_allocation_and_merchant_recurrence_are_blocked_without_side_effects(self):
        bank = self.categorized()
        group = self.purchase()
        merchant = self.ledger.paypal_group(group)['transaction_ids'][0]
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO recurring_obligations
                (id,revision,name,section,cadence,amount_cents,anchor_date,category,status)
                VALUES(1,1,'Fictional books','subscription','monthly',1743,'2026-11-24','Shopping','active')''')
            self.ledger.db.execute('INSERT INTO recurring_charges VALUES(?,1)', (merchant,))
        before = self.snapshot()
        with self.assertRaisesRegex(Conflict, 'linked'):
            self.preview(bank)
        self.assertIn('linked', self.service.inventory()['items'][0]['reason'])
        self.assertEqual(self.snapshot(), before)
        with self.ledger.db:
            self.ledger.db.execute('DELETE FROM recurring_charges')
            self.ledger.db.execute("INSERT INTO reimbursement_sets VALUES(?,1,'expense')", (merchant,))
            self.ledger.db.execute('INSERT INTO reimbursement_allocations VALUES(?,?,100)', (merchant, bank))
        with self.assertRaisesRegex(Conflict, 'linked'):
            self.preview(bank)

    def test_bank_consent_carries_irregular_group_and_preserves_equal_manual_merchant_provenance(self):
        bank = self.categorized(manual=True)
        group = self.purchase()
        merchant = self.ledger.paypal_group(group)['transaction_ids'][0]
        for identifier in (bank, merchant):
            self.ledger.update(identifier, {'kind': 'expense', 'category': 'Shopping',
                                           'irregular': True, 'group_name': 'Fictional trip'})
        decision = tuple(self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE transaction_id=?', (merchant,)).fetchone())
        preview = self.service.preview(bank, include_manual=True, remember=False)
        self.apply(preview)
        self.assertEqual(tuple(self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE transaction_id=?', (merchant,)).fetchone()), decision)
        self.assertEqual(preview['merchant_after']['group_name'], 'Fictional trip')

    def test_reverse_event_tie_and_outside_window_remain_unmatched(self):
        bank = self.categorized()
        self.purchase(time='10:00:00')
        self.purchase(time='10:01:00')
        with self.assertRaisesRegex(Conflict, 'Ambiguous'):
            self.preview(bank)
        with self.ledger.db:
            self.ledger.db.execute("UPDATE transactions SET date='2026-12-03' WHERE id=?", (bank,))
        with self.assertRaisesRegex(Conflict, 'funding'):
            self.preview(bank)

    def test_future_review_veto_conflicts_without_writing_rules_or_manual_decisions(self):
        bank = self.categorized()
        self.purchase()
        with self.ledger.db:
            merchant_rules.save_rule(self.ledger.db, scope='exact_description',
                value='Fictional Cedar Books', account=self.account['name'], institution='PayPal',
                always_review=True)
        before = self.snapshot()
        with self.assertRaisesRegex(Conflict, 'future reuse'):
            self.service.preview(bank, include_manual=False, remember=True)
        self.assertEqual(before, self.snapshot())
        self.assertIsNotNone(self.preview(bank))

    def test_future_narrow_type_reuse_does_not_change_other_existing_history(self):
        bank = self.categorized()
        unrelated = self.bank(date='2026-10-01')
        self.purchase()
        old = next(row for row in self.ledger.transactions() if row['id'] == unrelated)
        self.apply(self.service.preview(bank, include_manual=False, remember=True))
        self.assertEqual(next(row for row in self.ledger.transactions() if row['id'] == unrelated), old)

    def test_existing_funding_pair_cannot_be_stolen_by_a_new_closer_ordinary_expense(self):
        original = self.categorized()
        self.purchase()
        self.ledger.update(original, {'kind': 'paypal_transfer', 'category': 'Shopping',
                                     'irregular': False, 'group_name': ''})
        closer = self.bank(date='2026-11-24')
        before = self.snapshot()
        with self.assertRaisesRegex(Conflict, 'already matched'):
            self.preview(closer)
        self.assertEqual(self.snapshot(), before)

    def test_inclusive_seven_day_boundary_is_eligible_but_confirmation_still_needs_explicit_consent(self):
        bank = self.categorized()
        self.purchase(date='11/18/2026')
        preview = self.preview(bank)
        with self.assertRaises(ValueError):
            self.service.apply(bank_id=bank, include_manual=False, remember=False,
                preview_token=preview['preview_token'], operation_id='b' * 32, confirm=False)
        self.assertEqual(self.apply(preview)['result']['after_cents'], 1743)

    def test_equal_unprotected_merchant_metadata_still_advances_review_version_for_new_authority(self):
        bank = self.categorized()
        group = self.purchase()
        merchant = self.ledger.paypal_group(group)['transaction_ids'][0]
        with self.ledger.db:
            self.ledger.db.execute("UPDATE transactions SET category='Shopping' WHERE id=?", (merchant,))
        version = self.ledger.db.execute('SELECT review_version FROM transactions WHERE id=?', (merchant,)).fetchone()[0]
        self.apply(self.preview(bank))
        self.assertGreater(self.ledger.db.execute(
            'SELECT review_version FROM transactions WHERE id=?', (merchant,)).fetchone()[0], version)

    def test_ambiguous_confirmed_merchant_category_authority_cannot_be_bypassed_by_future_learning(self):
        bank = self.categorized()
        self.purchase()
        with self.ledger.db:
            for category in ('Shopping', 'Dining'):
                self.ledger.db.execute('''INSERT INTO confirmed_category_rules
                    (source,core,account_scope,institution_scope,direction_scope,source_type_scope,
                     category,matching_version) VALUES('ledger',?,?,'PayPal','outflow',
                     'Express Checkout Payment',?,?)''',
                    (merchant_matching.core('Fictional Cedar Books'), self.account['name'],
                     category, merchant_matching.MATCHING_VERSION))
        before = self.snapshot()
        with self.assertRaisesRegex(Conflict, 'category'):
            self.service.preview(bank, include_manual=False, remember=True)
        self.assertEqual(before, self.snapshot())
