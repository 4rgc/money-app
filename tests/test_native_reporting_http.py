import unittest

import test_currency_matching_http as matching


class NativeReportingHTTPTests(unittest.TestCase):
    base = matching.CurrencyMatchingHTTPTests
    setUp = base.setUp
    charge = base.charge
    start = base.start
    stop = base.stop
    request = base.request
    selection = base.selection

    def test_review_save_receipt_match_and_reports_over_http(self):
        status, listing = self.request('GET', '/api/paypal/native-purchases?state=review')
        self.assertEqual((status, listing['total'], listing['items'][0]['conditions']),
                         (200, 1, ['category_review', 'matching_needed', 'cad_value_unavailable']))
        item = listing['items'][0]
        body = {'group_id': self.group, 'event_key': self.event, 'expected_review_version': item['review_version'],
                'category': 'Software', 'irregular': False, 'group_name': '', 'operation_id': '3' * 32}
        self.assertEqual(self.request('POST', '/api/paypal/native-purchases/category', body)[0], 200)
        self.assertEqual(self.request('POST', '/api/paypal/native-purchases/category', body)[0], 409)
        status, saved = self.request('GET', '/api/paypal/native-purchases/operations?operation_id=' + '3' * 32)
        self.assertEqual((status, saved['receipt']['result']['category']), (200, 'Software'))
        self.assertEqual(self.request('GET', '/api/paypal/native-purchases/operations?operation_id=' + 'a' * 32)[1]['receipt'],
                         None)
        self.assertEqual(self.request('POST', '/api/paypal/native-purchases/category', dict(body, extra=1))[0], 400)
        self.assertEqual(self.request('GET', '/api/paypal/native-purchases?state=nope')[0], 400)
        status, dashboard = self.request('GET', '/api/dashboard?month=2017-01&basis=actual&all=1')
        self.assertEqual((status, dashboard['coverage']['paypal_cad_unavailable_count'],
                          dashboard['coverage']['paypal_native_review_count']), (200, 1, 0))
        selection = self.selection()
        preview = self.request('POST', '/api/paypal/currency-match/preview', selection)[1]
        self.assertEqual(self.request('POST', '/api/paypal/currency-match', dict(
            selection, preview_token=preview['preview_token'], operation_id='4' * 32, confirm=True))[0], 200)
        status, listing = self.request('GET', '/api/paypal/native-purchases')
        self.assertEqual((listing['items'][0]['conditions'], listing['items'][0]['cad_amount_cents']), ([], -1500))
        dashboard = self.request('GET', '/api/dashboard?month=2017-01&basis=actual&all=1')[1]
        self.assertEqual((dashboard['total_cents'], dashboard['coverage']['paypal_cad_unavailable_count']), (1500, 0))
        self.assertEqual(self.request('GET', '/api/paypal/problems')[1]['problems'], [])


if __name__ == '__main__':
    unittest.main()
