import csv
import hashlib
import tempfile
import unittest
from pathlib import Path

from scripts.prepare_categorization_samples import FIELDS, prepare


HEADER = 'Filter,Date,Description,Sub-description,Status,Type of Transaction,Amount\n'


class CategorizationSamplesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.ca = self.root / 'canada.csv'
        self.jp = self.root / 'japan.csv'
        self.ca.write_text(HEADER + 'x,2025-01-02,"Fictional Cafe, East",Toronto,ok,Card Purchase,-123.45\n',
                           encoding='utf-8')
        self.jp.write_text(HEADER + 'x,2025-01-03,Fictional Store,Osaka,ok,Transfer,987\n',
                           encoding='utf-8')

    def tearDown(self):
        self.temp.cleanup()

    def test_preserves_only_intended_evidence_and_pending_labels(self):
        before = (self.ca.read_bytes(), self.jp.read_bytes())
        out = self.root / 'out' / 'samples.csv'
        manifest = prepare(self.ca, self.jp, out)
        with out.open(encoding='utf-8', newline='') as stream:
            reader = csv.DictReader(stream)
            rows = list(reader)
            self.assertEqual(FIELDS, tuple(reader.fieldnames))
        self.assertEqual(before, (self.ca.read_bytes(), self.jp.read_bytes()))
        self.assertEqual('Fictional Cafe, East', rows[0]['description'])
        self.assertEqual('Card Purchase', rows[0]['source_type'])
        self.assertEqual('Transfer', rows[1]['source_type'])
        for row in rows:
            self.assertEqual('unknown', row['amount_direction'])
            self.assertEqual(('pending', '', 'pending'),
                             (row['label_status'], row['category'], row['category_status']))
            self.assertNotIn('Date', row)
            self.assertNotIn('Amount', row)
        self.assertEqual(2, len({row['evidence_id'] for row in rows}))
        self.assertEqual(hashlib.sha256(before[0]).hexdigest(), manifest['sources'][0]['sha256'])
        self.assertEqual(0o600, out.stat().st_mode & 0o777)
        self.assertEqual(0o600, out.with_name('samples-manifest.json').stat().st_mode & 0o777)

    def test_no_overwrite_and_duplicate_or_invalid_input(self):
        out = self.root / 'samples.csv'
        prepare(self.ca, self.jp, out)
        prior = out.read_bytes()
        with self.assertRaises(FileExistsError):
            prepare(self.ca, self.jp, out)
        self.assertEqual(prior, out.read_bytes())
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            prepare(self.ca, self.ca, self.root / 'dupe.csv')
        bad = self.root / 'bad.csv'
        bad.write_text('wrong,headers\n')
        with self.assertRaises(ValueError):
            prepare(self.ca, bad, self.root / 'bad-out.csv')

    def test_rejects_input_output_collision(self):
        with self.assertRaisesRegex(ValueError, 'source input'):
            prepare(self.ca, self.jp, self.ca)


if __name__ == '__main__':
    unittest.main()
