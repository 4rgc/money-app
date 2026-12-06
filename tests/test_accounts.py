import concurrent.futures
import hashlib
import json
import shutil
import sqlite3
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from money import accounts, schema
from money.accounts import AccountConflict
from money.categorization import CATEGORIES
from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money.normalization import NORMALIZATION_VERSION


SOURCE = 'Date,Description,Amount\n2026-01-01,Fictional Market,-12.34\n'


def create_v6(path):
    db = sqlite3.connect(path)
    db.execute('PRAGMA foreign_keys=ON')
    schema._apply(db, schema._FOUNDATION_TABLES, 1)
    schema._apply(db, schema._CATEGORIZATION_TABLES, 2)
    schema._apply(db, schema._RULE_TABLES, 3, schema._migrate_legacy_rules)
    schema._apply(db, (), 4, schema._migrate_categorization_jobs)
    schema._apply(db, (), 5, schema._migrate_confirmed_categories)
    schema._apply(db, (), 6, schema._migrate_confirmed_categories)
    return db


def snapshot(db):
    result = {}
    for (table,) in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"):
        columns = tuple(row[1] for row in db.execute(f'PRAGMA table_info({table})'))
        rows = tuple(tuple(row) for row in db.execute(f'SELECT * FROM {table} ORDER BY rowid'))
        result[table] = (columns, rows)
    return result


class AccountMigrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'fictional-v6.sqlite'
        self.db = create_v6(self.path)
        self.addCleanup(lambda: self.db.close())
        self.names = ('Card', 'card', ' Card ', 'Unusual legacy ' + 'x' * 105)
        with self.db:
            for index, name in enumerate(self.names, 1):
                digest = hashlib.sha256((name + '\0' + SOURCE).encode()).hexdigest()
                self.db.execute('INSERT INTO imports(id,digest,account,source,mapping) VALUES(?,?,?,?,?)',
                                (index, digest, name, SOURCE, '{"institution":"Fictional bank"}'))
                self.db.execute('INSERT INTO import_coverage VALUES(?,?)', (index, '{}'))
                self.db.execute('''INSERT INTO transactions
                    (id,import_id,source_row,account,date,description,amount_cents,
                     category,kind,irregular,group_name,review_version)
                    VALUES(?,?,2,?,'2026-01-01','Fictional Market',-1234,'Dining','expense',1,
                           'Fictional trip',4)''', (index, index, name))
            self.db.execute('''INSERT INTO classification_decisions
                (transaction_id,status,category,normalization_version,rules_version,
                 category_set_version,manual_override,category_provenance,merchant_provenance)
                VALUES(1,'accepted','Dining',?,'saved-rules','saved-categories',1,
                       '{"source":"manual"}','{"source":"confirmed_user"}')''',
                (NORMALIZATION_VERSION,))
            self.db.execute('''INSERT INTO merchant_rules
                (match_kind,match_value,account_scope,category,normalization_version)
                VALUES('exact_description','Fictional legacy','Legacy rule only','Home',?)''',
                (NORMALIZATION_VERSION,))
            self.db.execute('''INSERT INTO exact_description_mappings
                (normalized_description,normalization_version,account_scope,category)
                VALUES('fictional market',?,'Rule only','Groceries')''', (NORMALIZATION_VERSION,))
            self.db.execute('''INSERT INTO exact_description_mappings
                (normalized_description,normalization_version,account_scope,category)
                VALUES('global market',?,'','Shopping')''', (NORMALIZATION_VERSION,))
            self.db.execute('''INSERT INTO merchant_scope_rules
                (merchant_source,merchant_id,account_scope,category)
                VALUES('public','fictional-id','Merchant rule only','Utilities')''')
            self.db.execute('''INSERT INTO confirmed_category_rules
                (source,source_hash,core,account_scope,direction_scope,category,matching_version)
                VALUES('ledger','','fictional cafe','Confirmed rule only','outflow','Dining','merchant-core-v2')''')
            self.db.execute('''INSERT INTO confirmed_category_rules
                (source,source_hash,core,account_scope,category,matching_version)
                VALUES('samples','fictional-hash','sample cafe','Sample only','Health','merchant-core-v2')''')
            self.db.execute('''INSERT INTO sample_category_decisions
                (evidence_id,source_hash,category,judgment)
                VALUES('sample-1','fictional-hash','Health','{"source":"explicit_user"}')''')
            self.db.execute("INSERT INTO categorization_cache(cache_key,decision) VALUES('old-key','{}')")

    def test_populated_upgrade_reopen_backup_preserves_exact_history_and_replay(self):
        before = snapshot(self.db)
        backup = self.path.with_name('private-pre-upgrade-backup.sqlite')
        self.db.close()
        shutil.copyfile(self.path, backup)
        ledger = Ledger(self.path)
        self.addCleanup(ledger.db.close)
        self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0],
                         schema.CURRENT_SCHEMA_VERSION)
        expected = set(self.names) | {
            'Legacy rule only', 'Rule only', 'Merchant rule only', 'Confirmed rule only'}
        identities = {row['name']: row['id'] for row in ledger.accounts()['accounts']}
        self.assertEqual(set(identities), expected)
        self.assertEqual(len(set(identities.values())), len(expected))
        for table, (columns, rows) in before.items():
            actual = tuple(tuple(row) for row in ledger.db.execute(
                f"SELECT {','.join(columns)} FROM {table} ORDER BY rowid"))
            self.assertEqual(actual, rows, table)
        self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
        self.assertEqual(ledger.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
        for table in ('imports', 'transactions'):
            self.assertEqual(ledger.db.execute(
                f'SELECT count(*) FROM {table} WHERE account_id IS NULL').fetchone()[0], 0)
        self.assertEqual(ledger.report(include_irregular=True)['summary']['total_cents'], 4936)
        self.assertEqual(ledger.report()['summary']['total_cents'], 0)
        for name in self.names:
            preview = ledger.preview(SOURCE, mapping={}, account_id=identities[name])
            self.assertTrue(preview['already_imported'])
            self.assertEqual(preview['rows'][0]['account'], name)
            self.assertTrue(preview['rows'][0]['possible_duplicate'])
            with self.assertRaisesRegex(ValueError, 'already imported'):
                ledger.commit(preview['token'], [0])
        ledger.db.close()
        reopened = Ledger(self.path)
        self.addCleanup(reopened.db.close)
        self.assertEqual({a['name']: a['id'] for a in reopened.accounts()['accounts']}, identities)
        with closing(sqlite3.connect(backup)) as old:
            self.assertEqual(old.execute('PRAGMA user_version').fetchone()[0], 6)
            self.assertEqual(snapshot(old), before)
        restored_path = self.path.with_name('restored-private-copy.sqlite')
        shutil.copyfile(backup, restored_path)
        restored = Ledger(restored_path)
        self.addCleanup(restored.db.close)
        self.assertEqual(restored.accounts(), reopened.accounts())
        self.assertEqual(restored.report(include_irregular=True), reopened.report(include_irregular=True))

    def test_mid_migration_failure_rolls_back_schema_data_version_then_retry_succeeds(self):
        before = snapshot(self.db)
        sql_before = self.db.execute('SELECT type,name,sql FROM sqlite_master ORDER BY name').fetchall()
        self.db.close()
        original = schema._migrate_accounts

        def fail(db):
            original(db)
            self.assertGreater(db.execute('SELECT count(*) FROM accounts').fetchone()[0], 0)
            raise RuntimeError('fictional post-link migration fault')

        with patch.object(schema, '_migrate_accounts', side_effect=fail):
            with self.assertRaisesRegex(RuntimeError, 'post-link'):
                Ledger(self.path)
        with closing(sqlite3.connect(self.path)) as failed:
            self.assertEqual(failed.execute('PRAGMA user_version').fetchone()[0], 6)
            self.assertEqual(snapshot(failed), before)
            self.assertEqual(failed.execute(
                'SELECT type,name,sql FROM sqlite_master ORDER BY name').fetchall(), sql_before)
        retry = Ledger(self.path)
        self.addCleanup(retry.db.close)
        self.assertEqual(len(retry.accounts()['accounts']), 8)
        schema._validate_accounts(retry.db)

    def test_inconsistent_legacy_import_transaction_accounts_abort_upgrade(self):
        with self.db:
            self.db.execute("UPDATE transactions SET account='Transaction only' WHERE id=1")
        before = snapshot(self.db)
        self.db.close()
        with self.assertRaisesRegex(sqlite3.IntegrityError, 'disagree'):
            Ledger(self.path)
        with closing(sqlite3.connect(self.path)) as failed:
            self.assertEqual(failed.execute('PRAGMA user_version').fetchone()[0], 6)
            self.assertEqual(snapshot(failed), before)

    def test_rule_only_accounts_apply_scoped_rules_and_global_scope_stays_global(self):
        self.db.close()
        ledger = Ledger(self.path)
        self.addCleanup(ledger.db.close)
        identities = {row['name']: row['id'] for row in ledger.accounts()['accounts']}
        rule_preview = ledger.preview(SOURCE, mapping={}, account_id=identities['Rule only'])
        ledger.commit(rule_preview['token'], [0])
        self.assertEqual(ledger.transactions()[0]['category'], 'Groceries')
        confirmed_source = SOURCE.replace('Fictional Market', 'Fictional Cafe')
        confirmed_preview = ledger.preview(confirmed_source, mapping={},
                                           account_id=identities['Confirmed rule only'])
        ledger.commit(confirmed_preview['token'], [0])
        self.assertEqual(ledger.transactions()[0]['category'], 'Dining')
        merchant_rule = ledger.resolve_merchant_rule(
            'Fictional unknown', account='Merchant rule only',
            merchant={'source': 'public', 'id': 'fictional-id'})
        self.assertEqual(merchant_rule['category'], 'Utilities')
        for name in ('Other account', 'other account'):
            account = ledger.create_account(name, hashlib.md5(name.encode()).hexdigest())['account']
            p = ledger.preview(SOURCE, mapping={}, account_id=account['id'])
            ledger.commit(p['token'], [0])
            row = next(row for row in ledger.transactions() if row['account'] == name)
            self.assertEqual(row['category'], 'Uncategorized')
            p = ledger.preview(confirmed_source, mapping={}, account_id=account['id'])
            ledger.commit(p['token'], [0])
            row = next(row for row in ledger.transactions()
                       if row['account'] == name and row['description'] == 'Fictional Cafe')
            self.assertEqual(row['category'], 'Uncategorized')
            global_source = SOURCE.replace('Fictional Market', 'Global Market')
            p = ledger.preview(global_source, mapping={}, account_id=account['id'])
            ledger.commit(p['token'], [0])
            row = next(row for row in ledger.transactions()
                       if row['account'] == name and row['description'] == 'Global Market')
            self.assertEqual(row['category'], 'Shopping')
        original = ledger.db.execute(
            'SELECT manual_override,category_provenance FROM classification_decisions WHERE transaction_id=1'
        ).fetchone()
        self.assertEqual(tuple(original), (1, '{"source":"manual"}'))
        self.assertNotIn('Sample only', {row['name'] for row in ledger.accounts()['accounts']})


class AccountServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'fictional.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(lambda: self.ledger.db.close())

    def test_immediate_empty_creation_and_exact_receipt_survive_restart(self):
        before_report = self.ledger.report()
        self.assertEqual(self.ledger.accounts(), {'accounts': []})
        token = 'a' * 32
        result = self.ledger.create_account('  Fictional Card  ', token)
        self.assertEqual(result, {'status': 'created',
                                 'account': {'id': 1, 'name': 'Fictional Card',
                                             'account_type': 'regular'}, 'operation_id': token})
        self.assertEqual(self.ledger.account_creation(token),
                         {'operation_id': token, 'account': result['account']})
        self.assertEqual(self.ledger.account_creation('b' * 32),
                         {'operation_id': 'b' * 32, 'account': None})
        self.assertEqual(self.ledger.report(), before_report)
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM imports').fetchone()[0], 0)
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM categorization_jobs').fetchone()[0], 0)
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        self.assertEqual(self.ledger.accounts(), {'accounts': [result['account']]})
        self.assertEqual(self.ledger.create_account('Fictional Card', token), result)
        duplicate = self.ledger.create_account('Fictional Card', 'c' * 32)
        self.assertEqual(duplicate, {'status': 'exists', 'account': result['account'], 'operation_id': None})
        self.assertEqual(self.ledger.account_creation('c' * 32),
                         {'operation_id': 'c' * 32, 'account': None})
        self.assertEqual(self.ledger.create_account('Fictional Card', 'c' * 32), duplicate)
        with self.assertRaises(AccountConflict):
            self.ledger.create_account('Another', token)
        with self.assertRaises(AccountConflict):
            self.ledger.create_account('Another', 'c' * 32)
        self.assertEqual(self.ledger.create_account('fictional Card', 'd' * 32)['status'], 'created')

    def test_validation_rejects_invalid_names_tokens_and_ids_without_writes(self):
        for name in (None, False, 1, [], '', '   ', 'x' * 101):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.ledger.create_account(name, 'a' * 32)
        for token in (None, 1, [], '', 'A' * 32, 'g' * 32, 'a' * 31, 'a' * 33, 'a' * 32 + '\n'):
            with self.subTest(token=token):
                with self.assertRaises(ValueError):
                    self.ledger.create_account('Fictional', token)
                with self.assertRaises(ValueError):
                    self.ledger.account_creation(token)
        for ident in (False, True, 0, -1, 1.0, '1', [], 2**53, 999):
            with self.subTest(ident=ident), self.assertRaises(ValueError):
                self.ledger.preview(SOURCE, mapping={}, account_id=ident)
        self.assertEqual(self.ledger.accounts(), {'accounts': []})

    def test_creation_receipt_failure_rolls_back_account_and_allows_explicit_retry(self):
        self.ledger.db.execute('''CREATE TRIGGER fictional_receipt_fault
            BEFORE INSERT ON account_creation_receipts BEGIN SELECT RAISE(ABORT,'receipt fault'); END''')
        with self.assertRaisesRegex(sqlite3.IntegrityError, 'receipt fault'):
            self.ledger.create_account('Fictional', 'a' * 32)
        self.assertEqual(self.ledger.accounts(), {'accounts': []})
        self.assertIsNone(self.ledger.account_creation('a' * 32)['account'])
        self.ledger.db.execute('DROP TRIGGER fictional_receipt_fault')
        self.assertEqual(self.ledger.create_account('Fictional', 'a' * 32)['status'], 'created')

    def test_receipts_are_bounded_and_old_receipt_absence_is_not_name_acknowledgment(self):
        with patch.object(accounts, 'MAX_CREATION_RECEIPTS', 2):
            for index in range(3):
                self.ledger.create_account(f'Fictional {index}', f'{index:032x}')
        self.assertEqual(len(self.ledger.accounts()['accounts']), 3)
        self.assertIsNone(self.ledger.account_creation('0' * 32)['account'])
        self.assertIsNotNone(self.ledger.account_creation(f'{2:032x}')['account'])
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM account_creation_receipts').fetchone()[0], 2)

    def test_concurrent_duplicate_names_and_duplicate_operation_are_consistent(self):
        def race(name, tokens):
            barrier = threading.Barrier(2)

            def create(token):
                ledger = Ledger(self.path)
                try:
                    barrier.wait(timeout=5)
                    return ledger.create_account(name, token)
                finally:
                    ledger.db.close()
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                return list(pool.map(create, tokens))
        first, second = race('Concurrent fictional', ('a' * 32, 'b' * 32))
        self.assertEqual({first['status'], second['status']}, {'created', 'exists'})
        self.assertEqual(first['account'], second['account'])
        for result in (first, second):
            if result['status'] == 'exists':
                self.assertIsNone(result['operation_id'])
            else:
                self.assertEqual(self.ledger.account_creation(result['operation_id'])['account'],
                                 result['account'])
        first, second = race('Same fictional operation', ('c' * 32, 'c' * 32))
        self.assertEqual(first, second)
        self.assertEqual(first['status'], 'created')
        self.assertEqual(len(self.ledger.accounts()['accounts']), 2)

    def test_legacy_preview_read_only_commit_resolves_existing_or_creates_atomically(self):
        p = self.ledger.preview(SOURCE, 'Legacy fictional', {})
        self.assertEqual(self.ledger.accounts(), {'accounts': []})
        account = self.ledger.create_account('Legacy fictional', 'a' * 32)['account']
        self.ledger.commit(p['token'], [0])
        self.assertEqual(self.ledger.accounts(), {'accounts': [account]})
        second = self.ledger.preview(SOURCE.replace('-12.34', '-5.00'), 'Commit-created fictional', {})
        self.ledger.db.execute('''CREATE TRIGGER fictional_import_fault BEFORE INSERT ON transactions
            BEGIN SELECT RAISE(ABORT,'commit fault'); END''')
        with self.assertRaisesRegex(sqlite3.IntegrityError, 'commit fault'):
            self.ledger.commit(second['token'], [0])
        self.assertEqual(self.ledger.accounts(), {'accounts': [account]})
        self.ledger.db.execute('DROP TRIGGER fictional_import_fault')
        self.ledger.commit(second['token'], [0])
        schema._validate_accounts(self.ledger.db)
        self.assertEqual(len(self.ledger.accounts()['accounts']), 2)
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM transactions WHERE account_id IS NULL').fetchone()[0], 0)

    def test_stable_id_replay_overlap_revision_and_mismatched_names(self):
        a = self.ledger.create_account('Fictional A', 'a' * 32)['account']
        b = self.ledger.create_account('Fictional B', 'b' * 32)['account']
        with self.assertRaisesRegex(ValueError, 'do not match'):
            self.ledger.preview(SOURCE, b['name'], {}, account_id=a['id'])
        first = self.ledger.preview(SOURCE, mapping={}, account_id=a['id'])
        other = self.ledger.preview(SOURCE, mapping={}, account_id=b['id'])
        stale = self.ledger.preview(SOURCE + '\n', a['name'], {})
        self.ledger.commit(first['token'], [0])
        self.ledger.commit(other['token'], [0])
        with self.assertRaisesRegex(ValueError, 'changed since preview'):
            self.ledger.commit(stale['token'], [0])
        replay = self.ledger.preview(SOURCE, mapping={}, account_id=a['id'])
        self.assertTrue(replay['already_imported'])
        with self.assertRaisesRegex(ValueError, 'already imported'):
            self.ledger.commit(replay['token'], [0])
        overlap = self.ledger.preview(SOURCE + '\n', mapping={}, account_id=a['id'])
        self.assertTrue(overlap['rows'][0]['possible_duplicate'])
        self.assertEqual(overlap['rows'][0]['account'], a['name'])

    def test_nullable_legacy_inserts_are_linked_and_mismatched_or_orphan_writes_fail(self):
        a = self.ledger.create_account('Fictional A', 'a' * 32)['account']
        b = self.ledger.create_account('Fictional B', 'b' * 32)['account']
        db = self.ledger.db
        with db:
            batch = db.execute('''INSERT INTO imports(digest,account,source,mapping)
                VALUES('fictional-digest','Fictional A',?,'{}')''', (SOURCE,)).lastrowid
            db.execute('''INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents)
                VALUES(?,2,'Fictional A','2026-01-01','Fictional',-1)''', (batch,))
        schema._validate_accounts(db)
        self.assertEqual(db.execute('SELECT account_id FROM imports').fetchone()[0], a['id'])
        self.assertEqual(db.execute('SELECT account_id FROM transactions').fetchone()[0], a['id'])
        invalid = [
            ("UPDATE imports SET account_id=? WHERE id=?", (b['id'], batch)),
            ("UPDATE imports SET account_id=NULL WHERE id=?", (batch,)),
            ("UPDATE imports SET account='Fictional B',account_id=? WHERE id=?", (b['id'], batch)),
            ("UPDATE transactions SET account_id=?", (b['id'],)),
            ("UPDATE transactions SET account_id=NULL", ()),
            ("UPDATE transactions SET account='Fictional B'", ()),
            ("UPDATE accounts SET name='renamed' WHERE id=?", (a['id'],)),
            ("DELETE FROM accounts WHERE id=?", (a['id'],)),
            ('''INSERT INTO imports(digest,account,source,mapping,account_id)
                VALUES('bad','Fictional A','','{}',?)''', (b['id'],)),
            ('''INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents,account_id)
                VALUES(?,2,'Fictional A','2026-01-01','Fictional',-1,?)''', (batch, b['id'])),
            ('''INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents)
                VALUES(999,2,'Fictional A','2026-01-01','Fictional',-1)''', ()),
            ('''INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents)
                VALUES(?,2,'Fictional B','2026-01-01','Fictional',-1)''', (batch,)),
        ]
        for sql, values in invalid:
            with self.subTest(sql=sql), self.assertRaises(sqlite3.IntegrityError), db:
                db.execute(sql, values)
        schema._validate_accounts(db)

    def test_categorization_cache_and_confirmed_history_isolated_by_bijective_account_names(self):
        class Adapter:
            model = 'fictional-account-test-model'

            def __init__(self):
                self.calls = []

            def decide(self, evidence, *, decision):
                self.calls.append((dict(evidence), decision))
                if decision == 'type':
                    return {'choice': 'expense'}
                return {'scores': {**{c: 4 if c == 'Groceries' else 0 for c in CATEGORIES},
                                   'insufficient': -2}}

        def wait(jobs):
            job = jobs.start()
            for _ in range(300):
                state = jobs.job(job['id'])
                if state['status'] != 'running':
                    self.assertEqual(state['status'], 'complete')
                    return
                time.sleep(.01)
            self.fail('Fictional categorization did not finish.')

        for name, token in (('Fictional Card', 'a' * 32), ('fictional card', 'b' * 32)):
            account = self.ledger.create_account(name, token)['account']
            p = self.ledger.preview(SOURCE, mapping={}, account_id=account['id'])
            self.ledger.commit(p['token'], [0])
        before = snapshot(self.ledger.db)
        adapter = Adapter()
        jobs = CategorizationJobs(self.path, adapter)
        self.addCleanup(jobs.close)
        wait(jobs)
        self.assertEqual(len(adapter.calls), 4)
        groups = jobs.groups()['groups']
        self.assertEqual(len(groups), 2)
        self.assertNotEqual(groups[0]['id'], groups[1]['id'])
        wait(jobs)
        self.assertEqual(len(adapter.calls), 4)
        group = jobs.groups()['groups'][0]
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision'],
                                'category': 'Dining'}], learn=True)
        protected = [tuple(row) for row in self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE manual_override=1')]
        self.assertEqual(len(protected), 1)
        wait(jobs)
        self.assertEqual([tuple(row) for row in self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE manual_override=1')], protected)
        self.assertEqual(sum(row['category'] == 'Dining' for row in self.ledger.transactions()), 1)
        for table in ('imports', 'transactions'):
            columns = ('source,mapping,digest,account,account_id' if table == 'imports'
                       else 'id,import_id,account,account_id,amount_cents,date,description')
            old_columns, old_rows = before[table]
            indices = [old_columns.index(column) for column in columns.split(',')]
            self.assertEqual([tuple(row) for row in self.ledger.db.execute(
                f'SELECT {columns} FROM {table} ORDER BY rowid')],
                [tuple(row[index] for index in indices) for row in old_rows])

    def test_sample_approval_and_learning_never_create_or_reinterpret_accounts(self):
        class Adapter:
            model = 'fictional-sample-account-test'

            def decide(self, evidence, *, decision):
                if decision == 'type':
                    return {'choice': 'expense'}
                return {'scores': {**{c: 4 if c == 'Groceries' else 0 for c in CATEGORIES},
                                   'insufficient': -2}}

        account = self.ledger.create_account('Sample Cafe', 'a' * 32)['account']
        before = self.ledger.accounts()
        sample = Path(self.tmp.name) / 'fictional-samples.csv'
        sample.write_text('evidence_id,description,location,country\n'
                          'sample-1,Sample Cafe,Fictional Town,CA\n', encoding='utf-8')
        source_before = sample.read_bytes()
        jobs = CategorizationJobs(self.path, Adapter(), sample)
        self.addCleanup(jobs.close)
        started = jobs.start('samples')
        for _ in range(300):
            result = jobs.job(started['id'])
            if result['status'] != 'running':
                break
            time.sleep(.01)
        self.assertEqual(result['status'], 'complete')
        group = jobs.groups('samples')['groups'][0]
        jobs.approve('samples', [{'group_id': group['id'], 'revision': group['revision'],
                                 'category': 'Dining'}], learn=True)
        self.assertEqual(sample.read_bytes(), source_before)
        self.assertEqual(self.ledger.accounts(), before)
        self.assertEqual(self.ledger.transactions(), [])
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM confirmed_category_rules WHERE source="ledger"').fetchone()[0], 0)
        p = self.ledger.preview(SOURCE.replace('Fictional Market', 'Sample Cafe'),
                                mapping={}, account_id=account['id'])
        self.ledger.commit(p['token'], [0])
        self.assertEqual(self.ledger.transactions()[0]['category'], 'Uncategorized')


if __name__ == '__main__':
    unittest.main()
