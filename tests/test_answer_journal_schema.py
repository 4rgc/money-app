import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import answer_journal
from money.ledger import Ledger
from money.reporting import Reporting

TABLES = ('answer_journal', 'answer_baselines')


class AnswerJournalSchemaTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-journal.sqlite'
        ledger = Ledger(self.path)
        try:
            preview = ledger.preview(
                'Date,Description,Amount\n2026-11-25,Fictional cafe,-4.50\n'
                '2026-11-26,Fictional payroll,100.00\n', 'Fictional journal bank', {})
            ledger.commit(preview['token'], [0, 1])
            row = ledger.transactions()[0]
            ledger.update(row['id'], {'kind': 'expense', 'category': 'Dining',
                                      'irregular': False, 'group_name': ''})
            self.before_reports = self.reports(ledger)
            with ledger.db:
                for table in TABLES:
                    for action in ('update', 'delete'):
                        ledger.db.execute(f'DROP TRIGGER {table}_immutable_{action}')
                ledger.db.execute('DROP TRIGGER answer_journal_undo_target')
                for table in reversed(TABLES):
                    ledger.db.execute(f'DROP TABLE {table}')
                ledger.db.execute('PRAGMA user_version=15')
            self.before = self.snapshot(ledger.db)
        finally:
            ledger.db.close()

    @staticmethod
    def snapshot(db):
        tables = [r[0] for r in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        return {t: [tuple(r) for r in db.execute(f'SELECT * FROM "{t}" ORDER BY rowid')]
                for t in tables if t not in TABLES}

    @staticmethod
    def reports(ledger):
        service = Reporting(ledger, 'fictional-journal-workspace')
        return [service.dashboard('2026-11', include_irregular=True, basis=basis)
                for basis in ('actual', 'prorated')]

    @staticmethod
    def add(db, kind, subject, value, operation, undoes=None):
        db.execute("INSERT OR IGNORE INTO planning_receipts(operation_id,kind,payload_hash,result)"
                   " VALUES(?,'answer','h','{}')", (operation,))
        return db.execute(
            'INSERT INTO answer_journal(kind,subject,value,touched,operation_id,undoes_id)'
            ' VALUES(?,?,?,?,?,?)',
            (kind, subject, json.dumps(value), '[["transactions",1]]', operation, undoes)).lastrowid

    def test_upgrade_after_private_backup_keeps_records_and_reports(self):
        backup = Path(self.temp.name) / 'fictional-pre-journal-backup.sqlite'
        with sqlite3.connect(self.path) as source, sqlite3.connect(backup) as target:
            source.backup(target)
        for path in (self.path, backup):
            with self.subTest(path=path.name):
                ledger = Ledger(path)
                try:
                    self.assertEqual(self.snapshot(ledger.db), self.before)
                    self.assertEqual(self.reports(ledger), self.before_reports)
                    self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0], 16)
                    for table in TABLES:
                        self.assertEqual(ledger.db.execute(f'SELECT count(*) FROM {table}').fetchone()[0], 0)
                    self.assertEqual(ledger.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
                    self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
                finally:
                    ledger.db.close()

    def test_failed_upgrade_rolls_back_then_retry_succeeds_once(self):
        original = answer_journal.migrate

        def interrupted(db):
            original(db)
            raise RuntimeError('fictional journal migration interruption')
        with patch.object(answer_journal, 'migrate', side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, 'journal migration interruption'):
                Ledger(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 15)
            self.assertEqual(db.execute(
                "SELECT count(*) FROM sqlite_master WHERE name LIKE 'answer_%'").fetchone()[0], 0)
        for _ in range(2):
            ledger = Ledger(self.path)
            try:
                self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0], 16)
                self.assertEqual(self.snapshot(ledger.db), self.before)
            finally:
                ledger.db.close()

    def test_journal_is_append_only_and_undo_is_its_own_row(self):
        ledger = Ledger(self.path)
        try:
            db = ledger.db
            with db:
                first = self.add(db, 'category', 'transaction:1', {'category': 'Dining'}, 'op-1')
                second = self.add(db, 'category', 'transaction:1', {'category': 'Groceries'}, 'op-2')
                self.add(db, 'category', 'paypal_group:g1', {'category': 'Travel'}, 'op-3')
            self.assertEqual(answer_journal.effective_answer(db, 'transaction:1')['id'], second)
            with db:
                self.add(db, 'undo', 'transaction:1', {}, 'op-4', undoes=second)
            effective = answer_journal.effective_answer(db, 'transaction:1')
            self.assertEqual(effective['id'], first)
            self.assertEqual(effective['value'], {'category': 'Dining'})
            self.assertIsNone(answer_journal.effective_answer(db, 'transaction:2'))
            self.assertEqual(answer_journal.effective_answer(db, 'paypal_group:g1')['touched'],
                             [['transactions', 1]])
            for sql in ('UPDATE answer_journal SET kind=kind', 'DELETE FROM answer_journal'):
                with self.assertRaisesRegex(sqlite3.IntegrityError, 'append-only'), db:
                    db.execute(sql)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
        finally:
            ledger.db.close()

    def test_invalid_rows_are_refused(self):
        ledger = Ledger(self.path)
        try:
            db = ledger.db
            with db:
                first = self.add(db, 'category', 'transaction:1', {}, 'op-1')
                undo = self.add(db, 'undo', 'transaction:1', {}, 'op-2', undoes=first)
            for kind, subject, operation in (
                    ('category', 'event:abc', 'op-1'),
                    ('category', 'transaction:1', 'unknown-receipt'),
                    ('undo', 'transaction:1', 'op-1')):
                with self.subTest(kind=kind, subject=subject, operation=operation):
                    with self.assertRaises(sqlite3.IntegrityError), db:
                        db.execute('INSERT INTO answer_journal(kind,subject,value,operation_id)'
                                   " VALUES(?,?,'{}',?)", (kind, subject, operation))
            for kind, subject, undoes in (
                    ('undo', 'transaction:1', first),
                    ('undo', 'transaction:1', undo),
                    ('undo', 'transaction:2', first),
                    ('category', 'transaction:1', first)):
                with self.subTest(kind=kind, subject=subject, undoes=undoes):
                    with self.assertRaises(sqlite3.IntegrityError), db:
                        self.add(db, kind, subject, {}, 'op-y', undoes=undoes)
        finally:
            ledger.db.close()

    def test_baseline_is_saved_once_and_never_changed(self):
        ledger = Ledger(self.path)
        try:
            db = ledger.db
            with db:
                answer = self.add(db, 'category', 'transaction:1', {}, 'op-1')
                db.execute('INSERT INTO answer_baselines VALUES(?,?,?,?)',
                           ('transactions', 1, json.dumps({'category': 'Uncategorized'}), answer))
            self.assertEqual(answer_journal.baseline(db, 'transactions', 1), {'category': 'Uncategorized'})
            self.assertIsNone(answer_journal.baseline(db, 'transactions', 2))
            with self.assertRaises(sqlite3.IntegrityError), db:
                db.execute('INSERT INTO answer_baselines VALUES(?,?,?,?)',
                           ('transactions', 1, '{}', answer))
            for sql in ('UPDATE answer_baselines SET fields=\'{}\'', 'DELETE FROM answer_baselines'):
                with self.assertRaisesRegex(sqlite3.IntegrityError, 'saved once'), db:
                    db.execute(sql)
        finally:
            ledger.db.close()


if __name__ == '__main__':
    unittest.main()
