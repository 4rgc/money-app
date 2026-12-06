import time

from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money.transfers import remember_type
from test_categorization_merchant_learning import Adapter
from test_reporting_http import HTTPFixture


class RuleLifecycleHTTPTests(HTTPFixture):
    def category_rule(self):
        self.add()
        jobs = CategorizationJobs(self.path, Adapter())
        try:
            started = jobs.start()
            for _ in range(500):
                state = jobs.job(started['id'])
                if state['status'] != 'running':
                    self.assertEqual(state['status'], 'complete')
                    break
                time.sleep(.01)
            else:
                self.fail('Fictional categorization did not finish.')
            group = jobs.groups()['groups'][0]
            jobs.approve('ledger', [{'group_id': group['id'], 'revision': group['revision']}],
                         learn=True)
        finally:
            jobs.close()
        return self.request('GET', '/api/categorization/rules')[1]['rules'][0]

    def test_category_and_type_deletion_http_contract_receipt_restart_and_audit(self):
        category = self.category_rule()
        ledger = Ledger(self.path)
        try:
            with ledger.db:
                remember_type(ledger.db, 'Fictional type receipt', '', '', 'transfer')
        finally:
            ledger.db.close()
        type_rule = next(rule for rule in self.request('GET', '/api/transaction-type-rules')[1]['rules']
                         if rule['description'] == 'fictional type receipt')
        receipts = []
        for prefix, rule, source, operation in (
                ('/api/categorization/rules', category, {'source': 'ledger'}, 'c' * 32),
                ('/api/transaction-type-rules', type_rule, {}, 'd' * 32)):
            payload = {**source, 'rule_id': rule['id'], 'revision': rule['revision'], 'action': 'delete'}
            status, preview, _ = self.request('POST', prefix + '/preview', payload)
            self.assertEqual(status, 200, preview)
            submitted = dict(payload, preview_token=preview['preview_token'])
            self.assertEqual(self.request('POST', prefix + '/update', submitted)[0], 400)
            submitted['operation_id'] = operation
            status, result, _ = self.request('POST', prefix + '/update', submitted)
            self.assertEqual(status, 200, result)
            self.assertTrue(result['deleted'])
            self.assertNotIn(rule['id'], [row['id'] for row in self.request('GET', prefix)[1]['rules']])
            audit = next(row for row in self.request('GET', prefix + '?include_deleted=1')[1]['rules']
                         if row['id'] == rule['id'])
            self.assertEqual((audit['id'], audit['active'], audit['deleted']), (rule['id'], 0, 1))
            status, saved, _ = self.request('GET', '/api/planning/operations?operation_id=' + operation)
            self.assertEqual(status, 200)
            self.assertEqual(saved['receipt'], result['receipt'])
            receipts.append((operation, saved))
            self.assertEqual(self.request('POST', prefix + '/update', submitted)[0], 409)
        self.restart_backend()
        for operation, saved in receipts:
            self.assertEqual(self.request('GET',
                '/api/planning/operations?operation_id=' + operation)[1], saved)

    def test_rule_deletion_rejects_hostile_origin_and_unexpected_fields(self):
        rule = self.category_rule()
        payload = {'source': 'ledger', 'rule_id': rule['id'],
                   'revision': rule['revision'], 'action': 'delete'}
        self.assertEqual(self.request('POST', '/api/categorization/rules/preview', payload,
            {'Origin': 'https://hostile.invalid', 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.request('POST', '/api/categorization/rules/preview',
            dict(payload, operation_id='e' * 32))[0], 400)
        self.assertEqual(self.request('GET', '/api/categorization/rules')[1]['rules'][0]['id'],
                         rule['id'])

    def test_rule_inspection_http_has_exact_rows_bounded_pages_and_stale_snapshot_conflicts(self):
        rule = self.category_rule()
        derived = self.add('2026-11-02')
        path = ('/api/categorization/rules/transactions'
                f"?rule_id={rule['id']}&revision={rule['revision']}&source=ledger&view=applied")
        status, inspected, _ = self.request('GET', path + '&limit=1')
        self.assertEqual(status, 200, inspected)
        self.assertEqual(inspected['total'], 1)
        self.assertEqual(inspected['items'][0]['transaction_id'], derived['id'])
        self.assertEqual(inspected['items'][0]['amount_cents'], -1001)
        self.assertEqual(inspected['items'][0]['record_kind'], 'transaction')
        self.assertNotIn('mapping', inspected['items'][0])
        self.assertNotIn('raw_source', inspected['items'][0])
        self.assertEqual(self.request('GET', path + '&limit=101')[0], 400)
        self.assertEqual(self.request('GET', path + '&offset=-1')[0], 400)
        self.assertEqual(self.request('GET', path + '&view=matches')[0], 400)
        self.add('2026-11-03')
        self.assertEqual(self.request('GET', path + '&offset=1&snapshot_id=' + inspected['snapshot_id'])[0], 409)
        type_rule = self.request('GET', '/api/transaction-type-rules')[1]['rules'][0]
        status, types, _ = self.request('GET', '/api/transaction-type-rules/transactions'
            f"?rule_id={type_rule['id']}&revision={type_rule['revision']}&view=matches&limit=1")
        self.assertEqual(status, 200, types)
        self.assertEqual(types['total'], 3)
        self.assertEqual(types['counts']['protected'], 1)
        self.assertEqual(len(types['items']), 1)
