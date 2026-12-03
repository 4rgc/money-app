import unittest

from money.retrieval_eval import retrieval_metrics


class RetrievalEvalTests(unittest.TestCase):
    def test_generator_materialized_and_overlong_results_bounded(self):
        examples = ({'description': 'fictional', 'merchant_id': 'b', 'country': 'CA'}
                    for _ in range(1))
        result = retrieval_metrics(
            examples, lambda *_: [{'id': 'a'}, {'id': 'x'}, {'id': 'b'}], ks=(1, 2))
        self.assertEqual(1, result['CA']['candidate_misses'])
        self.assertEqual(0.0, result['CA']['recall_at']['2'])

    def test_rejects_unknown_country_and_invalid_k(self):
        with self.assertRaisesRegex(ValueError, 'country'):
            retrieval_metrics([{'description': 'x', 'merchant_id': 'm', 'country': 'XX'}],
                              lambda *_: [])
        with self.assertRaises(ValueError):
            retrieval_metrics([], lambda *_: [], ks=(True,))

    def test_validates_confirmed_fields(self):
        for row in (
            {'description': '', 'merchant_id': 'm', 'country': 'CA'},
            {'description': 'x', 'merchant_id': '', 'country': 'CA'},
        ):
            with self.assertRaises(ValueError):
                retrieval_metrics([row], lambda *_: [])


if __name__ == '__main__':
    unittest.main()
