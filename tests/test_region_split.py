import csv
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).parents[1] / 'scripts' / 'split_transactions_by_region.py'
SPEC = importlib.util.spec_from_file_location('split_transactions_by_region', SCRIPT)
region_split = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(region_split)


def fake_model_response(request_body):
    request = json.loads(request_body)
    prompt = request['prompt']
    state = json.loads(prompt.split('## State\n', 1)[1].split('\n## Decision schema', 1)[0])
    evidence_values = ' '.join(state.values()).upper()
    if 'TOKYO, JAPAN' in evidence_values and 'TORONTO, ONTARIO' in evidence_values:
        scores = {'A': -4, 'B': -4, 'C': -4, 'D': 0}
    elif 'SIBUYAKU' in evidence_values and len(state) == 1:
        scores = {'A': -2.5, 'B': 0, 'C': -2.5, 'D': -2.5}
    elif 'SIBUYAKU' in evidence_values:
        scores = {'A': -4, 'B': 0, 'C': -4, 'D': -4}
    elif 'SAPPORO' in evidence_values:
        scores = {'A': -8, 'B': 0, 'C': -9, 'D': -7}
    elif 'TOKYO (APPLE PAY)' in evidence_values:
        scores = {'A': -2.5, 'B': 0, 'C': -2.5, 'D': -2.5}
    elif 'TOKYO SUSHI' in evidence_values:
        scores = {'A': -8, 'B': -8, 'C': -8, 'D': 0}
    elif 'TOKYO' in evidence_values:
        scores = {'A': -8, 'B': 0, 'C': -9, 'D': -7}
    elif 'TORONTO' in evidence_values:
        scores = {'A': 0, 'B': -8, 'C': -9, 'D': -7}
    elif 'PARIS' in evidence_values:
        scores = {'A': -8, 'B': -9, 'C': 0, 'D': -7}
    elif 'MYSTERY' in evidence_values:
        scores = {'A': -8, 'B': -8, 'C': -8, 'D': 0}
    else:
        scores = {'A': 0, 'B': -0.1, 'C': -0.2, 'D': -0.3}
    candidates = [
        {'token': token, 'logprob': score} for token, score in scores.items()
    ]
    response = {
        'choices': [{
            'text': max(scores, key=scores.get),
            'logprobs': {'content': [{'top_logprobs': candidates}]},
        }]
    }
    return json.dumps(response).encode()


class RegionSplitTests(unittest.TestCase):
    def test_splits_rows_and_preserves_source_columns(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text(
                'Description,Sub Description,Amount\n'
                'CAFE,TOKYO JAPAN,10\n'
                'MARKET,TORONTO ON,20\n'
                'SHOP,PARIS FRANCE,30\n'
                'MYSTERY,,40\n'
                'AMBIGUOUS,,50\n',
                encoding='utf-8',
            )
            args = region_split.parser().parse_args([
                str(source),
                '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])

            def fake_urlopen(request, timeout):
                return io.BytesIO(fake_model_response(request.data))

            with patch.object(region_split, 'urlopen', side_effect=fake_urlopen):
                counts = region_split.run(args)

            self.assertEqual(counts, {'canada': 1, 'japan': 1, 'neither': 1, 'review': 2})
            expected = {
                'canada': 'TORONTO ON',
                'japan': 'TOKYO JAPAN',
                'neither': 'PARIS FRANCE',
            }
            for bucket, sub_description in expected.items():
                with (root / 'out' / f'{bucket}.csv').open(newline='') as result:
                    rows = list(csv.DictReader(result))
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]['Sub Description'], sub_description)
                self.assertEqual(rows[0]['region_decision'], bucket)
                self.assertEqual(rows[0]['region_status'], 'accepted')
                self.assertEqual(rows[0]['region_evidence'], 'location')

            with (root / 'out' / 'review.csv').open(newline='') as result:
                reviews = list(csv.DictReader(result))
            self.assertEqual(
                {row['region_status'] for row in reviews},
                {'insufficient_evidence', 'low_confidence'},
            )
            self.assertTrue(all(row['region_evidence'] == 'combined' for row in reviews))

    def test_requires_loopback_model_endpoint(self):
        with self.assertRaisesRegex(ValueError, 'loopback'):
            region_split.validate_endpoint('https://example.com/v1/completions')

    def test_requires_a_description_or_location_column(self):
        with self.assertRaisesRegex(ValueError, '--text-column'):
            region_split.resolve_text_columns(['Date', 'Amount'], None)

    def test_default_threshold_remains_point_six(self):
        threshold = region_split.parser().get_default('threshold')
        self.assertEqual(threshold, 0.60)

    def test_low_confidence_location_is_retried_with_combined_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text(
                'Description,Sub Description,Amount\n'
                'CAFE,Tokyo (Apple Pay),10\n',
                encoding='utf-8',
            )
            args = region_split.parser().parse_args([
                str(source), '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])
            def fake_urlopen(request, timeout):
                return io.BytesIO(fake_model_response(request.data))

            with patch.object(region_split, 'urlopen', side_effect=fake_urlopen) as urlopen:
                counts = region_split.run(args)

            self.assertEqual(counts['review'], 1)
            self.assertEqual(urlopen.call_count, 2)
            with (root / 'out' / 'review.csv').open(newline='') as result:
                row = next(csv.DictReader(result))
            self.assertEqual(row['region_status'], 'low_confidence')
            self.assertLess(float(row['region_confidence']), 0.60)
            self.assertEqual(row['region_model'], 'intern-decision-4b-q8')
            self.assertEqual(row['region_evidence'], 'combined')

    def test_conflicting_explicit_locations_are_passed_to_model_for_review(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text(
                'Description,Location,Sub Description,Amount\n'
                'Kumo Atelier 41,"Tokyo, Japan","Toronto, Ontario",10\n',
                encoding='utf-8',
            )
            args = region_split.parser().parse_args([
                str(source), '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])
            def fake_urlopen(request, timeout):
                return io.BytesIO(fake_model_response(request.data))

            with patch.object(region_split, 'urlopen', side_effect=fake_urlopen) as urlopen:
                counts = region_split.run(args)

            self.assertEqual(counts['review'], 1)
            self.assertEqual(urlopen.call_count, 2)
            with (root / 'out' / 'review.csv').open(newline='') as result:
                row = next(csv.DictReader(result))
            self.assertEqual(row['region_status'], 'insufficient_evidence')
            self.assertEqual(row['region_model'], 'intern-decision-4b-q8')
            self.assertEqual(row['region_evidence'], 'combined')

    def test_merchant_substring_and_unknown_text_still_use_model(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text(
                'Description,Amount\nTokyo Sushi,10\nMYSTERY,20\n',
                encoding='utf-8',
            )
            args = region_split.parser().parse_args([
                str(source), '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])

            def fake_urlopen(request, timeout):
                return io.BytesIO(fake_model_response(request.data))

            with patch.object(region_split, 'urlopen', side_effect=fake_urlopen) as urlopen:
                region_split.run(args)

            self.assertEqual(urlopen.call_count, 2)
            with (root / 'out' / 'review.csv').open(newline='') as result:
                rows = list(csv.DictReader(result))
            self.assertEqual({row['Description'] for row in rows}, {'MYSTERY', 'Tokyo Sushi'})

    def test_accepted_location_first_result_skips_combined_model_call(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text(
                'Description,Sub Description\ncoop sapporo,Sapporo (Apple Pay)\n',
                encoding='utf-8',
            )
            args = region_split.parser().parse_args([
                str(source), '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])

            def fake_urlopen(request, timeout):
                return io.BytesIO(fake_model_response(request.data))

            with patch.object(region_split, 'urlopen', side_effect=fake_urlopen) as urlopen:
                counts = region_split.run(args)

            self.assertEqual(counts['japan'], 1)
            urlopen.assert_called_once()
            with (root / 'out' / 'japan.csv').open(newline='') as result:
                row = next(csv.DictReader(result))
            self.assertEqual(row['region_evidence'], 'location')
            self.assertGreater(float(row['region_probability_japan']), 0.60)

    def test_low_location_score_falls_back_to_combined_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text(
                'Description,Sub Description\nFictional Lantern House 47,Sibuyaku\n',
                encoding='utf-8',
            )
            args = region_split.parser().parse_args([
                str(source), '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])

            def fake_urlopen(request, timeout):
                return io.BytesIO(fake_model_response(request.data))

            with patch.object(region_split, 'urlopen', side_effect=fake_urlopen) as urlopen:
                counts = region_split.run(args)

            self.assertEqual(counts['japan'], 1)
            self.assertEqual(urlopen.call_count, 2)
            with (root / 'out' / 'japan.csv').open(newline='') as result:
                row = next(csv.DictReader(result))
            self.assertEqual(row['region_evidence'], 'combined')
            self.assertGreater(float(row['region_probability_japan']), 0.60)

    def test_location_only_uncertainty_does_not_repeat_identical_model_payload(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text(
                'Location,Amount\nFrogsparku,10\nFrogsparku,20\n',
                encoding='utf-8',
            )
            args = region_split.parser().parse_args([
                str(source), '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])

            def fake_urlopen(request, timeout):
                return io.BytesIO(fake_model_response(request.data))

            with patch.object(region_split, 'urlopen', side_effect=fake_urlopen) as urlopen:
                counts = region_split.run(args)

            self.assertEqual(counts['review'], 2)
            urlopen.assert_called_once()
            with (root / 'out' / 'review.csv').open(newline='') as result:
                rows = list(csv.DictReader(result))
            self.assertEqual({row['region_evidence'] for row in rows}, {'location'})

    def test_location_column_must_be_selected_as_text(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'transactions.csv'
            source.write_text('Description,Sub Description\nCafe,Tokyo\n', encoding='utf-8')
            args = region_split.parser().parse_args([
                str(source), '--text-column', 'Description',
                '--location-column', 'Sub Description',
                '--output-dir', str(root / 'out'),
                '--endpoint', 'http://127.0.0.1:9292/v1/completions',
            ])
            with self.assertRaisesRegex(ValueError, 'also be selected'):
                region_split.run(args)

    def test_prompt_prioritizes_purchase_location_and_treats_merchant_name_as_weak_evidence(self):
        prompt = region_split.build_prompt({
            'Description': 'Kumo Atelier 41',
            'Sub Description': 'Tokyo (Apple Pay)',
        })
        self.assertIn("purchase took place", prompt)
        self.assertIn('merchant is', prompt)
        self.assertIn('Payment annotations', prompt)
        self.assertIn('does not establish Japan', prompt)
        self.assertIn('equally explicit location fields disagree', prompt)
        self.assertIn('si/shi', prompt)
        self.assertIn('suffix alone', prompt)
        self.assertIn('Frogsparku', prompt)


if __name__ == '__main__':
    unittest.main()
