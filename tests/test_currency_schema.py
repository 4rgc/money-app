import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money import currency_storage, schema
from money.ledger import Ledger
from money.reporting import Reporting
from test_paypal_workflow import paypal_csv, pp_row


TABLES = (
    'currency_sources', 'fx_rate_batches', 'fx_rate_observations',
    'account_fx_rules', 'account_fx_rule_versions', 'paypal_native_events',
    'paypal_native_event_evidence', 'paypal_currency_matches',
)


class CurrencySchemaTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-currency.sqlite'
        ledger = Ledger(self.path)
        try:
            self.account = ledger.create_account(
                'Fictional currency PayPal', 'a' * 32, 'paypal')['account']
            preview = ledger.preview(
                'Date,Description,Amount\n2026-11-25,Fictional PayPal charge,-23.87\n',
                'Fictional currency bank', {})
            ledger.commit(preview['token'], [0])
            bank = ledger.transactions()[0]
            ledger.update(bank['id'], {
                'kind': 'paypal_transfer', 'category': 'Transportation',
                'irregular': False, 'group_name': ''})
            preview = ledger.preview(paypal_csv([
                pp_row('Express Checkout Payment', 'Completed', 'CAD', '-23.87',
                       name='Fictional Juniper travel', transaction_id='fictional-cad-sale'),
                pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '23.87',
                       transaction_id='fictional-cad-funds'),
            ]), account_id=self.account['id'],
                mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
            ledger.commit(preview['token'], [0])
            self.group = preview['groups'][0]['id']
            purchase = next(row for row in ledger.transactions()
                            if row['account'] == self.account['name'])
            ledger.update(purchase['id'], {
                'kind': 'expense', 'category': 'Transportation',
                'irregular': True, 'group_name': 'Fictional journey'})
            self.bank = dict(ledger.db.execute(
                'SELECT * FROM transactions WHERE id=?', (bank['id'],)).fetchone())
            self.before_reports = self.reports(ledger)
            with ledger.db:
                for action in ('insert', 'update'):
                    ledger.db.execute(f'DROP TRIGGER IF EXISTS paypal_legacy_currency_match_{action}')
                for table in reversed(TABLES):
                    ledger.db.execute(f'DROP TABLE IF EXISTS "{table}"')
                ledger.db.execute('PRAGMA user_version=13')
            self.columns = {
                row[0]: [c[1] for c in ledger.db.execute(f'PRAGMA table_info("{row[0]}")')]
                for row in ledger.db.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
            }
            self.before = self.snapshot(ledger.db)
        finally:
            ledger.db.close()

    def snapshot(self, db):
        return {table: [tuple(row) for row in db.execute(
            'SELECT ' + ','.join(f'"{column}"' for column in columns)
            + f' FROM "{table}" ORDER BY rowid')]
            for table, columns in self.columns.items()}

    @staticmethod
    def reports(ledger):
        service = Reporting(ledger, 'fictional-currency-workspace')
        return [service.dashboard('2026-11', include_irregular=True, basis=basis)
                for basis in ('actual', 'prorated')]

    def test_populated_upgrade_and_backup_restore_preserve_all_old_records_and_reports(self):
        backup = Path(self.temp.name) / 'fictional-pre-currency-backup.sqlite'
        with sqlite3.connect(self.path) as source, sqlite3.connect(backup) as target:
            source.backup(target)
        for path in (self.path, backup):
            with self.subTest(path=path.name):
                ledger = Ledger(path)
                try:
                    self.assertEqual(self.snapshot(ledger.db), self.before)
                    self.assertEqual(self.reports(ledger), self.before_reports)
                    self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0], schema.CURRENT_SCHEMA_VERSION)
                    for table in TABLES:
                        self.assertEqual(ledger.db.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0], 0)
                    for table in ('fx_holiday_batches', 'fx_holidays'):
                        self.assertEqual(ledger.db.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0], 0)
                    self.assertEqual(ledger.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
                    self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
                finally:
                    ledger.db.close()
                ledger = Ledger(path)
                try:
                    self.assertEqual(self.snapshot(ledger.db), self.before)
                    self.assertEqual(self.reports(ledger), self.before_reports)
                finally:
                    ledger.db.close()

    def test_failed_upgrade_rolls_back_tables_indexes_and_version_then_retries(self):
        original = currency_storage.migrate
        def interrupted(db):
            original(db)
            raise RuntimeError('fictional currency migration interruption')
        with patch.object(currency_storage, 'migrate', side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, 'currency migration interruption'):
                Ledger(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 13)
            self.assertEqual(self.snapshot(db), self.before)
            for table in TABLES:
                self.assertIsNone(db.execute(
                    "SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone())
        ledger = Ledger(self.path)
        try:
            self.assertEqual(self.snapshot(ledger.db), self.before)
            self.assertEqual(self.reports(ledger), self.before_reports)
        finally:
            ledger.db.close()

    def test_holiday_migration_preserves_populated_rate_history_and_rolls_back_cleanly(self):
        ledger = Ledger(self.path)
        try:
            with ledger.db:
                ledger.db.execute('''INSERT INTO fx_rate_batches(id,provider,retrieved_at,content_sha256)
                    VALUES(?,'bank-of-canada','2026-11-25T12:00:00Z',?)''', ('a' * 64, 'b' * 64))
                ledger.db.execute('''INSERT INTO fx_rate_observations
                    (batch_id,series,base_currency,quote_currency,rate_date,rate_decimal)
                    VALUES(?,'FXUSDCAD','USD','CAD','2026-11-24','1.3651')''', ('a' * 64,))
                for trigger in ('fx_holidays_immutable_update', 'fx_holidays_immutable_delete',
                                'fx_holiday_batches_immutable_update', 'fx_holiday_batches_immutable_delete'):
                    ledger.db.execute(f'DROP TRIGGER {trigger}')
                ledger.db.execute('DROP TABLE fx_holidays')
                ledger.db.execute('DROP TABLE fx_holiday_batches')
                ledger.db.execute('PRAGMA user_version=14')
            rates = [tuple(r) for r in ledger.db.execute('SELECT * FROM fx_rate_observations')]
        finally:
            ledger.db.close()
        original = currency_storage.migrate_holidays
        def interrupted(db):
            original(db)
            raise RuntimeError('fictional holiday migration interruption')
        with patch.object(currency_storage, 'migrate_holidays', side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, 'holiday migration interruption'):
                Ledger(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 14)
            self.assertIsNone(db.execute(
                "SELECT 1 FROM sqlite_master WHERE name IN ('fx_holidays','fx_holiday_batches')").fetchone())
        ledger = Ledger(self.path)
        try:
            self.assertEqual(ledger.db.execute('PRAGMA user_version').fetchone()[0], schema.CURRENT_SCHEMA_VERSION)
            self.assertEqual([tuple(r) for r in ledger.db.execute('SELECT * FROM fx_rate_observations')], rates)
            with ledger.db:
                ledger.db.execute('''INSERT INTO fx_holiday_batches(id,provider,retrieved_at,content_sha256)
                    VALUES(?,'bank-of-canada','2026-12-02T12:00:00Z',?)''', ('c' * 64, 'd' * 64))
                ledger.db.execute('''INSERT INTO fx_holidays(batch_id,uid,holiday_date,summary,description)
                    VALUES(?,'fictional-uid','2026-12-25','Fictional Day','National holiday')''', ('c' * 64,))
            with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                ledger.db.execute("UPDATE fx_holidays SET summary='changed'")
            with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                ledger.db.execute('DELETE FROM fx_holiday_batches')
            self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
        finally:
            ledger.db.close()

    def test_native_source_preserves_usd_without_changing_existing_cad_fields(self):
        ledger = Ledger(self.path)
        try:
            source = self.bank
            with ledger.db:
                ledger.db.execute('''INSERT INTO currency_sources
                    (account_id,import_id,source_row,currency,precision,amount_minor,source_date,transaction_id)
                    VALUES(?,?,?,'USD',2,-2387,?,?)''',
                    (source['account_id'], source['import_id'], source['source_row'],
                     source['date'], source['id']))
            self.assertEqual(self.snapshot(ledger.db), self.before)
            self.assertEqual(self.reports(ledger), self.before_reports)
            for currency, precision, amount in (
                    ('USD', 0, -2387), ('JPY', 2, -2387), ('ZZZ', 2, -2387),
                    ('USD', 2, -23.87), ('USD', 2, -(2**53))):
                with self.subTest(currency=currency, precision=precision, amount=amount):
                    with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                        ledger.db.execute('''INSERT INTO currency_sources
                            (account_id,import_id,source_row,currency,precision,amount_minor,source_date)
                            VALUES(?,?,?,?,?,?,?)''',
                            (source['account_id'], source['import_id'], 99,
                             currency, precision, amount, source['date']))
            with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                ledger.db.execute('''INSERT INTO currency_sources
                    (account_id,import_id,source_row,currency,precision,amount_minor,source_date)
                    VALUES(?,?,99,'USD',2,-2387,?)''',
                    (self.account['id'], source['import_id'], source['date']))
        finally:
            ledger.db.close()

    def test_native_valuation_requires_an_authority_and_exact_integer_cad_amount(self):
        ledger = Ledger(self.path)
        try:
            with ledger.db:
                ledger.db.execute('''INSERT INTO paypal_native_events
                    (group_id,event_key,kind,currency,precision,amount_minor)
                    VALUES(?,'fictional-native-purchase','purchase','USD',2,-1649)''',
                    (self.group,))
            row = ledger.db.execute('SELECT cad_amount_cents,cad_authority FROM paypal_native_events').fetchone()
            self.assertEqual(tuple(row), (None, None))
            for amount, authority in ((0, None), (None, 'matched_charge'),
                                      (-23.87, 'matched_charge'), (-2387, 'prediction')):
                with self.subTest(amount=amount, authority=authority):
                    with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                        ledger.db.execute('''UPDATE paypal_native_events
                            SET cad_amount_cents=?,cad_authority=?''', (amount, authority))
            with ledger.db:
                ledger.db.execute('''UPDATE paypal_native_events
                    SET cad_amount_cents=-2387,cad_authority='matched_charge' ''')
            self.assertEqual(self.snapshot(ledger.db), self.before)
        finally:
            ledger.db.close()

    def test_rule_and_rate_versions_can_be_pinned_without_erasing_history(self):
        ledger = Ledger(self.path)
        try:
            with ledger.db:
                rule = ledger.db.execute('INSERT INTO account_fx_rules(account_id) VALUES(?)',
                                         (self.bank['account_id'],)).lastrowid
                for revision, fee in ((1, 250), (2, 0)):
                    ledger.db.execute('''INSERT INTO account_fx_rule_versions
                        (rule_id,revision,effective_from,billing_currency,fee_numerator,fee_denominator)
                        VALUES(?,?,'2026-01-01','CAD',?,10000)''', (rule, revision, fee))
                for index, rate in enumerate(('1.3651', '1.3652')):
                    batch = str(index) * 64
                    ledger.db.execute('''INSERT INTO fx_rate_batches(id,provider,retrieved_at,content_sha256)
                        VALUES(?,'bank-of-canada','2026-11-25T12:00:00Z',?)''', (batch, batch))
                    ledger.db.execute('''INSERT INTO fx_rate_observations
                        (batch_id,series,base_currency,quote_currency,rate_date,rate_decimal)
                        VALUES(?,'FXUSDCAD','USD','CAD','2026-11-24',?)''', (batch, rate))
            self.assertEqual(ledger.db.execute('SELECT count(*) FROM account_fx_rule_versions').fetchone()[0], 2)
            self.assertEqual(ledger.db.execute('SELECT count(*) FROM fx_rate_observations').fetchone()[0], 2)
            with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                ledger.db.execute('UPDATE account_fx_rule_versions SET fee_numerator=500')
            with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                ledger.db.execute("UPDATE fx_rate_observations SET rate_decimal='1.4'")
            self.assertEqual(ledger.db.execute('PRAGMA foreign_key_check').fetchall(), [])
        finally:
            ledger.db.close()

    def test_currency_and_legacy_matching_cannot_reuse_each_others_charge(self):
        ledger = Ledger(self.path)
        try:
            with ledger.db:
                for key, kind, amount in (
                        ('native-purchase', 'purchase', -1649),
                        ('native-funds', 'funding', 1649),
                        ('second-purchase', 'purchase', -1649),
                        ('second-funds', 'funding', 1649)):
                    ledger.db.execute('''INSERT INTO paypal_native_events
                        (group_id,event_key,kind,currency,precision,amount_minor)
                        VALUES(?,?,?,'USD',2,?)''', (self.group, key, kind, amount))
            def source_for(transaction):
                with ledger.db:
                    return ledger.db.execute('''INSERT INTO currency_sources
                        (account_id,import_id,source_row,currency,precision,amount_minor,source_date,transaction_id)
                        VALUES(?,?,?,'CAD',2,?,?,?)''',
                        (transaction['account_id'], transaction['import_id'],
                         transaction['source_row'], transaction['amount_cents'],
                         transaction['date'], transaction['id'])).lastrowid
            def match(source, purchase='native-purchase', funds='native-funds'):
                with ledger.db:
                    ledger.db.execute('''INSERT INTO paypal_currency_matches
                        (purchase_group_id,purchase_event_key,incoming_event_key,outgoing_source_id,
                         expected_amount_minor,expected_currency,authority,policy_version,evidence_json)
                        VALUES(?,?,?,?,-2387,'CAD','manual','fictional-policy','{}')''',
                        (self.group, purchase, funds, source))
            old_source = source_for(self.bank)
            with self.assertRaises(sqlite3.IntegrityError):
                match(old_source)
            preview = ledger.preview(
                'Date,Description,Amount\n2026-11-26,Fictional other card charge,-23.87\n',
                self.bank['account'], {})
            ledger.commit(preview['token'], [0])
            other = dict(ledger.db.execute(
                'SELECT * FROM transactions ORDER BY id DESC LIMIT 1').fetchone())
            source = source_for(other)
            match(source)
            with self.assertRaises(sqlite3.IntegrityError):
                match(source, 'second-purchase', 'second-funds')
            with self.assertRaises(sqlite3.IntegrityError), ledger.db:
                ledger.db.execute('''INSERT INTO paypal_funding_matches
                    (event_group_id,event_key,transaction_id,day_distance)
                    VALUES(?,?,?,1)''',
                    (self.group, ledger.paypal_group(self.group)['funding'][0]['event_key'],
                     other['id']))
            self.assertEqual(ledger.db.execute('SELECT count(*) FROM paypal_currency_matches').fetchone()[0], 1)
            self.assertEqual(ledger.db.execute('SELECT transaction_id FROM paypal_funding_matches').fetchone()[0], self.bank['id'])
        finally:
            ledger.db.close()
