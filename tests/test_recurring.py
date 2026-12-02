from money.planning import Conflict
from money.recurring import Recurring, allocate_cents, scheduled_date
from money.reporting import Reporting
from money.schema import CURRENT_SCHEMA_VERSION, migrate
from unittest.mock import patch
from test_planning import PlanningFixture


class RecurringTests(PlanningFixture):
    def payload(self, ids=(), cadence='yearly', amount=12001):
        return {'id': None, 'expected_revision': 0, 'operation_id': self.op(), 'name': 'Fictional insurance',
                'section': 'bill', 'cadence': cadence, 'amount_cents': amount,
                'anchor_date': '2026-07-31', 'category': 'Dining', 'status': 'active',
                'transaction_ids': list(ids)}

    def test_month_end_and_leap_anchors_and_cent_allocation(self):
        self.assertEqual(scheduled_date('2026-01-31', '2026-02'), '2026-02-28')
        self.assertEqual(scheduled_date('2026-01-31', '2026-03'), '2026-03-31')
        self.assertEqual(scheduled_date('2024-02-29', '2028-02'), '2028-02-29')
        self.assertEqual(allocate_cents(100), [9] * 4 + [8] * 8)
        self.assertEqual(sum(allocate_cents(-101)), -101)

    def test_monthly_detector_requires_three_consecutive_unambiguous_periods(self):
        service = Recurring(self.ledger)
        self.add('2026-01-31', -1000)
        self.add('2026-02-28', -1050)
        self.assertEqual(service.read('2026-03')['candidates'], [])
        self.add('2026-03-31', -1000)
        candidate = service.read('2026-03')['candidates'][0]
        self.assertEqual(candidate['cadence'], 'monthly')
        self.assertEqual(len(candidate['transaction_ids']), 3)
        self.assertEqual(candidate['anchor_date'][8:], '31')
        self.add('2026-03-15', -1000)
        self.assertEqual(service.read('2026-03')['candidates'], [])

    def test_yearly_detector_requires_anniversary_and_known_category(self):
        service = Recurring(self.ledger)
        self.add('2025-07-31', -12000)
        self.add('2026-07-30', -12000)
        candidate = service.read('2026-07')['candidates'][0]
        self.assertEqual(candidate['cadence'], 'yearly')
        self.add('2027-08-01', -12000)
        self.assertEqual(service.read('2027-08')['candidates'], [])

    def test_detection_abstains_on_missing_month_scope_irregular_and_price_variance(self):
        service = Recurring(self.ledger)
        self.add('2026-01-01', -1000)
        self.add('2026-02-01', -1000, irregular=True)
        self.add('2026-03-01', -5000)
        self.add('2026-04-01', -1000, account='Other fictional account')
        self.assertEqual(service.read('2026-04')['candidates'], [])

    def test_manual_confirm_estimates_price_review_and_no_cancellation(self):
        identifier = self.add('2026-07-31', -15000)
        service = Recurring(self.ledger)
        saved = service.save(**self.payload([identifier]))['result']
        self.assertEqual(saved['price_changes'][0]['actual_cents'], 15000)
        july = service.read('2026-07')
        self.assertEqual(july['upcoming_estimates'][0]['status'], 'actual')
        future = service.read('2027-07')
        self.assertEqual(future['bills'][0]['status'], 'active')
        self.assertEqual(future['upcoming_estimates'][0]['status'], 'estimate')
        self.assertEqual(future['upcoming_estimates'][0]['coverage'], 'unverified')
        self.assertEqual(Reporting(self.ledger).dashboard('2027-07')['total_cents'], 0)
        service.save(**dict(self.payload([identifier]), id=saved['id'],
                            expected_revision=1, status='paused'))
        self.assertEqual(service.read('2027-07')['upcoming_estimates'], [])

    def test_annual_actual_replaced_not_added_and_linked_refund_prorates(self):
        charge = self.add('2026-07-31', -12001)
        refund = self.add('2026-08-03', 101)
        self.plans.save_reimbursement(**self.refund_payload(refund, charge, 101))
        Recurring(self.ledger).save(**self.payload([charge]))
        reporting = Reporting(self.ledger)
        self.assertEqual(reporting.dashboard('2026-07')['total_cents'], 11900)
        amounts = [reporting.dashboard(period, basis='prorated')['total_cents'] for period in
                   ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
                    '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06']]
        self.assertEqual(sum(amounts), 11900)
        self.assertLess(max(amounts) - min(amounts), 2)
        self.assertEqual(reporting.dashboard('2026-07', basis='prorated')['total_cents'],
                         reporting.transactions('2026-07', basis='prorated')['total_cents'])

    def test_same_charge_cannot_link_twice_overlapping_periods_reject_and_unlink_unlocks(self):
        first = self.add('2026-07-31', -12001)
        second = self.add('2026-08-31', -12001)
        service = Recurring(self.ledger)
        with self.assertRaisesRegex(ValueError, 'overlap'):
            service.save(**self.payload([first, second]))
        saved = service.save(**self.payload([first]))['result']
        with self.assertRaises(Conflict):
            service.save(**self.payload([first]))
        with self.assertRaises(Conflict):
            self.ledger.update(first, {'kind': 'income', 'category': 'Dining',
                                      'irregular': False, 'group_name': ''})
        service.save(**dict(self.payload(), id=saved['id'], expected_revision=1))
        self.ledger.update(first, {'kind': 'income', 'category': 'Dining',
                                  'irregular': False, 'group_name': ''})

    def test_unique_new_actual_matches_confirmed_scope_but_price_change_stays_review(self):
        original = self.add('2026-07-31', -12001)
        service = Recurring(self.ledger)
        saved = service.save(**self.payload([original]))['result']
        renewal = self.add('2027-07-31', -12001)
        read = service.read('2027-07')
        self.assertEqual(read['bills'][0]['transaction_ids'], [original, renewal])
        self.assertEqual(read['bills'][0]['explicit_transaction_ids'], [original])
        self.assertEqual(read['upcoming_estimates'][0]['status'], 'actual')
        self.assertEqual(Reporting(self.ledger).dashboard('2027-08', basis='prorated')['total_cents'], 1000)
        changed = self.add('2028-07-31', -15000)
        read = service.read('2028-07')
        self.assertEqual(read['upcoming_estimates'][0]['status'], 'estimate')
        self.assertEqual(read['bills'][0]['amount_cents'], saved['amount_cents'])
        self.assertEqual(read['bills'][0]['price_changes'][0]['transaction_id'], changed)
        self.assertTrue(read['bills'][0]['price_changes'][0]['requires_confirmation'])
        self.assertEqual(Reporting(self.ledger).dashboard('2028-08', basis='prorated')['total_cents'], 0)

    def test_annual_coverage_anchor_can_differ_from_payment_month(self):
        charge = self.add('2026-06-28', -12000)
        Recurring(self.ledger).save(**dict(self.payload([charge], amount=12000), anchor_date='2026-07-01'))
        reporting = Reporting(self.ledger)
        self.assertEqual(reporting.dashboard('2026-06')['total_cents'], 12000)
        self.assertEqual(reporting.dashboard('2026-06', basis='prorated')['total_cents'], 0)
        self.assertEqual(reporting.dashboard('2026-07', basis='prorated')['total_cents'], 1000)

    def test_ambiguous_actual_candidates_do_not_replace_estimate(self):
        original = self.add('2026-07-31', -12001)
        service = Recurring(self.ledger)
        service.save(**self.payload([original]))
        self.add('2027-07-30', -12001)
        self.add('2027-07-31', -12001)
        read = service.read('2027-07')
        self.assertEqual(read['bills'][0]['transaction_ids'], [original])
        self.assertEqual(read['upcoming_estimates'][0]['status'], 'estimate')

    def test_end_date_horizon_and_effective_prices_preserve_history_without_actuals(self):
        service = Recurring(self.ledger)
        saved = service.save(**dict(self.payload(cadence='monthly', amount=1000),
                                   anchor_date='2026-01-31'))['result']
        changed = service.save(**dict(self.payload(cadence='monthly', amount=1500),
            id=saved['id'], expected_revision=1, anchor_date='2026-01-31',
            price_effective_from='2026-03-01', end_date='2026-04-30'))['result']
        self.assertEqual(changed['price_history'], [
            {'effective_from': '2026-01-31', 'amount_cents': 1000, 'revision': 1},
            {'effective_from': '2026-03-01', 'amount_cents': 1500, 'revision': 2},
        ])
        read = service.read('2026-02', horizon=4)
        self.assertEqual([item['date'] for item in read['upcoming_estimates']],
                         ['2026-02-28', '2026-03-31', '2026-04-30'])
        self.assertEqual([item['amount_cents'] for item in read['upcoming_estimates']], [1000, 1500, 1500])
        self.assertEqual(read['horizon_months'], 4)
        self.assertEqual(service.read('2026-05')['upcoming_estimates'], [])
        self.assertEqual(self.ledger.transactions(), [])
        for horizon in (0, 25, True):
            with self.assertRaises(ValueError):
                service.read('2026-01', horizon=horizon)

    def test_annual_explicit_coverage_start_and_invalid_end_dates(self):
        service = Recurring(self.ledger)
        charge = self.add('2026-07-31', -12000)
        saved = service.save(**dict(self.payload([charge], amount=12000), coverage_start_month='2026-08'))['result']
        self.assertEqual(saved['coverage_start_month'], '2026-08')
        reporting = Reporting(self.ledger)
        self.assertEqual(reporting.dashboard('2026-07', basis='prorated')['total_cents'], 0)
        self.assertEqual(reporting.dashboard('2026-08', basis='prorated')['total_cents'], 1000)
        with self.assertRaises(ValueError):
            service.save(**dict(self.payload(), end_date='2026-07-30'))
        with self.assertRaises(ValueError):
            service.save(**dict(self.payload(cadence='monthly'), coverage_start_month='2026-08'))

    def test_populated_schema_ten_extension_is_atomic_and_backfills_price_history(self):
        service = Recurring(self.ledger)
        saved = service.save(**self.payload())['result']
        db = self.ledger.db
        db.execute('DROP TABLE recurring_price_history')
        db.execute('ALTER TABLE recurring_obligations DROP COLUMN end_date')
        db.execute('ALTER TABLE recurring_obligations DROP COLUMN coverage_start_month')
        db.execute('PRAGMA user_version=10')
        db.commit()
        before = [tuple(row) for row in db.execute('SELECT * FROM recurring_obligations')]
        from money.recurring import migrate_recurring_history
        def fail(connection):
            migrate_recurring_history(connection)
            raise RuntimeError('fictional injected failure')
        with patch('money.recurring.migrate_recurring_history', fail), self.assertRaises(RuntimeError):
            migrate(db)
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 10)
        self.assertNotIn('end_date', {row[1] for row in db.execute('PRAGMA table_info(recurring_obligations)')})
        self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM recurring_obligations')], before)
        migrate(db)
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], CURRENT_SCHEMA_VERSION)
        updated = service.read('2026-07')['bills'][0]
        self.assertEqual(updated['id'], saved['id'])
        self.assertEqual(updated['price_history'], [
            {'effective_from': saved['anchor_date'], 'amount_cents': saved['amount_cents'], 'revision': 1}])
        self.assertIsNone(updated['end_date'])

    def test_cross_year_horizon_sorted_pagination_and_from_date_are_independent_of_ledger(self):
        service = Recurring(self.ledger)
        for day in (5, 20, 31):
            service.save(**dict(self.payload(cadence='monthly', amount=1000), name=f'Fictional bill {day}',
                                anchor_date=f'2026-01-{day:02d}'))
        first = service.read('2026-12', horizon=3, from_date='2026-12-15', upcoming_limit=2)
        second = service.read('2026-12', horizon=3, from_date='2026-12-15', upcoming_offset=2, upcoming_limit=2)
        self.assertEqual(first['upcoming_scope'], {'from_date': '2026-12-15', 'to_date': '2027-02-28',
            'horizon_months': 3, 'total': 8, 'offset': 0, 'limit': 2})
        self.assertEqual([item['date'] for item in first['upcoming_estimates']], ['2026-12-20', '2026-12-31'])
        self.assertEqual([item['date'] for item in second['upcoming_estimates']], ['2027-01-05', '2027-01-20'])
        page = service.read('2026-12', entity_offset=2, entity_limit=1)
        self.assertEqual(len(page['bills']), 1)
        self.assertEqual(page['entity_pagination']['bills_total'], 3)
        self.assertEqual(service.read('2026-12')['upcoming_scope']['to_date'], '2026-12-31')
        with self.assertRaises(ValueError):
            service.read('2026-12', from_date='2027-01-01')
        self.assertEqual(self.ledger.transactions(), [])

    def test_observed_charge_across_month_boundary_replaces_only_its_expected_cycle(self):
        first = self.add('2026-01-31', -1000)
        service = Recurring(self.ledger)
        service.save(**dict(self.payload([first], cadence='monthly', amount=1000), anchor_date='2026-01-31'))
        next_charge = self.add('2026-03-01', -1000)
        read = service.read('2026-02', horizon=2)
        self.assertEqual(read['upcoming_estimates'][0]['status'], 'actual')
        self.assertEqual(read['upcoming_estimates'][0]['transaction_ids'], [next_charge])
        self.assertEqual(read['upcoming_estimates'][1]['status'], 'estimate')
        self.assertEqual(Reporting(self.ledger).dashboard('2026-03')['total_cents'], 1000)
