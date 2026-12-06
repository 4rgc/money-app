import json

from money.planning import Conflict
from money.reporting import Reporting
from test_planning import PlanningFixture


class ReportingHistoryTests(PlanningFixture):
    def test_large_history_has_bounded_pages_exact_signed_totals_and_stale_snapshot_rejection(self):
        rows = [(f'2026-{index % 12 + 1:02d}-{index % 27 + 1:02d}',
                 1 if index % 10 == 0 else -101) for index in range(10_000)]
        source = 'Date,Description,Amount\n' + '\n'.join(
            f'{when},Fictional history {index},{"-" if cents < 0 else ""}'
            f'{abs(cents) // 100}.{abs(cents) % 100:02d}'
            for index, (when, cents) in enumerate(rows))
        preview = self.ledger.preview(source, 'Fictional history account', {})
        self.ledger.commit(preview['token'], list(range(len(rows))))
        with self.ledger.db:
            self.ledger.db.execute("UPDATE transactions SET kind='expense',category='Dining',irregular=(id%5=0)")
        service = Reporting(self.ledger)
        statements = []
        self.ledger.db.set_trace_callback(statements.append)
        try:
            report = service.dashboard('2026-11', True, 'actual')
            self.assertLessEqual(len(statements), 25)
            expected = -sum(cents for when, cents in rows if when.startswith('2026-11'))
            self.assertEqual(report['total_cents'], expected)
            self.assertEqual(sum(item['total_cents'] for item in report['categories'])
                             + report['unallocated_plan_cents'], expected)
            statements.clear()
            first = service.transactions('2026-11', regularity='all', limit=20,
                                         snapshot_id=report['snapshot_id'])
            self.assertLessEqual(len(statements), 25)
            self.assertEqual(len(first['items']), 20)
            self.assertLess(len(json.dumps(first).encode()), 32_768)
        finally:
            self.ledger.db.set_trace_callback(None)
        items = []
        for offset in range(0, first['total'], 100):
            page = service.transactions('2026-11', regularity='all', offset=offset, limit=100,
                                        snapshot_id=report['snapshot_id'])
            self.assertEqual(page['total_cents'], expected)
            self.assertLessEqual(len(page['items']), 100)
            items.extend(page['items'])
        self.assertEqual(len(items), sum(when.startswith('2026-11') for when, _ in rows))
        self.assertEqual(len({item['contribution_id'] for item in items}), len(items))
        self.assertEqual(sum(item['contribution_cents'] for item in items), expected)
        self.assertTrue(any(item['contribution_cents'] < 0 for item in items))
        identifier = items[0]['transaction_id']
        self.ledger.update(identifier, {'kind': 'expense', 'category': 'Home',
                                       'irregular': False, 'group_name': ''})
        with self.assertRaises(Conflict):
            service.transactions('2026-11', regularity='all', offset=20,
                                 snapshot_id=report['snapshot_id'])
