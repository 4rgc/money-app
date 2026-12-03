import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger
from money.merchant_index import (
    MerchantIndex, activate_index, corroborate_branch, create_index, rollback_index,
)
from money.retrieval_eval import retrieval_metrics


def merchant(source_id, name, country, *, names=None, brand=None, category=''):
    return {
        'source_id': source_id,
        'feature_version': 1,
        'canonical_name': name,
        'names_json': json.dumps(names or {'primary': name}, ensure_ascii=False),
        'brand_json': json.dumps(brand or {}, ensure_ascii=False),
        'brand_wikidata': (brand or {}).get('wikidata', ''),
        'country': country,
        'address_freeform': '',
        'locality': 'Toronto' if country == 'CA' else '札幌',
        'region': 'CA-ON' if country == 'CA' else 'JP-01',
        'postcode': '',
        'basic_category': category,
        'taxonomy_json': '{}',
        'confidence': .9,
        'operating_status': 'open',
        'sources_json': '[{"dataset":"fixture"}]',
    }


class MerchantIndexTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def build(self, name='index.sqlite', rows=None, version='fixture-v1'):
        path = self.folder / name
        create_index(path, rows or [
            merchant('ca-loblaw', 'Loblaws', 'CA',
                     names={'primary': 'Loblaws', 'rules': [{'value': 'Loblaw'}]},
                     brand={'wikidata': 'Q1', 'names': {'primary': 'Loblaw Companies'}}),
            merchant('jp-seico', 'セイコーマート', 'JP',
                     names={'primary': 'セイコーマート', 'common': 'Seicomart'}),
        ], {'overture_release': version})
        return path

    def test_exact_alias_and_japanese_trigram_search(self):
        path = self.build()
        with MerchantIndex(path) as index:
            self.assertEqual(index.exact('LOBLAWS', 'CA')[0]['id'], 'overture:ca-loblaw')
            self.assertEqual(index.exact('Loblaw Companies', 'CA')[0]['brand_id'], 'Q1')
            result = index.substring('イコー', 'JP')
            self.assertEqual(result[0]['canonical_name'], 'セイコーマート')
            self.assertEqual(index.substring('lo', 'CA'), [])
            self.assertEqual(index.metadata()['overture_release'], 'fixture-v1')

    def test_optional_branch_crosscheck_uses_only_source_brand_and_location_evidence(self):
        path = self.build('branch-fixture.sqlite', [
            merchant('base', 'Marugame Seimen', 'JP',
                     names={'primary': 'marugameseimen'},
                     brand={'wikidata': 'Q-MARUGAME'}),
            merchant('branch', 'Marugame Seimen Meijiyasud', 'JP',
                     names={'primary': 'marugameseimen meijiyasud'},
                     brand={'wikidata': 'Q-MARUGAME'}),
            merchant('other-ca', 'Fictional Toronto Shop', 'CA',
                     brand={'wikidata': 'Q-OTHER'}),
        ])
        self.assertEqual(corroborate_branch(
            path, 'marugameseimen', 'marugameseimen meijiyasud', '札幌', 'JP'
        )['status'], 'corroborated')
        self.assertEqual(corroborate_branch(
            path, 'marugameseimen', 'marugameseimen meijiyasud', 'Toronto', 'JP'
        )['status'], 'conflict')
        competing = self.build('competing-brand-fixture.sqlite', [
            merchant('anchor', 'Marugame Seimen', 'JP',
                     names={'primary': 'marugameseimen'},
                     brand={'wikidata': 'Q-MARUGAME'}),
            merchant('branch', 'Marugame Branch', 'JP',
                     names={'primary': 'marugameseimen branch'},
                     brand={'wikidata': 'Q-OTHER'}),
            merchant('ca', 'Fictional Toronto Shop', 'CA'),
        ])
        self.assertEqual(corroborate_branch(
            competing, 'marugameseimen', 'marugameseimen branch', '', 'JP'
        )['status'], 'conflict')
        self.assertEqual(corroborate_branch(
            self.folder / 'missing.sqlite', 'x', 'x y'
        )['status'], 'unavailable')

    def test_branch_crosscheck_accepts_multiple_branches_of_one_brand_and_uses_location_cue(self):
        rows = [
            merchant('anchor-a', 'Marugame Seimen Sapporo', 'JP',
                     names={'primary': 'marugameseimen'}, brand={'wikidata': 'Q-MARUGAME'}),
            merchant('anchor-b', 'Marugame Seimen Tokyo', 'JP',
                     names={'primary': 'marugameseimen'}, brand={'wikidata': 'Q-MARUGAME'}),
            merchant('branch-sapporo', 'Marugame Meijiyasud Sapporo', 'JP',
                     names={'primary': 'marugameseimen meijiyasud'},
                     brand={'wikidata': 'Q-MARUGAME'}),
            merchant('branch-tokyo', 'Marugame Meijiyasud Tokyo', 'JP',
                     names={'primary': 'marugameseimen meijiyasud'},
                     brand={'wikidata': 'Q-MARUGAME'}),
            merchant('ca-unrelated', 'Fictional Toronto Shop', 'CA',
                     brand={'wikidata': 'Q-FICTIONAL-CA'}),
        ]
        rows[0]['locality'] = rows[2]['locality'] = 'Sapporo'
        rows[1]['locality'] = rows[3]['locality'] = 'Tokyo'
        path = self.build('multi-branch-fixture.sqlite', rows)
        no_cue = corroborate_branch(
            path, 'marugameseimen', 'marugameseimen meijiyasud', '', 'JP')
        self.assertEqual(no_cue['status'], 'corroborated')
        self.assertEqual(no_cue['method'], 'source_brand_relationship')
        selected = corroborate_branch(
            path, 'marugameseimen', 'marugameseimen meijiyasud', 'Sapporo', 'JP')
        self.assertEqual(selected['status'], 'corroborated')
        self.assertEqual(selected['locality'], 'Sapporo')
        self.assertEqual(selected['branch_id'], 'overture:branch-sapporo')
        conflict = corroborate_branch(
            path, 'marugameseimen', 'marugameseimen meijiyasud', 'Osaka', 'JP')
        self.assertEqual(conflict['status'], 'conflict')

    def test_branch_crosscheck_abstains_on_truncated_exact_results(self):
        rows = [
            merchant(f'anchor-{i}', 'Marugame Seimen', 'JP',
                     names={'primary': 'marugameseimen'},
                     brand={'wikidata': 'Q-MARUGAME'})
            for i in range(6)
        ]
        rows += [merchant('branch', 'Marugame Branch', 'JP',
                          names={'primary': 'marugameseimen branch'},
                          brand={'wikidata': 'Q-MARUGAME'}),
                 merchant('ca-unrelated', 'Fictional Toronto Shop', 'CA',
                          brand={'wikidata': 'Q-FICTIONAL-CA'})]
        path = self.build('truncated-branch-fixture.sqlite', rows)
        evidence = corroborate_branch(
            path, 'marugameseimen', 'marugameseimen branch', 'Sapporo', 'JP')
        self.assertEqual(evidence['status'], 'ambiguous')
        self.assertEqual(evidence['method'], 'exact_results_truncated')

    def test_alias_triggers_keep_fts_synchronized(self):
        path = self.build()
        db = sqlite3.connect(path)
        merchant_id = 'overture:ca-loblaw'
        with db:
            alias_id = db.execute('''INSERT INTO merchant_aliases(
                merchant_id,alias,normalized_alias,alias_type) VALUES(?,?,?,?)''',
                (merchant_id, 'Fresh Market', 'fresh market', 'test')).lastrowid
        db.close()
        with MerchantIndex(path) as index:
            self.assertEqual(index.substring('fresh', 'CA')[0]['id'], merchant_id)
        db = sqlite3.connect(path)
        with db:
            db.execute('DELETE FROM merchant_aliases WHERE id=?', (alias_id,))
        db.close()
        with MerchantIndex(path) as index:
            self.assertEqual(index.substring('fresh', 'CA'), [])

    def test_atomic_refresh_rollback_and_separate_user_data(self):
        active = self.build('active.sqlite', version='release-one')
        ledger_path = self.folder / 'ledger.sqlite'
        ledger = Ledger(ledger_path)
        source = 'Date,Description,Amount\n2026-01-01,Fictional Corner shop,-12.34\n'
        preview = ledger.preview(source, 'fictional-card', {})
        ledger.commit(preview['token'], [0])
        row = ledger.transactions()[0]
        ledger.update(row['id'], {
            'kind': 'expense', 'category': 'Dining', 'irregular': False, 'group_name': ''})
        original_imports = [tuple(row) for row in ledger.db.execute(
            'SELECT * FROM imports ORDER BY id')]
        original_transactions = [tuple(row) for row in ledger.db.execute(
            'SELECT * FROM transactions ORDER BY id')]
        original_decisions = [tuple(row) for row in ledger.db.execute(
            'SELECT * FROM classification_decisions ORDER BY transaction_id')]
        with ledger.db:
            user_id = ledger.db.execute(
                "INSERT INTO user_merchants(canonical_name,country) VALUES('Corner shop','CA')"
            ).lastrowid
            ledger.db.execute('''INSERT INTO merchant_rules(
                match_kind,match_value,merchant_source,merchant_id,normalization_version
            ) VALUES('merchant','corner shop','user',?,'merchant-v1')''', (str(user_id),))
        ledger.db.close()

        staging = self.build('staging.sqlite', rows=[
            merchant('ca-new', 'FreshCo', 'CA'), merchant('jp-new', 'マツモトキヨシ', 'JP'),
        ], version='release-two')
        previous = activate_index(staging, active)
        self.assertTrue(previous.exists())
        with MerchantIndex(active) as index:
            self.assertEqual(index.metadata()['overture_release'], 'release-two')
        rollback_index(active)
        with MerchantIndex(active) as index:
            self.assertEqual(index.metadata()['overture_release'], 'release-one')

        ledger = Ledger(ledger_path)
        self.assertEqual(ledger.db.execute('SELECT canonical_name FROM user_merchants').fetchone()[0],
                         'Corner shop')
        self.assertEqual(ledger.db.execute('SELECT count(*) FROM merchant_rules').fetchone()[0], 1)
        self.assertEqual([tuple(row) for row in ledger.db.execute(
            'SELECT * FROM imports ORDER BY id')], original_imports)
        self.assertEqual([tuple(row) for row in ledger.db.execute(
            'SELECT * FROM transactions ORDER BY id')], original_transactions)
        self.assertEqual([tuple(row) for row in ledger.db.execute(
            'SELECT * FROM classification_decisions ORDER BY transaction_id')], original_decisions)
        self.assertEqual(ledger.transactions()[0]['amount_cents'], -1234)
        ledger.db.close()

    def test_invalid_staging_does_not_replace_active(self):
        active = self.build('active.sqlite', version='release-one')
        invalid = self.folder / 'invalid.sqlite'
        sqlite3.connect(invalid).close()
        with self.assertRaises(sqlite3.Error):
            activate_index(invalid, active)
        with MerchantIndex(active) as index:
            self.assertEqual(index.metadata()['overture_release'], 'release-one')

    def test_bounded_candidate_retrieval_ranks_exact_before_fuzzy_and_filters_country(self):
        path = self.build()
        with MerchantIndex(path) as index:
            candidates = index.candidates('Loblaw', limit=2)
            self.assertEqual(candidates[0]['id'], 'overture:ca-loblaw')
            self.assertTrue(candidates[0]['retrieval_features']['exact'])
            fuzzy = index.candidates('Loblwas', country='CA', limit=2)
            self.assertEqual(fuzzy[0]['id'], 'overture:ca-loblaw')
            self.assertGreater(fuzzy[0]['retrieval_features']['fuzzy_similarity'], .8)
            self.assertEqual(index.candidates('イコー', 'JP')[0]['country'], 'JP')
            self.assertEqual(index.candidates('イコー', 'CA'), [])
            for invalid in (0, 51, True):
                with self.assertRaises(ValueError):
                    index.candidates('Loblaws', limit=invalid)

    def test_public_search_validates_limits_country_and_query_size(self):
        with MerchantIndex(self.build()) as index:
            for search in (index.exact, index.substring):
                with self.assertRaises(ValueError):
                    search('Loblaws', limit=-1)
                with self.assertRaises(ValueError):
                    search('Loblaws', country='US')
                with self.assertRaises(ValueError):
                    search('x' * 4097)

    def test_public_search_limits_count_merchants_not_duplicate_aliases(self):
        row = merchant('many', 'Common Market', 'CA', names={
            'primary': 'Common Market',
            'common': {'a': 'Common Market', 'b': 'Common Market'},
        })
        other = merchant('other', 'Common Market', 'CA')
        with MerchantIndex(self.build(rows=[
            row, other, merchant('jp', 'JP Shop', 'JP'),
        ])) as index:
            for results in (index.exact('Common Market', 'CA', 1),
                            index.substring('Common Market', 'CA', 1)):
                self.assertEqual(len(results), 1)
                self.assertEqual(results[0]['id'], 'overture:many')

    def test_repeated_searches_are_stable_at_tied_cutoffs(self):
        rows = [
            merchant(f'ca-{number}', 'Same Store', 'CA')
            for number in range(4)
        ] + [merchant('jp', 'JP Store', 'JP')]
        with MerchantIndex(self.build(rows=rows)) as index:
            for search in (index.exact, index.substring):
                first = [row['id'] for row in search('Same Store', 'CA', 2)]
                self.assertEqual(first, ['overture:ca-0', 'overture:ca-1'])
                self.assertEqual(
                    [row['id'] for row in search('Same Store', 'CA', 2)], first
                )

    def test_fuzzy_winner_reports_the_alias_and_variant_that_scored_best(self):
        row = merchant('multi', 'Unrelated Name', 'CA', names={
            'primary': 'Unrelated Name',
            'common': {'a': 'Alphabeta Store', 'b': 'Alphabeta Shop'},
        })
        with MerchantIndex(self.build(rows=[row, merchant('jp', 'JP Store', 'JP')])) as index:
            result = index.candidates('Alphabeta Stor', country='CA')[0]
            features = result['retrieval_features']
            self.assertEqual(features['fuzzy_similarity'],
                             __import__('difflib').SequenceMatcher(
                                 None, features['matched_variant'], result['normalized_alias']
                             ).ratio())
            self.assertEqual(result['alias'], 'Alphabeta Store')

    def test_profile_specific_normalization_and_duplicate_alias_topk(self):
        with MerchantIndex(self.build()) as index:
            unprofiled = index.candidates('POS Purchase: Loblaws', 'CA')[0]
            self.assertFalse(unprofiled['retrieval_features']['exact'])
            self.assertEqual(index.candidates(
                'POS Purchase: Loblaws', 'CA',
                source_profile='scotiabank-ca-csv-v1',
            )[0]['id'], 'overture:ca-loblaw')
            self.assertEqual(len(index.candidates('Loblaw', 'CA', limit=1)), 1)

    def test_retrieval_metrics_report_recall_mrr_and_candidate_misses_by_country(self):
        examples = [
            {'description': 'Loblaws', 'merchant_id': 'overture:ca-loblaw', 'country': 'CA'},
            {'description': 'Unknown', 'merchant_id': 'overture:missing', 'country': 'CA'},
            {'description': 'セイコーマート', 'merchant_id': 'overture:jp-seico', 'country': 'JP'},
        ]
        def retrieve(description, country, limit):
            return self.index.candidates(description, country, limit)
        path = self.build()
        with MerchantIndex(path) as self.index:
            metrics = retrieval_metrics(examples, retrieve)
        self.assertEqual(metrics['CA']['sample_size'], 2)
        self.assertEqual(metrics['CA']['recall_at']['1'], .5)
        self.assertEqual(metrics['CA']['candidate_misses'], 1)
        self.assertEqual(metrics['JP']['mean_reciprocal_rank'], 1.0)


if __name__ == '__main__':
    unittest.main()
