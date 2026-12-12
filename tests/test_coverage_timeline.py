import tempfile
import unittest
from datetime import date
from pathlib import Path

from money.ledger import Ledger

FILES = {
    'sep-a': 'Date,Description,Amount\n2026-09-15,Fictional Market,-1.00\n2026-09-25,Fictional Cafe,-2.00\n',
    'oct': 'Date,Description,Amount\n2026-10-01,Fictional Market,-3.00\n2026-10-15,Fictional Bus,-4.00\n',
}


class CoverageTimelineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ledger = Ledger(Path(self.tmp.name) / 'fictional-timeline.sqlite')
        self.addCleanup(self.ledger.db.close)

    def load(self, name, account='Fictional card', covers=None):
        preview = self.ledger.preview(FILES[name], account, {})
        self.ledger.commit(preview['token'], [0, 1], covers)

    def timeline(self, today='2026-10-28'):
        return {item['account']: item for item in self.ledger.coverage_timeline(date.fromisoformat(today))}

    def test_gap_between_two_statements_is_a_hole(self):
        self.load('sep-a', covers={'from': '2026-09-15', 'to': '2026-09-25'})
        self.load('oct', covers={'from': '2026-10-01', 'to': '2026-10-31'})
        card = self.timeline()['Fictional card']
        self.assertEqual(card['holes'], [{'from': '2026-09-26', 'to': '2026-09-30'}])
        self.assertEqual([(r['from'], r['to'], r['inferred']) for r in card['ranges']],
                         [('2026-09-15', '2026-09-25', False), ('2026-10-01', '2026-10-31', False)])

    def test_stretch_after_the_last_import_is_a_hole_up_to_today(self):
        self.load('oct', covers={'from': '2026-10-01', 'to': '2026-10-15'})
        card = self.timeline()['Fictional card']
        self.assertEqual(card['holes'], [{'from': '2026-10-16', 'to': '2026-10-28'}])

    def test_covered_through_today_has_no_hole(self):
        self.load('oct', covers={'from': '2026-10-01', 'to': '2026-10-28'})
        self.assertEqual(self.timeline()['Fictional card']['holes'], [])

    def test_close_date_ends_the_tail_hole_and_is_reported(self):
        self.load('oct', covers={'from': '2026-10-01', 'to': '2026-10-15'})
        account = self.ledger.import_ranges()[0]['account_id']
        self.ledger.close_account(account, '2026-10-20', 0, 'a' * 32)
        card = self.timeline()['Fictional card']
        self.assertEqual(card['closed_on'], '2026-10-20')
        self.assertEqual(card['holes'], [{'from': '2026-10-16', 'to': '2026-10-20'}])

    def test_closed_before_last_import_ends_has_no_tail_hole(self):
        self.load('oct', covers={'from': '2026-10-01', 'to': '2026-10-31'})
        account = self.ledger.import_ranges()[0]['account_id']
        self.ledger.close_account(account, '2026-10-20', 0, 'b' * 32)
        self.assertEqual(self.timeline()['Fictional card']['holes'], [])

    def test_overlapping_and_adjacent_ranges_leave_no_hole(self):
        self.load('sep-a', covers={'from': '2026-09-15', 'to': '2026-10-05'})
        self.load('oct', covers={'from': '2026-10-06', 'to': '2026-10-28'})
        self.assertEqual(self.timeline()['Fictional card']['holes'], [])

    def test_inferred_ranges_are_marked_and_accounts_stay_apart(self):
        self.load('sep-a')
        self.load('oct', account='Fictional other')
        with self.ledger.db:
            self.ledger.db.execute('UPDATE import_ranges SET inferred=1')
        result = self.timeline()
        self.assertTrue(result['Fictional card']['ranges'][0]['inferred'])
        self.assertEqual(result['Fictional card']['holes'], [{'from': '2026-09-26', 'to': '2026-10-28'}])
        self.assertEqual(result['Fictional other']['holes'], [{'from': '2026-10-16', 'to': '2026-10-28'}])


if __name__ == '__main__':
    unittest.main()
