import json
import math
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from money.categorization import (
    CATEGORIES, CATEGORY_SET_VERSION, CategoryDecisionAdapter, propose,
)
from money.merchant_decision import DecisionRejected, DecisionUnavailable


def evidence(**updates):
    value = {
        'description': 'Fictional service subscription',
        'kind': 'expense', 'kind_confirmed': True,
        'amount_direction': 'outflow', 'country': None,
    }
    value.update(updates)
    return value


class FakeAdapter:
    model = 'fictional-local'

    def __init__(self, scores=None, choice='expense'):
        self.scores = scores or {**{name: -5.0 for name in CATEGORIES},
                                 'insufficient': -10.0, 'Entertainment': 0.0}
        self.choice = choice
        self.calls = []

    def decide(self, item, *, decision):
        self.calls.append(decision)
        return {'choice': self.choice} if decision == 'type' else {'scores': self.scores}


def completion(choice, logprobs=None):
    item = {'text': choice + '"}'}
    if logprobs is not None:
        item['logprobs'] = {'content': [{'top_logprobs': logprobs}]}
    return json.dumps({'choices': [item]})


class CategorizationTests(unittest.TestCase):
    def test_online_subscription_category_does_not_need_index(self):
        adapter = FakeAdapter()
        result = propose(evidence(description='Spotify monthly subscription'), adapter=adapter)
        self.assertEqual(result['proposed_category'], 'Entertainment')
        self.assertEqual(result['category'], 'Uncategorized')
        self.assertFalse(result['auto_accepted'])
        self.assertEqual(adapter.calls, ['category'])
        self.assertEqual(set(result['category_scores']), set(CATEGORIES))
        self.assertGreaterEqual(result['insufficient_score'], 0)

    def test_health_category_is_a_canonical_proposal(self):
        scores = {name: -5.0 for name in CATEGORIES}
        scores.update(insufficient=-10.0, Health=0.0)
        result = propose(evidence(description='Fictional dental clinic'), adapter=FakeAdapter(scores))
        self.assertIn('Health', CATEGORIES)
        self.assertEqual(result['proposed_category'], 'Health')
        self.assertEqual(result['category'], 'Uncategorized')
        self.assertEqual(result['provenance']['category_set_version'], CATEGORY_SET_VERSION)
        self.assertEqual(CATEGORY_SET_VERSION, 'spending-categories-v2')

    def test_unconfirmed_type_is_a_separate_proposal_and_call(self):
        adapter = FakeAdapter(choice='expense')
        result = propose(evidence(kind='unreviewed', kind_confirmed=False), adapter=adapter)
        self.assertEqual(adapter.calls, ['type', 'category'])
        self.assertEqual(result['proposed_kind'], 'expense')
        self.assertEqual(result['proposed_category'], 'Entertainment')
        self.assertFalse(result['auto_accepted'])

    def test_insufficient_type_does_not_block_independent_category_proposal(self):
        class UncertainType(FakeAdapter):
            def decide(self, item, *, decision):
                self.calls.append(decision)
                return {'choice': 'insufficient'} if decision == 'type' else {'scores': self.scores}
        adapter = UncertainType()
        result = propose(evidence(kind='unreviewed', kind_confirmed=False,
                                  amount_direction='unknown'), adapter=adapter)
        self.assertEqual(adapter.calls, ['type', 'category'])
        self.assertIsNone(result['proposed_kind'])
        self.assertEqual(result['proposed_category'], 'Entertainment')
        self.assertEqual(result['status'], 'review')

    def test_confirmed_nonspending_type_suppresses_model_even_with_rule(self):
        adapter = FakeAdapter()
        for kind in ('transfer', 'investment', 'contribution', 'income'):
            result = propose(evidence(kind=kind), adapter=adapter,
                             rule={'category': 'Shopping'})
            self.assertEqual(result['status'], 'not_spending')
            self.assertIsNone(result['proposed_category'])
        self.assertEqual(adapter.calls, [])

    def test_confirmed_category_rule_wins_without_merchant_identity(self):
        result = propose(evidence(), rule={'category': 'Home', 'rule_version': 'r3'})
        self.assertEqual(result['category'], 'Home')
        self.assertEqual(result['proposed_category'], 'Home')
        self.assertEqual(result['proposed_kind'], 'expense')
        self.assertEqual(result['merchant'], {'status': 'unresolved'})
        self.assertEqual(result['provenance']['rule_version'], 'r3')
        self.assertNotIn('model_version', result['provenance'])

    def test_category_rule_does_not_confirm_unknown_type(self):
        result = propose(evidence(kind='unreviewed', kind_confirmed=False),
                         rule={'category': 'Home'})
        self.assertEqual(result['category'], 'Home')
        self.assertEqual(result['status'], 'review')
        self.assertIsNone(result['proposed_kind'])
        self.assertFalse(result['auto_accepted'])

    def test_non_spending_type_clears_unconfirmed_rule_category_assignment(self):
        for kind in ('income', 'transfer', 'investment', 'contribution'):
            adapter = FakeAdapter(choice=kind)
            result = propose(
                evidence(kind='unreviewed', kind_confirmed=False),
                adapter=adapter,
                rule={'category': 'Groceries', 'rule_version': 'r4'},
            )
            self.assertEqual(result['status'], 'not_spending')
            self.assertEqual(result['proposed_kind'], kind)
            self.assertIsNone(result['proposed_category'])
            self.assertEqual(result['category'], 'Uncategorized')
            self.assertEqual(result['provenance']['rule_version'], 'r4')
            self.assertEqual(adapter.calls, ['type'])

    def test_always_review_rule_vetoes_model(self):
        adapter = FakeAdapter()
        result = propose(evidence(), adapter=adapter, rule={'always_review': True})
        self.assertEqual(result['reason'], 'user_rule_requires_review')
        self.assertEqual(adapter.calls, [])

    def test_marketplace_identifier_alone_can_be_insufficient(self):
        scores = {name: -4.0 for name in CATEGORIES}
        scores['insufficient'] = 0.0
        result = propose(evidence(description='AMAZON MARKETPLACE'), adapter=FakeAdapter(scores))
        self.assertIsNone(result['proposed_category'])
        self.assertEqual(result['reason'], 'insufficient_category_evidence')

    def test_invalid_probability_sets_never_make_up_confidence(self):
        for scores in (
            {'Shopping': 1.0},
            {**{name: 0.0 for name in CATEGORIES}, 'insufficient': float('nan')},
            {**{name: 0.0 for name in CATEGORIES}, 'insufficient': 0.0, 'Invented': 100},
        ):
            result = propose(evidence(), adapter=FakeAdapter(scores))
            self.assertIsNone(result['proposed_category'])
            self.assertEqual(result['reason'], 'invalid_category_probabilities')
            self.assertEqual(result['category_scores']['Shopping'], 0.0)

    def test_missing_or_invalid_model_type_stops_category_call(self):
        adapter = FakeAdapter(choice='invented')
        result = propose(evidence(kind_confirmed=False), adapter=adapter)
        self.assertEqual(result['reason'], 'invalid_type_decision')
        self.assertEqual(adapter.calls, ['type'])

    def test_rejected_model_responses_are_not_reported_as_unavailable(self):
        class RejectedAdapter:
            model = 'fictional-local'

            def __init__(self, error):
                self.error = error

            def decide(self, *_args, **_kwargs):
                raise self.error('sanitized failure')

        for decision, error, reason in (
                ('type', DecisionRejected, 'invalid_type_decision'),
                ('category', DecisionRejected, 'invalid_category_decision'),
                ('type', DecisionUnavailable, 'model_unavailable'),
                ('category', DecisionUnavailable, 'model_unavailable')):
            with self.subTest(decision=decision, error=error.__name__):
                result = propose(
                    evidence(kind='unreviewed', kind_confirmed=False)
                    if decision == 'type' else evidence(),
                    adapter=RejectedAdapter(error),
                )
                self.assertEqual(result['reason'], reason)
                self.assertNotIn('sanitized failure', repr(result))

    def test_adapter_sends_bounded_loopback_localchatml_and_extracts_all_scores(self):
        sent = []
        def transport(endpoint, body, timeout):
            sent.append((endpoint, json.loads(body), timeout))
            prompt_choices = list('ABCDEFGHIJ')
            names = list(CATEGORIES) + ['insufficient']
            logs = [{'token': symbol, 'logprob': -i} for i, symbol in enumerate(prompt_choices)]
            return completion('A', logs)
        adapter = CategoryDecisionAdapter(transport=transport)
        result = adapter.decide(evidence(), decision='category')
        self.assertEqual(set(result['scores']), set(CATEGORIES) | {'insufficient'})
        self.assertEqual(len(sent), 1)
        endpoint, body, _ = sent[0]
        self.assertEqual(endpoint, 'http://127.0.0.1:9292/v1/completions')
        self.assertEqual(body['model'], 'intern-decision-4b-q8')
        self.assertEqual(body['n_probs'], 32)
        self.assertIs(body['post_sampling_probs'], False)
        self.assertEqual((body['top_k'], body['top_p'], body['min_p']), (0, 1, 0))
        self.assertNotIn('account', body['prompt'])
        self.assertNotIn('"amount":', body['prompt'])

    def test_adapter_rejects_missing_nonfinite_or_invented_symbols(self):
        good = [{'token': chr(65 + i), 'logprob': -i} for i in range(10)]
        for logs in (good[:-1], good[:-1] + [{'token': 'Z', 'logprob': 0}],
                     good[:-1] + [{'token': 'I', 'logprob': math.nan}]):
            adapter = CategoryDecisionAdapter(transport=lambda *args, logs=logs: completion('A', logs))
            with self.assertRaises(DecisionRejected):
                adapter.decide(evidence())

    def test_adapter_retries_only_unavailable_responses(self):
        attempts = []
        def transport(*args):
            attempts.append(1)
            if len(attempts) == 1:
                raise DecisionUnavailable('private input must not leak')
            return completion('A', [{'token': chr(65 + i), 'logprob': -i} for i in range(10)])
        adapter = CategoryDecisionAdapter(transport=transport, attempts=2)
        self.assertIn('scores', adapter.decide(evidence()))
        self.assertEqual(len(attempts), 2)

    def test_default_http_deadline_allows_on_demand_model_loading(self):
        payload = completion('A', [
            {'token': chr(65 + i), 'logprob': -i} for i in range(10)
        ]).encode()

        class LoadingModel(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                # A cold model is healthy but cannot answer within the old 2s limit.
                time.sleep(2.2)
                self.send_response(200)
                self.end_headers()
                try:
                    self.wfile.write(payload)
                except BrokenPipeError:
                    pass

            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(('127.0.0.1', 0), LoadingModel) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                adapter = CategoryDecisionAdapter(
                    endpoint=f'http://127.0.0.1:{server.server_port}/v1/completions',
                    attempts=1,
                )
                result = propose(evidence(), adapter=adapter)
                self.assertEqual(result['reason'], 'local_category_proposal')
            finally:
                server.shutdown()
                thread.join()

    def test_offline_rule_works_and_other_case_reviews(self):
        rule_result = propose(evidence(), rule={'category': 'Utilities'})
        offline = propose(evidence())
        self.assertEqual(rule_result['category'], 'Utilities')
        self.assertEqual(offline['reason'], 'model_unavailable')
        self.assertEqual(offline['category'], 'Uncategorized')
        self.assertEqual(offline['proposed_category'], None)

    def test_invalid_endpoint_and_time_bounds(self):
        with self.assertRaises(ValueError):
            CategoryDecisionAdapter(endpoint='http://remote.example/v1/completions')
        for timeout in (0, -1, 61, True, math.nan, math.inf):
            with self.subTest(timeout=timeout), self.assertRaises(ValueError):
                CategoryDecisionAdapter(timeout=timeout)


if __name__ == '__main__':
    unittest.main()
