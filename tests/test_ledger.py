import shutil
import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger


class ImportTests(unittest.TestCase):
    def test_preview_is_not_committed_and_money_is_exact(self):
        with tempfile.TemporaryDirectory() as d:
            ledger = Ledger(Path(d) / 'test.db')
            preview = ledger.preview('Date,Description,Amount\n2026-01-02,Food,-10.01\n', 'Amex', {})
            self.assertEqual(ledger.transactions(), [])
            ledger.commit(preview['token'], [0])
            self.assertEqual(ledger.transactions()[0]['amount_cents'], -1001)

class AccountingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'ledger.db'
        self.l = Ledger(self.path)

    def tearDown(self):
        self.l.db.close()
        self.tmp.cleanup()

    def add(self, source, mapping=None):
        p = self.l.preview(source, 'Amex', mapping or {})
        self.l.commit(p['token'], list(range(len(p['rows']))))
        return p

    def test_same_file_cannot_be_replayed(self):
        source = 'Date,Description,Amount\n2026-01-01,Shop,-20\n'
        self.add(source)
        p = self.l.preview(source, 'Amex', {})
        self.assertTrue(p['already_imported'])
        with self.assertRaises(ValueError):
            self.l.commit(p['token'], [0])
        self.assertEqual(len(self.l.transactions()), 1)

    def test_identical_purchases_in_one_file_are_preserved_overlap_is_reviewable(self):
        self.add('Date,Description,Amount\n2026-01-01,Bus,-3\n2026-01-01,Bus,-3\n')
        p = self.l.preview('Date,Description,Amount\n2026-01-01,Bus,-3\n2026-01-02,Food,-10\n', 'Amex', {})
        self.assertTrue(p['rows'][0]['possible_duplicate'])
        self.assertFalse(p['rows'][1]['possible_duplicate'])
        self.l.commit(p['token'], [1])
        self.assertEqual(len(self.l.transactions()), 3)

    def test_invalid_row_aborts_whole_preview(self):
        for amount in ('NaN', 'Infinity', '1.001', 'oops', '1e3', '"1,2"', '1$2', '$$12'):
            with self.assertRaises(ValueError):
                self.l.preview('Date,Description,Amount\n2026-01-01,Shop,-2\n2026-01-02,Bad,' + amount + '\n', 'Amex', {})
        self.assertEqual(self.l.transactions(), [])

    def test_tsv_positive_expenses_and_explicit_date_format(self):
        self.add('When\tMerchant\tValue\n02/03/2026\tShop\t12.50\n',
                 {'date': 'When', 'description': 'Merchant', 'amount': 'Value',
                  'date_format': '%d/%m/%Y', 'expense_positive': True})
        row = self.l.transactions()[0]
        self.assertEqual((row['date'], row['amount_cents']), ('2026-03-02', -1250))

    def test_regular_totals_exclude_trips_transfers_trades_and_unreviewed(self):
        self.add('Date,Description,Amount\n2026-01-01,Grocer,-100\n2026-01-02,Japan food,-200\n2026-01-03,Card payment,-400\n2026-01-04,ETF,-500\n2026-01-05,Unknown,-600\n')
        values = {'Grocer': ('expense', False), 'Japan food': ('expense', True),
                  'Card payment': ('transfer', False), 'ETF': ('investment', False)}
        for row in self.l.transactions():
            if row['description'] in values:
                kind, irregular = values[row['description']]
                self.l.update(row['id'], dict(kind=kind, irregular=irregular, category='Food', group_name=''))
        self.assertEqual(self.l.summary('2026-01')['total_cents'], 10000)
        self.assertEqual(self.l.summary('2026-01', True)['total_cents'], 30000)
        self.assertEqual(self.l.summary('2026-01')['unreviewed_count'], 1)
        self.assertEqual(self.l.summary('2026-02')['total_cents'], 0)

    def test_restore_copied_database_retains_review_and_import_history(self):
        source = 'Date,Description,Amount\n2026-01-01,Restaurant,-42.55\n'
        self.add(source)
        original = self.l.transactions()[0]
        self.l.update(original['id'], {
            'kind': 'expense', 'category': 'Food', 'irregular': True, 'group_name': 'Japan trip',
        })
        expected = self.l.transactions()
        self.l.db.close()
        backup = Path(self.tmp.name) / 'backup.sqlite'
        shutil.copyfile(self.path, backup)
        self.l = Ledger(backup)
        self.assertEqual(self.l.transactions(), expected)
        self.assertEqual(self.l.summary('2026-01')['total_cents'], 0)
        self.assertEqual(self.l.summary('2026-01', True)['categories'], {'Food': 4255})
        self.assertTrue(self.l.preview(source, 'Amex', {})['already_imported'])

    def test_invalid_selection_is_atomic(self):
        p = self.l.preview('Date,Description,Amount\n2026-01-01,Shop,-20\n', 'Amex', {})
        with self.assertRaises(ValueError):
            self.l.commit(p['token'], [0, 4])
        self.assertEqual(self.l.transactions(), [])

    def test_malformed_csv_cannot_swallow_later_rows(self):
        for source, line in [
            ('Date,Description,Amount,"Notes\n', 1),
            ('Date,Description,Amount,Notes\n2026-01-01,Shop,-20,"unclosed\n2026-01-02,Bus,-3,ok\n', 2),
        ]:
            with self.subTest(line=line), self.assertRaisesRegex(ValueError, f'Row {line}: malformed'):
                self.l.preview(source, 'Amex', {})
        self.assertEqual(self.l.transactions(), [])

    def test_source_row_tracks_physical_line_and_quoted_tab_does_not_select_tsv(self):
        preview = self.add('Date,Description,Amount,"Notes\tExtra"\r'
                           '2026-01-01,Shop,-20,"line one\rline two"\r'
                           '\r2026-01-02,Bus,-3,ok\r')
        self.assertEqual([row['source_row'] for row in preview['rows']], [2, 5])

    def test_new_commit_requires_fresh_preview_even_across_connections(self):
        first = 'Date,Description,Amount\n2026-01-01,Shop,-20\n'
        overlap = first + '2026-01-02,Bus,-3\n'
        stale = self.l.preview(overlap, 'Amex', {})
        self.assertFalse(stale['rows'][0]['possible_duplicate'])
        other = Ledger(self.path)
        try:
            unrelated = self.l.preview(first, 'Checking', {})
            p = other.preview(first, 'Amex', {})
            other.commit(p['token'], [0])
            with self.assertRaisesRegex(ValueError, 'changed since preview'):
                self.l.commit(stale['token'], [0, 1])
            self.l.commit(unrelated['token'], [0])
            fresh = self.l.preview(overlap, 'Amex', {})
            self.assertTrue(fresh['rows'][0]['possible_duplicate'])
            self.l.commit(fresh['token'], [0, 1])
            self.assertEqual(len(self.l.transactions()), 4)
        finally:
            other.db.close()

    def test_bom_is_compatible_with_existing_replay_detection(self):
        source = 'Date,Description,Amount\n2026-01-01,Café,-20\n'
        self.add(source)
        self.assertTrue(self.l.preview('\ufeff' + source, 'Amex', {})['already_imported'])

    def test_invalid_month_cannot_silently_return_empty_report(self):
        with self.assertRaisesRegex(ValueError, 'YYYY-MM'):
            self.l.summary('2026-1')

    def test_preview_response_cannot_change_commit(self):
        source = 'Date,Description,Amount\n2026-01-01,Shop,-12.34\n'
        preview = self.l.preview(source, 'Amex', {})
        preview['rows'][0]['amount_cents'] = -999
        preview['rows'].append(preview['rows'][0])
        with self.assertRaisesRegex(ValueError, 'valid, distinct'):
            self.l.commit(preview['token'], [1])
        self.l.commit(preview['token'], [0])
        self.assertEqual(self.l.transactions()[0]['amount_cents'], -1234)

    def test_partial_import_coverage_survives_review_and_legacy_migration(self):
        source = ('Date,Description,Amount\n2026-01-01,Shop,-20\n'
                  '2026-01-02,Bus,-3\n2026-02-01,Shop,-50\n')
        preview = self.l.preview(source, 'Amex', {})
        self.l.commit(preview['token'], [0])
        self.l.update(self.l.transactions()[0]['id'], {
            'kind': 'expense', 'category': 'Food', 'irregular': False, 'group_name': '',
        })
        self.assertEqual(self.l.summary('2026-01')['unreviewed_count'], 0)
        self.assertEqual(self.l.summary('2026-01')['omitted_count'], 1)
        self.assertEqual(self.l.summary('2026-02')['omitted_count'], 1)
        self.assertEqual(self.l.summary('2026-03')['omitted_count'], 0)
        self.assertEqual(self.l.summary()['omitted_count'], 2)

        # Older databases retain original statements and accepted rows, but have no coverage table.
        self.l.db.execute('DROP TABLE import_coverage')
        self.l.db.close()
        self.l = Ledger(self.path)
        self.assertEqual(self.l.summary('2026-01')['omitted_count'], 1)
        self.assertEqual(self.l.summary()['omitted_count'], 2)
        self.assertEqual(self.l.summary()['total_cents'], 2000)

    def test_csv_rejects_bare_quotes_and_accepts_large_unmapped_field(self):
        with self.assertRaisesRegex(ValueError, 'Row 2: malformed'):
            self.l.preview('Date,Description,Amount\n2026-01-01,Coffee"Shop,-12.34\n', 'Amex', {})
        memo = 'a' * 131_073
        preview = self.l.preview(f'Date,Description,Amount,Notes\n2026-01-01,Shop,-12.34,{memo}\n', 'Amex', {})
        self.assertEqual(preview['rows'][0]['amount_cents'], -1234)

    def test_dialect_uses_records_when_both_headers_match(self):
        source = ('Date,Description,Amount,"Notes\tDate\tDescription\tAmount\tMore"\n'
                  '2026-01-02,Shop,-1,ok\n')
        preview = self.l.preview(source, 'Amex', {})
        self.assertEqual(preview['rows'][0]['amount_cents'], -100)
