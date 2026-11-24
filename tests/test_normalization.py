import unittest

from money.normalization import NORMALIZATION_VERSION, normalize_description


class DescriptionNormalizationTests(unittest.TestCase):
    def test_half_width_katakana_and_japanese_card_prefix(self):
        original = 'ｶｰﾄﾞﾘﾖｳ　ｾｲｺｰﾏｰﾄ　ｻｯﾎﾟﾛ 1028'
        result = normalize_description(original, source_profile='jp-card-csv-v1')
        self.assertEqual(result.original, original)
        self.assertEqual(result.version, NORMALIZATION_VERSION)
        self.assertIn('カードリヨウ セイコーマート サッポロ 1028', result.variants)
        self.assertIn('セイコーマート サッポロ 1028', result.variants)
        self.assertIn('セイコーマート サッポロ', result.variants)

    def test_latin_width_case_french_accents_and_mixed_script(self):
        result = normalize_description('ＡＭＺＮ　ＭＫＴＰ CA 東京 — CAFÉ DÉPÔT')
        self.assertEqual(result.variants[0], 'amzn mktp ca 東京 — café dépôt')
        self.assertIn('amzn mktp ca 東京 café dépôt', result.variants)

    def test_verified_institution_prefix_is_scoped_and_full_variant_remains(self):
        original = 'POS PURCHASE - CAFÉ CHEZ NOUS #1234'
        generic = normalize_description(original)
        scoped = normalize_description(original, source_profile='scotiabank-ca-csv-v1')
        self.assertIn('pos purchase - café chez nous #1234', generic.variants)
        self.assertNotIn('café chez nous #1234', generic.variants)
        self.assertIn('pos purchase - café chez nous #1234', scoped.variants)
        self.assertIn('café chez nous #1234', scoped.variants)
        self.assertIn('café chez nous', scoped.variants)

    def test_processor_prefix_adds_variant_without_discarding_evidence(self):
        result = normalize_description('SQ *Marché du Coin 0042')
        self.assertEqual(result.variants[0], 'sq *marché du coin 0042')
        self.assertIn('marché du coin 0042', result.variants)
        self.assertIn('marché du coin', result.variants)

    def test_unverified_tokens_are_never_removed_from_every_variant(self):
        result = normalize_description('MYSTERYTOKEN LOBLAW TORONTO')
        self.assertIn('mysterytoken loblaw toronto', result.variants)
        with self.assertRaisesRegex(ValueError, 'Unknown normalization source profile'):
            normalize_description('LOBLAW', source_profile='unverified-bank-v1')

    def test_output_is_deterministic_and_json_ready(self):
        first = normalize_description('TIM HORTONS #1234')
        second = normalize_description('TIM HORTONS #1234')
        self.assertEqual(first, second)
        self.assertEqual(first.as_dict(), {
            'original': 'TIM HORTONS #1234',
            'version': NORMALIZATION_VERSION,
            'variants': ['tim hortons #1234', 'tim hortons 1234', 'tim hortons'],
        })

    def test_empty_or_non_text_description_is_rejected(self):
        for value in ('', '   ', None, 42):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'non-empty text'):
                normalize_description(value)


if __name__ == '__main__':
    unittest.main()
