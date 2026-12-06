import csv
import tempfile
import unittest
from pathlib import Path

from money.merchant_eval_prep import REVIEW_FIELDS, finalize, prepare
from scripts.evaluate_merchant_retrieval import read_examples


class MerchantEvalPrepTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def review(self, entries):
        path = self.root / 'review.csv'
        with path.open('w', newline='', encoding='utf-8') as stream:
            writer = csv.DictWriter(stream, fieldnames=REVIEW_FIELDS)
            writer.writeheader()
            writer.writerows(entries)
        return path

    def entry(self, id, desc, merchant, group, country='CA', status='confirmed'):
        return dict(evidence_id=id, country=country, description=desc, location='',
                    source_file='fixture.csv', source_row=id, merchant_id=merchant,
                    merchant_group_id=group, label_status=status, category='',
                    category_status='pending')

    def test_prepare_blanks_labels_and_is_no_overwrite(self):
        source = self.root / 'fixture.csv'
        source.write_text('Filter,Date,Description,Sub-description,Status,Type of Transaction,Amount\n'
                          'x,2025-01-01,Fictional Cafe,Toronto,ok,Debit,-100\n')
        out = self.root / 'out'
        result = prepare([('CA', source)], out)
        self.assertEqual(1, result['examples'])
        with (out / 'review.csv').open(newline='') as stream:
            row = next(csv.DictReader(stream))
        self.assertEqual('', row['merchant_id'])
        self.assertEqual('pending', row['label_status'])
        self.assertEqual('pending', row['category_status'])
        self.assertNotIn('Amount', row)
        with self.assertRaises(FileExistsError):
            prepare([('CA', source)], out)

    def test_components_link_alias_group_and_country(self):
        path = self.review([
            self.entry('1', 'Foo Cafe Toronto', 'm1', 'brand', 'CA'),
            self.entry('2', 'Foo Cafe', 'm2', 'brand', 'JP'),
            self.entry('3', 'Bar Shop', 'm3', 'other', 'CA'),
            self.entry('4', 'Unused', '', '', 'JP', 'pending'),
        ])
        out = self.root / 'split'
        result = finalize(path, out, seed=42)
        self.assertEqual(1, result['pending_excluded'])
        with (out / 'confirmed-splits.csv').open(newline='') as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual(3, len(rows))
        self.assertEqual(rows[0]['split'], rows[1]['split'])
        self.assertNotIn('4', {r['evidence_id'] for r in rows})

    def test_order_independent_and_repeated_normalized_evidence(self):
        entries = [self.entry('a', 'ACME #1234', 'one', 'g1'),
                   self.entry('b', 'ACME', 'two', 'g2')]
        results = []
        for i, data in enumerate((entries, list(reversed(entries)))):
            out = self.root / f'out{i}'
            finalize(self.review(data), out, seed=17)
            with (out / 'confirmed-splits.csv').open(newline='') as stream:
                results.append({r['evidence_id']: r['split'] for r in csv.DictReader(stream)})
        self.assertEqual(results[0], results[1])
        self.assertEqual(results[0]['a'], results[0]['b'])

    def test_confirmed_input_requires_ids(self):
        row = self.entry('a', 'Some Shop', '', 'g')
        with self.assertRaisesRegex(ValueError, 'confirmed labels'):
            finalize(self.review([row]), self.root / 'out')

    def test_malformed_cells_and_ratios_are_rejected(self):
        path = self.root / 'short.csv'
        path.write_text(','.join(REVIEW_FIELDS) + '\n' +
                        'a,CA,Fictional Shop,,,,m,g,confirmed\n')
        with self.assertRaisesRegex(ValueError, 'malformed'):
            finalize(path, self.root / 'bad')
        row = self.entry('b', 'Fictional Shop', 'm', 'g')
        path = self.review([row])
        for ratios in ((float('nan'), 0.2, 0.8), (float('inf'), 0, 0),
                       (True, 0, 0), ('0.6', 0.2, 0.2)):
            with self.subTest(ratios=ratios), self.assertRaises(ValueError):
                finalize(path, self.root / ('ratio' + str(len(list(self.root.iterdir())))),
                         ratios=ratios)
        with self.assertRaisesRegex(ValueError, 'Seed'):
            finalize(path, self.root / 'bool-seed', seed=True)

    def test_duplicate_source_is_rejected(self):
        source = self.root / 'source.csv'
        source.write_text('Filter,Date,Description,Sub-description,Status,Type of Transaction,Amount\n')
        with self.assertRaisesRegex(ValueError, 'Duplicate source'):
            prepare([('CA', source), ('JP', source)], self.root / 'duplicate')

    def test_split_input_requires_selection_and_confirmed_labels(self):
        path = self.root / 'labels.csv'
        fields = ('description', 'merchant_id', 'country', 'split', 'label_status')
        with path.open('w', newline='', encoding='utf-8') as stream:
            writer = csv.DictWriter(stream, fieldnames=fields)
            writer.writeheader()
            writer.writerow(dict(description='Fictional', merchant_id='m', country='CA',
                                 split='test', label_status='pending'))
        with self.assertRaisesRegex(ValueError, '--split'):
            read_examples(path)
        with self.assertRaisesRegex(ValueError, 'confirmed'):
            read_examples(path, split='test')
        with path.open('a', newline='', encoding='utf-8') as stream:
            csv.DictWriter(stream, fieldnames=fields).writerow(
                dict(description='Fictional', merchant_id='m', country='CA',
                     split='development', label_status='confirmed'))
        with path.open(encoding='utf-8') as stream:
            content = stream.read().replace('Fictional,m,CA,test,pending',
                                            'Fictional,m,CA,test,confirmed')
        path.write_text(content)
        self.assertEqual(1, len(read_examples(path, split='test')))

    def test_legacy_three_column_labels_remain_supported(self):
        path = self.root / 'legacy.csv'
        with path.open('w', newline='', encoding='utf-8') as stream:
            writer = csv.DictWriter(stream, fieldnames=('description', 'merchant_id', 'country'))
            writer.writeheader()
            writer.writerow(dict(description='Fictional', merchant_id='m', country='CA'))
        self.assertEqual('m', read_examples(path)[0]['merchant_id'])

    def test_legacy_review_sheet_adds_pending_category_status_in_memory_only(self):
        row = self.entry('legacy', 'Fictional Shop', 'merchant', 'brand')
        row['category'] = 'Shopping'
        fields = tuple(field for field in REVIEW_FIELDS if field != 'category_status')
        path = self.root / 'legacy-review.csv'
        with path.open('w', newline='', encoding='utf-8') as stream:
            writer = csv.DictWriter(stream, fieldnames=fields)
            writer.writeheader()
            writer.writerow({field: row[field] for field in fields})
        original = path.read_bytes()
        result = finalize(path, self.root / 'legacy-out')
        self.assertEqual(1, result['confirmed_examples'])
        with (self.root / 'legacy-out' / 'confirmed-splits.csv').open(
                newline='', encoding='utf-8') as stream:
            exported = next(csv.DictReader(stream))
        self.assertEqual('pending', exported['category_status'])
        self.assertEqual('Shopping', exported['category'])
        self.assertEqual(original, path.read_bytes())

    def test_whitespace_identity_and_status_values_cannot_leak_splits(self):
        rows = [self.entry('first', 'Distinct Alpha', 'm1 ', 'g1 ', 'CA '),
                self.entry('second', 'Distinct Beta', 'm1', 'g1', ' JP')]
        # Country validation trims outer whitespace before validation.
        path = self.review(rows)
        out = self.root / 'trimmed-out'
        finalize(path, out)
        with (out / 'confirmed-splits.csv').open(newline='', encoding='utf-8') as stream:
            exported = list(csv.DictReader(stream))
        self.assertEqual(exported[0]['split'], exported[1]['split'])
        self.assertEqual({'CA', 'JP'}, {row['country'] for row in exported})


if __name__ == '__main__':
    unittest.main()
