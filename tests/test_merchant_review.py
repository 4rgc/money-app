import csv
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from money.merchant_eval_prep import REVIEW_FIELDS, _read_review, finalize
from money.merchant_index import MerchantIndex, create_index
from money.merchant_review import MerchantReview, ReviewConflict
from money.retrieval_eval import retrieval_metrics


def write_labels(path, rows):
    with path.open('w', encoding='utf-8', newline='') as target:
        writer = csv.DictWriter(target, fieldnames=REVIEW_FIELDS)
        writer.writeheader()
        writer.writerows(rows)


def label(evidence, country='CA', description='Cafe Example', location='Downtown',
          merchant_id='', merchant_group_id='', status='pending'):
    return dict(evidence_id=evidence, country=country, description=description,
                location=location, source_file='fiction.csv', source_row=str(evidence),
                merchant_id=merchant_id, merchant_group_id=merchant_group_id,
                label_status=status, category='', category_status='pending')


class MerchantReviewTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.labels = self.root / 'labels.csv'
        self.db = self.root / 'review.sqlite'

    def tearDown(self):
        self.temp.cleanup()

    def workspace(self, rows, index=None):
        write_labels(self.labels, rows)
        return MerchantReview(self.db, self.labels, index)

    def test_groups_exact_normalized_full_description_location_and_country(self):
        review = self.workspace([
            label('a'), label('b', description='  CAFE   EXAMPLE '),
            label('c', location='Uptown'), label('d', country='JP')])
        page = review.groups(status='all')
        self.assertEqual(page['total'], 3)
        self.assertEqual(sorted(g['occurrences'] for g in page['groups']), [1, 1, 2])
        self.assertEqual(len(page['groups'][0]['evidence']), page['groups'][0]['occurrences'])
        review.close()

    def test_missing_index_manual_confirmation_and_reopen_export(self):
        review = self.workspace([label('a'), label('b')])
        group = review.groups()['groups'][0]
        self.assertFalse(review.info()['index_status']['available'])
        self.assertEqual(review.options(group['id'])['candidates'], [])
        result = review.decide(group['id'], 0, 'missing_merchant',
                               merchant_name='Fictional Cafe')
        self.assertEqual(result['status'], 'uncertain')
        self.assertEqual(result['reason'], 'known_merchant_unlinked')
        self.assertEqual(result['merchant_id'], '')
        review.close()
        review = MerchantReview(self.db, self.labels)
        exported = self.root / 'export.csv'
        exported.write_text(review.export_csv(), encoding='utf-8', newline='')
        rows = _read_review(exported)
        self.assertEqual([r['label_status'] for r in rows], ['pending', 'pending'])
        self.assertEqual({r['merchant_id'] for r in rows}, {''})
        self.assertEqual(review.groups(status='uncertain')['groups'][0]['merchant_name'],
                         'Fictional Cafe')
        self.assertEqual(review.info()['known_unlinked'], {'groups': 1, 'evidence': 2})
        self.assertTrue(all(r['category_status'] == 'pending' for r in rows))
        review.close()

    def test_uncertain_is_not_gold_and_revision_conflicts(self):
        review = self.workspace([label('a')])
        group = review.groups()['groups'][0]
        self.assertEqual(review.decide(group['id'], 0, 'uncertain')['revision'], 1)
        with self.assertRaises(ValueError):
            review.decide(group['id'], 0, 'missing_merchant', merchant_name='Cafe')
        row = _read_review(self._write_export(review))[0]
        self.assertEqual(row['label_status'], 'pending')
        review.close()

    def _write_export(self, review):
        path = self.root / 'pending.csv'
        path.write_text(review.export_csv(), encoding='utf-8', newline='')
        return path

    def test_existing_confirmed_labels_preserved_and_conflicts_rejected(self):
        review = self.workspace([label('a', merchant_id='m1', merchant_group_id='g1',
                                       status='confirmed')])
        self.assertEqual(review.groups(status='all')['groups'][0]['status'], 'confirmed')
        review.close()
        self.db.unlink()
        with self.assertRaises(ValueError):
            self.workspace([label('a', merchant_id='m1', merchant_group_id='g1',
                                  status='confirmed'),
                            label('b', merchant_id='m2', merchant_group_id='g2',
                                  status='confirmed')])

    def test_source_fingerprint_and_unknown_database_refuse_without_rewrite(self):
        review = self.workspace([label('a')])
        review.close()
        with self.labels.open('a', encoding='utf-8') as source:
            source.write('\n')
        with self.assertRaises(ValueError):
            MerchantReview(self.db, self.labels)
        unknown = self.root / 'unknown.sqlite'
        import sqlite3
        db = sqlite3.connect(unknown)
        db.execute('CREATE TABLE unrelated(value TEXT)')
        db.execute("INSERT INTO unrelated VALUES('keep')")
        db.commit()
        db.close()
        before = unknown.read_bytes()
        with self.assertRaises(ValueError):
            MerchantReview(unknown, self.labels)
        self.assertEqual(unknown.read_bytes(), before)

    def test_unknown_merchant_name_is_not_confirmable(self):
        review = self.workspace([label('a')])
        group = review.groups()['groups'][0]
        with self.assertRaises(ValueError):
            review.decide(group['id'], 0, 'missing_merchant', merchant_name=' ')
        self.assertEqual(review.groups()['groups'][0]['status'], 'pending')
        review.close()

    def build_index(self, filename, name='Fictional Cafe'):
        def merchant(sid, merchant_name, country):
            return {'source_id': sid, 'feature_version': 1, 'canonical_name': merchant_name,
                    'names_json': json.dumps({'primary': 'Cafe Example' if country == 'CA'
                                               else 'JP Fictional'}, ensure_ascii=False),
                    'brand_json': '{}', 'brand_wikidata': '', 'country': country,
                    'address_freeform': '1 Fictional Rd', 'locality': 'Toronto' if country == 'CA' else '札幌',
                    'region': '', 'postcode': '', 'basic_category': '', 'taxonomy_json': '{}',
                    'confidence': .8, 'operating_status': 'open', 'sources_json': '[]'}
        path = self.root / filename
        create_index(path, [merchant('fixture-1', name, 'CA'),
                            merchant('fixture-2', 'JP Fictional', 'JP')],
                     {'overture_release': 'same-fixture'})
        return path

    def test_confirm_candidate_and_manual_search_outside_original_top_k(self):
        original = 'Cafe Example bank terminal 51'

        def merchant(sid, canonical, alias='', country='CA'):
            names = {'primary': alias or canonical}
            return {'source_id': sid, 'feature_version': 1, 'canonical_name': canonical,
                    'names_json': json.dumps(names, ensure_ascii=False), 'brand_json': '{}',
                    'brand_wikidata': '', 'country': country, 'address_freeform': '',
                    'locality': 'Fictional City', 'region': '', 'postcode': '',
                    'basic_category': '', 'taxonomy_json': '{}', 'confidence': .8,
                    'operating_status': 'open', 'sources_json': '[]'}
        index_path = self.root / 'index.sqlite'
        rows = [merchant(f'decoy-{i:02d}', f'Decoy {i}', original) for i in range(12)]
        rows.extend((merchant('zz-real', 'Fictional Market', original),
                     merchant('jp-fixture', 'JP Fictional', 'JP Fictional', 'JP')))
        create_index(index_path, rows, {'overture_release': 'top-k-fixture'})
        review = self.workspace([label('a', description=original)], index_path)
        group = review.groups()['groups'][0]
        initial = review.options(group['id'])
        candidate_ids = [c['id'] for c in initial['candidates']]
        self.assertEqual(len(candidate_ids), 10)
        self.assertNotIn('overture:zz-real', candidate_ids)
        searched = review.options(group['id'], search='Fictional Market')
        self.assertEqual([c['id'] for c in searched['candidates']], ['overture:zz-real'])
        decision = review.decide(group['id'], 0, 'confirm_candidate',
                                 candidate_id='overture:zz-real',
                                 snapshot=searched['snapshot'], search='Fictional Market')
        self.assertEqual(decision['merchant_id'], 'overture:zz-real')
        exported = self.root / 'manual-link.csv'
        exported.write_text(review.export_csv(), encoding='utf-8', newline='')
        gold = _read_review(exported)[0]
        self.assertEqual(gold['description'], original)
        self.assertEqual(gold['merchant_id'], 'overture:zz-real')
        def retrieve(description, country, limit):
            with MerchantIndex(index_path) as index:
                return index.candidates(description, country, limit)
        metrics = retrieval_metrics([gold], retrieve)
        self.assertEqual(metrics['CA']['candidate_misses'], 1)
        self.assertEqual(metrics['CA']['recall_at']['10'], 0.0)
        self.assertEqual(review.info()['merchant_groups'][0]['display_name'], 'Fictional Market — Fictional City')
        review.close()

    def test_invented_id_and_changed_index_identity_are_rejected(self):
        first = self.build_index('first.sqlite', 'First Cafe')
        second = self.build_index('second.sqlite', 'Second Cafe')
        review = self.workspace([label('a')], first)
        group = review.groups()['groups'][0]
        options = review.options(group['id'])
        with self.assertRaises(ValueError):
            review.decide(group['id'], 0, 'confirm_candidate', candidate_id='invented',
                          snapshot=options['snapshot'])
        review.index_path = second
        with self.assertRaises(ReviewConflict):
            review.decide(group['id'], 0, 'confirm_candidate',
                          candidate_id=options['candidates'][0]['id'],
                          snapshot=options['snapshot'])
        review.close()

    def test_snapshot_binds_matched_alias_and_source_business_type(self):
        def make_index(filename, alias, business_type):
            def row(sid, name, country, names, category):
                return {'source_id': sid, 'feature_version': 1, 'canonical_name': name,
                        'names_json': json.dumps(names, ensure_ascii=False), 'brand_json': '{}',
                        'brand_wikidata': '', 'country': country, 'address_freeform': '',
                        'locality': '札幌' if country == 'JP' else 'Toronto',
                        'region': '', 'postcode': '', 'basic_category': category,
                        'taxonomy_json': '{}', 'confidence': .8, 'operating_status': 'open',
                        'sources_json': '[]'}
            path = self.root / filename
            create_index(path, [
                row('jp-shop', '架空店', 'JP',
                    {'primary': '架空店', 'common': alias}, business_type),
                row('ca-shop', 'CA Fixture', 'CA', {'primary': 'CA Fixture'}, 'retail'),
            ], {'overture_release': 'same-release'})
            return path

        first = make_index('alias-one.sqlite', 'Cafe Example', 'food_and_drink')
        second = make_index('alias-two.sqlite', 'Cafe Example Shop', 'retail')
        review = self.workspace([label('a', country='JP', description='Cafe Example')], first)
        group = review.groups()['groups'][0]
        before = review.options(group['id'])
        candidate = before['candidates'][0]
        self.assertEqual(candidate['id'], 'overture:jp-shop')
        self.assertEqual(candidate['alias'], 'Cafe Example')
        self.assertEqual(candidate['basic_category'], 'food_and_drink')
        review.index_path = second
        after = review.options(group['id'])
        refreshed = after['candidates'][0]
        self.assertEqual(refreshed['id'], candidate['id'])
        self.assertNotEqual(refreshed['alias'], candidate['alias'])
        self.assertNotEqual(refreshed['basic_category'], candidate['basic_category'])
        with self.assertRaises(ReviewConflict):
            review.decide(group['id'], 0, 'confirm_candidate',
                          candidate_id=candidate['id'], snapshot=before['snapshot'])
        self.assertEqual(review.groups(status='all')['groups'][0]['revision'], 0)
        review.close()

    def test_candidate_confirmation_rejects_unknown_group_without_mutating_gold(self):
        review = self.workspace([label('a')], self.build_index('group-check.sqlite'))
        group = review.groups()['groups'][0]
        options = review.options(group['id'])
        with self.assertRaises(ValueError):
            review.decide(group['id'], 0, 'confirm_candidate',
                          candidate_id=options['candidates'][0]['id'],
                          snapshot=options['snapshot'],
                          merchant_group_id='not-an-existing-group')
        unchanged = review.groups()['groups'][0]
        self.assertEqual(unchanged['revision'], 0)
        self.assertEqual(unchanged['confirmed_occurrences'], 0)
        self.assertEqual(_read_review(self._write_export(review))[0]['label_status'], 'pending')
        review.close()

    def test_replacing_existing_gold_requires_explicit_acknowledgement(self):
        review = self.workspace([label('a', merchant_id='source:trusted',
                                        merchant_group_id='source:group', status='confirmed')],
                                self.build_index('ack-index.sqlite'))
        group = review.groups(status='all')['groups'][0]
        options = review.options(group['id'])
        attempts = [
            lambda: review.decide(group['id'], 0, 'uncertain'),
            lambda: review.decide(group['id'], 0, 'missing_merchant',
                                  merchant_name='Fictional Cafe'),
            lambda: review.decide(group['id'], 0, 'confirm_candidate',
                                  candidate_id=options['candidates'][0]['id'],
                                  snapshot=options['snapshot']),
        ]
        for attempt in attempts:
            with self.assertRaisesRegex(ValueError, 'acknowledge replacing'):
                attempt()
            current = review.groups(status='all')['groups'][0]
            self.assertEqual(current['revision'], 0)
            self.assertEqual(current['confirmed_occurrences'], 1)
            row = _read_review(self._write_export(review))[0]
            self.assertEqual(row['label_status'], 'confirmed')
            self.assertEqual(row['merchant_id'], 'source:trusted')
        replaced = review.decide(group['id'], 0, 'confirm_candidate',
                                 candidate_id=options['candidates'][0]['id'],
                                 snapshot=options['snapshot'], acknowledge_replacement=True)
        self.assertEqual(replaced['status'], 'confirmed')
        self.assertNotEqual(replaced['merchant_id'], 'source:trusted')
        review.close()

    def test_invalid_index_degrades_and_revision_is_atomic_between_instances(self):
        invalid = self.root / 'invalid-index.sqlite'
        sqlite3.connect(invalid).close()
        review = self.workspace([label('a')], invalid)
        second = MerchantReview(self.db, self.labels, invalid)
        group = review.groups()['groups'][0]
        self.assertFalse(review.info()['index_status']['available'])
        review.decide(group['id'], 0, 'uncertain')
        with self.assertRaises(ReviewConflict):
            second.decide(group['id'], 0, 'missing_merchant', merchant_name='Cafe')
        review.close()
        second.close()

    def test_confirm_then_uncertain_withdraws_gold(self):
        review = self.workspace([label('a')])
        group = review.groups()['groups'][0]
        confirmed = review.decide(group['id'], 0, 'missing_merchant', merchant_name='Fictional Cafe')
        review.decide(group['id'], confirmed['revision'], 'uncertain')
        exported = self.root / 'withdrawn.csv'
        exported.write_text(review.export_csv(), encoding='utf-8', newline='')
        self.assertEqual(_read_review(exported)[0]['label_status'], 'pending')
        review.close()

    def test_mixed_prelabelled_group_preserves_row_identity_and_original_text(self):
        rows = [label('a', description='Cafe Example', status='confirmed',
                      merchant_id='source:one', merchant_group_id='human:one'),
                label('b', description='  CAFE   EXAMPLE ', status='pending')]
        review = self.workspace(rows)
        group = review.groups(status='all')['groups'][0]
        self.assertEqual(group['status'], 'pending')
        output = self.root / 'mixed.csv'
        output.write_text(review.export_csv(), encoding='utf-8', newline='')
        exported = {r['evidence_id']: r for r in _read_review(output)}
        self.assertEqual(exported['a']['description'], 'Cafe Example')
        self.assertEqual(exported['b']['description'], '  CAFE   EXAMPLE ')
        self.assertEqual(exported['a']['merchant_id'], 'source:one')
        self.assertEqual(exported['b']['label_status'], 'pending')
        review.close()

    def test_human_missing_identity_can_be_reused(self):
        review = self.workspace([label('a', location='One'), label('b', location='Two')])
        groups = review.groups()['groups']
        first = review.decide(groups[0]['id'], 0, 'missing_merchant',
                              merchant_name='Same Fictional Shop')
        second = review.decide(groups[1]['id'], 0, 'missing_merchant',
                               merchant_group_id=first['merchant_group_id'])
        self.assertEqual(second['merchant_id'], first['merchant_id'])
        output = self.root / 'reused.csv'
        output.write_text(review.export_csv(), encoding='utf-8', newline='')
        finalized = self.root / 'finalized'
        manifest = finalize(output, finalized)
        self.assertEqual(manifest['confirmed_examples'], 0)
        persisted_group_ids = {row['merchant_group_id'] for row in
                               review.db.execute('SELECT merchant_group_id FROM groups')}
        self.assertEqual(persisted_group_ids, {first['merchant_group_id']})
        review.close()

    def test_failed_initialization_rolls_back_and_can_retry(self):
        rows = [label('a', merchant_id='one', merchant_group_id='group-one',
                      status='confirmed'),
                label('b', merchant_id='two', merchant_group_id='group-two',
                      status='confirmed')]
        with self.assertRaises(ValueError):
            self.workspace(rows)
        write_labels(self.labels, [label('a')])
        review = MerchantReview(self.db, self.labels)
        self.assertEqual(review.groups()['total'], 1)
        review.close()

    def test_country_counts_balanced_order_and_selected_display_names(self):
        review = self.workspace([
            label('ca-1', description='Cafe One'),
            label('ca-2', description='Cafe Two'),
            label('jp-1', country='JP', description='JP Shop'),
            label('jp-2', country='JP', description='JP Store', location='Other'),
        ])
        first_page = review.groups(status='all', offset=0, limit=3)
        second_page = review.groups(status='all', offset=3, limit=3)
        self.assertEqual([g['country'] for g in first_page['groups']], ['CA', 'JP', 'CA'])
        self.assertEqual(second_page['groups'][0]['country'], 'JP')
        counts = review.info()['country_counts']
        self.assertEqual(counts['CA']['groups']['pending'], 2)
        self.assertEqual(counts['CA']['evidence']['pending'], 2)
        group = next(g for g in review.groups(country='CA')['groups']
                     if g['description'] == 'Cafe One')
        chosen = review.decide(group['id'], 0, 'missing_merchant',
                               merchant_name='Fictional Cafe')
        summary = next(g for g in review.groups(country='CA', status='uncertain')['groups']
                       if g['id'] == group['id'])
        self.assertEqual(summary['merchant_name'], 'Fictional Cafe')
        self.assertEqual(summary['merchant_group_display_name'], 'Fictional Cafe')
        review.close()

    def test_long_source_description_reports_unavailable_lookup_safely(self):
        index = self.build_index('index.sqlite')
        review = self.workspace([label('a', description='X' * 2500)], index)
        group = review.groups()['groups'][0]
        options = review.options(group['id'])
        self.assertEqual(options['candidates'], [])
        self.assertEqual(options['index_status']['reason'], 'query_too_long')
        review.close()

    def test_imported_confirmation_can_be_withdrawn_and_counts_follow_export(self):
        review = self.workspace([label('a', merchant_id='source:merchant',
                                        merchant_group_id='source:group',
                                        status='confirmed')])
        group = review.groups(status='all')['groups'][0]
        self.assertEqual(review.info()['evidence_counts']['confirmed'], 1)
        review.decide(group['id'], 0, 'uncertain', acknowledge_replacement=True)
        output = self.root / 'withdrawn-import.csv'
        output.write_text(review.export_csv(), encoding='utf-8', newline='')
        self.assertEqual(_read_review(output)[0]['label_status'], 'pending')
        self.assertEqual(review.info()['evidence_counts']['confirmed'], 0)
        self.assertEqual(review.info()['evidence_counts']['pending'], 1)
        withdrawn = review.groups(status='uncertain')['groups'][0]
        self.assertEqual(withdrawn['confirmed_occurrences'], 0)
        review.close()

    def test_mixed_conflicting_source_gold_is_rejected(self):
        with self.assertRaises(ValueError):
            self.workspace([
                label('a', merchant_id='source:one', merchant_group_id='group:one',
                      status='confirmed'),
                label('b', merchant_id='source:two', merchant_group_id='group:two',
                      status='confirmed'),
                label('c', status='pending')])

    def test_prelabelled_synthetic_missing_id_is_rejected_visibly(self):
        with self.assertRaisesRegex(ValueError, 'synthetic'):
            self.workspace([label('a', merchant_id='missing:fixture',
                                  merchant_group_id='known:fixture', status='confirmed')])
        self.assertFalse(self.db.exists())

    def test_missing_choice_in_public_brand_group_never_reuses_public_branch(self):
        def row(source_id, name, country, brand=''):
            return {'source_id': source_id, 'feature_version': 1, 'canonical_name': name,
                    'names_json': json.dumps({'primary': 'Cafe Example'}, ensure_ascii=False),
                    'brand_json': '{}', 'brand_wikidata': brand, 'country': country,
                    'address_freeform': '', 'locality': source_id, 'region': '',
                    'postcode': '', 'basic_category': '', 'taxonomy_json': '{}',
                    'confidence': .8, 'operating_status': 'open', 'sources_json': '[]'}
        index = self.root / 'branches.sqlite'
        create_index(index, [row('branch-1', 'Cafe One', 'CA', 'Qfixture'),
                             row('branch-2', 'Cafe Two', 'CA', 'Qfixture'),
                             row('jp', 'JP Shop', 'JP')],
                     {'overture_release': 'branch-fixture'})
        review = self.workspace([label('a', description='Cafe Example', location='One'),
                                 label('b', description='Cafe Example', location='Two')], index)
        groups = review.groups()
        first = next(g for g in groups['groups'] if g['location'] == 'One')
        second = next(g for g in groups['groups'] if g['location'] == 'Two')
        options = review.options(first['id'])
        confirmed = review.decide(first['id'], 0, 'confirm_candidate',
                                  candidate_id=options['candidates'][0]['id'],
                                  snapshot=options['snapshot'])
        self.assertEqual(confirmed['merchant_group_id'], 'Qfixture')
        missing = review.decide(second['id'], 0, 'missing_merchant',
                                merchant_name='Fictional branch not in index',
                                merchant_group_id='Qfixture')
        self.assertEqual(missing['merchant_id'], '')
        self.assertEqual(missing['status'], 'uncertain')
        self.assertNotEqual(missing['merchant_id'], 'overture:branch-1')
        review.close()

    def test_unlinked_name_can_later_be_linked_to_manual_public_candidate(self):
        index = self.build_index('linkable.sqlite')
        review = self.workspace([label('a')], index)
        group = review.groups()['groups'][0]
        saved = review.decide(group['id'], 0, 'missing_merchant',
                              merchant_name='Fictional Cafe')
        self.assertEqual(review.export_csv().count('confirmed'), 0)
        options = review.options(group['id'], search='Cafe Example')
        linked = review.decide(group['id'], saved['revision'], 'confirm_candidate',
                               candidate_id=options['candidates'][0]['id'],
                               snapshot=options['snapshot'], search='Cafe Example',
                               merchant_group_id=saved['merchant_group_id'])
        self.assertEqual(linked['merchant_id'], 'overture:fixture-1')
        output = self.root / 'linked.csv'
        output.write_text(review.export_csv(), encoding='utf-8', newline='')
        row = _read_review(output)[0]
        self.assertEqual(row['label_status'], 'confirmed')
        self.assertEqual(row['merchant_id'], 'overture:fixture-1')
        review.close()

    def test_failed_index_validation_closes_open_handle(self):
        class BrokenIndex:
            def __init__(self, _):
                self.closed = False
                self.db = None

            def metadata(self):
                raise RuntimeError('fixture invalid index')

            def close(self):
                self.closed = True

        review = self.workspace([label('a')], index=self.root / 'placeholder')
        (self.root / 'placeholder').touch()
        opened = []

        def factory(path):
            instance = BrokenIndex(path)
            opened.append(instance)
            return instance

        with patch('money.merchant_review.MerchantIndex', factory):
            self.assertFalse(review.info()['index_status']['available'])
        self.assertTrue(opened[0].closed)
        review.close()


if __name__ == '__main__':
    unittest.main()
