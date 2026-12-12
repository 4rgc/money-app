import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import income_categories as ic
from money.ledger import Ledger
from money.schema import CURRENT_SCHEMA_VERSION


class IncomeCategoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-income.sqlite'
        ledger = Ledger(self.path)
        try:
            preview = ledger.preview(
                'Date,Description,Amount\n2026-11-25,Fictional payroll,2500.00\n'
                '2026-11-26,Fictional cafe,-4.50\n', 'Fictional income bank', {})
            ledger.commit(preview['token'], [0, 1])
            with ledger.db:
                ledger.db.execute('DROP TABLE income_categories')
                ledger.db.execute('PRAGMA user_version=15')
            self.tables = self.snapshot(ledger.db)
        finally:
            ledger.db.close()

    @staticmethod
    def snapshot(db):
        return {name: [tuple(r) for r in db.execute(f'SELECT * FROM "{name}" ORDER BY rowid')]
                for (name,) in db.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}

    def test_populated_upgrade_seeds_defaults_and_keeps_every_other_row(self):
        ledger = Ledger(self.path)
        try:
            self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0],
                             CURRENT_SCHEMA_VERSION)
            self.assertEqual(ic.list_income_categories(ledger.db),
                             ['Salary', 'Interest', 'Gift', 'Other income'])
            after = self.snapshot(ledger.db)
            after.pop('income_categories')
            self.assertEqual(after, self.tables)
            self.assertEqual(ledger.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
        finally:
            ledger.db.close()
        ledger = Ledger(self.path)
        try:
            self.assertEqual(len(ic.list_income_categories(ledger.db)), 4)
        finally:
            ledger.db.close()

    def test_failed_upgrade_rolls_back_then_retries(self):
        original = ic.migrate

        def interrupted(db):
            original(db)
            raise RuntimeError('fictional income migration interruption')
        with patch.object(ic, 'migrate', side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, 'income migration interruption'):
                Ledger(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 15)
            self.assertIsNone(db.execute(
                "SELECT 1 FROM sqlite_master WHERE name='income_categories'").fetchone())
            self.assertEqual(self.snapshot(db), self.tables)
        ledger = Ledger(self.path)
        try:
            self.assertEqual(len(ic.list_income_categories(ledger.db)), 4)
        finally:
            ledger.db.close()

    def test_add_and_rename_keep_order_and_reject_duplicates(self):
        ledger = Ledger(self.path)
        try:
            db = ledger.db
            self.assertEqual(ic.add_income_category(db, '  Side   gig ')[-1], 'Side gig')
            with self.assertRaises(ValueError):
                ic.add_income_category(db, 'salary')
            with self.assertRaises(ValueError):
                ic.add_income_category(db, '  ')
            self.assertEqual(ic.rename_income_category(db, 'Gift', 'Gifts')[2], 'Gifts')
            with self.assertRaises(ValueError):
                ic.rename_income_category(db, 'Gifts', 'Interest')
            with self.assertRaises(ValueError):
                ic.rename_income_category(db, 'Nope', 'Whatever')
        finally:
            ledger.db.close()


if __name__ == '__main__':
    unittest.main()
