import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from money import schema
from money.ledger import Ledger
from test_accounts import snapshot

SOURCE = ('Date,Description,Amount\n2026-09-02,Fictional Market,-12.34\n'
          '2026-09-30,Fictional Cafe,-4.00\n2026-09-15,Fictional Bus,-3.00\n')
OTHER = 'Date,Description,Amount\n2026-10-03,Fictional Market,-5.00\n'


class ImportRangeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'fictional-ranges.sqlite'

    def ledger(self):
        ledger = Ledger(self.path)
        self.addCleanup(ledger.db.close)
        return ledger

    def test_preview_prefills_first_and_last_row_dates(self):
        preview = self.ledger().preview(SOURCE, 'Fictional card', {})
        self.assertEqual(preview['covers'], {'from': '2026-09-02', 'to': '2026-09-30'})

    def test_commit_stores_prefilled_or_declared_range(self):
        ledger = self.ledger()
        first = ledger.preview(SOURCE, 'Fictional card', {})
        ledger.commit(first['token'], [0, 1, 2])
        second = ledger.preview(OTHER, 'Fictional card', {})
        ledger.commit(second['token'], [0], {'from': '2026-10-01', 'to': '2026-10-31'})
        ranges = ledger.import_ranges()
        self.assertEqual([(r['covered_from'], r['covered_to'], r['inferred']) for r in ranges],
                         [('2026-09-02', '2026-09-30', False), ('2026-10-01', '2026-10-31', False)])
        self.assertEqual({r['account'] for r in ranges}, {'Fictional card'})

    def test_invalid_declared_range_is_rejected_without_writes(self):
        ledger = self.ledger()
        for covers in ({'from': '2026-10-05', 'to': '2026-10-01'}, {'from': '2026-13-01', 'to': '2026-13-02'},
                       {'from': '2026-10-01'}, {'from': '2026-10-01', 'to': '2026-10-02', 'x': 1}, 'Oct'):
            with self.subTest(covers=covers):
                preview = ledger.preview(OTHER, 'Fictional card', {})
                with self.assertRaisesRegex(ValueError, 'range'):
                    ledger.commit(preview['token'], [0], covers)
                self.assertEqual(ledger.transactions(), [])

    def test_populated_upgrade_infers_ranges_and_marks_them(self):
        ledger = self.ledger()
        ledger.commit(ledger.preview(SOURCE, 'Fictional card', {})['token'], [0, 1, 2])
        ledger.commit(ledger.preview(OTHER, 'Fictional other', {})['token'], [0])
        with ledger.db:
            ledger.db.execute('DROP TABLE import_ranges')
            ledger.db.execute('PRAGMA user_version=15')
        ledger.db.close()
        upgraded = self.ledger()
        ranges = upgraded.import_ranges()
        self.assertEqual([(r['account'], r['covered_from'], r['covered_to'], r['inferred']) for r in ranges],
                         [('Fictional card', '2026-09-02', '2026-09-30', True),
                          ('Fictional other', '2026-10-03', '2026-10-03', True)])
        self.assertEqual(upgraded.db.execute('PRAGMA user_version').fetchone()[0],
                         schema.CURRENT_SCHEMA_VERSION)

    def test_failed_upgrade_rolls_back_and_retry_succeeds(self):
        ledger = self.ledger()
        ledger.commit(ledger.preview(SOURCE, 'Fictional card', {})['token'], [0, 1, 2])
        with ledger.db:
            ledger.db.execute('DROP TABLE import_ranges')
            ledger.db.execute('PRAGMA user_version=15')
        before = snapshot(ledger.db)
        ledger.db.close()
        original = schema._migrate_import_ranges

        def fail(db):
            original(db)
            raise RuntimeError('fictional range migration fault')

        with patch.object(schema, '_migrate_import_ranges', side_effect=fail):
            with self.assertRaisesRegex(RuntimeError, 'fault'):
                Ledger(self.path)
        with closing(sqlite3.connect(self.path)) as failed:
            self.assertEqual(failed.execute('PRAGMA user_version').fetchone()[0], 15)
            self.assertEqual(snapshot(failed), before)
        self.assertEqual(len(self.ledger().import_ranges()), 1)

    def test_range_never_changes_raw_import_or_rows(self):
        ledger = self.ledger()
        ledger.commit(ledger.preview(SOURCE, 'Fictional card', {})['token'], [0, 1, 2])
        raw = ledger.db.execute('SELECT source, digest FROM imports').fetchall()
        rows = ledger.transactions()
        with ledger.db:
            ledger.db.execute('DROP TABLE import_ranges')
            ledger.db.execute('PRAGMA user_version=15')
        ledger.db.close()
        upgraded = self.ledger()
        self.assertEqual(upgraded.db.execute('SELECT source, digest FROM imports').fetchall(), raw)
        self.assertEqual(upgraded.transactions(), rows)


if __name__ == '__main__':
    unittest.main()
