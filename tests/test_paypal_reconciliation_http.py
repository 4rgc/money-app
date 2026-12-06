from money.ledger import Ledger
from money import merchant_rules
from test_reporting_http import HTTPFixture
from test_paypal_workflow import paypal_csv, pp_row


class PayPalReconciliationHTTPTests(HTTPFixture):
    def seed(self):
        ledger = Ledger(self.path)
        try:
            with ledger.db:
                merchant_rules.save_rule(ledger.db, scope='exact_description',
                    value='PAYPAL * Fictional Orbit', account='Fictional bank', category='Shopping')
            bank = ledger.preview('Date,Description,Amount\n2026-11-25,PAYPAL * Fictional Orbit,-17.43\n',
                                  'Fictional bank', {})
            ledger.commit(bank['token'], [0])
            account = ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']
            preview = ledger.preview(paypal_csv([
                pp_row('Express Checkout Payment', 'Completed', 'CAD', '-17.43', name='Fictional Orbit'),
                pp_row('Bank Deposit to PP Account', 'Pending', 'CAD', '17.43'),
            ]), account_id=account['id'], mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
            ledger.commit(preview['token'], [0])
        finally:
            ledger.db.close()

    def test_inventory_preview_atomic_confirmation_receipt_restart_and_source_preservation(self):
        self.seed()
        status, inventory, _ = self.request('GET', '/api/paypal/reconciliation')
        self.assertEqual(status, 200)
        bank = inventory['items'][0]['bank']['id']
        fields = {'bank_id': bank, 'include_manual': False, 'remember': True}
        source = self.request('GET', f'/api/transactions/source?id={bank}')[1]
        status, preview, _ = self.request('POST', '/api/paypal/reconciliation/preview', fields)
        self.assertEqual(status, 200, preview)
        payload = dict(fields, preview_token=preview['preview_token'], operation_id='d' * 32, confirm=True)
        status, saved, _ = self.request('POST', '/api/paypal/reconciliation', payload)
        self.assertEqual(status, 200, saved)
        self.assertEqual(saved['result']['after_cents'], 1743)
        self.assertEqual(self.request('POST', '/api/paypal/reconciliation', payload)[0], 409)
        self.assertEqual(self.request('GET', f'/api/transactions/source?id={bank}')[1], source)
        self.restart_backend()
        self.assertEqual(self.request('GET', '/api/planning/operations?operation_id=' + 'd' * 32)[1]['receipt'],
                         saved['receipt'])
        status, operation, _ = self.request('GET',
            '/api/paypal/reconciliation/operations?operation_id=' + 'd' * 32)
        self.assertEqual(status, 200)
        self.assertEqual(operation['workspace_id'], self.request('GET', '/api/workspace')[1]['workspace_id'])
        self.assertEqual(operation['receipt'], saved['receipt'])
        self.assertEqual(self.request('GET', '/api/paypal/reconciliation')[1]['total'], 0)

    def test_invalid_unknown_fields_false_confirmation_and_foreign_workspace_reject(self):
        self.seed()
        bank = self.request('GET', '/api/paypal/reconciliation')[1]['items'][0]['bank']['id']
        fields = {'bank_id': bank, 'include_manual': False, 'remember': False}
        preview = self.request('POST', '/api/paypal/reconciliation/preview', fields)[1]
        payload = dict(fields, preview_token=preview['preview_token'], operation_id='d' * 32, confirm=True)
        for bad in (dict(payload, confirm=False), dict(payload, extra=1), dict(payload, bank_id=True)):
            self.assertEqual(self.request('POST', '/api/paypal/reconciliation', bad)[0], 400)
        self.assertEqual(self.request('POST', '/api/paypal/reconciliation', payload, {
            'Origin': self.origin, 'Content-Type': 'application/json', 'X-Money-Workspace': 'old-workspace'})[0], 409)
        self.assertEqual(self.request('POST', '/api/paypal/reconciliation', payload, {
            'Origin': 'https://hostile.invalid', 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.request('GET', '/api/paypal/reconciliation?limit=101')[0], 400)
        self.assertEqual(self.request('GET', '/api/paypal/reconciliation?extra=1')[0], 400)

    def test_read_only_preview_returns_an_explained_future_reuse_blocker_without_mutating(self):
        self.seed()
        bank = self.request('GET', '/api/paypal/reconciliation')[1]['items'][0]['bank']['id']
        ledger = Ledger(self.path)
        try:
            with ledger.db:
                merchant_rules.save_rule(ledger.db, scope='exact_description',
                    value='Fictional Orbit', account='Fictional PayPal',
                    institution='PayPal', always_review=True)
            before = '\n'.join(ledger.db.iterdump())
            status, result, _ = self.request('POST', '/api/paypal/reconciliation/preview', {
                'bank_id': bank, 'include_manual': False, 'remember': True})
            self.assertEqual(status, 200)
            self.assertTrue(result['blocked'])
            self.assertIn('future reuse', result['reason'])
            self.assertEqual(before, '\n'.join(ledger.db.iterdump()))
        finally:
            ledger.db.close()
