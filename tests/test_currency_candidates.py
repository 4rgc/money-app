import itertools
import unittest

from money import currency_candidates
from money.conversion_rules import save_rule
from money.currency_candidates import candidates, evaluate
from money.ledger import Ledger
from money.planning import Conflict
from test_conversion_rules import rule, seed_rates
from test_paypal_workflow import paypal_csv, pp_row


MAPPING = {'date': 'Date', 'description': 'Description', 'amount': 'Amount',
           'date_format': '%Y-%m-%d', 'expense_positive': False, 'institution': 'Fictional'}


class CurrencyCandidateTests(unittest.TestCase):
    def setUp(self):
        self.ledger = Ledger(':memory:')
        self.addCleanup(self.ledger.db.close)
        self.ledger.automatic_currency_matching = False
        self.db = self.ledger.db
        self.paypal = self.ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']['id']
        self.amex = self.ledger.create_account('Fictional Amex', 'b' * 32)['account']['id']
        self.visa = self.ledger.create_account('Fictional USD Visa', 'c' * 32)['account']['id']
        self.bare = self.ledger.create_account('Fictional Unruled', 'd' * 32)['account']['id']
        seed_rates(self.db, '1.36')
        save_rule(self.ledger, **rule(self.amex, '1' * 32, fee_percent='0'))
        save_rule(self.ledger, **rule(self.visa, '2' * 32, billing_currency='USD', fee_percent='0'))
        self.serial = itertools.count(1)

    def purchase(self, day='01/04/2017', time=None, zone='PST', amount='10.00', currency='USD'):
        number = next(self.serial)
        time = time or f'10:{number:02d}:00'
        preview = self.ledger.preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', currency, '-' + amount, name=f'Fictional shop {number}',
                   date=day, time=time, timezone=zone, transaction_id=f'sale-{number}'),
            pp_row('General Card Deposit', 'Completed', currency, amount, date=day, time=time,
                   timezone=zone, transaction_id=f'funds-{number}')]),
            account_id=self.paypal, mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], list(range(len(preview['groups']))))
        row = self.db.execute('''SELECT group_id,event_key FROM paypal_native_events
            WHERE kind='purchase' ORDER BY rowid DESC LIMIT 1''').fetchone()
        return row['group_id'], row['event_key']

    def cad(self, day, cents, account=None):
        number = next(self.serial)
        preview = self.ledger.preview(f'Date,Description,Amount\n{day},Fictional card charge {number},{-cents / 100:.2f}\n',
                                      account_id=account or self.amex, mapping=MAPPING)
        self.ledger.commit(preview['token'], [0])
        return self.db.execute('SELECT max(id) FROM transactions').fetchone()[0]

    def usd(self, day, minor, account=None, utc=None, time=None, zone=None):
        number = next(self.serial)
        account = account or self.visa
        name = self.db.execute('SELECT name FROM accounts WHERE id=?', (account,)).fetchone()[0]
        with self.db:
            batch = self.db.execute('''INSERT INTO imports(digest,account,source,mapping,account_id)
                VALUES(?,?,?,?,?)''', (f'{number:064x}', name, '', '{}', account)).lastrowid
            return self.db.execute('''INSERT INTO currency_sources
                (account_id,import_id,source_row,currency,precision,amount_minor,source_date,
                 source_time,source_timezone,timestamp_utc)
                VALUES(?,?,2,'USD',2,?,?,?,?,?)''', (account, batch, -minor, day, time, zone, utc)).lastrowid

    def review(self, key, **options):
        return candidates(self.db, *key, **options)

    def outcome(self, key):
        return self.review(key)['outcome']

    def test_zero_one_and_multiple_charges(self):
        key = self.purchase()
        self.assertEqual(self.outcome(key)['reasons'], ['no_qualifying_charge'])
        self.cad('2017-01-04', 1360)
        automatic = self.outcome(key)
        self.assertEqual((automatic['status'], automatic['qualifying_count']), ('automatic', 1))
        self.assertEqual(automatic['automatic_charge']['amount_minor'], -1360)
        self.cad('2017-01-04', 1360)
        multiple = self.outcome(key)
        self.assertEqual((multiple['status'], multiple['reasons'], multiple['automatic_charge']),
                         ('review', ['multiple_qualifying_charges'], None))

    def test_value_boundary_is_strictly_below_fifty_cents_in_the_charge_currency(self):
        for charge, qualifies in ((1360 + 49, True), (1360 + 50, False), (1360 - 49, True), (1360 - 50, False)):
            with self.subTest(charge=charge):
                self.setUp()
                key = self.purchase()
                self.cad('2017-01-04', charge)
                item = self.review(key)['items'][0]
                self.assertEqual(item['value_difference_minor'], abs(charge - 1360))
                self.assertEqual((item['qualifies'], self.outcome(key)['status']),
                                 (qualifies, 'automatic' if qualifies else 'review'))
                if not qualifies:
                    self.assertIn('value_outside_limit', item['reasons'])

    def test_usd_threshold_compares_usd_not_cad_numbers(self):
        for charge, qualifies in ((1049, True), (1050, False)):
            with self.subTest(charge=charge):
                self.setUp()
                key = self.purchase()
                self.usd('2017-01-04', charge)
                item = self.review(key)['items'][0]
                self.assertEqual((item['expected']['method'], item['expected']['expected_currency'],
                                  item['expected']['expected_amount_minor']), ('same_currency', 'USD', -1000))
                self.assertEqual(item['qualifies'], qualifies)

    def test_each_account_is_compared_in_its_own_currency_and_incompatible_currencies_are_disclosed(self):
        key = self.purchase()
        self.cad('2017-01-04', 1360)
        self.usd('2017-01-04', 1000)
        self.usd('2017-01-04', 1360, account=self.amex)
        result = self.review(key)
        self.assertEqual((result['outcome']['reasons'], result['incompatible_count']),
                         (['multiple_qualifying_charges'], 1))
        self.assertEqual({(item['account_name'], item['expected']['expected_currency'])
                          for item in result['items']},
                         {('Fictional Amex', 'CAD'), ('Fictional USD Visa', 'USD')})

    def test_date_only_window_is_one_calendar_day_inclusive(self):
        for day, qualifies in (('2017-01-03', True), ('2017-01-05', True), ('2017-01-06', False),
                               ('2017-01-02', False)):
            with self.subTest(day=day):
                self.setUp()
                key = self.purchase()
                self.cad(day, 1360)
                item = self.review(key)['items'][0]
                self.assertEqual(item['time_distance']['precision'], 'date')
                self.assertIsNone(item['time_distance']['seconds'])
                self.assertEqual(item['qualifies'], qualifies)
                self.assertEqual(item['within_time_limit'], qualifies)

    def test_timestamps_use_inclusive_24_hours_not_calendar_days(self):
        key = self.purchase(time='12:00:00', zone='+0000')
        edge = self.usd('2017-01-05', 1000, utc='2017-01-05T12:00:00+00:00')
        late = self.usd('2017-01-05', 1000, utc='2017-01-05T12:00:01+00:00')
        early = self.usd('2017-01-03', 1000, utc='2017-01-03T12:00:00+00:00')
        by_source = {item['charge']['source_id']: item for item in self.review(key)['items']}
        self.assertEqual((by_source[edge]['qualifies'], by_source[edge]['time_distance']['seconds']),
                         (True, 86400))
        self.assertEqual((by_source[late]['qualifies'], by_source[late]['within_time_limit']), (False, False))
        self.assertIn('time_outside_limit', by_source[late]['reasons'])
        self.assertTrue(by_source[early]['qualifies'])

    def test_missing_timestamp_on_either_side_falls_back_to_calendar_days(self):
        key = self.purchase(time='12:00:00', zone='+0000')
        stamped_far = self.usd('2017-01-05', 1000, utc='2017-01-05T23:00:00+00:00')
        date_only = self.usd('2017-01-05', 1000)
        by_source = {item['charge']['source_id']: item for item in self.review(key)['items']}
        self.assertFalse(by_source[stamped_far]['qualifies'])
        self.assertEqual((by_source[date_only]['qualifies'], by_source[date_only]['time_distance']['precision']),
                         (True, 'date'))
        zone_less = self.purchase(time='12:00:00', zone='Pacific')
        item = self.review(zone_less)['items']
        self.assertEqual({entry['time_distance']['precision'] for entry in item}, {'date'})
        self.assertEqual(self.review(zone_less)['purchase']['time_precision'], 'date')

    def test_paypal_zone_abbreviations_give_exact_instants(self):
        # 23:30 PST on Jan 4 is 07:30 UTC on Jan 5; 23:30 PDT would be 06:30 UTC.
        key = self.purchase(time='23:30:00', zone='PST')
        inside = self.usd('2017-01-06', 1000, utc='2017-01-06T07:00:00+00:00')
        outside = self.usd('2017-01-06', 1000, utc='2017-01-06T08:00:00+00:00')
        result = self.review(key)
        self.assertEqual(result['purchase']['time_precision'], 'timestamp')
        by_source = {item['charge']['source_id']: item for item in result['items']}
        self.assertEqual((by_source[inside]['within_time_limit'], by_source[outside]['within_time_limit']),
                         (True, False))
        self.assertEqual(by_source[inside]['time_distance']['precision'], 'timestamp')
        daylight = self.purchase(day='01/04/2017', time='23:30:00', zone='pdt', amount='11.00')
        self.assertEqual(self.review(daylight)['purchase']['time_precision'], 'timestamp')

    def test_tied_candidates_never_establish_uniqueness_and_keep_stable_order(self):
        key = self.purchase()
        first = self.cad('2017-01-04', 1360)
        second = self.cad('2017-01-04', 1360)
        result = self.review(key)
        self.assertEqual([item['charge']['transaction_id'] for item in result['items']], [first, second])
        self.assertEqual(result['outcome']['automatic_charge'], None)
        self.assertEqual(result['outcome']['qualifying_count'], 2)

    def test_competing_purchase_claims_block_both_purchases(self):
        first = self.purchase(day='01/04/2017')
        second = self.purchase(day='01/05/2017')
        charge = self.cad('2017-01-04', 1360)
        for key, other in ((first, second), (second, first)):
            outcome = self.review(key)['outcome']
            self.assertEqual((outcome['status'], outcome['reasons']), ('review', ['competing_purchase_claim']))
            item = self.review(key)['items'][0]
            self.assertEqual(item['claimed_by'], [{'group_id': other[0], 'event_key': other[1]}])
            self.assertFalse(item['auto_eligible'])
        distant = self.purchase(day='01/04/2017', amount='20.00')
        self.assertEqual(self.review(distant)['items'][0]['value_difference_minor'], 2720 - 1360)
        self.assertEqual(self.review(first)['outcome']['reasons'], ['competing_purchase_claim'])
        self.assertEqual(charge, self.review(first)['items'][0]['charge']['transaction_id'])
        summary = {row['purchase']['group_id']: row['outcome']['status'] for row in evaluate(self.db)['purchases']}
        self.assertEqual(summary[first[0]], 'review')
        self.assertEqual(summary[second[0]], 'review')

    def test_claim_by_a_nonqualifying_purchase_does_not_block(self):
        first = self.purchase(day='01/04/2017')
        self.purchase(day='01/04/2017', amount='30.00')
        self.cad('2017-01-04', 1360)
        self.assertEqual(self.outcome(first)['status'], 'automatic')

    def test_protected_charge_stays_in_the_pool_and_requires_review(self):
        key = self.purchase()
        protected = self.cad('2017-01-04', 1360)
        with self.db:
            self.db.execute('''INSERT OR REPLACE INTO classification_decisions
                (transaction_id,status,normalization_version,rules_version,category_set_version,manual_override)
                VALUES(?,'accepted','fictional','fictional','fictional',1)''', (protected,))
        only = self.review(key)
        self.assertEqual((only['outcome']['status'], only['outcome']['reasons']), ('review', ['protected_charge']))
        self.assertEqual(only['items'][0]['protections'], ['manual_decision'])
        self.cad('2017-01-04', 1360)
        self.assertEqual(self.outcome(key)['reasons'], ['multiple_qualifying_charges'])

    def test_paypal_transfer_intent_is_not_protection_but_matched_ones_are_excluded(self):
        key = self.purchase()
        flagged = self.cad('2017-01-04', 1360)
        self.db.execute('UPDATE transactions SET paypal_transfer_intent=1 WHERE id=?', (flagged,))
        self.db.commit()
        result = self.review(key)
        self.assertEqual((result['outcome']['status'], result['items'][0]['protections']), ('automatic', []))
        other = self.purchase(day='01/20/2017')
        funds = self.db.execute("SELECT event_key FROM paypal_events WHERE group_id=? AND kind='funding'",
                                (other[0],)).fetchone()[0]
        with self.db:
            self.db.execute('''INSERT INTO paypal_funding_matches
                (event_group_id,event_key,transaction_id,day_distance) VALUES(?,?,?,0)''',
                (other[0], funds, flagged))
        result = self.review(key)
        self.assertEqual((result['items'], result['outcome']['reasons']), ([], ['no_qualifying_charge']))

    def test_general_transfer_intent_remains_protection(self):
        key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        self.db.execute('UPDATE transactions SET transfer_intent=1 WHERE id=?', (charge,))
        self.db.commit()
        self.assertEqual(self.review(key)['outcome']['reasons'], ['protected_charge'])

    def test_unsupported_billing_precision_always_goes_to_review(self):
        yen = self.ledger.create_account('Fictional Yen Card', 'e' * 32)['account']['id']
        save_rule(self.ledger, **rule(yen, '4' * 32, billing_currency='JPY', fee_percent='0'))
        key = self.purchase(amount='1000', currency='JPY')
        number = next(self.serial)
        with self.db:
            batch = self.db.execute('''INSERT INTO imports(digest,account,source,mapping,account_id)
                VALUES(?,?,?,?,?)''', (f'{number:064x}', 'Fictional Yen Card', '', '{}', yen)).lastrowid
            self.db.execute('''INSERT INTO currency_sources
                (account_id,import_id,source_row,currency,precision,amount_minor,source_date)
                VALUES(?,?,2,'JPY',0,-1000,'2017-01-04')''', (yen, batch))
        result = self.review(key)
        item = result['items'][0]
        self.assertEqual((item['value_difference_minor'], item['qualifies'], item['within_value_limit']), (0, False, None))
        self.assertIn('unsupported_precision', item['reasons'])
        self.assertEqual((result['outcome']['status'], result['outcome']['reasons']),
                         ('review', ['unsupported_precision']))

    def test_used_charges_are_never_reused(self):
        first = self.purchase()
        second = self.purchase()
        source = self.usd('2017-01-04', 1000)
        funds = self.db.execute('''SELECT event_key FROM paypal_native_events
            WHERE group_id=? AND kind='funding' ''', (first[0],)).fetchone()[0]
        with self.db:
            self.db.execute('''INSERT INTO paypal_currency_matches
                (purchase_group_id,purchase_event_key,incoming_event_key,outgoing_source_id,
                 expected_amount_minor,expected_currency,authority,policy_version,evidence_json)
                VALUES(?,?,?,?,-1000,'USD','manual','fictional','{}')''', (first[0], first[1], funds, source))
        self.assertEqual(self.review(first)['outcome']['reasons'], ['matched'])
        self.assertEqual(self.review(second)['items'], [])
        self.assertEqual([row['purchase']['group_id'] for row in evaluate(self.db)['purchases']], [second[0]])

    def test_unavailable_expectations_are_disclosed_but_cannot_qualify(self):
        key = self.purchase()
        unruled = self.cad('2017-01-04', 1360, account=self.bare)
        result = self.review(key)
        item = result['items'][0]
        self.assertEqual(item['charge']['transaction_id'], unruled)
        self.assertEqual((item['expected']['status'], item['expected']['reason'], item['value_difference_minor'],
                          item['compatible'], item['qualifies']), ('unavailable', 'no_rule', None, None, False))
        self.assertIn('expectation_unavailable:no_rule', item['reasons'])
        self.assertEqual(result['outcome']['reasons'], ['no_qualifying_charge'])
        self.assertEqual(result['outcome']['unavailable_expectations'],
                         [{'account_name': 'Fictional Unruled', 'reason': 'no_rule'}])
        missing = self.purchase(day='01/20/2017')
        self.cad('2017-01-20', 1360)
        gap = self.review(missing)['items'][0]['expected']
        self.assertEqual(gap['status'], 'unavailable')
        self.assertTrue(gap['reason'].startswith('rate_'))

    def test_explicit_conversion_evidence_is_preferred_over_a_rate_calculation(self):
        number = next(self.serial)
        preview = self.ledger.preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'USD', '-10.00', name='Fictional converted', date='01/04/2017',
                   transaction_id=f'sale-{number}'),
            pp_row('General Currency Conversion', 'Completed', 'USD', '10.00', date='01/04/2017', transaction_id=f'conv-{number}'),
            pp_row('General Currency Conversion', 'Completed', 'CAD', '-14.00', date='01/04/2017', transaction_id=f'conv-{number}'),
            pp_row('General Card Deposit', 'Completed', 'CAD', '14.00', date='01/04/2017', transaction_id=f'funds-{number}')]),
            account_id=self.paypal, mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], list(range(len(preview['groups']))))
        row = self.db.execute("SELECT group_id,event_key,cad_authority FROM paypal_native_events WHERE kind='purchase'").fetchone()
        self.assertEqual(row['cad_authority'], 'paypal_conversion')
        self.cad('2017-01-04', 1400)
        item = self.review((row['group_id'], row['event_key']))['items'][0]
        self.assertEqual((item['expected']['method'], item['expected']['expected_amount_minor'],
                          item['qualifies']), ('paypal_conversion', -1400, True))

    def test_review_ranks_by_time_then_value_with_out_of_limit_disclosed_and_stable_pages(self):
        key = self.purchase(time='12:00:00', zone='+0000')
        far = self.usd('2017-01-06', 1000, utc='2017-01-06T12:00:00+00:00')
        value = self.usd('2017-01-04', 1030, utc='2017-01-04T13:00:00+00:00')
        near = self.usd('2017-01-04', 1040, utc='2017-01-04T12:30:00+00:00')
        exact = self.usd('2017-01-04', 1000, utc='2017-01-04T13:00:00+00:00')
        incoming = self.usd('2017-01-04', 1000, utc='2017-01-04T11:00:00+00:00')
        full = self.review(key, limit=100)
        order = [item['charge']['source_id'] for item in full['items']]
        self.assertEqual(order, [near, exact, incoming, value, far])
        self.assertEqual([item['rank'] for item in full['items']], [1, 2, 3, 4, 5])
        outside = full['items'][-1]
        self.assertEqual((outside['qualifies'], outside['reasons']), (False, ['time_outside_limit']))
        pages = [self.review(key, offset=offset, limit=2, snapshot_id=full['snapshot_id'])
                 for offset in (0, 2, 4)]
        self.assertEqual([len(page['items']) for page in pages], [2, 2, 1])
        self.assertEqual([item['charge']['source_id'] for page in pages for item in page['items']], order)
        self.assertEqual({page['total'] for page in pages}, {5})
        self.usd('2017-01-04', 1000, utc='2017-01-04T12:10:00+00:00')
        with self.assertRaises(Conflict):
            self.review(key, offset=2, limit=2, snapshot_id=full['snapshot_id'])

    def test_snapshot_detects_new_imports_rules_and_rates_and_calculation_is_read_only(self):
        key = self.purchase()
        self.cad('2017-01-04', 1360)
        before = self.db.total_changes
        first = self.review(key)
        self.assertEqual(self.review(key)['snapshot_id'], first['snapshot_id'])
        self.assertEqual((self.db.total_changes, self.db.in_transaction), (before, False))
        self.assertEqual(set(first['versions']), {'policy', 'rules', 'rate_batch_id'})
        self.cad('2017-01-05', 1360)
        second = self.review(key)['snapshot_id']
        self.assertNotEqual(second, first['snapshot_id'])
        save_rule(self.ledger, **rule(self.amex, '3' * 32, rule_id=self.db.execute(
            'SELECT id FROM account_fx_rules WHERE account_id=?', (self.amex,)).fetchone()[0],
            expected_revision=1, fee_percent='1'))
        third = self.review(key)['snapshot_id']
        self.assertNotEqual(third, second)
        self.db.execute('''INSERT INTO fx_rate_batches(id,provider,retrieved_at,content_sha256)
            VALUES(?, 'bank-of-canada','2017-01-10T00:00:00+00:00',?)''', ('d' * 64, 'e' * 64))
        self.db.commit()
        self.assertNotEqual(self.review(key)['snapshot_id'], third)

    def test_both_import_orders_produce_the_same_current_outcome(self):
        results = []
        for charge_first in (True, False):
            self.setUp()
            if charge_first:
                self.cad('2017-01-04', 1360)
                key = self.purchase()
            else:
                key = self.purchase()
                self.cad('2017-01-04', 1360)
            outcome = self.outcome(key)
            results.append((outcome['status'], outcome['automatic_charge']['amount_minor']))
            self.cad('2017-01-05', 1360)
            self.assertEqual(self.outcome(key)['reasons'], ['multiple_qualifying_charges'])
        self.assertEqual(results[0], results[1])

    def test_evaluate_reports_every_open_purchase_with_its_own_baseline(self):
        one, two = self.purchase(), self.purchase(day='01/20/2017')
        self.cad('2017-01-04', 1360)
        rows = {row['purchase']['group_id']: row for row in evaluate(self.db)['purchases']}
        self.assertEqual(rows[one[0]]['outcome']['status'], 'automatic')
        self.assertEqual(rows[one[0]]['snapshot_id'], self.review(one)['snapshot_id'])
        self.assertEqual(rows[two[0]]['outcome']['status'], 'review')
        self.assertEqual(currency_candidates.POLICY, evaluate(self.db)['policy'])

    def test_invalid_requests_are_rejected(self):
        key = self.purchase()
        for args in (('x', key[1]), (key[0], 'x'), (key[0], 'f' * 64)):
            with self.assertRaises(ValueError):
                candidates(self.db, *args)
        for options in ({'offset': -1}, {'limit': 0}, {'limit': 101}):
            with self.assertRaises(ValueError):
                self.review(key, **options)


if __name__ == '__main__':
    unittest.main()
