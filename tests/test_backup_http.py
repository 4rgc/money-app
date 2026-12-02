import base64

from test_reporting_http import HTTPFixture


class BackupHTTPTests(HTTPFixture):
    def test_runtime_restore_download_preview_receipt_and_stale_tab_guard(self):
        self.add()
        old = self.request('GET', '/api/workspace')[1]['workspace_id']
        status, backup, _ = self.request('POST', '/api/backups', {})
        self.assertEqual(status, 200)
        status, package, headers = self.request('GET', '/api/backups/download?token=' + backup['download_token'])
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertIn('attachment', headers['Content-Disposition'])
        self.add('2026-11-02', '-20.00')
        status, preview, _ = self.request('POST', '/api/restore/preview', {
            'package_base64': base64.b64encode(package).decode()})
        self.assertEqual(status, 200)
        operation = 'd' * 32
        request = {'preview_token': preview['preview_token'], 'operation_id': operation, 'confirm': True}
        status, restored, _ = self.request('POST', '/api/restore', request)
        self.assertEqual(status, 200)
        self.assertEqual(restored['status'], 'saved')
        self.assertEqual(self.request('GET', '/api/restore/status?operation_id=' + operation)[1], restored)
        self.assertNotEqual(restored['receipt']['workspace_id'], old)
        dashboard = self.request('GET', '/api/dashboard?month=2026-11')[1]
        self.assertEqual(dashboard['total_cents'], 1001)
        self.assertEqual(dashboard['workspace_id'], restored['receipt']['workspace_id'])
        status, recovery, _ = self.request('GET', '/api/backups/recovery?operation_id=' + operation)
        self.assertEqual(status, 200)
        self.assertTrue(recovery.startswith(b'PK'))
        self.assertEqual(self.request('POST', '/api/backups', {})[0], 409)
        self.workspace = old
        self.assertEqual(self.request('POST', '/api/backups', {})[0], 409)
        self.workspace = restored['receipt']['workspace_id']
        self.assertEqual(self.request('POST', '/api/backups', {})[0], 200)
        self.restart_backend()
        self.assertEqual(self.request('GET', '/api/workspace')[1]['workspace_id'], self.workspace)
        self.assertEqual(self.request('GET', '/api/restore/status?operation_id=' + operation)[1], restored)
        self.workspace = old
        self.assertEqual(self.request('GET', '/api/budgets?month=2027-01')[0], 409)

    def test_restore_security_tokens_explicit_consent_and_upload_validation(self):
        self.assertEqual(self.request('GET', '/api/backups/download?token=../../private')[0], 400)
        self.assertEqual(self.request('POST', '/api/restore/preview', {'package_base64': 'not base64'})[0], 400)
        self.assertEqual(self.request('POST', '/api/restore/preview', {'path': '/private.sqlite'})[0], 400)
        self.assertEqual(self.request('POST', '/api/restore',
            {'preview_token': 'missing', 'operation_id': 'e' * 32, 'confirm': False})[0], 400)
        self.assertEqual(self.request('POST', '/api/backups', {},
            headers={'Origin': 'https://outside.invalid', 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.request('GET', '/api/restore/status?operation_id=' + 'e' * 32)[1],
                         {'status': 'absent', 'receipt': None})
