"""Fictional regression coverage for persistent, explicit merchant learning."""
import tempfile
import time
import unittest
import hashlib
import json
from unittest.mock import patch
from pathlib import Path

from money.categorization import CATEGORIES
from money.categorization_jobs import CategorizationJobs, Conflict
from money.ledger import Ledger


class Adapter:
    model = 'fictional-learning-test'
    def __init__(self): self.calls = []
    def decide(self, evidence, *, decision):
        self.calls.append((evidence.copy(), decision))
        if decision == 'type': return {'choice': 'expense'}
        return {'scores': {**{c: (4 if c == 'Groceries' else 0) for c in CATEGORIES},
                           'insufficient': -2}}


class MerchantLearningTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'fictional.sqlite'
        self.ledger = Ledger(self.path)
        self.adapter = Adapter()

    def tearDown(self):
        self.ledger.db.close()
        self.tmp.cleanup()

    def import_text(self, description):
        day = 1 + len(self.ledger.transactions())
        source = f'Date,Description,Amount\n2026-01-{day:02d},{description},-12.00\n'
        preview = self.ledger.preview(source, 'fictional-card', {'institution': 'fictional-bank'})
        self.ledger.commit(preview['token'], [0])

    def immutable_evidence(self):
        return (
            [tuple(row) for row in self.ledger.db.execute(
                'SELECT id,source,mapping FROM imports ORDER BY id')],
            [tuple(row) for row in self.ledger.db.execute(
                'SELECT id,import_id,source_row,amount_cents FROM transactions ORDER BY id')],
        )

    def test_matching_version_reconsiders_pending_evidence_without_rewriting_confirmed_history(self):
        from money import merchant_matching

        self.import_text('Fictional Version Market')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.wait(jobs, started['id'])
        group = jobs.groups()['groups'][0]
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}],
                     learn=True)
        self.import_text('Fictional Version Market')
        original = self.immutable_evidence()
        rules = jobs.rules()['rules']
        decisions = [tuple(row) for row in self.ledger.db.execute(
            'SELECT * FROM classification_decisions ORDER BY transaction_id')]
        with patch.object(merchant_matching, 'MATCHING_VERSION', 'fictional-matching-v99'):
            self.import_text('Fictional Version Market')
            pending = max(self.ledger.transactions(), key=lambda row: row['id'])
            self.assertEqual(pending['category'], 'Uncategorized')
            self.wait(jobs, jobs.start()['id'])
            self.assertEqual(jobs.groups()['total'], 1)
            self.assertEqual(jobs.rules()['rules'], rules)
            self.assertEqual([tuple(row) for row in self.ledger.db.execute(
                'SELECT * FROM classification_decisions WHERE transaction_id!=? ORDER BY transaction_id',
                (pending['id'],))], decisions)
            current = self.immutable_evidence()
            self.assertEqual(current[0][:-1], original[0])
            self.assertEqual(current[1][:-1], original[1])
        jobs.close()

    def test_index_refresh_reconsiders_places_not_independent_category_or_confirmed_knowledge(self):
        from money.merchant_index import activate_index, create_index

        def places(path, brand):
            rows = []
            for source_id, name, country, place_brand in (
                    ('anchor', 'fictional branch market', 'JP', 'Q-FIXTURE'),
                    ('branch', 'fictional branch market sapporo', 'JP', brand),
                    ('ca', 'fictional canadian shop', 'CA', 'Q-CA')):
                rows.append({
                    'source_id': source_id, 'canonical_name': name, 'country': country,
                    'brand_wikidata': place_brand, 'names_json': json.dumps({'primary': name}),
                    'brand_json': '{}', 'address_freeform': '', 'locality': '',
                    'region': '', 'postcode': '', 'taxonomy_json': '{}',
                    'sources_json': '[]', 'feature_version': 1, 'confidence': .8,
                })
            create_index(path, rows, {'fixture': brand})

        active = self.path.parent / 'fictional-index.sqlite'
        places(active, 'Q-CONFLICT')
        self.import_text('fictional branch market')
        self.import_text('fictional branch market sapporo')
        self.import_text('Independent Grocery')
        jobs = CategorizationJobs(self.path, self.adapter, merchant_index_path=active)
        self.wait(jobs, jobs.start()['id'])
        anchor = next(g for g in jobs.groups()['groups']
                      if g['description'] == 'fictional branch market')
        jobs.approve('ledger', [{'group_id': anchor['id'], 'revision': anchor['revision'],
                                 'category': 'Dining'}], learn=True, match_scope='branches')
        independent = next(g for g in jobs.groups()['groups']
                           if g['description'] == 'Independent Grocery')
        jobs.approve('ledger', [{'group_id': independent['id'],
                                 'revision': independent['revision']}])
        pending = jobs.groups()['groups'][0]
        self.assertEqual(pending['merchant_match']['places_evidence']['status'], 'conflict')
        original = self.immutable_evidence()
        rules = jobs.rules()['rules']
        protected = [tuple(row) for row in self.ledger.db.execute(
            'SELECT * FROM classification_decisions ORDER BY transaction_id')]
        calls = len(self.adapter.calls)
        staging = self.path.parent / 'fictional-staging.sqlite'
        places(staging, 'Q-FIXTURE')
        activate_index(staging, active)
        refreshed = jobs.groups()['groups'][0]
        self.assertEqual(refreshed['merchant_match']['places_evidence']['status'], 'corroborated')
        self.assertEqual(jobs.rules()['rules'], rules)
        self.assertEqual([tuple(row) for row in self.ledger.db.execute(
            'SELECT * FROM classification_decisions ORDER BY transaction_id')], protected)
        self.wait(jobs, jobs.start()['id'])
        self.assertEqual(len(self.adapter.calls), calls)
        rows = {row['description']: row for row in self.ledger.transactions()}
        self.assertEqual(rows['fictional branch market sapporo']['category'], 'Dining')
        self.assertEqual(rows['Independent Grocery']['category'], 'Groceries')
        self.assertEqual(self.immutable_evidence(), original)
        jobs.close()

    @staticmethod
    def wait(jobs, ident):
        for _ in range(300):
            row = jobs.job(ident)
            if row['status'] != 'running':
                return row
            time.sleep(.01)
        raise AssertionError('job did not finish')

    def test_explicit_confirmation_cascades_across_pending_groups_and_survives_reopen(self):
        self.import_text('PRESTO PAYMENT')
        self.import_text('PRESTO PAYMENT #2')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups(status='all')['groups']
        self.assertEqual(len(groups), 2)
        chosen = groups[0]
        result = jobs.approve('ledger', [{'group_id': chosen['id'],
                                          'revision': chosen['revision']}], learn=True)
        self.assertEqual(result['auto_applied'], 1)
        self.assertEqual(result['auto_applied_group_ids'], [groups[1]['id']])
        rows = self.ledger.transactions()
        self.assertEqual({r['category'] for r in rows}, {'Groceries'})
        self.assertEqual(sum(r['classification_status'] == 'accepted' for r in rows), 2)

        calls_before = len(self.adapter.calls)
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        jobs.close()
        jobs = CategorizationJobs(self.path, self.adapter)
        self.import_text('PRESTO AUTOLOAD')
        later = jobs.start()
        self.assertEqual(self.wait(jobs, later['id'])['status'], 'complete')
        self.assertEqual(len(self.adapter.calls), calls_before)
        self.assertEqual(self.ledger.transactions()[-1]['category'], 'Groceries')
        self.assertEqual(self.ledger.transactions()[-1]['classification_status'], 'accepted')
        jobs.close()

    def test_fuzzy_candidate_is_only_a_suggestion_and_exact_numeric_identity_is_preserved(self):
        from money.merchant_matching import core, suggest
        from money.merchant_matching import branch_match
        self.assertNotEqual(core('Fictional Studio 1984'), core('Fictional Studio 1985'))
        result = suggest('Bright Bean Coffe', ['bright bean coffee'])
        self.assertEqual(result['status'], 'proposed')
        self.assertEqual(result['method'], 'fuzzy')
        self.assertEqual(core('ＡＢＣ マート'), 'abc マート')
        self.assertTrue(branch_match('marugameseimen', 'marugameseimen meijiyasud'))
        self.assertFalse(branch_match('marugameseimen', 'marugameseimenx meijiyasud'))
        self.assertFalse(branch_match('7 eleven', '7 eleven store'))
        self.assertFalse(branch_match('marugameseimen', 'marugameseimen2 branch'))
        self.assertFalse(branch_match('marugameseimen', 'marugameseimen 1234'))
        self.assertFalse(branch_match('marugame 7 seimen', 'marugame 7 seimen branch'))
        self.assertTrue(branch_match('marugameseimen', 'marugameseimen branch'))
        self.assertFalse(branch_match('セイコーマート', 'セイコーマート branch'))
        self.assertFalse(branch_match('ブランド゛', 'ブランド branch'))

    def test_multiple_applicable_branch_anchors_stay_ambiguous_even_for_same_category(self):
        from money.merchant_matching import MATCHING_VERSION, confirmed_category_for
        self.import_text('marugameseimen meiji yasud')
        with self.ledger.db:
            for anchor in ('marugameseimen', 'marugameseimen meiji'):
                self.ledger.db.execute('''INSERT INTO confirmed_category_rules
                  (source,core,account_scope,institution_scope,country_scope,direction_scope,
                   source_type_scope,category,matching_version,match_scope)
                  VALUES('ledger',?,'fictional-card','fictional-bank','','outflow','',
                         'Dining',?,'branches')''',(anchor,MATCHING_VERSION))
        resolved=confirmed_category_for(
            self.ledger.db,description='marugameseimen meiji yasud',
            account='fictional-card',institution='fictional-bank',direction='outflow')
        self.assertIsNone(resolved)

    def test_relearning_exact_anchor_never_silently_narrows_existing_branch_consent(self):
        from money.merchant_matching import MATCHING_VERSION
        self.import_text('marugameseimen')
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO confirmed_category_rules
              (source,core,account_scope,institution_scope,country_scope,direction_scope,
               source_type_scope,category,matching_version,match_scope)
              VALUES('ledger','marugameseimen','fictional-card','fictional-bank','','outflow','',
                     'Dining',?,'branches')''',(MATCHING_VERSION,))
        jobs=CategorizationJobs(self.path,self.adapter)
        transaction=dict(self.ledger.transactions()[0])
        transaction['import_id']=self.ledger.db.execute(
            'SELECT import_id FROM transactions WHERE id=?',(transaction['id'],)).fetchone()[0]
        with jobs._db() as db:
            jobs._learn_category(db,'ledger',{'evidence':'{"description":"marugameseimen"}'},
                                transaction,'fictional-bank','Dining',match_scope='exact')
        self.assertEqual(self.ledger.db.execute(
            'SELECT match_scope FROM confirmed_category_rules').fetchone()[0],'branches')
        jobs.close()

    def test_narrowing_ledger_scope_preserves_location_stripped_exact_history(self):
        source = ('Date,Description,Amount,Location,Country\n'
                  '2026-01-01,marugameseimen Sapporo,-12.00,Sapporo,JP\n'
                  '2026-01-02,marugameseimen meiji Sapporo,-13.00,Sapporo,JP\n')
        preview=self.ledger.preview(
            source,'fictional-card',{'institution':'fictional-bank'})
        self.ledger.commit(preview['token'],[0,1])
        jobs=CategorizationJobs(self.path,self.adapter)
        started=jobs.start()
        self.assertEqual(self.wait(jobs,started['id'])['status'],'complete')
        groups=jobs.groups(status='all')['groups']
        anchor=next(group for group in groups
                    if group['description']=='marugameseimen Sapporo')
        jobs.approve('ledger',[{
            'group_id':anchor['id'],'revision':anchor['revision'],
            'kind':'expense','category':'Dining',
        }],learn=True,match_scope='branches')
        self.assertEqual({row['category'] for row in self.ledger.transactions()},{'Dining'})
        rule=jobs.rules()['rules'][0]
        preview=jobs.preview_rule('ledger',rule['id'],rule['revision'],
                                  'update_scope',match_scope='exact')
        self.assertEqual(preview['affected_automatic'],1)
        jobs.change_rule('ledger',rule['id'],rule['revision'],'update_scope',
                         preview['preview_token'],match_scope='exact')
        rows={row['description']:row['category'] for row in self.ledger.transactions()}
        self.assertEqual(rows['marugameseimen Sapporo'],'Dining')
        self.assertEqual(rows['marugameseimen meiji Sapporo'],'Uncategorized')
        jobs.close()

    def test_branch_scope_is_explicit_and_applies_to_full_token_suffix_only(self):
        self.import_text('marugameseimen')
        self.import_text('marugameseimen meijiyasud')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups(status='all')['groups']
        self.assertEqual(len(groups), 2)
        anchor = next(g for g in groups if g['description'] == 'marugameseimen')
        branch = next(g for g in groups if g['description'] == 'marugameseimen meijiyasud')
        result = jobs.approve('ledger', [{
            'group_id': anchor['id'], 'revision': anchor['revision'],
            'kind': 'expense', 'category': 'Dining',
        }], learn=True)
        self.assertEqual(result['auto_applied'], 0)
        row = next(r for r in self.ledger.transactions()
                   if r['description'] == 'marugameseimen meijiyasud')
        self.assertEqual(row['category'], 'Uncategorized')
        with jobs._db() as db:
            self.assertEqual(db.execute(
                'SELECT match_scope FROM confirmed_category_rules').fetchone()[0], 'exact')
        jobs.close()

    def test_explicit_branch_confirmation_reuses_for_pending_and_future_variants(self):
        self.import_text('marugameseimen')
        self.import_text('marugameseimen meijiyasud')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups(status='all')['groups']
        anchor = next(g for g in groups if g['description'] == 'marugameseimen')
        branch = next(g for g in groups if g['description'] == 'marugameseimen meijiyasud')
        result = jobs.approve('ledger', [{
            'group_id': anchor['id'], 'revision': anchor['revision'],
            'kind': 'expense', 'category': 'Dining',
        }], learn=True, match_scope='branches')
        self.assertEqual(result['auto_applied'], 1)
        self.assertEqual(result['auto_applied_group_ids'], [branch['id']])
        self.assertEqual(jobs.rules()['rules'][0]['match_scope'], 'branches')
        later_description = 'marugameseimen anotherbranch'
        self.import_text(later_description)
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        latest = max(self.ledger.transactions(), key=lambda row: row['id'])
        self.assertEqual(latest['category'], 'Dining')
        self.assertEqual(latest['classification_status'], 'accepted')
        jobs.close()
        self.ledger.db.close()
        self.ledger = Ledger(self.path)
        jobs = CategorizationJobs(self.path, adapter=None)
        self.import_text('marugameseimen futurebranch')
        offline = jobs.start()
        self.assertEqual(self.wait(jobs, offline['id'])['status'], 'complete')
        latest = max(self.ledger.transactions(), key=lambda row: row['id'])
        self.assertEqual(latest['category'], 'Dining')
        self.assertEqual(latest['classification_status'], 'accepted')
        jobs.close()

    def test_existing_rule_branch_opt_in_requires_preview_and_revision(self):
        self.import_text('marugameseimen')
        self.import_text('marugameseimen meijiyasud')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.wait(jobs, started['id'])
        groups = jobs.groups(status='all')['groups']
        anchor = next(g for g in groups if g['description'] == 'marugameseimen')
        branch = next(g for g in groups if g['description'] == 'marugameseimen meijiyasud')
        jobs.approve('ledger', [{'group_id': anchor['id'], 'revision': anchor['revision'],
                                 'kind': 'expense', 'category': 'Dining'}], learn=True)
        rule = jobs.rules()['rules'][0]
        self.assertEqual(rule['match_scope'], 'exact')
        preview = jobs.preview_rule('ledger', rule['id'], rule['revision'],
                                    'update_scope', match_scope='branches')
        self.assertEqual(preview['affected_pending'], 1)
        changed = jobs.change_rule('ledger', rule['id'], rule['revision'],
                                   'update_scope', preview['preview_token'],
                                   match_scope='branches')
        self.assertTrue(changed['changed'])
        self.assertEqual(jobs.rules()['rules'][0]['match_scope'], 'branches')
        row = next(r for r in self.ledger.transactions()
                   if r['description'] == 'marugameseimen meijiyasud')
        self.assertEqual(row['category'], 'Dining')
        self.assertNotIn(branch['id'], {g['id'] for g in jobs.groups(status='pending')['groups']})
        jobs.close()

    def test_places_crosscheck_corroborates_or_vetoes_branch_without_becoming_category(self):
        from money.merchant_index import create_index

        for index_case, expected_applied in (
                ('same_brand', 1), ('different_brand', 0), ('location_conflict', 0),
                ('country_conflict', 0)):
            with self.subTest(index_case=index_case):
                folder = Path(self.tmp.name) / index_case
                folder.mkdir()
                db_path = folder / 'ledger.sqlite'
                index_path = folder / 'places.sqlite'
                ledger = Ledger(db_path, merchant_index_path=index_path)
                source = ('Date,Description,Amount,Location,Country\n'
                          '2026-01-01,marugameseimen,-12.00,Sapporo,JP\n'
                          '2026-01-02,marugameseimen meijiyasud,-13.00,Sapporo,JP\n')
                preview = ledger.preview(source, 'fictional-card', {})
                ledger.commit(preview['token'], [0, 1])
                branch_brand = 'Q-OTHER' if index_case == 'different_brand' else 'Q-MARUGAME'
                branch_country = 'CA' if index_case == 'country_conflict' else 'JP'
                branch_locality = 'Toronto' if index_case == 'location_conflict' else 'Sapporo'
                def place_row(source_id, name, brand, country, locality):
                    import json
                    return {
                        'source_id': source_id, 'canonical_name': name,
                        'country': country, 'brand_wikidata': brand,
                        'names_json': json.dumps({'primary': name}),
                        'brand_json': '{}', 'address_freeform': '',
                        'locality': locality, 'region': '', 'postcode': '',
                        'taxonomy_json': '{}', 'sources_json': '[]',
                        'feature_version': 1, 'confidence': .8,
                    }
                create_index(index_path, [
                    place_row('anchor', 'marugameseimen', 'Q-MARUGAME', 'JP', 'Sapporo'),
                    place_row('branch', 'marugameseimen meijiyasud', branch_brand,
                              branch_country, branch_locality),
                    place_row('canada-fixture', 'fictional toronto shop', 'Q-CA',
                              'CA', 'Toronto'),
                ], {'fixture': index_case})
                jobs = CategorizationJobs(db_path, self.adapter,
                                         merchant_index_path=index_path)
                started = jobs.start()
                self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
                groups = jobs.groups(status='all')['groups']
                anchor = next(g for g in groups if g['description'] == 'marugameseimen')
                jobs.approve('ledger', [{
                    'group_id': anchor['id'], 'revision': anchor['revision'],
                    'kind': 'expense', 'category': 'Dining',
                }], learn=True, match_scope='branches')
                self.assertEqual(jobs.rules()['rules'][0]['match_scope'],'branches')
                self.assertEqual(jobs.groups(status='pending')['total'],
                                 0 if expected_applied else 1)
                if not expected_applied:
                    pending = jobs.groups(status='pending')['groups'][0]
                    self.assertEqual(pending['merchant_match']['reason'],
                                     'places_evidence_conflicts_with_branch')
                    self.assertIn(pending['merchant_match']['places_evidence']['status'],
                                  ('conflict', 'ambiguous'))
                row = next(r for r in ledger.transactions()
                           if r['description'] == 'marugameseimen meijiyasud')
                self.assertEqual(row['category'] == 'Dining', bool(expected_applied))
                future = ('Date,Description,Amount,Location,Country\n'
                          '2026-01-03,marugameseimen meijiyasud,-14.00,Sapporo,JP\n')
                future_preview = ledger.preview(future, 'fictional-card', {})
                preview_state=ledger.previews[future_preview['token']]['rows'][0]
                if expected_applied:
                    self.assertTrue(preview_state['_places_proofs'],
                                    (preview_state['_merchant_context'],jobs.rules()))
                ledger.commit(future_preview['token'], [0])
                latest = max(ledger.transactions(), key=lambda row: row['id'])
                self.assertEqual(latest['category'] == 'Dining', bool(expected_applied))
                jobs.close()
                ledger.db.close()

    def test_rule_preview_and_revision_cas(self):
        self.import_text('PRESTO PAYMENT')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.wait(jobs, started['id'])
        group = jobs.groups()['groups'][0]
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}],
                     learn=True)
        rule = jobs.rules()['rules'][0]
        preview = jobs.preview_rule('ledger', rule['id'], rule['revision'], 'update_category',
                                    category='Transportation')
        self.assertEqual(preview['affected_automatic'], 0)
        changed = jobs.change_rule('ledger', rule['id'], rule['revision'],
                                   'update_category', preview['preview_token'],
                                   category='Transportation')
        self.assertTrue(changed['changed'])
        with self.assertRaises(Exception):
            jobs.change_rule('ledger', rule['id'], rule['revision'],
                             'disable', preview['preview_token'])
        jobs.close()

    def test_category_correction_preserves_unrelated_manual_nonexpense_and_sample_history(self):
        self.assert_rule_correction_protects_history('update_category')

    def test_disable_preserves_unrelated_manual_nonexpense_and_sample_history(self):
        self.assert_rule_correction_protects_history('disable')

    def test_alias_exclusion_preserves_unrelated_manual_nonexpense_and_sample_history(self):
        self.assert_rule_correction_protects_history('exclude_alias')

    def assert_rule_correction_protects_history(self, action):
        self.import_text('Fictional Alpha Market')
        self.import_text('Fictional Beta Market')
        sample = self.path.parent / 'fictional-correction-sample.csv'
        sample.write_text(
            'evidence_id,description,location,country\n'
            'sample-alpha,Fictional Alpha Market,,\n', encoding='utf-8')
        sample_original = sample.read_bytes()
        jobs = CategorizationJobs(self.path, self.adapter, sample)
        self.wait(jobs, jobs.start()['id'])
        groups = jobs.groups()['groups']
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}
                                for group in groups], learn=True)
        for description in ('Fictional Alpha Market', 'Fictional Alpha Market',
                            'Fictional Alpha Market', 'Fictional Beta Market'):
            self.import_text(description)
        rows = sorted(self.ledger.transactions(), key=lambda row: row['id'])
        manual, nonexpense, derived, unrelated = rows[2:]
        for row, kind, category in (
                (manual, 'expense', 'Shopping'), (nonexpense, 'contribution', 'Other')):
            self.ledger.update(row['id'], {
                'kind': kind, 'category': category, 'irregular': False, 'group_name': ''})
        self.wait(jobs, jobs.start('samples')['id'])
        sample_group = jobs.groups('samples')['groups'][0]
        jobs.approve('samples', [{'group_id': sample_group['id'],
                                  'revision': sample_group['revision'], 'category': 'Home'}],
                     learn=True)
        original = self.immutable_evidence()
        preserved_ids = (rows[0]['id'], rows[1]['id'], manual['id'],
                         nonexpense['id'], unrelated['id'])
        protected = [dict(row) for row in self.ledger.db.execute(
            'SELECT * FROM transactions ORDER BY id') if row['id'] in preserved_ids]
        decisions = [dict(row) for row in self.ledger.db.execute(
            'SELECT * FROM classification_decisions ORDER BY transaction_id')
                     if row['transaction_id'] in preserved_ids]
        sample_decisions = [tuple(row) for row in self.ledger.db.execute(
            'SELECT * FROM sample_category_decisions ORDER BY evidence_id')]
        rule = next(rule for rule in jobs.rules()['rules']
                    if any(alias['description'] == 'Fictional Alpha Market'
                           for alias in rule['aliases']))
        unrelated_rule = next(item for item in jobs.rules()['rules'] if item['id'] != rule['id'])
        options = ({'category': 'Dining'} if action == 'update_category' else
                   {'alias_id': next(alias['id'] for alias in rule['aliases']
                                     if alias['description'] == 'Fictional Alpha Market')}
                   if action == 'exclude_alias' else {})
        preview = jobs.preview_rule('ledger', rule['id'], rule['revision'], action, **options)
        self.assertEqual(preview['affected_automatic'], 1)
        self.assertGreaterEqual(preview['protected_manual'], 2)
        self.assertEqual(self.immutable_evidence(), original)
        jobs.change_rule('ledger', rule['id'], rule['revision'], action,
                         preview['preview_token'], **options)
        self.assertEqual(next(row for row in self.ledger.transactions()
                              if row['id'] == derived['id'])['category'],
                         'Dining' if action == 'update_category' else 'Uncategorized')
        self.assertEqual([dict(row) for row in self.ledger.db.execute(
            'SELECT * FROM transactions ORDER BY id') if row['id'] in preserved_ids], protected)
        self.assertEqual([dict(row) for row in self.ledger.db.execute(
            'SELECT * FROM classification_decisions ORDER BY transaction_id')
                          if row['transaction_id'] in preserved_ids], decisions)
        self.assertIn(unrelated_rule, jobs.rules()['rules'])
        self.assertEqual([tuple(row) for row in self.ledger.db.execute(
            'SELECT * FROM sample_category_decisions ORDER BY evidence_id')], sample_decisions)
        self.assertEqual(sample.read_bytes(), sample_original)
        self.assertEqual(self.immutable_evidence(), original)
        jobs.close()

    def test_alias_exclusion_reopens_only_matching_derived_history_and_blocks_reattachment(self):
        self.import_text('PRESTO PAYMENT')
        self.import_text('PRESTO AUTOPAY')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups(status='all')['groups']
        self.assertEqual(len(groups), 2)
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}
                                for group in groups], learn=True)
        rules = jobs.rules()['rules']
        rule = next(item for item in rules if item['active'] and
                    {alias['description'] for alias in item['aliases']} ==
                    {'PRESTO PAYMENT', 'PRESTO AUTOPAY'})
        aliases = {item['description']: item for item in rule['aliases']}
        self.assertEqual(set(aliases), {'PRESTO PAYMENT', 'PRESTO AUTOPAY'})

        # A future exact description is derived from the learned rule.
        self.import_text('PRESTO PAYMENT')
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        future_id = max(row['id'] for row in self.ledger.transactions())
        derived = next(row for row in self.ledger.transactions() if row['id'] == future_id)
        self.assertEqual(derived['category'], 'Groceries')
        self.assertEqual(derived['classification_status'], 'accepted')
        # A separate derived decision for the sibling alias must survive.
        self.import_text('PRESTO AUTOPAY')
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        sibling_id = max(row['id'] for row in self.ledger.transactions())
        sibling = next(row for row in self.ledger.transactions() if row['id'] == sibling_id)
        self.assertEqual(sibling['category'], 'Groceries')

        alias = aliases['PRESTO PAYMENT']
        original = self.immutable_evidence()
        preview = jobs.preview_rule('ledger', rule['id'], rule['revision'],
                                    'exclude_alias', alias_id=alias['id'])
        self.assertEqual(preview['affected_automatic'], 1)
        self.assertEqual(preview['protected_manual'], 1)
        changed = jobs.change_rule('ledger', rule['id'], rule['revision'], 'exclude_alias',
                                   preview['preview_token'], alias_id=alias['id'])
        self.assertTrue(changed['changed'])
        self.assertEqual(self.immutable_evidence(), original)
        by_id = {item['id']: item for item in self.ledger.transactions()}
        self.assertEqual(by_id[future_id]['category'], 'Uncategorized')
        self.assertEqual(by_id[future_id]['classification_status'], 'review')
        self.assertEqual(by_id[sibling_id]['category'], 'Groceries')
        self.assertEqual(by_id[1]['category'], 'Groceries')
        self.assertEqual(by_id[2]['category'], 'Groceries')

        # A worker rescan and a later import must not reattach the excluded alias.
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        self.import_text('PRESTO PAYMENT')
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        latest_id = max(row['id'] for row in self.ledger.transactions())
        latest = next(row for row in self.ledger.transactions() if row['id'] == latest_id)
        self.assertEqual(latest['category'], 'Uncategorized')
        self.assertTrue(any(group['description'] == 'PRESTO PAYMENT'
                            for group in jobs.groups()['groups']))
        jobs.close()

    def test_rule_disable_uses_exact_provenance_and_reopens_as_review(self):
        self.import_text('PRESTO PAYMENT')
        self.import_text('PRESTO AUTOPAY')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.wait(jobs, started['id'])
        groups = jobs.groups()['groups']
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}
                                for group in groups], learn=True)
        self.import_text('PRESTO PAYMENT')
        self.import_text('PRESTO AUTOPAY')
        started = jobs.start()
        self.wait(jobs, started['id'])
        rule = jobs.rules()['rules'][0]
        tx_by_description = {description: max(
            (row for row in self.ledger.transactions() if row['description'] == description),
            key=lambda row: row['id'])
            for description in ('PRESTO PAYMENT', 'PRESTO AUTOPAY')}
        # Add a separate rule whose numeric id contains the learned rule id.
        with jobs._db() as db:
            db.execute('''INSERT INTO confirmed_category_rules
                (id,source,core,category,matching_version)
                VALUES(10,'ledger','fictional-other','Shopping','merchant-core-v2')''')
            db.execute('''UPDATE classification_decisions
                SET category_provenance='{"source":"confirmed_category_rule","rule_id":10}'
                WHERE transaction_id=?''', (tx_by_description['PRESTO PAYMENT']['id'],))
        preview = jobs.preview_rule('ledger', rule['id'], rule['revision'], 'disable')
        original = self.immutable_evidence()
        jobs.change_rule('ledger', rule['id'], rule['revision'], 'disable',
                         preview['preview_token'])
        self.assertEqual(self.immutable_evidence(), original)
        row = next(item for item in self.ledger.transactions()
                   if item['id'] == tx_by_description['PRESTO AUTOPAY']['id'])
        unaffected = next(item for item in self.ledger.transactions()
                          if item['id'] == tx_by_description['PRESTO PAYMENT']['id'])
        self.assertEqual(row['category'], 'Uncategorized')
        self.assertEqual(row['classification_status'], 'review')
        self.assertEqual(unaffected['category'], 'Groceries')
        self.assertIn('"rule_id":10', unaffected['category_provenance'])
        jobs.close()

    def test_rule_preview_conflicts_after_manual_baseline_change(self):
        self.import_text('PRESTO PAYMENT')
        self.import_text('PRESTO AUTOPAY')
        jobs = CategorizationJobs(self.path, self.adapter)
        started = jobs.start()
        self.wait(jobs, started['id'])
        groups = jobs.groups()['groups']
        jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}
                                for group in groups], learn=True)
        rule = jobs.rules()['rules'][0]
        preview = jobs.preview_rule('ledger', rule['id'], rule['revision'], 'disable')
        tx = self.ledger.transactions()[0]
        baseline = {'kind': tx['kind'], 'category': tx['category'],
                    'irregular': bool(tx['irregular']), 'group_name': tx['group_name']}
        self.ledger.update(tx['id'], {**baseline, 'category': 'Shopping'}, expected=baseline)
        with self.assertRaises(Conflict):
            jobs.change_rule('ledger', rule['id'], rule['revision'], 'disable',
                             preview['preview_token'])
        jobs.close()

    def test_sample_alias_exclusion_preserves_other_rule_derived_judgment(self):
        labels = self.path.parent / 'fictional-samples.csv'
        labels.write_text(
            'evidence_id,description,location,country\n'
            'fictional-payment,PRESTO PAYMENT,,\n'
            'fictional-autopay,PRESTO AUTOPAY,,\n',
            encoding='utf-8')
        jobs = CategorizationJobs(self.path, self.adapter, sample_labels_path=labels)
        source_hash = hashlib.sha256(labels.read_bytes()).hexdigest()
        with jobs._db() as db:
            cursor = db.execute('''INSERT INTO confirmed_category_rules
                (source,source_hash,core,category,matching_version)
                VALUES('samples',?,'presto','Groceries','merchant-core-v2')''',
                (source_hash,))
            rule_id = cursor.lastrowid
            aliases = {}
            for description in ('PRESTO PAYMENT', 'PRESTO AUTOPAY'):
                aliases[description] = db.execute('''INSERT INTO confirmed_merchant_aliases
                    (source,rule_id,description,core) VALUES('samples',?,?, 'presto')''',
                    (rule_id, description)).lastrowid
                evidence_id = ('fictional-payment' if description == 'PRESTO PAYMENT'
                               else 'fictional-autopay')
                db.execute('''INSERT INTO sample_category_decisions
                    (evidence_id,source_hash,category,judgment)
                    VALUES(?,?, 'Groceries',?)''',
                    (evidence_id, source_hash, json.dumps({
                        'source': 'confirmed_category_rule', 'rule_id': rule_id,
                        'revision': 1, 'matching_version': 'merchant-core-v2'})))
        preview = jobs.preview_rule('samples', rule_id, 1, 'exclude_alias',
                                   alias_id=aliases['PRESTO PAYMENT'])
        original = self.immutable_evidence()
        sample_original = labels.read_bytes()
        self.assertEqual(preview['affected_automatic'], 1)
        jobs.change_rule('samples', rule_id, 1, 'exclude_alias', preview['preview_token'],
                          alias_id=aliases['PRESTO PAYMENT'])
        self.assertEqual(self.immutable_evidence(), original)
        self.assertEqual(labels.read_bytes(), sample_original)
        with jobs._db() as db:
            self.assertIsNone(db.execute(
                "SELECT 1 FROM sample_category_decisions WHERE evidence_id='fictional-payment'"
            ).fetchone())
            self.assertIsNotNone(db.execute(
                "SELECT 1 FROM sample_category_decisions WHERE evidence_id='fictional-autopay'"
            ).fetchone())
        jobs.close()

    def test_sample_branch_rule_is_hash_bound_previewable_and_narrowing_reopens_only_derived_rows(self):
        labels = self.path.parent / 'fictional-branch-samples.csv'
        labels.write_text(
            'evidence_id,description,location,country,amount_direction\n'
            'anchor,marugameseimen,Sapporo,JP,outflow\n'
            'branch,marugameseimen meijiyasud,Sapporo,JP,outflow\n'
            'sibling,marugameseimen otherbranch,Sapporo,JP,outflow\n',
            encoding='utf-8')
        jobs = CategorizationJobs(self.path, self.adapter, sample_labels_path=labels)
        started = jobs.start('samples')
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups(source='samples', status='all')['groups']
        anchor = next(g for g in groups if g['description'] == 'marugameseimen')
        jobs.approve('samples', [{'group_id': anchor['id'], 'revision': anchor['revision'],
                                  'category': 'Dining'}], learn=True)
        rule = jobs.rules('samples')['rules'][0]
        self.assertEqual(rule['match_scope'], 'exact')
        jobs.close()
        jobs = CategorizationJobs(self.path, adapter=None, sample_labels_path=labels)
        rule = jobs.rules('samples')['rules'][0]
        preview = jobs.preview_rule('samples', rule['id'], rule['revision'],
                                    'update_scope', match_scope='branches')
        self.assertEqual(preview['affected_pending'], 2)
        self.assertEqual(preview['affected_automatic'], 0)
        jobs.change_rule('samples', rule['id'], rule['revision'], 'update_scope',
                         preview['preview_token'], match_scope='branches')
        with jobs._db() as db:
            saved = db.execute('SELECT evidence_id,judgment FROM sample_category_decisions '
                               'ORDER BY evidence_id').fetchall()
            self.assertEqual({row['evidence_id'] for row in saved}, {'anchor','branch','sibling'})
            self.assertTrue(all(json.loads(row['judgment']).get('source') ==
                                 ('explicit_user' if row['evidence_id'] == 'anchor'
                                 else 'confirmed_category_rule') for row in saved))
            branch_alias=db.execute('''INSERT INTO confirmed_merchant_aliases
              (source,rule_id,description,core) VALUES('samples',?,'marugameseimen meijiyasud',
              'marugameseimen meijiyasud')''',(rule['id'],)).lastrowid
        rule=jobs.rules('samples')['rules'][0]
        excluded=jobs.preview_rule('samples',rule['id'],rule['revision'],'exclude_alias',
                                   alias_id=branch_alias)
        self.assertEqual(excluded['affected_automatic'],1)
        jobs.change_rule('samples',rule['id'],rule['revision'],'exclude_alias',
                         excluded['preview_token'],alias_id=branch_alias)
        with jobs._db() as db:
            derived=db.execute('SELECT evidence_id FROM sample_category_decisions').fetchall()
            self.assertEqual({row['evidence_id'] for row in derived},{'anchor','sibling'})
        rule=jobs.rules('samples')['rules'][0]
        narrowed = jobs.preview_rule('samples', rule['id'], rule['revision'],
                                     'update_scope', match_scope='exact')
        self.assertEqual(narrowed['affected_automatic'], 1)
        self.assertGreaterEqual(narrowed['protected_manual'], 1)
        jobs.change_rule('samples', rule['id'], rule['revision'], 'update_scope',
                         narrowed['preview_token'], match_scope='exact')
        with jobs._db() as db:
            remaining = db.execute('SELECT evidence_id FROM sample_category_decisions').fetchall()
            self.assertEqual([row['evidence_id'] for row in remaining], ['anchor'])
            self.assertEqual(db.execute(
                "SELECT status FROM categorization_proposals WHERE group_key=?",
                (next(g['id'] for g in groups if g['description'] == 'marugameseimen meijiyasud'),)
            ).fetchone()[0], 'proposed')
        jobs.close()

    def test_sample_branch_scope_can_be_learned_on_confirmation_without_ledger_writes(self):
        labels = self.path.parent / 'fictional-new-branch-samples.csv'
        labels.write_text(
            'evidence_id,description,location,country\n'
            'anchor,marugameseimen,Sapporo,JP\n'
            'branch,marugameseimen meijiyasud,Sapporo,JP\n',
            encoding='utf-8')
        jobs = CategorizationJobs(self.path, self.adapter, sample_labels_path=labels)
        started = jobs.start('samples')
        self.wait(jobs, started['id'])
        anchor = next(g for g in jobs.groups(source='samples', status='all')['groups']
                      if g['description'] == 'marugameseimen')
        result = jobs.approve('samples', [{
            'group_id': anchor['id'], 'revision': anchor['revision'], 'category': 'Dining',
        }], learn=True, match_scope='branches')
        self.assertEqual(result['auto_applied'], 1)
        self.assertEqual(jobs.rules('samples')['rules'][0]['match_scope'], 'branches')
        self.assertEqual(jobs.rules('ledger')['rules'], [])
        self.assertEqual(self.ledger.transactions(), [])
        with jobs._db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM user_merchants').fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT count(*) FROM sample_category_decisions').fetchone()[0], 2)
        jobs.close()

    def test_sample_scope_preview_conflicts_if_bound_source_hash_changes(self):
        labels = self.path.parent / 'fictional-stale-branch-samples.csv'
        labels.write_text('evidence_id,description,location,country\n'
                          'anchor,marugameseimen,Sapporo,JP\n'
                          'branch,marugameseimen meijiyasud,Sapporo,JP\n',
                          encoding='utf-8')
        jobs=CategorizationJobs(self.path,self.adapter,sample_labels_path=labels)
        started=jobs.start('samples')
        self.wait(jobs,started['id'])
        anchor=jobs.groups(source='samples',status='all')['groups'][0]
        jobs.approve('samples',[{'group_id':anchor['id'],'revision':anchor['revision'],
                                 'category':'Dining'}],learn=True)
        rule=jobs.rules('samples')['rules'][0]
        preview=jobs.preview_rule('samples',rule['id'],rule['revision'],
                                  'update_scope',match_scope='branches')
        labels.write_text(labels.read_text(encoding='utf-8').replace(
            'meijiyasud','fictional-other-branch'),encoding='utf-8')
        with self.assertRaises(Conflict):
            jobs.change_rule('samples',rule['id'],rule['revision'],'update_scope',
                             preview['preview_token'],match_scope='branches')
        self.assertEqual(jobs.rules('samples')['rules'][0]['match_scope'],'exact')
        jobs.close()

    def test_sample_places_conflict_stays_pending_and_does_not_create_ledger_data(self):
        from money.merchant_index import create_index
        import json
        labels=self.path.parent/'fictional-sample-place-conflict.csv'
        labels.write_text('evidence_id,description,location,country,amount_direction\n'
                          'anchor,marugameseimen,Sapporo,JP,outflow\n'
                          'branch,marugameseimen meijiyasud,Sapporo,JP,outflow\n',
                          encoding='utf-8')
        index_path=self.path.parent/'fictional-sample-place-index.sqlite'
        def place(source_id,name,brand,country,locality):
            return {'source_id':source_id,'canonical_name':name,'country':country,
                    'brand_wikidata':brand,'names_json':json.dumps({'primary':name}),
                    'brand_json':'{}','address_freeform':'','locality':locality,
                    'region':'','postcode':'','taxonomy_json':'{}','sources_json':'[]',
                    'feature_version':1,'confidence':.8}
        create_index(index_path,[
            place('anchor','marugameseimen','Q-MARUGAME','JP','Sapporo'),
            place('branch','marugameseimen meijiyasud','Q-OTHER','JP','Sapporo'),
            place('ca','fictional toronto shop','Q-CA','CA','Toronto'),
        ],{'fixture':'fictional-sample-conflict'})
        jobs=CategorizationJobs(self.path,self.adapter,sample_labels_path=labels,
                                merchant_index_path=index_path)
        started=jobs.start('samples')
        self.wait(jobs,started['id'])
        anchor=next(g for g in jobs.groups(source='samples',status='all')['groups']
                    if g['description']=='marugameseimen')
        jobs.approve('samples',[{'group_id':anchor['id'],'revision':anchor['revision'],
                                 'category':'Dining'}],learn=True,match_scope='branches')
        pending=next(g for g in jobs.groups(source='samples',status='pending')['groups']
                     if g['description']=='marugameseimen meijiyasud')
        self.assertEqual(pending['merchant_match']['reason'],
                         'places_evidence_conflicts_with_branch')
        self.assertEqual(pending['merchant_match']['places_evidence']['status'],'conflict')
        self.assertEqual(self.ledger.transactions(),[])
        self.assertEqual(jobs.rules('ledger')['rules'],[])
        jobs.close()

    def test_conflicting_confirmed_categories_keep_waiting_group_pending_on_cascade(self):
        from money import merchant_matching

        self.import_text('FICTIONAL CAFE PAYMENT')
        self.import_text('FICTIONAL TRIGGER SHOP')
        jobs = CategorizationJobs(self.path, self.adapter)
        target = 'FICTIONAL CAFE PAYMENT'
        core = merchant_matching.core(target)
        with jobs._db() as db:
            for category in ('Groceries', 'Transportation'):
                db.execute('''INSERT INTO confirmed_category_rules
                    (source,core,account_scope,institution_scope,country_scope,
                     direction_scope,source_type_scope,category,matching_version)
                    VALUES('ledger',?,'fictional-card','fictional-bank','','outflow','',?,
                           'merchant-core-v2')''', (core, category))
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups()['groups']
        self.assertEqual(len(groups), 2)
        target_group = next(group for group in groups if group['description'] == target)
        trigger_group = next(group for group in groups
                             if group['description'] == 'FICTIONAL TRIGGER SHOP')
        result = jobs.approve('ledger', [{
            'group_id': trigger_group['id'], 'revision': trigger_group['revision'],
            'category': 'Dining',
        }], learn=True)
        self.assertEqual(result['auto_applied'], 0)
        self.assertIn(target_group['id'], {group['id'] for group in
                                           jobs.groups(status='all')['groups']})
        target_row = next(row for row in self.ledger.transactions()
                          if row['description'] == target)
        self.assertEqual(target_row['category'], 'Uncategorized')
        jobs.close()

    def test_always_review_legacy_rule_vetoes_confirmed_category_cascade(self):
        from money.merchant_rules import save_rule

        self.import_text('FICTIONAL REVIEW CAFE')
        self.import_text('FICTIONAL TRIGGER SHOP')
        jobs = CategorizationJobs(self.path, self.adapter)
        with jobs._db() as db:
            save_rule(db, scope='exact_description', value='FICTIONAL REVIEW CAFE',
                      always_review=True)
            db.execute('''INSERT INTO confirmed_category_rules
                (source,core,account_scope,institution_scope,country_scope,
                 direction_scope,source_type_scope,category,matching_version)
                VALUES('ledger','fictional review cafe','fictional-card',
                       'fictional-bank','','outflow','','Groceries','merchant-core-v2')''')
        started = jobs.start()
        self.assertEqual(self.wait(jobs, started['id'])['status'], 'complete')
        groups = jobs.groups(status='all')['groups']
        target_group = next((group for group in groups
                             if group['description'] == 'FICTIONAL REVIEW CAFE'), None)
        self.assertIsNotNone(target_group, groups)
        trigger_group = next(group for group in groups
                             if group['description'] == 'FICTIONAL TRIGGER SHOP')
        result = jobs.approve('ledger', [{
            'group_id': trigger_group['id'], 'revision': trigger_group['revision'],
            'category': 'Dining',
        }], learn=True)
        self.assertEqual(result['auto_applied'], 0)
        self.assertIn(target_group['id'], {group['id'] for group in
                                           jobs.groups(status='all')['groups']})
        target_row = next(row for row in self.ledger.transactions()
                          if row['description'] == 'FICTIONAL REVIEW CAFE')
        self.assertEqual(target_row['category'], 'Uncategorized')
        jobs.close()

    def test_v4_migration_failure_rolls_back_and_legacy_reviews_are_not_promoted(self):
        from money import schema
        legacy = self.ledger.db.execute(
            "INSERT INTO categorization_proposals(source,group_key,evidence,decision,status) "
            "VALUES('ledger','fictional-legacy','{}','{}','approved')").lastrowid
        self.ledger.db.execute('DROP TABLE confirmed_merchant_aliases')
        self.ledger.db.execute('DROP TABLE confirmed_category_rules')
        self.ledger.db.execute('PRAGMA user_version=4')
        self.ledger.db.commit()
        self.ledger.db.close()
        with patch.object(schema, '_migrate_confirmed_categories',
                          side_effect=RuntimeError('fictional migration fault')):
            with self.assertRaisesRegex(RuntimeError, 'fictional migration fault'):
                Ledger(self.path)
        import sqlite3
        check = sqlite3.connect(self.path)
        self.assertEqual(check.execute('PRAGMA user_version').fetchone()[0], 4)
        self.assertIsNone(check.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='confirmed_category_rules'"
        ).fetchone())
        check.close()
        self.ledger = Ledger(self.path)
        self.assertEqual(self.ledger.db.execute('SELECT status FROM categorization_proposals WHERE id=?',
                                                (legacy,)).fetchone()[0], 'approved')
        self.assertEqual(self.ledger.db.execute(
            'SELECT count(*) FROM confirmed_category_rules').fetchone()[0], 0)

    def test_v5_scope_migration_defaults_existing_rules_to_exact_and_rolls_back_atomically(self):
        from money import schema
        import sqlite3
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO confirmed_category_rules
                (source,core,category,matching_version)
                VALUES('ledger','fictional anchor','Dining','merchant-core-v2')''')
            self.ledger.db.execute('ALTER TABLE confirmed_category_rules DROP COLUMN match_scope')
            self.ledger.db.execute('PRAGMA user_version=5')
        self.ledger.db.close()
        with patch.object(schema, '_migrate_confirmed_categories',
                          side_effect=RuntimeError('fictional v6 fault')):
            with self.assertRaisesRegex(RuntimeError, 'fictional v6 fault'):
                Ledger(self.path)
        check = sqlite3.connect(self.path)
        self.assertEqual(check.execute('PRAGMA user_version').fetchone()[0], 5)
        self.assertNotIn('match_scope', {
            column[1] for column in check.execute('PRAGMA table_info(confirmed_category_rules)')
        })
        check.close()
        self.ledger = Ledger(self.path)
        rule = self.ledger.db.execute(
            "SELECT match_scope FROM confirmed_category_rules WHERE core='fictional anchor'"
        ).fetchone()
        self.assertEqual(rule[0], 'exact')

    def test_populated_v5_migration_failure_and_retry_preserve_imports_and_manual_judgments(self):
        from money import schema
        import sqlite3

        self.import_text('FICTIONAL MIGRATION CAFE')
        transaction = self.ledger.transactions()[0]
        self.ledger.update(transaction['id'], {
            'kind': 'expense', 'category': 'Dining',
            'irregular': False, 'group_name': '',
        })
        with self.ledger.db:
            self.ledger.db.execute('''INSERT INTO confirmed_category_rules
                (source,source_hash,core,account_scope,institution_scope,country_scope,
                 direction_scope,source_type_scope,category,matching_version)
                VALUES('ledger','','fictional migration cafe','fictional-card',
                       'fictional-bank','','outflow','','Dining','merchant-core-v2')''')
            self.ledger.db.execute('''INSERT INTO sample_category_decisions
                (evidence_id,source_hash,category,judgment)
                VALUES('fictional-sample-row','fictional-source-hash','Groceries',
                       '{"source":"explicit_user","category":"Groceries"}')''')
            self.ledger.db.execute('ALTER TABLE confirmed_category_rules DROP COLUMN match_scope')
            self.ledger.db.execute('PRAGMA user_version=5')
        self.ledger.db.close()

        tables = (
            'imports', 'import_coverage', 'transactions', 'classification_decisions',
            'sample_category_decisions', 'confirmed_category_rules',
            'confirmed_merchant_aliases',
        )

        def snapshot(connection):
            result = {}
            for table in tables:
                columns = tuple(row[1] for row in connection.execute(
                    f'PRAGMA table_info({table})'))
                rows = tuple(tuple(row) for row in connection.execute(
                    f'SELECT * FROM {table} ORDER BY rowid'))
                result[table] = (columns, rows)
            return result

        before_db = sqlite3.connect(self.path)
        before = snapshot(before_db)
        before_db.close()

        migrate_confirmed = schema._migrate_confirmed_categories

        def fail_after_scope_column(db):
            migrate_confirmed(db)
            self.assertIn('match_scope', {
                column[1] for column in db.execute(
                    'PRAGMA table_info(confirmed_category_rules)')
            })
            raise RuntimeError('fictional post-column migration fault')

        with patch.object(schema, '_migrate_confirmed_categories',
                          side_effect=fail_after_scope_column):
            with self.assertRaisesRegex(RuntimeError, 'post-column migration fault'):
                Ledger(self.path)

        failed_db = sqlite3.connect(self.path)
        self.assertEqual(failed_db.execute('PRAGMA user_version').fetchone()[0], 5)
        self.assertNotIn('match_scope', {
            column[1] for column in failed_db.execute(
                'PRAGMA table_info(confirmed_category_rules)')
        })
        self.assertEqual(snapshot(failed_db), before)
        failed_db.close()

        self.ledger = Ledger(self.path)
        after_db = self.ledger.db
        self.assertEqual(after_db.execute('PRAGMA user_version').fetchone()[0],
                         schema.CURRENT_SCHEMA_VERSION)
        after = snapshot(after_db)
        for table in tables:
            old_columns, old_rows = before[table]
            new_columns, new_rows = after[table]
            if table == 'confirmed_category_rules':
                self.assertEqual(set(new_columns) - set(old_columns), {'match_scope'})
                self.assertEqual(tuple(tuple(row[new_columns.index(column)] for column in old_columns)
                                       for row in new_rows), old_rows)
                self.assertEqual({row[new_columns.index('match_scope')] for row in new_rows}, {'exact'})
            else:
                self.assertEqual((new_columns, new_rows), (old_columns, old_rows), table)

        saved = self.ledger.db.execute('''SELECT i.source,t.amount_cents,t.description,
            t.category,d.manual_override,d.status FROM imports i
            JOIN transactions t ON t.import_id=i.id
            JOIN classification_decisions d ON d.transaction_id=t.id''').fetchone()
        self.assertEqual(saved['source'],
                         'Date,Description,Amount\n2026-01-01,FICTIONAL MIGRATION CAFE,-12.00\n')
        self.assertEqual(saved['amount_cents'], -1200)
        self.assertEqual(saved['description'], 'FICTIONAL MIGRATION CAFE')
        self.assertEqual((saved['category'], saved['manual_override'], saved['status']),
                         ('Dining', 1, 'review'))
        sample = self.ledger.db.execute(
            'SELECT source_hash,category,judgment FROM sample_category_decisions'
        ).fetchone()
        self.assertEqual(tuple(sample), (
            'fictional-source-hash', 'Groceries',
            '{"source":"explicit_user","category":"Groceries"}'))


if __name__ == '__main__':
    unittest.main()
