from money.ledger import Ledger
from test_reporting_http import HTTPFixture
from test_paypal_reprocessing import import_legacy_group
from test_paypal_workflow import pp_row


class PayPalReprocessingHTTPTests(HTTPFixture):
    def old_group(self):
        ledger = Ledger(self.path)
        try:
            account = ledger.create_account('Fictional HTTP PayPal', 'a' * 32, 'paypal')['account']
            return import_legacy_group(ledger, account, [
                pp_row('Express Checkout Payment', 'Completed', 'CAD', '-13.17',
                       name='Fictional HTTP Hazel', transaction_id='fictional-http-sale'),
                pp_row('General Authorization', 'Completed', 'CAD', '-13.17',
                       name='Fictional HTTP Hazel', transaction_id='fictional-http-authorization'),
            ])
        finally:
            ledger.db.close()

    def test_explicit_reprocessing_preview_commit_exact_receipt_restart_and_stale_report(self):
        group = self.old_group()
        old_report = self.request('GET', '/api/dashboard?month=2026-11')[1]
        before = self.request('GET', '/api/paypal/groups?id=' + group)[1]
        status, preview, _ = self.request('POST', '/api/paypal/reprocess/preview', {'group_ids': [group]})
        self.assertEqual(status, 200, preview)
        self.assertEqual(preview['resolved'], 1)
        self.assertEqual(self.request('GET', '/api/paypal/groups?id=' + group)[1], before)
        payload = {'group_ids': [group], 'interpretation_version': preview['interpretation_version'],
                   'preview_token': preview['preview_token'], 'operation_id': 'b' * 32, 'confirm': True}
        status, saved, _ = self.request('POST', '/api/paypal/reprocess', payload)
        self.assertEqual(status, 200, saved)
        self.assertEqual(saved['result']['resolved'], 1)
        self.assertEqual(saved['receipt']['kind'], 'paypal_reprocess')
        self.assertEqual(self.request('GET', '/api/planning/operations?operation_id=' + 'b' * 32)[1]['receipt'],
                         saved['receipt'])
        self.assertEqual(self.request('POST', '/api/paypal/reprocess', payload)[0], 409)
        self.assertEqual(self.request('GET', '/api/dashboard/transactions?month=2026-11&snapshot_id=' +
                                      old_report['snapshot_id'])[0], 409)
        self.assertEqual(self.request('GET', '/api/paypal/problems')[1], {'problems': []})
        self.restart_backend()
        self.assertEqual(self.request('GET', '/api/planning/operations?operation_id=' + 'b' * 32)[1]['receipt'],
                         saved['receipt'])
        self.assertEqual(len(self.request('GET', '/api/transactions')[1]), 1)

    def test_reprocessing_rejects_unknown_fields_false_confirmation_stale_workspace_and_origin(self):
        group = self.old_group()
        status, preview, _ = self.request('POST', '/api/paypal/reprocess/preview', {'group_ids': [group]})
        self.assertEqual(status, 200)
        payload = {'group_ids': [group], 'interpretation_version': preview['interpretation_version'],
                   'preview_token': preview['preview_token'], 'operation_id': 'b' * 32, 'confirm': True}
        self.assertEqual(self.request('POST', '/api/paypal/reprocess/preview',
            {'group_ids': [group], 'confirm': True})[0], 400)
        self.assertEqual(self.request('POST', '/api/paypal/reprocess', dict(payload, confirm=False))[0], 400)
        self.assertEqual(self.request('POST', '/api/paypal/reprocess', dict(payload, unexpected=1))[0], 400)
        self.assertEqual(self.request('POST', '/api/paypal/reprocess', payload, {
            'Origin': 'https://hostile.invalid', 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.request('POST', '/api/paypal/reprocess', payload, {
            'Origin': self.origin, 'Content-Type': 'application/json', 'X-Money-Workspace': 'fictional-stale-workspace'})[0], 409)
        self.assertEqual(self.request('GET', '/api/transactions')[1], [])
        self.assertEqual(self.request('GET', '/api/planning/operations?operation_id=' + 'b' * 32)[1]['status'], 'absent')
