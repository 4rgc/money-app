import tempfile
import unittest
import json
from unittest.mock import patch
from pathlib import Path

from money.ledger import Ledger
from money.schema import CURRENT_SCHEMA_VERSION
from money.merchant_index import activate_index, create_index
from money.merchant_rules import primary_description


class MerchantRulesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'ledger.db'
        self.ledger = Ledger(self.path)

    def tearDown(self):
        self.ledger.db.close()
        self.temp.cleanup()

    def test_exact_mapping_persists_and_applies_to_import(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Market #42',
                                       category='Groceries')
        source = 'Date,Description,Amount\n2026-11-01,Market #42,-12.00\n'
        preview = self.ledger.preview(source, 'fictional-account', {})
        self.ledger.commit(preview['token'], [0])
        saved_import = self.ledger.db.execute('SELECT source FROM imports').fetchone()[0]
        self.assertEqual(source, saved_import)
        transaction = self.ledger.transactions()[0]
        self.assertEqual('Groceries', transaction['category'])
        self.assertEqual('accepted', transaction['classification_status'])
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        result = self.ledger.resolve_merchant_rule('MARKET #42')
        self.assertEqual('Groceries', result['category'])
        self.assertIsNone(self.ledger.resolve_merchant_rule('Market'))

    def test_transaction_correction_does_not_create_rule(self):
        source = 'Date,Description,Amount\n2026-11-01,One-off #18,-12.00\n'
        preview = self.ledger.preview(source, 'fictional-account', {})
        self.ledger.commit(preview['token'], [0])
        transaction = self.ledger.transactions()[0]
        self.ledger.update(transaction['id'], {
            'kind': 'expense', 'category': 'Shopping', 'irregular': False, 'group_name': '',
        })
        self.assertIsNone(self.ledger.resolve_merchant_rule('One-off #18'))

    def test_separate_merchant_and_category_provenance_survive_restart(self):
        from money.normalization import NORMALIZATION_VERSION

        merchant = self.ledger.create_merchant('Fictional Provenance Market')
        self.ledger.save_merchant_rule(
            scope='exact_description', value='Fictional Market 42',
            category='Groceries', merchant=merchant)
        source = 'Date,Description,Amount\n2026-01-01,Fictional Market 42,-12.34\n'
        preview = self.ledger.preview(source, 'fictional-account', {})
        self.ledger.commit(preview['token'], [0])
        saved = dict(self.ledger.db.execute('SELECT * FROM classification_decisions').fetchone())
        evidence = tuple(self.ledger.db.execute('SELECT source,mapping FROM imports').fetchone())
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        reopened = dict(self.ledger.db.execute('SELECT * FROM classification_decisions').fetchone())
        self.assertEqual(reopened, saved)
        self.assertEqual(reopened['merchant_source'], 'user')
        self.assertEqual(str(reopened['merchant_id']), str(merchant['id']))
        self.assertEqual(reopened['merchant_name'], 'Fictional Provenance Market')
        self.assertEqual(json.loads(reopened['merchant_provenance']), {'source': 'user_rule'})
        category = json.loads(reopened['category_provenance'])
        self.assertEqual(category['category'], 'Groceries')
        self.assertEqual(category['source'], 'user_rule')
        self.assertNotEqual(reopened['merchant_provenance'], reopened['category_provenance'])
        self.assertEqual(reopened['normalization_version'], NORMALIZATION_VERSION)
        self.assertEqual(reopened['rules_version'], 'user-rules-v1')
        self.assertEqual(reopened['category_set_version'], 'user-defined')
        self.assertIsNone(reopened['merchant_confidence'])
        self.assertIsNone(reopened['category_confidence'])
        self.assertEqual(tuple(self.ledger.db.execute(
            'SELECT source,mapping FROM imports').fetchone()), evidence)
        self.assertEqual(evidence[0], source)
        self.assertEqual(self.ledger.transactions()[0]['amount_cents'], -1234)

    def test_import_preserves_nonspending_kind_even_when_rule_matches(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Internal transfer 5',
                                       category='Home')
        source = 'Date,Description,Amount\n2026-11-01,Internal transfer 5,-120.00\n'
        preview = self.ledger.preview(source, 'fictional-account', {})
        self.ledger.commit(preview['token'], [0])
        transaction = self.ledger.transactions()[0]
        self.assertEqual('expense', transaction['kind'])
        self.ledger.update(transaction['id'], {
            'kind': 'transfer', 'category': 'Home', 'irregular': False, 'group_name': '',
        })
        saved = self.ledger.transactions()[0]
        self.assertEqual(('expense', 'transfer', 'unpaired'),
                         (saved['kind'], saved['transaction_type'], saved['transfer_status']))

    def test_merchant_scope_requires_explicit_remember_and_identity(self):
        merchant = self.ledger.create_merchant('Fictional Market')
        with self.assertRaises(ValueError):
            self.ledger.save_merchant_rule(scope='merchant', value='Fictional row',
                                           merchant=merchant)
        self.ledger.save_merchant_rule(scope='merchant', value='Fictional row', category='Groceries',
                                       merchant=merchant, remember_for_merchant=True)
        self.assertIsNone(self.ledger.resolve_merchant_rule('unrelated text'))
        self.assertEqual('Groceries', self.ledger.resolve_merchant_rule(
            'unrelated text', merchant=merchant)['category'])

    def test_scope_and_always_review(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Cafe 8',
                                       category='Dining', account='card-a')
        self.assertIsNone(self.ledger.resolve_merchant_rule('Cafe 8', account='card-b'))
        self.assertEqual('Dining', self.ledger.resolve_merchant_rule(
            'Cafe 8', account='card-a')['category'])
        self.ledger.save_merchant_rule(scope='exact_description', value='Cafe 9',
                                       category='', always_review=True)
        self.assertEqual('review', self.ledger.resolve_merchant_rule('Cafe 9')['status'])

    def test_explicit_institution_scope_and_general_review_veto(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Cafe 2',
                                       category='Dining', institution='bank-x')
        self.assertIsNone(self.ledger.resolve_merchant_rule('Cafe 2', institution='bank-y'))
        self.assertEqual('Dining', self.ledger.resolve_merchant_rule(
            'Cafe 2', institution='bank-x')['category'])
        self.ledger.save_merchant_rule(scope='exact_description', value='Cafe 3',
                                       category='', always_review=True)
        self.ledger.save_merchant_rule(scope='exact_description', value='Cafe 3',
                                       category='Dining', account='specific')
        self.assertEqual('always_review', self.ledger.resolve_merchant_rule(
            'Cafe 3', account='specific')['reason'])

    def test_invalid_user_identity_and_bad_fields_are_rejected(self):
        for merchant in ({'source': 'user', 'id': '99999'}, {'source': 'user', 'id': []},
                         'bad identity'):
            with self.assertRaises(ValueError):
                self.ledger.save_merchant_rule(scope='exact_description', value='x',
                                               category='Other', merchant=merchant)
        with self.assertRaises(ValueError):
            self.ledger.save_merchant_rule(scope='exact_description', value='Unclassified',
                                           category='Uncategorized')

    def test_identity_conflict_is_review_even_if_categories_agree(self):
        one = self.ledger.create_merchant('Fictional One')
        two = self.ledger.create_merchant('Fictional Two')
        self.ledger.save_merchant_rule(scope='exact_description', value='Same place',
                                       category='Dining', merchant=one)
        # A different matching scope contributes a contradictory confirmed identity.
        self.ledger.save_merchant_rule(scope='exact_description', value='Same place',
                                       category='Dining', merchant=two, account='card-a')
        result = self.ledger.resolve_merchant_rule('Same place', account='card-a')
        self.assertEqual('review', result['status'])
        self.assertEqual('conflicting_merchant_identity', result['reason'])

    def test_institution_mapping_applies_rule_and_retains_raw_mapping(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Bank-specific',
                                       category='Utilities', institution='verified-bank')
        source = 'Date,Description,Amount\n2026-11-01,Bank-specific,-1.00\n'
        preview = self.ledger.preview(source, 'fictional-account',
                                     {'institution': 'verified-bank'})
        self.ledger.commit(preview['token'], [0])
        self.assertEqual('Utilities', self.ledger.transactions()[0]['category'])
        mapping = self.ledger.db.execute('SELECT mapping FROM imports').fetchone()[0]
        self.assertIn('verified-bank', mapping)

    def test_review_decision_blocks_model_and_category_only_rule_does_not_confirm_identity(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Review me',
                                       category='', always_review=True)
        class Index:
            def candidates(self, *args, **kwargs):
                raise AssertionError('always-review must suppress retrieval')
        result = self.ledger.resolve_merchant_decision('Review me', Index())
        self.assertEqual('always_review', result['reason'])
        self.ledger.save_merchant_rule(scope='exact_description', value='Category only',
                                       category='Shopping')
        self.assertIsNone(self.ledger.resolve_merchant_rule('Category only')['merchant'])

    def test_decision_entry_bypasses_for_confirmed_identity_and_keeps_category_separate(self):
        merchant = self.ledger.create_merchant('Fictional Market')
        self.ledger.save_merchant_rule(scope='exact_description', value='Known row',
                                       category='Groceries', merchant=merchant)

        def forbidden_retrieval(*args, **kwargs):
            raise AssertionError('confirmed merchant must bypass retrieval')
        result = self.ledger.resolve_merchant_decision(
            'Known row', None, retrieval=forbidden_retrieval)
        self.assertEqual(f"user:{merchant['id']}", result['candidate_id'])
        self.assertEqual('Groceries', result['category'])

        self.ledger.save_merchant_rule(scope='exact_description', value='Category only',
                                       category='Shopping')
        called = []
        def empty_retrieval(*args, **kwargs):
            called.append(True)
            return []
        result = self.ledger.resolve_merchant_decision(
            'Category only', None, retrieval=empty_retrieval)
        self.assertEqual([True], called)
        self.assertIsNone(result['candidate_id'])
        self.assertEqual('Shopping', result['category'])

    def test_identity_only_exact_mapping_bypasses_model_and_keeps_category_unresolved(self):
        merchant = self.ledger.create_merchant('Fictional marketplace')
        self.ledger.save_merchant_rule(scope='exact_description', value='Marketplace order 44',
                                       category='', merchant=merchant)

        def forbidden_retrieval(*args, **kwargs):
            raise AssertionError('confirmed identity must bypass retrieval')
        result = self.ledger.resolve_merchant_decision(
            'Marketplace order 44', None, retrieval=forbidden_retrieval)
        self.assertEqual('confirmed', result['status'])
        self.assertEqual(f"user:{merchant['id']}", result['candidate_id'])
        self.assertIsNone(result['category'])

        source = 'Date,Description,Amount\n2026-11-01,Marketplace order 44,-18.00\n'
        preview = self.ledger.preview(source, 'fictional-account', {})
        self.ledger.commit(preview['token'], [0])
        transaction = self.ledger.transactions()[0]
        self.assertEqual('Uncategorized', transaction['category'])
        self.assertEqual('accepted', transaction['classification_status'])
        self.assertEqual(merchant['id'], transaction['merchant_id'])
        original = tuple(self.ledger.db.execute(
            'SELECT source,mapping FROM imports').fetchone())
        amount = transaction['amount_cents']
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        decision = self.ledger.db.execute(
            'SELECT * FROM classification_decisions WHERE transaction_id=?',
            (transaction['id'],)).fetchone()
        self.assertEqual(decision['merchant_source'], 'user')
        self.assertEqual(str(decision['merchant_id']), str(merchant['id']))
        self.assertEqual(json.loads(decision['merchant_provenance']), {'source': 'user_rule'})
        self.assertIsNone(decision['merchant_confidence'])
        self.assertIsNone(decision['category_confidence'])
        self.assertIn(decision['category_provenance'], (None, '', '{}'))
        self.assertEqual(tuple(self.ledger.db.execute(
            'SELECT source,mapping FROM imports').fetchone()), original)
        self.assertEqual(self.ledger.transactions()[0]['amount_cents'], amount)

    def test_always_review_reason_is_separate_from_absent_category_evidence(self):
        self.ledger.save_merchant_rule(scope='exact_description', value='Fictional review merchant',
                                       category='', always_review=True)
        source = 'Date,Description,Amount\n2026-11-01,Fictional review merchant,-1.23\n'
        preview = self.ledger.preview(source, 'fictional-account', {})
        self.ledger.commit(preview['token'], [0])
        transaction = self.ledger.transactions()[0]
        decision = self.ledger.db.execute('SELECT * FROM classification_decisions').fetchone()
        self.assertEqual(transaction['classification_reason'], 'always_review')
        self.assertEqual(transaction['classification_status'], 'review')
        self.assertEqual(transaction['category'], 'Uncategorized')
        self.assertIn(decision['category_provenance'], (None, '', '{}'))
        self.assertEqual(json.loads(decision['merchant_provenance']), {
            'source': 'user_rule', 'outcome': {
                'status': 'review', 'reason': 'always_review', 'source': 'user_rule', 'merchant': None}})
        self.assertIsNone(decision['merchant_confidence'])
        self.assertIsNone(decision['category_confidence'])
        self.assertEqual(self.ledger.db.execute('SELECT source FROM imports').fetchone()[0], source)
        self.assertEqual(transaction['amount_cents'], -123)
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        self.assertEqual(self.ledger.transactions()[0]['classification_reason'], 'always_review')

    def test_scoped_identity_only_mapping_does_not_mask_global_merchant_category(self):
        merchant = self.ledger.create_merchant('Fictional global merchant')
        self.ledger.save_merchant_rule(scope='merchant', value='Known description A',
                                       category='Dining', merchant=merchant,
                                       remember_for_merchant=True)
        self.ledger.save_merchant_rule(scope='exact_description', value='Known description B',
                                       category='', merchant=merchant, account='card-a')
        result = self.ledger.resolve_merchant_rule('Known description B', account='card-a')
        self.assertEqual('Dining', result['category'])
        self.assertEqual(merchant['id'], result['merchant']['id'])

    def test_v2_upgrade_migrates_legacy_rules_without_changing_reviews_or_sources(self):
        from money.normalization import NORMALIZATION_VERSION
        merchant = self.ledger.create_merchant('Legacy user merchant')
        source = 'Date,Description,Amount\n2026-11-01,Legacy purchase,-8.00\n'
        preview = self.ledger.preview(source, 'fictional-account', {})
        self.ledger.commit(preview['token'], [0])
        transaction = self.ledger.transactions()[0]
        review = {'kind': 'expense', 'category': 'Old custom category',
                  'irregular': True, 'group_name': 'Legacy group'}
        self.ledger.update(transaction['id'], review)
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO merchant_rules
              (match_kind,match_value,account_scope,institution_scope,merchant_source,merchant_id,
               category,always_review,normalization_version)
              VALUES('exact_description','Legacy purchase','','','user',?,'Groceries',0,?)''',
              (merchant['id'], NORMALIZATION_VERSION))
            self.ledger.db.execute('''INSERT INTO merchant_rules
              (match_kind,match_value,account_scope,institution_scope,merchant_source,merchant_id,
               category,always_review,normalization_version)
              VALUES('merchant','Legacy user merchant','','','user',?,'Groceries',0,?)''',
              (merchant['id'], NORMALIZATION_VERSION))
            self.ledger.db.execute('DELETE FROM exact_description_mappings')
            self.ledger.db.execute('DELETE FROM merchant_scope_rules')
            self.ledger.db.execute('PRAGMA user_version=2')
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        exact = self.ledger.resolve_merchant_rule('Legacy purchase')
        merchant_rule = self.ledger.resolve_merchant_rule(
            'Any other transaction', merchant=merchant)
        self.assertEqual('Groceries', exact['category'])
        self.assertEqual({'source': 'user', 'id': merchant['id']}, exact['merchant'])
        self.assertEqual('Groceries', merchant_rule['category'])
        transaction = self.ledger.transactions()[0]
        self.assertEqual(review['category'], transaction['category'])
        self.assertEqual(review['group_name'], transaction['group_name'])
        self.assertEqual(source, self.ledger.db.execute('SELECT source FROM imports').fetchone()[0])
        self.assertEqual(CURRENT_SCHEMA_VERSION, self.ledger.db.execute('PRAGMA user_version').fetchone()[0])

    def test_v2_rule_migration_failure_rolls_back_tables_copy_and_version_then_retries(self):
        from money import schema
        from money.normalization import NORMALIZATION_VERSION
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO merchant_rules
              (match_kind,match_value,category,normalization_version)
              VALUES('exact_description','Retry rule','Groceries',?)''',
              (NORMALIZATION_VERSION,))
            self.ledger.db.execute('DROP TABLE exact_description_mappings')
            self.ledger.db.execute('DROP TABLE merchant_scope_rules')
            self.ledger.db.execute('PRAGMA user_version=2')
        self.ledger.db.close()
        with patch.object(schema, '_migrate_legacy_rules',
                          side_effect=RuntimeError('injected migration fault')):
            with self.assertRaisesRegex(RuntimeError, 'injected migration fault'):
                Ledger(self.path)
        import sqlite3
        check = sqlite3.connect(self.path)
        self.assertEqual(2, check.execute('PRAGMA user_version').fetchone()[0])
        tables = {row[0] for row in check.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertNotIn('exact_description_mappings', tables)
        self.assertNotIn('merchant_scope_rules', tables)
        check.close()

        self.ledger = Ledger(self.path)
        self.assertEqual('Groceries', self.ledger.resolve_merchant_rule('Retry rule')['category'])
        self.assertEqual(CURRENT_SCHEMA_VERSION, self.ledger.db.execute('PRAGMA user_version').fetchone()[0])

    def test_public_index_refresh_keeps_user_merchant_and_saved_rule(self):
        def row(source_id, name, country):
            return {'source_id': source_id, 'canonical_name': name, 'country': country,
                    'feature_version': 1, 'names_json': json.dumps({'primary': name}),
                    'brand_json': '{}', 'sources_json': '[]'}
        active = self.path.with_name('active-index.sqlite')
        staging = self.path.with_name('staging-index.sqlite')
        create_index(active, [row('ca-old', 'Old CA', 'CA'), row('jp-old', 'Old JP', 'JP')],
                     {'release': 'old'})
        merchant = self.ledger.create_merchant('Durable user merchant')
        self.ledger.save_merchant_rule(scope='merchant', value='Known row',
                                       category='Groceries', merchant=merchant,
                                       remember_for_merchant=True)
        create_index(staging, [row('ca-new', 'New CA', 'CA'), row('jp-new', 'New JP', 'JP')],
                     {'release': 'new'})
        activate_index(staging, active)
        self.assertEqual('Groceries', self.ledger.resolve_merchant_rule(
            'Other row', merchant=merchant)['category'])
        self.assertEqual('Durable user merchant', self.ledger.db.execute(
            'SELECT canonical_name FROM user_merchants WHERE id=?',
            (int(merchant['id']),)).fetchone()[0])

    def test_primary_key_is_full_normalized_description(self):
        self.assertEqual(primary_description('  ABC  #1  '), primary_description('abc #1'))
        self.assertNotEqual(primary_description('ABC #1'), primary_description('ABC'))


if __name__ == '__main__':
    unittest.main()
