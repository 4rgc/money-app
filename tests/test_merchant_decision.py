import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import time
import unittest
from unittest import mock

from money.merchant_decision import (
    DecisionUnavailable, MerchantDecisionAdapter, resolve_merchant,
)


def candidate(identifier='local:1'):
    return {'id': identifier, 'canonical_name': 'Fictional Cafe', 'country': 'CA',
            'alias': 'Fictional Cafe', 'business_evidence': 'restaurant',
            'retrieval_features': {'exact': True}}


class MerchantDecisionTests(unittest.TestCase):
    def adapter(self, response, **kwargs):
        return MerchantDecisionAdapter(transport=lambda *_: response, **kwargs)

    def test_valid_accept_is_proposal_not_auto_accept(self):
        result = self.adapter('{"merchant":"A"}').decide('Fictional Cafe', [candidate()])
        self.assertEqual(result['status'], 'review')
        self.assertEqual(result['candidate_id'], 'local:1')
        self.assertFalse(result['auto_accepted'])
        self.assertIn('prompt_version', result)

    def test_reject_and_uncertain_intents(self):
        for symbol, intent in (('Y', 'reject_all'), ('Z', 'uncertain')):
            result = self.adapter(json.dumps({'merchant': symbol})
                                  ).decide('Cafe', [candidate()])
            self.assertEqual(result['intent'], intent)

    def test_malformed_extra_fields_and_invented_ids_rejected(self):
        outputs = (
            '{broken',
            json.dumps({'merchant': 'B'}),
            json.dumps({'merchant': 'A', 'confidence': 0.99}),
            json.dumps({'merchant': 3}),
        )
        for output in outputs:
            result = self.adapter(output).decide('Cafe', [candidate()])
            self.assertEqual(result['status'], 'unresolved')
            self.assertEqual(result['reason'], 'invalid_model_output')

    def test_retries_only_availability_and_bounds_attempts(self):
        calls = []
        def transport(*_):
            calls.append(1)
            if len(calls) == 1:
                raise DecisionUnavailable('transient')
            return '{"merchant":"Z"}'
        result = MerchantDecisionAdapter(transport=transport, attempts=2).decide(
            'Cafe', [candidate()])
        self.assertEqual(len(calls), 2)
        self.assertEqual(result['attempts'], 2)
        calls.clear()
        def malformed(*_):
            calls.append(1)
            return '{bad'
        result = MerchantDecisionAdapter(transport=malformed, attempts=3).decide(
            'Cafe', [candidate()])
        self.assertEqual(len(calls), 1)  # malformed output does not retry
        self.assertEqual(result['reason'], 'invalid_model_output')

    def test_timeout_unavailable_does_not_leak_error_or_text(self):
        def offline(*_):
            raise RuntimeError('PRIVATE TRANSACTION SECRET')
        result = MerchantDecisionAdapter(transport=offline, attempts=2).decide(
            'PRIVATE TRANSACTION SECRET', [candidate()])
        self.assertEqual(result['reason'], 'model_unavailable')
        self.assertNotIn('PRIVATE', repr(result))
        self.assertEqual(result['attempts'], 1)

    def test_limits(self):
        adapter = self.adapter('{"merchant":"Z"}')
        with self.assertRaises(ValueError):
            adapter.decide('x' * 2001, [candidate()])
        with self.assertRaises(ValueError):
            adapter.decide('x', [candidate(str(n)) for n in range(11)])
        with self.assertRaises(ValueError):
            adapter.decide('x', [candidate('x' * 201)])
        with self.assertRaises(ValueError):
            MerchantDecisionAdapter(timeout=11)
        with self.assertRaises(ValueError):
            MerchantDecisionAdapter(timeout=True)
        with self.assertRaises(ValueError):
            MerchantDecisionAdapter(attempts=4)

    def test_ten_candidates_with_maximum_evidence_fit_bounded_request(self):
        candidates = []
        for number in range(10):
            item = candidate(f'local:{number}')
            item.update({
                'canonical_name': 'N' * 300, 'alias': 'A' * 300,
                'business_evidence': 'E' * 300,
                'retrieval_features': {
                    'exact': True, 'substring': True, 'fuzzy_similarity': 0.5,
                    'matched_variant': 'V' * 300, 'ignored': 'x' * 100000,
                },
            })
            candidates.append(item)
        result = self.adapter('{"merchant":"Z"}').decide(
            'Original ' * 100, candidates,
            history=[{'merchant_id': 'M' * 2000, 'description': 'D' * 2000}
                     for _ in range(5)])
        self.assertEqual(result['intent'], 'uncertain')

    def test_endpoint_must_be_literal_loopback_and_no_userinfo_or_query(self):
        for endpoint in ('http://example.com:9292/v1/completions',
                         'http://127.0.0.1:9292/?to=evil',
                         'http://user@127.0.0.1:9292/v1/completions',
                         'https://127.0.0.1:9292/v1/completions'):
            with self.assertRaises(ValueError):
                MerchantDecisionAdapter(endpoint=endpoint)
        self.assertEqual(MerchantDecisionAdapter(endpoint='http://[::1]:9292').endpoint,
                         'http://[::1]:9292/v1/completions')

    def test_confirmed_skips_all_inference_and_carries_provenance(self):
        class NoTouchIndex:
            def candidates(self, *_args, **_kwargs):
                raise AssertionError('retrieval must not run')
        class NoTouchAdapter:
            def decide(self, *_args, **_kwargs):
                raise AssertionError('inference must not run')
        result = resolve_merchant('Private text', NoTouchIndex(), confirmed={
            'status': 'confirmed', 'candidate_id': 'user:1', 'rule_version': 'r2'
        }, adapter=NoTouchAdapter())
        self.assertEqual(result['candidate_id'], 'user:1')
        self.assertEqual(result['provenance'], 'user_confirmed')
        self.assertEqual(result['rule_version'], 'r2')
        self.assertIsNone(result.get('confidence'))
        self.assertIsNone(result.get('category'))
        self.assertIsNone(result.get('category_provenance'))

    def test_invalid_or_review_confirmed_results_never_autoaccept_or_infer(self):
        class NoTouchIndex:
            def candidates(self, *_args, **_kwargs):
                raise AssertionError('review decisions must not infer')
        for confirmed in ({}, {'status': 'review', 'candidate_id': None},
                          {'always_review': True, 'candidate_id': 'user:1'},
                          {'candidate_id': 'reject_all'}):
            result = resolve_merchant('text', NoTouchIndex(), confirmed=confirmed)
            self.assertFalse(result['auto_accepted'])
            self.assertIn(result['status'], {'review', 'unresolved'})

    def test_no_candidates_and_missing_model_remain_unresolved(self):
        class EmptyIndex:
            def candidates(self, *_args, **_kwargs):
                return []
        result = resolve_merchant('Fictional Cafe', EmptyIndex(),
                                  adapter=self.adapter('{}'))
        self.assertEqual(result['reason'], 'no_candidates')
        class SomeIndex:
            def candidates(self, *_args, **_kwargs):
                return [candidate()]
        result = resolve_merchant('Fictional Cafe', SomeIndex())
        self.assertEqual(result['reason'], 'model_unavailable')

    def test_model_result_has_retrieval_and_model_provenance(self):
        from money.merchant_decision import PROMPT_VERSION, ADAPTER_VERSION
        from money.normalization import NORMALIZATION_VERSION

        class SomeIndex:
            def candidates(self, *_args, **_kwargs):
                return [candidate()]
        adapter = self.adapter('{"merchant":"Y"}')
        result = resolve_merchant('Fictional Cafe', SomeIndex(), adapter=adapter)
        self.assertEqual(result['provenance'], 'local_model_proposal')
        self.assertEqual(result['retrieval_version'], 'merchant-index-candidates-v1')
        self.assertEqual(result['model_version'], 'intern-decision-4b-q8')
        self.assertEqual(result['prompt_version'], PROMPT_VERSION)
        self.assertEqual(result['adapter_version'], ADAPTER_VERSION)
        self.assertEqual(result['normalization_version'], NORMALIZATION_VERSION)
        self.assertIsNone(result.get('confidence'))

    def test_local_http_stub_and_redirect_rejected(self):
        class Handler(BaseHTTPRequestHandler):
            status = 200
            response_body = None
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(self.status)
                if self.status == 302:
                    self.send_header('Location', 'http://example.invalid/steal')
                else:
                    self.send_header('Content-Type', 'application/json')
                self.end_headers()
                if self.status == 200:
                    payload = self.response_body or {'choices': [{'text': '{"merchant":"Z"}'}]}
                    self.wfile.write(json.dumps(payload).encode())
            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            endpoint = f'http://127.0.0.1:{server.server_port}/v1/completions'
            proxy = f'http://127.0.0.1:{server.server_port + 1}'
            with mock.patch.dict(os.environ, {
                    'HTTP_PROXY': proxy, 'http_proxy': proxy, 'HTTPS_PROXY': proxy,
                    'https_proxy': proxy, 'NO_PROXY': '', 'no_proxy': ''}):
                result = MerchantDecisionAdapter(endpoint=endpoint, attempts=1).decide(
                    'Fictional Cafe', [candidate()])
            self.assertEqual(result['intent'], 'uncertain')
            Handler.response_body = {'choices': [{'text': 'A"}'}]}
            result = MerchantDecisionAdapter(endpoint=endpoint, attempts=1).decide(
                'Fictional Cafe', [candidate()])
            self.assertEqual(result['intent'], 'accept')
            self.assertEqual(result['candidate_id'], 'local:1')
            Handler.status = 302
            result = MerchantDecisionAdapter(endpoint=endpoint, attempts=1).decide(
                'Fictional Cafe', [candidate()])
            self.assertEqual(result['reason'], 'model_unavailable')
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_http_retry_policy_and_actual_attempt_count(self):
        class Handler(BaseHTTPRequestHandler):
            status = 200
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(self.status)
                self.end_headers()
                self.wfile.write(b'{"choices":[{"text":"Z"}]}')
            def log_message(self, *_args):
                pass
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        endpoint = f'http://127.0.0.1:{server.server_port}/v1/completions'
        try:
            Handler.status = 400
            result = MerchantDecisionAdapter(endpoint=endpoint, attempts=3).decide(
                'Cafe', [candidate()])
            self.assertEqual(result['attempts'], 1)
            Handler.status = 503
            calls = []
            def transport(*args):
                calls.append(1)
                from money.merchant_decision import _http_transport
                return _http_transport(*args)
            result = MerchantDecisionAdapter(endpoint=endpoint, attempts=3,
                                             transport=transport).decide('Cafe', [candidate()])
            self.assertEqual(len(calls), 3)
            self.assertEqual(result['attempts'], 3)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_http_stalled_headers_and_trickled_body_obey_deadline(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                if self.path == '/headers':
                    time.sleep(0.4)
                    try:
                        self.send_response(200)
                        self.end_headers()
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    return
                if self.path == '/header-trickle':
                    for byte in b'HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\n':
                        try:
                            self.wfile.write(bytes([byte]))
                            self.wfile.flush()
                        except (BrokenPipeError, ConnectionResetError):
                            break
                        time.sleep(0.04)
                    return
                self.send_response(200)
                self.send_header('Content-Length', '100')
                self.end_headers()
                for _ in range(100):
                    try:
                        self.wfile.write(b' ')
                        self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError):
                        break
                    time.sleep(0.05)
            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        server.daemon_threads = True
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for path in ('/headers', '/trickle', '/header-trickle'):
                adapter = MerchantDecisionAdapter(
                    endpoint=f'http://127.0.0.1:{server.server_port}{path}',
                    timeout=0.15, attempts=1)
                started = time.monotonic()
                result = adapter.decide('FICTIONAL SECRET TEXT', [candidate()])
                elapsed = time.monotonic() - started
                self.assertLess(elapsed, 1.5)
                self.assertEqual(result['status'], 'unresolved')
                self.assertNotIn('FICTIONAL', repr(result))
                self.assertNotIn('PRIVATE', repr(result))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_oversized_http_response_is_not_retried(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'x' * 5000
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            adapter = MerchantDecisionAdapter(
                endpoint=f'http://127.0.0.1:{server.server_port}/',
                timeout=1, attempts=3)
            result = adapter.decide('FICTIONAL OVERSIZE TEST', [candidate()])
            self.assertEqual(result['status'], 'unresolved')
            self.assertEqual(result['attempts'], 1)
            self.assertNotIn('FICTIONAL', repr(result))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == '__main__':
    unittest.main()
