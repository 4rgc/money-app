import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import test_currency_candidates as base
from money import currency_matching
from money.conversion_rules import save_rule
from money.currency_candidates import candidates
from money.currency_matching import CurrencyMatching, run_automatic
from money.currency_storage import legacy_cad_exclusions
from money.ledger import Ledger
from money.paypal_reprocessing import PayPalReprocessing
from money.planning import Conflict, Planning
from test_conversion_rules import rule
from test_paypal_workflow import paypal_csv, pp_row

WORKSPACE = 'fictional-workspace'
MAPPING = {'adapter': 'paypal', 'date_format': '%m/%d/%Y'}
CAD_CONVERTED = [
    ('Express Checkout Payment', 'USD', '-10.00'), ('General Currency Conversion', 'USD', '10.00'),
    ('General Currency Conversion', 'CAD', '-14.00'), ('General Card Deposit', 'CAD', '14.00')]


class CurrencyMatchingTests(unittest.TestCase):
    setUp = base.CurrencyCandidateTests.setUp
    purchase = base.CurrencyCandidateTests.purchase
    cad = base.CurrencyCandidateTests.cad
    usd = base.CurrencyCandidateTests.usd
    review = base.CurrencyCandidateTests.review

    def service(self):
        return CurrencyMatching(self.ledger, WORKSPACE)

    def selection(self, item, consent=False):
        charge = item['charge']
        return dict(group_id=self.key[0], event_key=self.key[1], source_id=charge['source_id'],
                    transaction_id=charge['transaction_id'], include_protected=consent)

    def preview(self, key, index=0, consent=False):
        self.key = key
        item = self.review(key)['items'][index]
        return self.selection(item, consent), self.service().preview(**self.selection(item, consent))

    def confirm(self, key, index=0, consent=False, operation='d' * 32):
        selection, preview = self.preview(key, index, consent)
        return self.service().apply(**selection, preview_token=preview['preview_token'],
                                    operation_id=operation, confirm=True), selection, preview

    def matches(self):
        return [dict(row) for row in self.db.execute('SELECT * FROM paypal_currency_matches ORDER BY rowid')]

    def snapshot(self):
        return {table: [tuple(row) for row in self.db.execute(f'SELECT * FROM {table} ORDER BY rowid')]
                for table in ('transactions', 'currency_sources', 'paypal_currency_matches',
                              'paypal_native_events', 'classification_decisions', 'planning_receipts',
                              'paypal_funding_matches', 'imports')}

    def test_automatic_match_after_either_import_order_writes_the_agreed_records(self):
        key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        before = dict(self.db.execute('SELECT * FROM transactions WHERE id=?', (charge,)).fetchone())
        self.ledger.automatic_currency_matching = True
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            self.assertEqual(len(run_automatic(self.db)), 1)
        row = self.matches()
        self.assertEqual(len(row), 1)
        match = row[0]
        self.assertEqual((match['authority'], match['expected_amount_minor'], match['expected_currency'],
                          match['policy_version'], match['operation_id']),
                         ('automatic', -1360, 'CAD', currency_matching.POLICY, None))
        source = dict(self.db.execute('SELECT * FROM currency_sources WHERE id=?',
                                      (match['outgoing_source_id'],)).fetchone())
        self.assertEqual((source['transaction_id'], source['currency'], source['amount_minor']), (charge, 'CAD', -1360))
        after = dict(self.db.execute('SELECT * FROM transactions WHERE id=?', (charge,)).fetchone())
        changed = {name for name in before if before[name] != after[name]}
        self.assertEqual(changed, {'paypal_transfer_intent', 'review_version'})
        native = dict(self.db.execute('SELECT * FROM paypal_native_events WHERE group_id=? AND event_key=?',
                                      key).fetchone())
        self.assertEqual((native['cad_amount_cents'], native['cad_authority']), (-1360, 'matched_charge'))
        purchase = dict(self.db.execute('SELECT * FROM transactions WHERE id=?',
                                        (native['cad_transaction_id'],)).fetchone())
        self.assertNotEqual(purchase['id'], charge)
        self.assertEqual((purchase['date'], purchase['amount_cents'], purchase['kind']),
                         ('2017-01-04', -1360, 'expense'))
        self.assertIn(charge, legacy_cad_exclusions(self.db))
        self.assertEqual(next(row for row in self.ledger.transactions() if row['id'] == charge)
                         ['paypal_transfer_status'], 'matched')
        self.assertEqual(self.review(key)['outcome']['reasons'], ['matched'])
        evidence = json.loads(match['evidence_json'])
        self.assertEqual((evidence['authority'], evidence['actual']['amount_minor']), ('automatic', -1360))
        second = self.cad('2017-01-05', 1360)
        later = self.purchase(day='01/05/2017')
        self.assertEqual([row['purchase_group_id'] for row in self.matches()][1:], [later[0]])
        self.assertIn(second, legacy_cad_exclusions(self.db))
        self.assertEqual(self.review(later)['outcome']['reasons'], ['matched'])
        third = self.purchase(day='01/03/2017', amount='20.00')
        self.cad('2017-01-03', 2720)
        self.assertEqual(len(self.matches()), 3)
        self.assertEqual(self.review(third)['outcome']['reasons'], ['matched'])

    def test_import_that_creates_ambiguity_or_claims_never_matches_automatically(self):
        self.ledger.automatic_currency_matching = True
        self.purchase()
        self.cad('2017-01-04', 1360)
        self.assertEqual(len(self.matches()), 1)
        self.setUp()
        self.ledger.automatic_currency_matching = True
        self.cad('2017-01-04', 1360)
        self.cad('2017-01-04', 1360)
        self.purchase()
        self.assertEqual(self.matches(), [])

    def test_charge_imported_before_the_paypal_purchase_matches_on_paypal_import(self):
        self.ledger.automatic_currency_matching = True
        charge = self.cad('2017-01-04', 1360)
        self.assertEqual(self.matches(), [])
        key = self.purchase()
        self.assertEqual([(row['purchase_group_id'], row['authority']) for row in self.matches()],
                         [(key[0], 'automatic')])
        self.assertIn(charge, legacy_cad_exclusions(self.db))

    def test_reviewed_out_of_limit_match_requires_a_current_preview_and_records_the_receipt(self):
        key = self.purchase()
        charge = self.cad('2017-01-06', 1500)
        outcome = self.review(key)
        self.assertEqual((outcome['outcome']['status'], outcome['items'][0]['qualifies']), ('review', False))
        saved, selection, preview = self.confirm(key)
        self.assertEqual((preview['authority'], preview['value_difference_minor'], preview['created_source']),
                         ('manual', 140, True))
        self.assertEqual(self.matches(), self.matches())
        self.assertEqual(len(self.matches()), 1)
        match = self.matches()[0]
        self.assertEqual((match['authority'], match['operation_id']), ('manual', 'd' * 32))
        self.assertEqual(saved['receipt']['kind'], 'paypal_currency_match')
        self.assertEqual(saved['result']['actual_cad_cost'],
                         {'before_cents': None, 'after_cents': -1500, 'cad_value_needed': False})
        self.assertEqual(saved['result']['expected']['expected_amount_minor'], -1360)
        self.assertEqual(self.service().operation('d' * 32)['receipt'], saved['receipt'])
        self.assertEqual(self.service().operation('e' * 32)['status'], 'absent')
        with self.assertRaises(Conflict):
            self.service().apply(**selection, preview_token=preview['preview_token'],
                                 operation_id='d' * 32, confirm=True)
        self.assertEqual(len(self.matches()), 1)
        self.assertEqual(self.db.execute('SELECT paypal_transfer_intent FROM transactions WHERE id=?',
                                         (charge,)).fetchone()[0], 1)

    def test_preview_is_read_only_and_requires_confirmation(self):
        key = self.purchase()
        self.cad('2017-01-04', 1500)
        before = self.snapshot()
        selection, preview = self.preview(key)
        self.assertEqual(self.snapshot(), before)
        for bad in (False, None, 'true'):
            with self.assertRaises(ValueError):
                self.service().apply(**selection, preview_token=preview['preview_token'],
                                     operation_id='d' * 32, confirm=bad)
        with self.assertRaises(ValueError):
            self.service().apply(**selection, preview_token='x', operation_id='d' * 32, confirm=True)
        self.assertEqual(self.snapshot(), before)

    def test_usd_match_clears_matching_but_leaves_cad_value_needed(self):
        key = self.purchase()
        source = self.usd('2017-01-04', 1010)
        saved, _, _ = self.confirm(key)
        self.assertEqual(saved['result']['actual_cad_cost'],
                         {'before_cents': None, 'after_cents': None, 'cad_value_needed': True})
        native = self.db.execute('SELECT cad_amount_cents,cad_authority FROM paypal_native_events WHERE group_id=? AND event_key=?',
                                 key).fetchone()
        self.assertEqual(tuple(native), (None, None))
        self.assertEqual((self.matches()[0]['outgoing_source_id'], self.matches()[0]['expected_currency']),
                         (source, 'USD'))
        self.assertEqual(saved['result']['created_source'], False)

    def test_new_import_rule_or_rate_change_invalidates_an_earlier_preview(self):
        for change in ('import', 'rule', 'rate'):
            with self.subTest(change=change):
                self.setUp()
                key = self.purchase()
                self.cad('2017-01-04', 1500)
                selection, preview = self.preview(key)
                if change == 'import':
                    self.cad('2017-01-04', 1360)
                elif change == 'rule':
                    save_rule(self.ledger, **rule(self.amex, '3' * 32, rule_id=self.db.execute(
                        'SELECT id FROM account_fx_rules').fetchone()[0], expected_revision=1, fee_percent='1'))
                else:
                    with self.db:
                        self.db.execute('''INSERT INTO fx_rate_batches(id,provider,retrieved_at,content_sha256)
                            VALUES(?, 'bank-of-canada','2017-02-01T00:00:00+00:00',?)''', ('e' * 64, 'f' * 64))
                        self.db.execute('''INSERT INTO fx_rate_observations
                            (batch_id,series,base_currency,quote_currency,rate_date,rate_decimal)
                            VALUES(?,'FXUSDCAD','USD','CAD','2017-01-04','1.40')''', ('e' * 64,))
                before = self.snapshot()
                with self.assertRaises(Conflict):
                    self.service().apply(**selection, preview_token=preview['preview_token'],
                                         operation_id='d' * 32, confirm=True)
                self.assertEqual(self.snapshot(), before)

    def test_competing_write_between_preview_and_confirmation_is_rejected(self):
        first = self.purchase()
        second = self.purchase(amount='10.00')
        self.cad('2017-01-04', 1500)
        selection, preview = self.preview(first)
        other_selection, other = self.preview(second)
        self.service().apply(**other_selection, preview_token=other['preview_token'],
                             operation_id='e' * 32, confirm=True)
        before = self.snapshot()
        with self.assertRaises(Conflict):
            self.service().apply(**selection, preview_token=preview['preview_token'],
                                 operation_id='d' * 32, confirm=True)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.review(first)['items'], [])

    def test_stale_selection_and_unusable_candidates_are_rejected(self):
        key = self.purchase()
        charge = self.cad('2017-01-04', 1500)
        service = self.service()
        for selection in (dict(source_id=None, transaction_id=charge + 99), dict(source_id=99, transaction_id=None)):
            with self.assertRaises(Conflict):
                service.preview(group_id=key[0], event_key=key[1], include_protected=False, **selection)
        for fields in (dict(source_id=None, transaction_id=None), dict(source_id=0, transaction_id=1)):
            with self.assertRaises(ValueError):
                service.preview(group_id=key[0], event_key=key[1], include_protected=False, **fields)
        with self.assertRaises(ValueError):
            service.preview(group_id=key[0], event_key=key[1], source_id=None, transaction_id=charge,
                            include_protected='yes')
        self.confirm(key)
        with self.assertRaises(Conflict):
            service.preview(group_id=key[0], event_key=key[1], source_id=None, transaction_id=charge,
                            include_protected=False)

    def test_unavailable_expectation_cannot_be_selected(self):
        key = self.key = self.purchase()
        self.cad('2017-01-04', 1360, account=self.bare)
        item = self.review(key)['items'][0]
        self.assertIsNone(item['compatible'])
        with self.assertRaises(Conflict):
            self.service().preview(**self.selection(item))

    def test_protected_manual_decision_needs_specific_consent_and_linked_state_never_matches(self):
        key = self.key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        with self.db:
            self.db.execute('''INSERT OR REPLACE INTO classification_decisions
                (transaction_id,status,category,normalization_version,rules_version,category_set_version,manual_override)
                VALUES(?,'accepted','Groceries','fictional','fictional','fictional',1)''', (charge,))
        item = self.review(key)['items'][0]
        with self.assertRaises(Conflict):
            self.service().preview(**self.selection(item))
        before_decision = tuple(self.db.execute('SELECT * FROM classification_decisions').fetchone())
        saved, selection, preview = self.confirm(key, consent=True)
        self.assertEqual((saved['result']['protected_consent'], saved['result']['authority']), (True, 'manual'))
        self.assertEqual(tuple(self.db.execute('SELECT * FROM classification_decisions').fetchone()), before_decision)
        self.assertEqual(self.db.execute('SELECT category FROM transactions WHERE id=?', (charge,)).fetchone()[0],
                         self.ledger.transactions()[0]['category'])
        self.setUp()
        key = self.key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        self.db.execute('UPDATE transactions SET transfer_intent=1 WHERE id=?', (charge,))
        self.db.commit()
        item = self.review(key)['items'][0]
        with self.assertRaises(Conflict):
            self.service().preview(**self.selection(item, True))

    def test_protected_or_linked_merchant_decision_conflicting_with_actual_cad_is_not_overwritten(self):
        number = next(self.serial)
        preview = self.ledger.preview(paypal_csv([
            pp_row(kind, 'Completed', currency, amount, name='Fictional converted', date='01/04/2017',
                   transaction_id=f'row-{number}-{index}') for index, (kind, currency, amount)
            in enumerate(CAD_CONVERTED)]), account_id=self.paypal, mapping=MAPPING)
        self.ledger.commit(preview['token'], [0])
        native = self.db.execute("SELECT * FROM paypal_native_events WHERE kind='purchase'").fetchone()
        key = (native['group_id'], native['event_key'])
        charge = self.cad('2017-01-04', 1420)
        merchant = native['cad_transaction_id']
        self.assertIsNotNone(merchant)
        saved, _, _ = self.confirm(key, operation='8' * 32)
        row = self.db.execute("SELECT cad_amount_cents,cad_authority FROM paypal_native_events WHERE group_id=? AND kind='purchase'",
                              (key[0],)).fetchone()
        self.assertEqual(tuple(row), (-1400, 'paypal_conversion'))
        self.assertEqual(json.loads(self.matches()[0]['evidence_json'])['actual']['amount_minor'], -1420)
        self.assertEqual(saved['result']['actual_cad_cost']['after_cents'], -1400)
        self.setUp()
        preview = self.ledger.preview(paypal_csv([
            pp_row(kind, 'Completed', currency, amount, name='Fictional converted', date='01/04/2017',
                   transaction_id=f'row-{number}-{index}') for index, (kind, currency, amount)
            in enumerate(CAD_CONVERTED)]), account_id=self.paypal, mapping=MAPPING)
        self.ledger.commit(preview['token'], [0])
        native = self.db.execute("SELECT * FROM paypal_native_events WHERE kind='purchase'").fetchone()
        key = (native['group_id'], native['event_key'])
        self.cad('2017-01-04', 1420)
        with self.db:
            self.db.execute('''INSERT OR REPLACE INTO classification_decisions
                (transaction_id,status,category,normalization_version,rules_version,category_set_version,manual_override)
                VALUES(?,'accepted','Groceries','fictional','fictional','fictional',1)''',
                (native['cad_transaction_id'],))
        self.key = key
        item = self.review(key)['items'][0]
        with self.assertRaises(Conflict):
            self.service().preview(**self.selection(item))

    def test_failure_after_writes_rolls_back_everything_and_the_operation_can_be_retried(self):
        key = self.purchase()
        self.cad('2017-01-04', 1500)
        selection, preview = self.preview(key)
        before = self.snapshot()
        with patch('money.planning.checked_money', side_effect=RuntimeError('injected')):
            with self.assertRaises(RuntimeError):
                self.service().apply(**selection, preview_token=preview['preview_token'],
                                     operation_id='d' * 32, confirm=True)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.service().operation('d' * 32)['status'], 'absent')
        saved = self.service().apply(**selection, preview_token=preview['preview_token'],
                                     operation_id='d' * 32, confirm=True)
        self.assertEqual(self.service().operation('d' * 32)['receipt'], saved['receipt'])

    def test_conflicting_operation_reuse_and_wrong_kind_receipts_are_rejected(self):
        key = self.purchase()
        self.cad('2017-01-04', 1500)
        Planning(self.ledger).mutate('budget', {'operation_id': 'f' * 32}, lambda: {'saved': 1})
        with self.assertRaises(Conflict):
            self.service().operation('f' * 32)
        selection, preview = self.preview(key)
        with self.assertRaises(Conflict):
            self.service().apply(**selection, preview_token=preview['preview_token'],
                                 operation_id='f' * 32, confirm=True)

    def test_automatic_authority_is_reverified_inside_the_write(self):
        key = self.purchase()
        self.cad('2017-01-04', 1500)
        item = self.review(key)['items'][0]
        identity = (item['charge']['source_id'], item['charge']['transaction_id'])
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            with self.assertRaises(Conflict):
                currency_matching._match(self.db, key[0], key[1], identity, 'automatic', False, None)
            self.db.rollback()
        self.assertEqual(run_automatic(self.db), [])
        self.assertEqual(self.matches(), [])

    def test_reevaluation_runs_automatic_matching_only_for_open_purchases_and_preserves_completed_ones(self):
        key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        other = self.purchase(day='01/20/2017')
        self.assertEqual(self.matches(), [])
        service = PayPalReprocessing(self.ledger, WORKSPACE)
        before = self.snapshot()
        preview = service.preview([key[0]])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual([item['group_id'] for item in preview['currency_matches']], [key[0]])
        saved = service.apply(group_ids=[key[0]], interpretation_version=preview['interpretation_version'],
                              preview_token=preview['preview_token'], operation_id='a' * 32, confirm=True)
        self.assertEqual(saved['result']['currency_matches'], preview['currency_matches'])
        self.assertEqual([row['purchase_group_id'] for row in self.matches()], [key[0]])
        self.assertEqual(self.matches()[0]['operation_id'], 'a' * 32)
        self.assertEqual(self.review(other)['outcome']['reasons'], ['no_qualifying_charge'])
        again = service.preview([key[0]])
        self.assertEqual(again['currency_matches'], [])
        with self.db:
            self.db.execute("UPDATE paypal_groups SET interpretation_version='older-policy' WHERE id=?", (key[0],))
        stale = service.preview([key[0]])
        applied = service.apply(group_ids=[key[0]], interpretation_version=stale['interpretation_version'],
                                preview_token=stale['preview_token'], operation_id='b' * 32, confirm=True)
        self.assertEqual((applied['result']['processed'], applied['result']['currency_matches']), (1, []))
        self.assertEqual(len(self.matches()), 1)
        native = self.db.execute('SELECT cad_amount_cents,cad_authority FROM paypal_native_events WHERE group_id=? AND event_key=?',
                                 key).fetchone()
        self.assertEqual(tuple(native), (-1360, 'matched_charge'))
        self.assertIn(charge, legacy_cad_exclusions(self.db))

    def test_changed_native_purchase_key_keeps_its_match_evidence_and_transaction(self):
        from money import paypal
        key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        self.ledger.automatic_currency_matching = True
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            run_automatic(self.db)
        match = self.matches()[0]
        native = dict(self.db.execute('SELECT * FROM paypal_native_events WHERE group_id=? AND event_key=?',
                                      key).fetchone())
        evidence = [tuple(r) for r in self.db.execute(
            'SELECT source_id FROM paypal_native_event_evidence WHERE group_id=? AND event_key=?', key)]
        self.assertTrue(evidence)
        original = paypal.interpret_group
        def renamed(stamp, members, lifecycle_rows=None):
            result = original(stamp, members, lifecycle_rows)
            events = [dict(e, description=e.get('description', '') + ' renamed')
                      if e['kind'] == 'purchase' else e for e in result['events']]
            return dict(result, events=events)
        service = PayPalReprocessing(self.ledger, WORKSPACE)
        with patch.object(paypal, 'interpret_group', side_effect=renamed), \
                patch.object(paypal, 'INTERPRETATION_VERSION', 'fictional-next-policy'):
            preview = service.preview([key[0]])
            service.apply(group_ids=[key[0]], interpretation_version=preview['interpretation_version'],
                          preview_token=preview['preview_token'], operation_id='a' * 32, confirm=True)
        rows = [dict(r) for r in self.db.execute(
            "SELECT * FROM paypal_native_events WHERE group_id=? AND kind='purchase'", (key[0],))]
        self.assertEqual(len(rows), 1)
        new_key = rows[0]['event_key']
        self.assertNotEqual(new_key, key[1])
        self.assertEqual((rows[0]['cad_amount_cents'], rows[0]['cad_authority'],
                          rows[0]['cad_transaction_id']),
                         (native['cad_amount_cents'], native['cad_authority'], native['cad_transaction_id']))
        self.assertEqual([tuple(r) for r in self.db.execute(
            'SELECT source_id FROM paypal_native_event_evidence WHERE group_id=? AND event_key=?',
            (key[0], new_key))], evidence)
        matches = self.matches()
        self.assertEqual(len(matches), 1)
        self.assertEqual((matches[0]['purchase_event_key'], matches[0]['incoming_event_key'],
                          matches[0]['outgoing_source_id']),
                         (new_key, match['incoming_event_key'], match['outgoing_source_id']))
        self.assertIn(charge, legacy_cad_exclusions(self.db))
        self.assertEqual(self.db.execute('SELECT count(*) FROM transactions WHERE id=?',
                                         (native['cad_transaction_id'],)).fetchone()[0], 1)

    def test_reevaluation_does_not_match_a_charge_with_a_protected_linked_decision(self):
        key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        self.db.execute('UPDATE transactions SET transfer_intent=1 WHERE id=?', (charge,))
        self.db.commit()
        service = PayPalReprocessing(self.ledger, WORKSPACE)
        self.assertEqual(service.preview([key[0]])['currency_matches'], [])

    def test_restart_keeps_the_match_receipt_and_repeat_is_idempotent(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fictional-matching.sqlite'
            ledger = Ledger(path)
            ledger.automatic_currency_matching = False
            paypal = ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']['id']
            card = ledger.create_account('Fictional Amex', 'b' * 32)['account']['id']
            base.seed_rates(ledger.db, '1.36')
            save_rule(ledger, **rule(card, '1' * 32, fee_percent='0'))
            preview = ledger.preview(paypal_csv([
                pp_row('Express Checkout Payment', 'Completed', 'USD', '-10.00', date='01/04/2017', transaction_id='s'),
                pp_row('General Card Deposit', 'Completed', 'USD', '10.00', date='01/04/2017', transaction_id='f')]),
                account_id=paypal, mapping=MAPPING)
            ledger.commit(preview['token'], [0])
            ledger.commit(ledger.preview('Date,Description,Amount\n2017-01-04,Fictional charge,-15.00\n',
                                         account_id=card, mapping=base.MAPPING)['token'], [0])
            key = tuple(ledger.db.execute("SELECT group_id,event_key FROM paypal_native_events WHERE kind='purchase'").fetchone())
            item = candidates(ledger.db, *key)['items'][0]
            selection = dict(group_id=key[0], event_key=key[1], source_id=item['charge']['source_id'],
                             transaction_id=item['charge']['transaction_id'], include_protected=False)
            token = CurrencyMatching(ledger, WORKSPACE).preview(**selection)['preview_token']
            saved = CurrencyMatching(ledger, WORKSPACE).apply(**selection, preview_token=token,
                                                              operation_id='c' * 32, confirm=True)
            ledger.db.close()
            ledger = Ledger(path)
            self.addCleanup(ledger.db.close)
            service = CurrencyMatching(ledger, WORKSPACE)
            self.assertEqual(service.operation('c' * 32)['receipt'], saved['receipt'])
            with self.assertRaises(Conflict):
                service.apply(**selection, preview_token=token, operation_id='c' * 32, confirm=True)
            with self.assertRaises(Conflict):
                service.apply(**selection, preview_token=token, operation_id='9' * 32, confirm=True)
            self.assertEqual(ledger.db.execute('SELECT count(*) FROM paypal_currency_matches').fetchone()[0], 1)
            self.assertEqual(candidates(ledger.db, *key)['outcome']['reasons'], ['matched'])
            self.assertEqual(run_automatic(ledger.db), [])


if __name__ == '__main__':
    unittest.main()
