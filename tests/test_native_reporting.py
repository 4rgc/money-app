import json
import unittest

import test_currency_candidates as base
from money.currency_candidates import candidates
from money.currency_matching import CurrencyMatching, run_automatic
from money.paypal_native_review import NativeReview, apply_confirmed_rules, native_purchases
from money.planning import Conflict, Planning
from money.reporting import Reporting

WORKSPACE = 'fictional-workspace'


class NativeReportingTests(unittest.TestCase):
    setUp = base.CurrencyCandidateTests.setUp
    purchase = base.CurrencyCandidateTests.purchase
    cad = base.CurrencyCandidateTests.cad
    usd = base.CurrencyCandidateTests.usd

    def dashboard(self, month='2017-01', basis='actual'):
        return Reporting(self.ledger, WORKSPACE).dashboard(month, True, basis)

    def native(self, key):
        return next(item for item in native_purchases(self.db)['items']
                    if (item['group_id'], item['event_key']) == key)

    def confirm(self, key, operation='d' * 32, consent=False):
        charge = candidates(self.db, *key)['items'][0]['charge']
        selection = dict(group_id=key[0], event_key=key[1], source_id=charge['source_id'],
                         transaction_id=charge['transaction_id'], include_protected=consent)
        service = CurrencyMatching(self.ledger, WORKSPACE)
        preview = service.preview(**selection)
        return service.apply(**selection, preview_token=preview['preview_token'],
                             operation_id=operation, confirm=True)['result']

    def save_category(self, key, version, category='Software', irregular=False, group='', operation='e' * 32):
        return NativeReview(self.ledger, WORKSPACE).save_category(
            group_id=key[0], event_key=key[1], expected_review_version=version, category=category,
            irregular=irregular, group_name=group, operation_id=operation)

    def test_missing_cad_is_counted_per_occurrence_and_never_enters_totals(self):
        first = self.purchase(day='01/04/2017')
        self.purchase(day='01/09/2017', amount='20.00')
        self.purchase(day='02/03/2017', amount='5.00')
        for basis in ('actual', 'prorated'):
            january = self.dashboard(basis=basis)
            self.assertEqual((january['total_cents'], january['categories']), (0, []))
            coverage = january['coverage']
            self.assertEqual((coverage['paypal_cad_unavailable_count'], coverage['paypal_cad_unavailable_by_currency'],
                              coverage['paypal_unresolved_count']), (2, {'USD': 2}, 0))
            self.assertEqual(self.dashboard('2017-02', basis)['coverage']['paypal_cad_unavailable_count'], 1)
            self.assertEqual(self.dashboard('2017-03', basis)['coverage']['paypal_cad_unavailable_count'], 0)
        summary = self.ledger.report('2017-01')['summary']
        self.assertEqual((summary['total_cents'], summary['incomplete'], summary['paypal_cad_unavailable_count']),
                         (0, True, 2))
        problems = self.ledger.paypal_problems()['problems']
        self.assertEqual({item['condition'] for item in problems}, {'cad_value_unavailable'})
        self.assertEqual(self.native(first)['valuation_status'], 'unavailable')

    def test_native_purchase_enters_category_review_with_protections(self):
        key = self.purchase()
        item = self.native(key)
        self.assertEqual((item['category'], item['cad_amount_cents'], item['conditions']),
                         ('Uncategorized', None, ['category_review', 'matching_needed', 'cad_value_unavailable']))
        self.assertEqual((item['currency'], item['amount_minor'], item['transaction_id']), ('USD', -1000, None))
        before = self.dashboard()
        self.assertEqual(before['coverage']['paypal_native_review_count'], 1)
        saved = self.save_category(key, item['review_version'], 'Software', True, 'Fictional trip')
        self.assertEqual((saved['result']['manual_override'], saved['result']['review_version']), (True, 2))
        after = self.native(key)
        self.assertEqual((after['category'], after['irregular'], after['group_name'], after['manual_override'],
                          after['conditions']), ('Software', True, 'Fictional trip', True,
                                                 ['matching_needed', 'cad_value_unavailable']))
        refreshed = self.dashboard()
        self.assertEqual(refreshed['coverage']['paypal_native_review_count'], 0)
        self.assertEqual(refreshed['coverage']['paypal_cad_unavailable_count'], 1)
        self.assertNotEqual(before['snapshot_id'], refreshed['snapshot_id'])
        self.assertEqual(refreshed['total_cents'], 0)
        with self.assertRaises(Conflict):
            self.save_category(key, item['review_version'], 'Other', operation='f' * 32)
        with self.assertRaises(Conflict):
            self.save_category(key, 2, 'Software', True, 'Fictional trip', operation='e' * 32)
        self.assertEqual(NativeReview(self.ledger, WORKSPACE).operation('e' * 32)['receipt']['result']['category'],
                         'Software')
        with self.assertRaises(Conflict):
            Planning(self.ledger).mutate('other_kind', {'operation_id': 'e' * 32}, lambda: {})
        self.assertEqual(apply_confirmed_rules(self.db), 0)
        self.assertEqual(self.native(key)['category'], 'Software')

    def test_confirmed_rule_categorizes_native_purchase_without_overriding_manual_review(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Fictional shop 1', category='Groceries')
        ruled = self.purchase()
        manual = self.purchase(day='01/05/2017')
        self.assertEqual(self.native(ruled)['category'], 'Groceries')
        self.assertEqual(self.native(ruled)['conditions'], ['matching_needed', 'cad_value_unavailable'])
        self.save_category(manual, self.native(manual)['review_version'], 'Travel')
        self.ledger.save_merchant_rule(scope='exact_description', value='Fictional shop 2', category='Groceries')
        self.assertEqual(apply_confirmed_rules(self.db), 0)
        self.assertEqual(self.native(manual)['category'], 'Travel')
        later = self.purchase(day='01/06/2017')
        self.ledger.save_merchant_rule(scope='exact_description', value='Fictional shop 3', category='Fuel')
        self.assertEqual(self.native(later)['category'], 'Uncategorized')
        self.assertEqual(apply_confirmed_rules(self.db), 1)
        self.assertEqual(self.native(later)['category'], 'Fuel')

    def test_cad_match_counts_once_on_purchase_date_in_its_category(self):
        with self.db:
            self.db.execute('''INSERT INTO fx_rate_batches(id,provider,retrieved_at,content_sha256)
                VALUES(?, 'bank-of-canada', '2017-02-02T00:00:00+00:00', ?)''', ('d' * 64, 'e' * 64))
            self.db.execute('''INSERT INTO fx_rate_observations
                (batch_id,series,base_currency,quote_currency,rate_date,rate_decimal)
                VALUES(?, 'FXUSDCAD', 'USD', 'CAD', '2017-01-31', '1.36')''', ('d' * 64,))
        key = self.purchase(day='01/31/2017')
        item = self.native(key)
        self.save_category(key, item['review_version'], 'Software')
        charge = self.cad('2017-02-01', 1360)
        before = self.dashboard('2017-02')
        self.assertEqual(before['total_cents'], 1360)
        result = self.confirm(key)
        self.assertEqual((result['actual_cad_cost']['after_cents'], result['conditions_cleared'],
                          result['conditions_remaining']), (-1360, ['matching_needed', 'cad_value_unavailable'], []))
        for basis in ('actual', 'prorated'):
            january = self.dashboard('2017-01', basis)
            self.assertEqual((january['total_cents'], [(row['category'], row['total_cents'])
                                                       for row in january['categories']]),
                             (1360, [('Software', 1360)]))
            self.assertEqual(january['coverage']['paypal_cad_unavailable_count'], 0)
            february = self.dashboard('2017-02', basis)
            self.assertEqual(february['total_cents'], 0)
        after = self.native(key)
        self.assertEqual((after['valuation_status'], after['category'], after['conditions'], after['matching_state']),
                         ('actual_cad', 'Software', [], 'matched'))
        transaction = next(row for row in self.ledger.transactions() if row['id'] == after['transaction_id'])
        self.assertEqual((transaction['date'], transaction['amount_cents'], transaction['category']),
                         ('2017-01-31', -1360, 'Software'))
        self.assertEqual(self.ledger.paypal_problems()['problems'], [])
        self.assertEqual(next(row for row in self.ledger.transactions() if row['id'] == charge)
                         ['paypal_transfer_status'], 'matched')
        rows = Reporting(self.ledger, WORKSPACE).transactions('2017-01', 'actual', 'all')
        self.assertEqual([item['transaction_id'] for item in rows['items']], [after['transaction_id']])

    def test_snapshots_change_with_the_match_and_old_ones_are_rejected(self):
        key = self.purchase()
        self.cad('2017-01-04', 1360)
        old = self.dashboard()
        self.assertEqual(old['total_cents'], 1360)
        self.confirm(key)
        new = self.dashboard()
        self.assertNotEqual(old['snapshot_id'], new['snapshot_id'])
        self.assertEqual(new['total_cents'], 1360)
        with self.assertRaises(Conflict):
            Reporting(self.ledger, WORKSPACE).transactions('2017-01', 'actual', 'all', snapshot_id=old['snapshot_id'])

    def test_provisional_charge_is_replaced_not_added(self):
        key = self.purchase()
        self.cad('2017-01-04', 1360)
        self.assertEqual(self.dashboard()['total_cents'], 1360)
        run = self.confirm(key)
        self.assertEqual(run['purchase_transaction_id'], self.native(key)['transaction_id'])
        self.assertEqual(self.dashboard()['total_cents'], 1360)
        self.assertEqual(Reporting(self.ledger, WORKSPACE).transactions('2017-01', 'actual', 'all')['total'], 1)

    def test_usd_match_clears_only_matching_and_keeps_valuation_unavailable(self):
        key = self.purchase()
        self.save_category(key, 1, 'Software')
        self.usd('2017-01-04', 1000)
        before = self.dashboard()
        self.assertEqual(self.native(key)['conditions'], ['matching_needed', 'cad_value_unavailable'])
        result = self.confirm(key)
        self.assertEqual((result['conditions_cleared'], result['conditions_remaining'], result['purchase_transaction_id']),
                         (['matching_needed'], ['cad_value_unavailable'], None))
        item = self.native(key)
        self.assertEqual((item['conditions'], item['matching_state'], item['valuation_status']),
                         (['cad_value_unavailable'], 'matched', 'unavailable'))
        after = self.dashboard()
        self.assertEqual((after['total_cents'], after['categories'], after['coverage']['paypal_cad_unavailable_count']),
                         (0, [], 1))
        self.assertEqual(before['snapshot_id'], after['snapshot_id'])
        self.assertEqual([row['condition'] for row in self.ledger.paypal_problems()['problems']],
                         ['cad_value_unavailable'])

    def test_repeat_automatic_pass_adds_no_second_purchase(self):
        key = self.purchase()
        self.cad('2017-01-04', 1360)
        self.confirm(key)
        count = self.db.execute('SELECT count(*) FROM transactions').fetchone()[0]
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            self.assertEqual(run_automatic(self.db), [])
        self.assertEqual(self.db.execute('SELECT count(*) FROM transactions').fetchone()[0], count)

    def test_completed_group_blocks_the_match_without_writing(self):
        key = self.purchase()
        self.save_category(key, 1, 'Travel', True, 'Fictional trip')
        Planning(self.ledger).save_group(id=None, expected_revision=0, operation_id='7' * 32, name='Fictional trip',
                                         start_year=2017, planned_cents=5000, complete=True)
        self.cad('2017-01-04', 1360)
        charge = candidates(self.db, *key)['items'][0]['charge']
        selection = dict(group_id=key[0], event_key=key[1], source_id=charge['source_id'],
                         transaction_id=charge['transaction_id'], include_protected=False)
        with self.assertRaises(Conflict):
            CurrencyMatching(self.ledger, WORKSPACE).preview(**selection)
        tables = ('transactions', 'paypal_native_events', 'paypal_currency_matches', 'paypal_group_problems',
                  'currency_sources', 'classification_decisions')
        snapshot = lambda: {name: [tuple(row) for row in self.db.execute(f'SELECT * FROM {name} ORDER BY rowid')]
                            for name in tables}
        before = snapshot()
        self.ledger.automatic_currency_matching = True
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            self.assertEqual(run_automatic(self.db), [])
        self.assertEqual(snapshot(), before)
        self.assertEqual(self.dashboard()['total_cents'], 1360)

    def test_irregular_group_and_regularity_follow_the_matched_purchase(self):
        key = self.purchase()
        self.save_category(key, 1, 'Travel', True, 'Fictional trip')
        Planning(self.ledger).save_group(id=None, expected_revision=0, operation_id='8' * 32, name='Fictional trip',
                                         start_year=2017, planned_cents=1200, complete=False)
        self.cad('2017-01-04', 1200)
        planned = self.dashboard('2017-03', 'prorated')
        self.assertEqual((planned['total_cents'], planned['unallocated_plan_cents'], planned['categories']), (100, 100, []))
        self.confirm(key)
        booked = self.dashboard('2017-03', 'prorated')
        self.assertEqual((booked['unallocated_plan_cents'], [(row['category'], row['total_cents'])
                                                              for row in booked['categories']]), (0, [('Travel', 100)]))
        self.assertEqual(self.dashboard('2017-01', 'actual')['total_cents'], 1200)
        regular = Reporting(self.ledger, WORKSPACE).dashboard('2017-01', False, 'actual')
        self.assertEqual(regular['total_cents'], 0)
        prorated = [self.dashboard(f'2017-{month:02d}', 'prorated')['total_cents'] for month in range(1, 13)]
        self.assertEqual((sum(prorated), len(set(prorated))), (1200, 1))
        transaction = next(row for row in self.ledger.transactions() if row['category'] == 'Travel')
        self.assertEqual((transaction['irregular'], transaction['group_name']), (True, 'Fictional trip'))

    def test_matched_purchase_keeps_its_transaction_and_problem_state_after_reprocessing(self):
        key = self.purchase()
        self.cad('2017-01-04', 1360)
        self.confirm(key)
        group = self.ledger.paypal_group(key[0])
        self.assertNotIn('missing_cad_evidence', str(group['problem_kind']))
        transaction_id = self.native(key)['transaction_id']
        for _ in range(2):
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                self.ledger._reprocess_paypal_group(key[0], {'id': self.paypal, 'name': 'Fictional PayPal'})
        self.assertEqual(self.native(key)['transaction_id'], transaction_id)
        self.assertEqual(self.db.execute('SELECT count(*) FROM transactions WHERE description LIKE ?',
                                         ('Fictional shop%',)).fetchone()[0], 1)
        self.assertEqual(self.ledger.paypal_problems()['problems'], [])
        self.assertEqual(self.dashboard()['coverage']['paypal_cad_unavailable_count'], 0)

    def test_protected_charge_keeps_its_own_category_and_purchase_needs_its_own_review(self):
        key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        self.ledger.update(charge, {'kind': 'expense', 'category': 'Fees', 'irregular': False, 'group_name': ''})
        self.confirm(key, consent=True)
        self.assertEqual(next(row for row in self.ledger.transactions() if row['id'] == charge)['category'], 'Fees')
        item = self.native(key)
        self.assertEqual((item['category'], item['conditions']), ('Uncategorized', ['category_review']))
        self.assertEqual(self.dashboard()['categories'][0]['category'], 'Uncategorized')

    def test_review_detail_exposes_native_and_actual_values(self):
        key = self.purchase()
        self.cad('2017-01-04', 1360)
        self.confirm(key)
        from money.categorization_jobs import CategorizationJobs
        transaction_id = self.native(key)['transaction_id']
        row = self.db.execute('SELECT t.id,t.review_version FROM transactions t WHERE t.id=?', (transaction_id,)).fetchone()
        selected = {'native_currency': 'USD', 'native_amount_minor': -1000, 'native_precision': 2,
                    'cad_authority': 'matched_charge'}
        shaped = CategorizationJobs._with_native(dict(selected, id=row['id']))
        self.assertEqual(shaped['native'], {'currency': 'USD', 'amount_minor': -1000, 'precision': 2,
                                            'cad_authority': 'matched_charge'})
        plain = CategorizationJobs._with_native(dict({key: None for key in selected}, id=1))
        self.assertEqual(set(plain), {'id'})
        self.assertEqual(json.loads(json.dumps(shaped))['id'], transaction_id)


if __name__ == '__main__':
    unittest.main()
