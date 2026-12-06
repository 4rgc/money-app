import unittest

from money.conversion_rules import expected_charge, read_rules, save_rule
from money.exchange_rates import ExchangeRates
from money.ledger import Ledger
from money.planning import Conflict


def seed_rates(db, usd='1.36', days=('2017-01-03', '2017-01-04', '2017-01-05', '2017-01-06'),
               jpy='0.0091'):
    db.execute('''INSERT INTO fx_rate_batches(id,provider,retrieved_at,content_sha256)
        VALUES(?, 'bank-of-canada', '2017-01-09T00:00:00+00:00', ?)''', ('b' * 64, 'c' * 64))
    for day in days:
        for series, currency, rate in (('FXUSDCAD', 'USD', usd), ('FXJPYCAD', 'JPY', jpy)):
            db.execute('''INSERT INTO fx_rate_observations
                (batch_id,series,base_currency,quote_currency,rate_date,rate_decimal)
                VALUES(?,?,?, 'CAD',?,?)''', ('b' * 64, series, currency, day, rate))
    db.commit()


def rule(account, token, **changes):
    fields = dict(account_id=account, rule_id=None, expected_revision=0, operation_id=token,
                  effective_from='2017-01-01', effective_to=None, billing_currency='CAD',
                  fee_percent='2.5', rounding='half_up', enabled=True)
    fields.update(changes)
    return fields


class ConversionRuleTests(unittest.TestCase):
    def setUp(self):
        self.ledger = Ledger(':memory:')
        self.addCleanup(self.ledger.db.close)
        self.db = self.ledger.db
        self.card = self.ledger.create_account('Fictional Amex', 'a' * 32)['account']['id']
        self.other = self.ledger.create_account('Fictional Visa', 'b' * 32)['account']['id']
        seed_rates(self.db)

    def save(self, token, **changes):
        return save_rule(self.ledger, **rule(changes.pop('account_id', self.card), token * 32, **changes))

    def expect(self, minor=-1234, day='2017-01-04', currency='USD', account=None, **options):
        return expected_charge(self.db, account or self.card, day, currency, minor, **options)

    def test_percent_fee_multiplies_dated_rate_by_exact_1_025_and_labels_expectation(self):
        saved = self.save('1')['result']
        self.assertEqual((saved['revision'], saved['fee_percent'], saved['fee_multiplier']),
                         (1, '2.5', '1.025'))
        result = self.expect()
        self.assertEqual((result['status'], result['label'], result['method']),
                         ('available', 'expected', 'account_rule'))
        self.assertEqual(result['expected_amount_minor'], -1720)
        self.assertEqual(result['expected_currency'], 'CAD')
        self.assertEqual((result['rule_id'], result['rule_revision']), (saved['rule_id'], 1))
        self.assertEqual((result['rate_requested_date'], result['rate_date']), ('2017-01-04', '2017-01-04'))
        self.assertEqual(len(result['rate_observation_ids']), 1)
        self.assertTrue(result['fee_applied'])
        self.assertEqual(result['fee_multiplier'], '1.025')

    def test_zero_fee_applies_no_multiplier(self):
        self.save('1', fee_percent='0')
        result = self.expect(-1000)
        self.assertEqual((result['expected_amount_minor'], result['fee_applied']), (-1360, False))

    def test_rounding_modes_at_exact_half_boundaries(self):
        ledger = Ledger(':memory:')
        self.addCleanup(ledger.db.close)
        account = ledger.create_account('Fictional Rounding', 'c' * 32)['account']['id']
        seed_rates(ledger.db, '1.5')
        modes = {'half_up': ('1', '2017-01-03', 2, 5), 'half_even': ('2', '2017-01-04', 2, 4),
                 'down': ('3', '2017-01-05', 1, 4)}
        for mode, (token, day, one, three) in modes.items():
            with self.subTest(mode=mode):
                save_rule(ledger, **rule(account, token * 32, fee_percent='0', rounding=mode,
                                         effective_from=day, effective_to=day))
                for minor, expected in ((1, one), (3, three), (5, 8 if mode != 'down' else 7)):
                    charged = expected_charge(ledger.db, account, day, 'USD', -minor)
                    self.assertEqual(charged['expected_amount_minor'], -expected)
                    refund = expected_charge(ledger.db, account, day, 'USD', minor)
                    self.assertEqual(refund['expected_amount_minor'], expected)

    def test_same_currency_is_unconverted_and_needs_no_rate(self):
        ledger = Ledger(':memory:')
        self.addCleanup(ledger.db.close)
        account = ledger.create_account('Fictional USD card', 'd' * 32)['account']['id']
        save_rule(ledger, **rule(account, '1' * 32, billing_currency='USD'))
        result = expected_charge(ledger.db, account, '2017-01-04', 'USD', -1234, precision=2)
        self.assertEqual((result['status'], result['method'], result['expected_amount_minor'],
                          result['fee_applied'], result['rate_observation_ids']),
                         ('available', 'same_currency', -1234, False, []))
        self.assertEqual(result['expected_currency'], 'USD')

    def test_evidenced_paypal_conversion_is_preferred_without_second_fee(self):
        self.save('1')
        result = self.expect(conversion_evidence=[{'currency': 'CAD', 'amount_minor': -1700},
                                                  {'currency': 'CAD', 'amount_minor': -1700}])
        self.assertEqual((result['method'], result['expected_amount_minor'], result['fee_applied'],
                          result['rate_observation_ids']), ('paypal_conversion', -1700, False, []))
        ignored = self.expect(conversion_evidence=[{'currency': 'EUR', 'amount_minor': -900}])
        self.assertEqual(ignored['method'], 'account_rule')
        conflict = self.expect(conversion_evidence=[{'currency': 'CAD', 'amount_minor': -1700},
                                                    {'currency': 'CAD', 'amount_minor': -1699}])
        self.assertEqual((conflict['status'], conflict['reason']), ('unavailable', 'conflicting_evidence'))
        for bad in ([{'currency': 'CAD', 'amount_minor': 1700}], [{'currency': 'CAD'}],
                    [{'currency': 'CHF', 'amount_minor': -1}]):
            with self.assertRaises(ValueError):
                self.expect(conversion_evidence=bad)

    def test_effective_date_boundaries_are_inclusive(self):
        self.save('1', effective_from='2017-01-04', effective_to='2017-01-05')
        reasons = {day: self.expect(day=day)['reason'] for day in
                   ('2017-01-03', '2017-01-04', '2017-01-05', '2017-01-06')}
        self.assertEqual(reasons, {'2017-01-03': 'no_rule', '2017-01-04': None,
                                   '2017-01-05': None, '2017-01-06': 'no_rule'})

    def test_missing_disabled_and_other_account_rules_are_unavailable_not_defaulted(self):
        self.assertEqual(self.expect()['reason'], 'no_rule')
        self.save('1')
        self.assertEqual(self.expect(account=self.other)['reason'], 'no_rule')
        saved = self.save('2', rule_id=1, expected_revision=1, enabled=False)['result']
        self.assertEqual((saved['revision'], saved['enabled']), (2, False))
        self.assertEqual(self.expect()['reason'], 'no_rule')

    def test_conflicting_rules_are_rejected_on_save_and_reported_if_present(self):
        self.save('1', effective_from='2017-01-01', effective_to='2017-01-05')
        with self.assertRaises(Conflict):
            self.save('2', effective_from='2017-01-05')
        self.save('3', effective_from='2017-01-06')
        self.db.execute('INSERT INTO account_fx_rules(account_id) VALUES(?)', (self.card,))
        self.db.execute('''INSERT INTO account_fx_rule_versions(rule_id,revision,effective_from,billing_currency)
            VALUES(3,1,'2017-01-03','CAD')''')
        self.assertEqual(self.expect(day='2017-01-04')['reason'], 'conflicting_rules')

    def test_stale_and_replayed_saves_are_rejected_without_changes(self):
        first = self.save('1')['result']
        self.save('2', rule_id=first['rule_id'], expected_revision=1, fee_percent='3')
        with self.assertRaises(Conflict):
            self.save('3', rule_id=first['rule_id'], expected_revision=1, fee_percent='4')
        with self.assertRaises(Conflict):
            self.save('2', rule_id=first['rule_id'], expected_revision=1, fee_percent='3')
        with self.assertRaises(Conflict):
            self.save('2', rule_id=first['rule_id'], expected_revision=1, fee_percent='9')
        read = read_rules(self.db, self.card, include_history=True)
        self.assertEqual([r['revision'] for r in read['rules']], [2])
        self.assertEqual([(r['revision'], r['fee_percent']) for r in read['history']],
                         [(1, '2.5'), (2, '3')])
        self.assertEqual(self.expect()['rule_revision'], 2)

    def test_save_validation_rejects_unsupported_values_atomically(self):
        bad = (dict(fee_percent='2.55555'), dict(fee_percent='-1'), dict(fee_percent='100.1'),
               dict(fee_percent=2.5), dict(rounding='up'), dict(billing_currency='CHF'),
               dict(effective_from='2017-02-30'), dict(effective_to='2016-12-31'),
               dict(enabled=1), dict(rule_id=1), dict(expected_revision=1),
               dict(rate_source='other'), dict(rate_direction='billing_to_purchase'),
               dict(rate_date_policy='nearest'), dict(operation_id='A' * 32), dict(account_id=999))
        for changes in bad:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.save('9', **changes)
        with self.assertRaises(ValueError):
            save_rule(self.ledger, **dict(rule(self.card, '9' * 32), extra=1))
        paypal = self.ledger.create_account('Fictional PayPal', 'e' * 32, 'paypal')['account']['id']
        with self.assertRaises(ValueError):
            self.save('9', account_id=paypal)
        self.assertEqual(read_rules(self.db, self.card)['rules'], [])
        self.assertEqual(self.db.execute('SELECT count(*) FROM account_fx_rules').fetchone()[0], 0)

    def test_rate_gaps_precision_and_unsupported_inputs_require_review(self):
        self.save('1')
        self.assertEqual(self.expect(day='2017-01-09')['reason'], 'rate_not_yet_published')
        self.assertEqual(self.expect(currency='CHF')['reason'], 'unsupported_currency')
        self.assertEqual(self.expect(precision=0)['reason'], 'unsupported_precision')
        self.assertEqual(self.expect(currency='JPY', precision=2)['reason'], 'unsupported_precision')
        for amount in (0, 2**53, True):
            with self.assertRaises(ValueError):
                self.expect(amount)
        with self.assertRaises(ValueError):
            self.expect(day='2017-1-4')
        self.assertEqual(self.expect(day='2017-01-01')['reason'], 'rate_no_observation')

    def test_empty_cache_and_weekend_fallback_provenance(self):
        ledger = Ledger(':memory:')
        self.addCleanup(ledger.db.close)
        account = ledger.create_account('Fictional empty cache', 'f' * 32)['account']['id']
        save_rule(ledger, **rule(account, '1' * 32))
        self.assertEqual(expected_charge(ledger.db, account, '2017-01-04', 'USD', -100)['reason'],
                         'rate_no_cache')
        seed_rates(ledger.db)
        saturday = expected_charge(ledger.db, account, '2017-01-07', 'USD', -100)
        self.assertEqual((saturday['rate_requested_date'], saturday['rate_date'],
                          saturday['used_preceding_business_day']), ('2017-01-07', '2017-01-06', True))
        self.assertEqual(saturday['rate_observation_ids'],
                         [r[0] for r in ledger.db.execute(
                             "SELECT id FROM fx_rate_observations WHERE base_currency='USD' AND rate_date='2017-01-06'")])
        self.assertEqual(saturday['expected_amount_minor'], -139)

    def test_each_account_is_calculated_separately_and_tiny_amounts_are_unavailable(self):
        self.save('1')
        self.save('2', account_id=self.other, fee_percent='0', billing_currency='CAD')
        self.assertEqual(self.expect(-1000)['expected_amount_minor'], -1394)
        self.assertEqual(self.expect(-1000, account=self.other)['expected_amount_minor'], -1360)
        self.save('3', account_id=self.ledger.create_account('Fictional Yen', '1' * 32)['account']['id'],
                  fee_percent='0', rounding='down')
        account = self.db.execute("SELECT id FROM accounts WHERE name='Fictional Yen'").fetchone()[0]
        result = expected_charge(self.db, account, '2017-01-04', 'JPY', -1, precision=0)
        self.assertEqual((result['reason'], result['expected_amount_minor']), ('rounds_to_zero', None))
        self.assertEqual(expected_charge(self.db, account, '2017-01-04', 'JPY', -1000,
                                         precision=0)['expected_amount_minor'], -910)

    def test_expectation_uses_exact_arithmetic_with_no_float_drift(self):
        ledger = Ledger(':memory:')
        self.addCleanup(ledger.db.close)
        account = ledger.create_account('Fictional exact', '2' * 32)['account']['id']
        seed_rates(ledger.db, '1.3333333333')
        save_rule(ledger, **rule(account, '1' * 32, fee_percent='2.5', rounding='half_even'))
        from fractions import Fraction
        exact = Fraction(12345678, 100) * Fraction('1.3333333333') * Fraction(1025, 1000) * 100
        result = expected_charge(ledger.db, account, '2017-01-04', 'USD', -12345678)
        self.assertEqual(result['expected_amount_minor'], -round(exact))


if __name__ == '__main__':
    unittest.main()
