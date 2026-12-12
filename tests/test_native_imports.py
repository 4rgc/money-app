import hashlib
import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger
from money.native_imports import CurrencyCorrections
from money.planning import Conflict, Planning
from test_paypal_workflow import paypal_csv, pp_row


class NativeImportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-native-import.sqlite'
        self.ledger = Ledger(self.path)
        self.addCleanup(lambda: self.ledger.db.close())
        self.account = self.ledger.create_account('Fictional USD card', 'a' * 32)['account']
        self.source = 'Date,Description,Amount\n2026-11-24,Fictional native charge,-16.49\n'
        self.service = CurrencyCorrections(self.ledger, 'fictional-native-workspace')

    def test_explicit_usd_mapping_retains_native_value_and_marks_the_missing_rate(self):
        preview = self.ledger.preview(
            self.source, account_id=self.account['id'], mapping={'currency': 'USD'})
        self.assertEqual(preview['rows'][0]['currency'], 'USD')
        self.assertEqual(preview['rows'][0]['amount_minor'], -1649)
        self.assertIsNone(preview['rows'][0]['amount_cents'])
        self.assertEqual(self.ledger.transactions(), [])
        self.assertEqual(self.ledger.commit(preview['token'], [0]), {'imported': 1})
        row, = self.ledger.transactions()
        self.assertEqual((row['amount_cents'], row['cad_basis'], row['original_currency'],
                          row['original_amount_minor']), (0, 'unavailable', 'USD', -1649))
        native = self.ledger.db.execute('SELECT * FROM currency_sources').fetchone()
        self.assertEqual((native['currency'], native['precision'], native['amount_minor']), ('USD', 2, -1649))
        digest = hashlib.sha256((self.account['name'] + '\0' + self.source).encode()).hexdigest()
        self.assertTrue(self.ledger.import_status(self.account['id'], digest)['finalized'])
        repeated = self.ledger.preview(
            self.source, account_id=self.account['id'], mapping={'currency': 'CAD'})
        self.assertTrue(repeated['already_imported'])
        with self.assertRaises(ValueError):
            self.ledger.commit(repeated['token'], [0])

    def test_native_duplicates_signs_precision_and_stale_preview(self):
        source = self.source + '2026-11-24,Fictional native charge,-16.49\n'
        preview = self.ledger.preview(source, account_id=self.account['id'],
                                      mapping={'currency': 'USD', 'expense_positive': True})
        self.assertEqual(len(preview['rows']), 2)
        self.assertEqual(preview['rows'][0]['amount_minor'], 1649)
        self.ledger.commit(preview['token'], [0, 1])
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM currency_sources').fetchone()[0], 2)
        older = self.ledger.preview(self.source, account_id=self.account['id'],
                                    mapping={'currency': 'USD'})
        newer = self.ledger.preview(
            self.source.replace('11-24', '11-25'), account_id=self.account['id'],
            mapping={'currency': 'USD'})
        self.ledger.commit(newer['token'], [0])
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.ledger.commit(older['token'], [0])
        for currency in ('JPY', 'ZZZ', None):
            with self.subTest(currency=currency), self.assertRaises(ValueError):
                self.ledger.preview(self.source, account_id=self.account['id'],
                                    mapping={'currency': currency})

    def test_native_overlap_matches_description_not_only_date_and_amount(self):
        preview = self.ledger.preview(self.source, account_id=self.account['id'], mapping={'currency': 'USD'})
        self.ledger.commit(preview['token'], [0])
        source = (self.source + '2026-11-24,Fictional different merchant,-16.49\n')
        preview = self.ledger.preview(source, account_id=self.account['id'], mapping={'currency': 'USD'})
        self.assertTrue(preview['rows'][0]['possible_duplicate'])
        self.assertFalse(preview['rows'][1]['possible_duplicate'])

    def old_transaction(self, manual=False):
        preview = self.ledger.preview(self.source, account_id=self.account['id'], mapping={})
        self.ledger.commit(preview['token'], [0])
        row = self.ledger.transactions()[0]
        if manual:
            self.ledger.update(row['id'], {
                'kind': 'expense', 'category': 'Shopping',
                'irregular': False, 'group_name': ''})
        return self.ledger.transactions()[0]

    def apply(self, preview, operation='b' * 32):
        return self.service.apply(
            transaction_id=preview['transaction_id'], currency=preview['native_after']['currency'],
            include_manual=preview['include_manual'], preview_token=preview['preview_token'],
            operation_id=operation, confirm=True)

    def test_historical_correction_requires_preview_and_keeps_original_records(self):
        transaction = self.old_transaction()
        raw = [tuple(row) for row in self.ledger.db.execute('SELECT * FROM imports')]
        before = list(self.ledger.db.iterdump())
        preview = self.service.preview(transaction['id'], 'USD', include_manual=False)
        self.assertEqual(list(self.ledger.db.iterdump()), before)
        self.assertEqual(preview['native_after']['amount_minor'], -1649)
        self.assertIsNone(preview['cad_value_cents_after'])
        result = self.apply(preview)
        self.assertEqual(result['receipt']['kind'], 'source_currency')
        self.assertEqual(self.ledger.transactions()[0], transaction)
        self.assertEqual([tuple(row) for row in self.ledger.db.execute('SELECT * FROM imports')], raw)
        native = self.ledger.db.execute('SELECT * FROM currency_sources').fetchone()
        self.assertEqual((native['currency'], native['transaction_id']), ('USD', transaction['id']))
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['receipt'], result['receipt'])
        with self.assertRaises(Conflict):
            self.apply(preview)

    def test_historical_manual_and_stale_corrections_are_not_silently_applied(self):
        row = self.old_transaction(manual=True)
        with self.assertRaises(Conflict):
            self.service.preview(row['id'], 'USD', include_manual=False)
        preview = self.service.preview(row['id'], 'USD', include_manual=True)
        other = self.ledger.preview(
            self.source.replace('11-24', '11-26'), account_id=self.account['id'], mapping={})
        self.ledger.commit(other['token'], [0])
        with self.assertRaises(Conflict):
            self.apply(preview)
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM currency_sources').fetchone()[0], 0)
        self.assertEqual(Planning(self.ledger).operation('b' * 32)['status'], 'absent')
        saved = self.apply(self.service.preview(row['id'], 'USD', include_manual=True))
        self.assertEqual(saved['result']['native_after']['currency'], 'USD')

    def test_missing_or_invalid_currency_mapping_cannot_silently_relabel_old_import(self):
        for mapping in ({'currency': 'ZZZ'}, {'currency': 3},
                        {'currency': 'USD', 'expense_positive': 'yes'}):
            with self.subTest(mapping=mapping), self.assertRaises(ValueError):
                self.ledger.preview(self.source, account_id=self.account['id'], mapping=mapping)
        self.old_transaction()
        preview = self.ledger.preview(self.source, account_id=self.account['id'],
                                      mapping={'currency': 'USD'})
        self.assertTrue(preview['already_imported'])
        with self.assertRaises(ValueError):
            self.ledger.commit(preview['token'], [0])

    def test_currency_corrected_usd_charge_cannot_enter_exact_cad_paypal_matching(self):
        row = self.old_transaction()
        self.ledger.update(row['id'], {
            'kind': 'paypal_transfer', 'category': 'Other',
            'irregular': False, 'group_name': ''})
        self.apply(self.service.preview(row['id'], 'USD', include_manual=True))
        paypal = self.ledger.create_account('Fictional separate CAD PayPal', 'e' * 32, 'paypal')['account']
        preview = self.ledger.preview(paypal_csv([
            pp_row('Express Checkout Payment', 'Completed', 'CAD', '-16.49'),
            pp_row('General Card Deposit', 'Completed', 'CAD', '16.49'),
        ]), account_id=paypal['id'], mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
        self.ledger.commit(preview['token'], [0])
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM paypal_funding_matches').fetchone()[0], 0)

    def test_currency_corrected_usd_transfer_cannot_pair_against_numeric_cad_amount(self):
        row = self.old_transaction()
        self.ledger.update(row['id'], {
            'kind': 'transfer', 'category': 'Other',
            'irregular': False, 'group_name': ''})
        self.apply(self.service.preview(row['id'], 'USD', include_manual=True))
        preview = self.ledger.preview(
            'Date,Description,Amount\n2026-11-24,Fictional CAD incoming,16.49\n',
            'Fictional CAD account', {})
        self.ledger.commit(preview['token'], [0])
        incoming = max(self.ledger.transactions(), key=lambda item: item['id'])
        self.ledger.update(incoming['id'], {
            'kind': 'transfer', 'category': 'Other',
            'irregular': False, 'group_name': ''})
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM transfer_pairs').fetchone()[0], 0)
