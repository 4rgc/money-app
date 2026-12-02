from money.planning import Conflict
from money.reporting import Reporting
from money.recurring import allocate_cents
from test_planning import PlanningFixture


class ReportingTests(PlanningFixture):
    def test_exact_expense_contributors_filters_merchants_and_snapshot(self):
        self.add('2026-11-01', -10001)
        self.add('2026-11-02', 501)
        self.add('2026-11-03', -900, irregular=True)
        self.add('2026-11-04', -2000, kind='investment')
        self.add('2026-11-05', -3000, kind='contribution')
        first = self.add('2026-11-06', -4000, kind='transfer', account='Fictional source')
        self.add('2026-11-06', 4000, kind='transfer', account='Fictional target')
        reporting = Reporting(self.ledger, 'fictional-workspace')
        dashboard = reporting.dashboard('2026-11')
        self.assertEqual(dashboard['total_cents'], 9500)
        self.assertEqual(dashboard['workspace_id'], 'fictional-workspace')
        merchant = dashboard['top_merchants'][0]
        self.assertEqual((merchant['total_cents'], merchant['transaction_count']), (9500, 2))
        details = reporting.transactions('2026-11', category='Dining', merchant=merchant['key'],
                                          limit=1, snapshot_id=dashboard['snapshot_id'])
        self.assertEqual((details['total_cents'], details['total']), (9500, 2))
        self.assertNotEqual(details['items'][0]['transaction_id'], first)
        self.assertEqual(reporting.dashboard('2026-11', True)['total_cents'], 10400)
        self.add('2026-10-01', -1)
        with self.assertRaises(Conflict):
            reporting.transactions('2026-11', snapshot_id=dashboard['snapshot_id'])

    def test_twelve_calendar_months_absent_zero_and_provisional_comparison(self):
        self.add('2026-10-01', -100)
        self.add('2026-11-01', -125)
        reporting = Reporting(self.ledger)
        dashboard = reporting.dashboard('2026-11')
        self.assertEqual(len(dashboard['trend']), 12)
        self.assertEqual(dashboard['trend'][0]['month'], '2025-12')
        self.assertIsNone(dashboard['trend'][0]['total_cents'])
        self.assertEqual(dashboard['comparison']['percent_change'], 25.0)
        self.assertFalse(dashboard['comparison']['comparable'])
        self.assertTrue(dashboard['coverage']['incomplete'])
        empty = reporting.dashboard('2026-12')
        self.assertEqual(empty['total_cents'], 0)
        self.assertFalse(empty['has_observations'])
        self.assertEqual(empty['latest_observed_month'], '2026-11')
        self.assertIsNone(reporting.dashboard('2026-10')['comparison']['percent_change'])

    def test_group_plan_replaces_actual_and_conserves_all_cents(self):
        self.add('2027-12-31', -10001, irregular=True, group='Fictional trip')
        self.add('2028-01-01', -20000, category='Transportation', irregular=True, group='Fictional trip')
        saved = self.plans.save_group(**self.group_payload())['result']
        reporting = Reporting(self.ledger)
        totals = [reporting.dashboard(f'2027-{number:02d}', True, 'prorated')['total_cents']
                  for number in range(1, 13)]
        self.assertEqual(sum(totals), 240001)
        january = reporting.dashboard('2027-01', True, 'prorated')
        self.assertEqual(january['unallocated_plan_cents'], 17500)
        details = reporting.transactions('2027-01', basis='prorated', regularity='all')
        self.assertEqual(sum(item['contribution_cents'] for item in details['items']), january['total_cents'])
        self.assertEqual(reporting.dashboard('2028-01', True, 'prorated')['total_cents'], 0)
        self.assertEqual(reporting.dashboard('2028-01', True)['total_cents'], 20000)
        self.plans.save_group(**dict(self.group_payload(True), id=saved['id'], expected_revision=1))
        self.assertEqual(sum(reporting.dashboard(f'2027-{number:02d}', True, 'prorated')['total_cents']
                             for number in range(1, 13)), 30001)
        self.assertEqual(reporting.dashboard('2027-01', False, 'prorated')['total_cents'], 0)

    def test_empty_plan_has_unallocated_contribution_not_invented_category(self):
        self.plans.save_group(**self.group_payload())
        result = Reporting(self.ledger).dashboard('2027-01', True, 'prorated')
        self.assertEqual(result['categories'], [])
        self.assertEqual(result['total_cents'], result['unallocated_plan_cents'])
        detail = Reporting(self.ledger).transactions('2027-01', basis='prorated', regularity='all')
        self.assertIsNone(detail['items'][0]['transaction_id'])
        self.assertIsNone(detail['items'][0]['category'])

    def test_negative_group_requires_review_instead_of_negative_reserve(self):
        self.add('2027-01-01', 100, irregular=True, group='Fictional trip')
        self.plans.save_group(**self.group_payload())
        result = Reporting(self.ledger).dashboard('2027-01', True, 'prorated')
        self.assertTrue(result['coverage']['planning_review_reasons'])
        self.assertEqual(result['coverage']['proration_review_count'], 1)
        self.assertEqual(result['total_cents'], -100)
        self.assertEqual(Reporting(self.ledger).dashboard('2027-01', False, 'prorated')
                         ['coverage']['proration_review_count'], 0)
        self.assertEqual(Reporting(self.ledger).dashboard('2028-01', True, 'prorated')
                         ['coverage']['proration_review_count'], 0)

    def test_invalid_filters_and_pagination(self):
        reporting = Reporting(self.ledger)
        for selected in ('', '2026-00', '0001-01', '2026-1'):
            with self.subTest(selected=selected), self.assertRaises(ValueError):
                reporting.dashboard(selected)
        for options in ({'limit': True}, {'offset': -1}, {'regularity': 'unknown'}, {'basis': 'estimated'}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                reporting.transactions('2026-01', **options)

    def test_authoritative_category_series_missing_observed_zero_and_negative_baseline(self):
        self.add('2026-10-01', 100, category='Dining')
        self.add('2026-11-01', -50, category='Dining')
        self.add('2026-11-02', 50, category='Dining')
        self.add('2026-11-03', -100, category='Groceries')
        dashboard = Reporting(self.ledger).dashboard('2026-11')
        categories = {item['category']: item for item in dashboard['categories']}
        self.assertEqual(categories['Dining']['total_cents'], 0)
        self.assertEqual(categories['Dining']['previous_total_cents'], -100)
        self.assertEqual(categories['Dining']['difference_cents'], 100)
        self.assertEqual(categories['Dining']['percent_change'], 100.0)
        series = {item['category']: item['months'] for item in dashboard['category_trends']}
        self.assertEqual(len(series['Dining']), 12)
        self.assertIsNone(series['Groceries'][0]['total_cents'])
        self.assertEqual(series['Groceries'][-2]['total_cents'], 0)
        self.assertEqual(series['Groceries'][-2]['coverage'], 'observed')
        self.assertEqual(series['Dining'][-1]['total_cents'], 0)
        for category, points in series.items():
            for point in points:
                if point['total_cents'] is not None:
                    detail = Reporting(self.ledger).transactions(point['month'], category=category)
                    self.assertEqual(detail['total_cents'], point['total_cents'])

    def test_optional_targets_always_compare_regular_on_the_selected_basis(self):
        self.add('2027-01-01', -100, category='Dining')
        self.add('2027-01-02', -200, category='Dining', irregular=True)
        self.plans.save_budget(**dict(self.budget_payload(), category_targets={'Dining': 150, 'Groceries': 0}))
        result = Reporting(self.ledger).dashboard('2027-01', True)
        rows = {item['category']: item for item in result['categories']}
        self.assertEqual(rows['Dining']['total_cents'], 300)
        self.assertEqual(rows['Dining']['target_variance_cents'], -50)
        self.assertEqual(rows['Dining']['regular_total_cents'], 100)
        self.assertEqual(rows['Groceries']['target_cents'], 0)
        self.assertIsNone(rows['Groceries']['previous_total_cents'])

    def test_ten_thousand_fictional_rows_keep_bounded_exact_drilldown_and_raw_source(self):
        source = 'Date,Description,Amount\n' + ''.join(
            f'2026-{(index // 28) % 12 + 1:02d}-{index % 28 + 1:02d},Fictional cafe {index % 25},-1.01\n'
            for index in range(10000))
        preview = self.ledger.preview(source, 'Fictional large account', {})
        self.ledger.commit(preview['token'], list(range(10000)))
        with self.ledger.db:
            self.ledger.db.execute("UPDATE transactions SET category='Dining'")
        service = Reporting(self.ledger)
        dashboard = service.dashboard('2026-12')
        first = service.transactions('2026-12', offset=0, limit=20, snapshot_id=dashboard['snapshot_id'])
        second = service.transactions('2026-12', offset=20, limit=20, snapshot_id=dashboard['snapshot_id'])
        self.assertEqual(len(first['items']), 20)
        self.assertEqual(len(second['items']), 20)
        self.assertEqual(first['total_cents'], dashboard['total_cents'])
        self.assertEqual(first['total'] * 101, dashboard['total_cents'])
        self.assertFalse({row['contribution_id'] for row in first['items']} &
                         {row['contribution_id'] for row in second['items']})
        self.assertEqual(self.ledger.db.execute('SELECT source FROM imports').fetchone()[0], source)

    def group_year(self):
        service = Reporting(self.ledger)
        pages = [service.transactions(f'2027-{number:02d}', basis='prorated', regularity='all', limit=100)
                 for number in range(1, 13)]
        return pages, [page['total_cents'] for page in pages]

    def test_group_total_rounding_is_global_not_independent_category_rounding(self):
        first = self.add('2027-12-01', -100, category='Dining', irregular=True, group='Fictional trip')
        second = self.add('2028-01-01', -100, category='Home', irregular=True, group='Fictional trip')
        self.plans.save_group(**dict(self.group_payload(True), planned_cents=0))
        pages, totals = self.group_year()
        self.assertEqual(totals, allocate_cents(200))
        for identifier in (first, second):
            self.assertEqual(sum(item['contribution_cents'] for page in pages for item in page['items']
                                 if item['transaction_id'] == identifier), 100)
        self.assertEqual(Reporting(self.ledger).dashboard('2027-12', True)['total_cents'], 100)
        self.assertEqual(Reporting(self.ledger).dashboard('2028-01', True)['total_cents'], 100)
        self.assertEqual(self.group_year(), (pages, totals))

    def test_planned_remainder_shares_group_schedule_and_every_source_conserves_signed_cents(self):
        first = self.add('2027-12-01', -100, category='Dining', irregular=True, group='Fictional trip')
        second = self.add('2028-01-01', -100, category='Home', irregular=True, group='Fictional trip')
        refund = self.add('2028-02-01', 40, category='Dining', irregular=True, group='Fictional trip')
        source_before = [tuple(row) for row in self.ledger.db.execute('SELECT source,mapping FROM imports')]
        saved = self.plans.save_group(**dict(self.group_payload(), planned_cents=300))['result']
        pages, totals = self.group_year()
        self.assertEqual(totals, [25] * 12)
        for identifier, expected in ((first, 100), (second, 100), (refund, -40)):
            self.assertEqual(sum(item['contribution_cents'] for page in pages for item in page['items']
                                 if item['transaction_id'] == identifier), expected)
        remainder = [sum(item['contribution_cents'] for item in page['items']
                         if item['origin'] == 'unallocated_plan') for page in pages]
        self.assertEqual(remainder, [25 - amount for amount in allocate_cents(160)])
        self.assertEqual(sum(remainder), 140)
        self.plans.save_group(**dict(self.group_payload(True), planned_cents=300,
                                    id=saved['id'], expected_revision=1))
        completed, totals = self.group_year()
        self.assertEqual(totals, allocate_cents(160))
        self.assertFalse(any(item['origin'] == 'unallocated_plan' for page in completed for item in page['items']))
        self.assertEqual([tuple(row) for row in self.ledger.db.execute('SELECT source,mapping FROM imports')], source_before)

    def test_zero_net_group_plan_and_completion_preserve_offset_sources(self):
        first = self.add('2027-12-01', -100, irregular=True, group='Fictional trip')
        refund = self.add('2028-01-01', 100, irregular=True, group='Fictional trip')
        saved = self.plans.save_group(**dict(self.group_payload(), planned_cents=300))['result']
        pages, totals = self.group_year()
        self.assertEqual(totals, [25] * 12)
        self.assertEqual(sum(item['contribution_cents'] for page in pages for item in page['items']
                             if item['transaction_id'] == first), 100)
        self.assertEqual(sum(item['contribution_cents'] for page in pages for item in page['items']
                             if item['transaction_id'] == refund), -100)
        self.plans.save_group(**dict(self.group_payload(True), planned_cents=300,
                                    id=saved['id'], expected_revision=1))
        self.assertEqual(self.group_year()[1], [0] * 12)

    def test_negative_category_with_positive_group_net_withholds_all_plan_reserve(self):
        self.add('2027-01-01', -100, irregular=True, group='Fictional trip')
        self.add('2027-02-01', 150, irregular=True, group='Fictional trip')
        self.add('2027-03-01', -200, category='Home', irregular=True, group='Fictional trip')
        self.plans.save_group(**dict(self.group_payload(), planned_cents=300))
        pages, totals = self.group_year()
        self.assertEqual(totals, [100, -150, 200] + [0] * 9)
        self.assertFalse(any(item['origin'] == 'unallocated_plan' for page in pages for item in page['items']))
        self.assertEqual(Reporting(self.ledger).dashboard('2027-01', True, 'prorated')
                         ['coverage']['proration_review_count'], 1)
