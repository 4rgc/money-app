"""Loopback-only HTTP adapter. No remote requests or runtime dependencies."""
import argparse
import csv
import io
import json
import os
import re
import sqlite3
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from money.ledger import (Ledger, ReviewConflict, TransactionSourceNotFound,
                          TransactionSourceUnavailable)
from money.accounts import AccountConflict
from money.merchant_review import MerchantReview, ReviewConflict as MerchantReviewConflict
from money.categorization import CategoryDecisionAdapter
from money.categorization_jobs import CategorizationJobs
from money.categorization_jobs import Conflict as CategorizationConflict
from money.planning import Planning, Conflict as PlanningConflict, unique_json_object
from money.reporting import Reporting
from money.recurring import Recurring
from money.backup import Backups, OwnerLease, MAX_UPLOAD_JSON_BYTES, MAX_PACKAGE_BYTES

WEB = Path(__file__).resolve().parent.parent / 'web'
# Sidebar layout uses React style attributes for measured CSS custom properties;
# keep the exception limited to style attributes, not inline style elements.
_PRODUCTION_CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; "
                   "style-src-attr 'unsafe-inline'; connect-src 'self'; "
                   "img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; "
                   "base-uri 'none'; form-action 'self'")


def _validate_web_root(web_root):
    if web_root is None:
        return None
    root = Path(web_root).resolve(strict=True)
    if not root.is_dir() or not (root / 'index.html').is_file():
        raise ValueError('Production asset root must contain index.html.')
    return root


def handler_for(ledger, origin, merchant_review=None, categorization=None, web_root=None, backups=None,
                rates_provider=None, rates_clock=None):
    web_root = _validate_web_root(web_root) if web_root is not None else None
    workspace_id = uuid.uuid4().hex
    class Handler(BaseHTTPRequestHandler):
        timeout = 2

        def log_message(self, *_):
            pass  # Never log financial payloads or URL query strings.

        def send(self, status, data, content_type='application/json', extra_headers=None):
            body = (json.dumps(data).encode() if content_type == 'application/json'
                    else data.encode('utf-8') if isinstance(data, str) else data)
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            csp = _PRODUCTION_CSP if web_root is not None else (
                "default-src 'self'; script-src 'self'; style-src 'self'; "
                "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            self.send_header('Content-Security-Policy', csp)
            for name, value in (extra_headers or {}).items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def send_review_export(self):
            content = merchant_review.export_csv()
            row_count = sum(1 for _ in csv.DictReader(io.StringIO(content)))
            return self.send(200, content, 'text/csv; charset=utf-8', {
                'X-Export-Row-Count': str(row_count),
                'Content-Disposition': 'attachment; filename="confirmed-merchant-labels.csv"',
            })

        def dispatch(self, write=False):
            if self.headers.get('Host') != urlsplit(origin).netloc:
                return self.send(403, {'error': 'Invalid host.'})
            if self.headers.get('Sec-Fetch-Site') == 'cross-site':
                return self.send(403, {'error': 'Cross-site access denied.'})
            try:
                parsed = urlsplit(self.path)
                request_workspace = self.headers.get('X-Money-Workspace')
                current_workspace = backups.workspace_id if backups is not None else workspace_id
                if (parsed.path.startswith('/api/') and parsed.path not in
                        ('/api/workspace', '/api/restore/status') and request_workspace is not None
                        and request_workspace != current_workspace):
                    return self.send(409, {'error': 'Workspace changed after restore. Reload the application.',
                                           'code': 'workspace_changed'})
                if backups is not None and backups.frozen and parsed.path not in (
                        '/api/restore/status', '/api/workspace', '/api/backups/download', '/api/backups/recovery'):
                    return self.send(423, {'error': 'Restore outcome is unresolved. Check restore status before using the ledger.'})
                if write:
                    if self.headers.get('Origin') != origin or self.headers.get('Content-Type') != 'application/json':
                        return self.send(403, {'error': 'Same-origin JSON requests required.'})
                    size = int(self.headers.get('Content-Length', '0'))
                    maximum = MAX_UPLOAD_JSON_BYTES if parsed.path == '/api/restore/preview' else 12_016_384
                    if not 0 < size <= maximum:
                        return self.send(413, {'error': 'Request exceeds size limit.'})
                    raw = self.rfile.read(size)
                    if len(raw) != size:
                        raise ValueError('Incomplete request body.')
                    data = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_json_object)
                    if not isinstance(data, dict):
                        raise ValueError('Expected a JSON object.')
                    if backups is not None and backups.requires_workspace and request_workspace != current_workspace:
                        return self.send(409, {'error': 'Reload and identify the current workspace before writing.',
                                               'code': 'workspace_changed'})
                    if parsed.path in ('/api/backups', '/api/restore/preview', '/api/restore'):
                        if backups is None:
                            return self.send(503, {'error': 'Verified database owner is required for backup and restore.'})
                        if parsed.query:
                            raise ValueError('Backup and restore writes do not accept query filters.')
                        if parsed.path == '/api/backups':
                            if data:
                                raise ValueError('Backup creation requires an empty object.')
                            result = backups.create()
                        elif parsed.path == '/api/restore/preview':
                            if set(data) != {'package_base64'}:
                                raise ValueError('Provide only the backup package upload.')
                            result = backups.preview(data['package_base64'])
                        else:
                            if set(data) != {'preview_token', 'operation_id', 'confirm'}:
                                raise ValueError('Provide preview token, operation ID and explicit confirmation.')
                            result = backups.restore(data['preview_token'], data['operation_id'], data['confirm'])
                    elif parsed.path in ('/api/budgets', '/api/plans/groups', '/api/reimbursements',
                                        '/api/recurring'):
                        if parsed.query:
                            raise ValueError('Planning saves do not accept query filters.')
                        service = Planning(ledger)
                        if parsed.path == '/api/budgets':
                            result = service.save_budget(**data)
                        elif parsed.path == '/api/plans/groups':
                            result = service.save_group(**data)
                        elif parsed.path == '/api/reimbursements':
                            result = service.save_reimbursement(**data)
                        else:
                            result = Recurring(ledger).save(**data)
                    elif parsed.path in ('/api/paypal/reconciliation/preview', '/api/paypal/reconciliation'):
                        from money.paypal_reconciliation import PayPalReconciliation
                        if parsed.query:
                            raise ValueError('Reconciliation does not accept query filters.')
                        expected = {'bank_id', 'include_manual', 'remember'}
                        if not parsed.path.endswith('/preview'):
                            expected |= {'preview_token', 'operation_id', 'confirm'}
                        if set(data) != expected:
                            raise ValueError('Provide only the exact reconciliation fields.')
                        service = PayPalReconciliation(ledger, current_workspace)
                        if parsed.path.endswith('/preview'):
                            try:
                                result = service.preview(**data)
                            except PlanningConflict as error:
                                result = dict(data, blocked=True, reason=str(error),
                                              workspace_id=current_workspace)
                        else:
                            result = service.apply(**data)
                    elif parsed.path == '/api/paypal/native-purchases/category':
                        from money.paypal_native_review import NativeReview
                        if parsed.query:
                            raise ValueError('Native purchase review does not accept query filters.')
                        if set(data) != {'group_id', 'event_key', 'expected_review_version', 'category',
                                         'irregular', 'group_name', 'operation_id'}:
                            raise ValueError('Provide only the exact native purchase category fields.')
                        result = NativeReview(ledger, current_workspace).save_category(**data)
                    elif parsed.path in ('/api/paypal/currency-match/preview', '/api/paypal/currency-match'):
                        from money.currency_matching import CurrencyMatching
                        if parsed.query:
                            raise ValueError('Currency matching does not accept query filters.')
                        expected = {'group_id', 'event_key', 'source_id', 'transaction_id', 'include_protected'}
                        if not parsed.path.endswith('/preview'):
                            expected |= {'preview_token', 'operation_id', 'confirm'}
                        if set(data) != expected:
                            raise ValueError('Provide only the exact currency matching fields.')
                        service = CurrencyMatching(ledger, current_workspace)
                        if parsed.path.endswith('/preview'):
                            try:
                                result = service.preview(**data)
                            except PlanningConflict as error:
                                result = dict(data, blocked=True, reason=str(error),
                                              workspace_id=current_workspace)
                        else:
                            result = service.apply(**data)
                    elif parsed.path in ('/api/paypal/reprocess/preview', '/api/paypal/reprocess'):
                        from money.paypal_reprocessing import PayPalReprocessing
                        if parsed.query:
                            raise ValueError('PayPal reprocessing does not accept query filters.')
                        service = PayPalReprocessing(ledger, current_workspace)
                        if parsed.path.endswith('/preview'):
                            if set(data) != {'group_ids'}:
                                raise ValueError('Provide only the selected PayPal group IDs.')
                            result = service.preview(data['group_ids'])
                        else:
                            if set(data) != {'group_ids', 'interpretation_version', 'preview_token',
                                             'operation_id', 'confirm'}:
                                raise ValueError('Provide the exact PayPal reprocessing confirmation fields.')
                            result = service.apply(**data)
                    elif parsed.path in ('/api/currency/source/preview', '/api/currency/source'):
                        from money.native_imports import CurrencyCorrections
                        if parsed.query:
                            raise ValueError('Currency correction does not accept query filters.')
                        expected = {'transaction_id', 'currency', 'include_manual'}
                        if not parsed.path.endswith('/preview'):
                            expected |= {'preview_token', 'operation_id', 'confirm'}
                        if set(data) != expected:
                            raise ValueError('Provide only the exact source-currency correction fields.')
                        service = CurrencyCorrections(ledger, current_workspace)
                        result = (service.preview(**data) if parsed.path.endswith('/preview')
                                  else service.apply(**data))
                    elif parsed.path == '/api/preview':
                        if 'account_id' in data and data['account_id'] is None:
                            raise ValueError('Account ID must be a positive safe integer.')
                        if 'account_id' in data and 'account' in data and data['account'] is None:
                            raise ValueError('Account ID and name do not match.')
                        result = ledger.preview(data['source'], data.get('account'), data['mapping'],
                                                account_id=data.get('account_id'))
                    elif parsed.path == '/api/exchange-rates/refresh':
                        if parsed.query or data:
                            raise ValueError('Rate refresh takes no query or request data.')
                        # The only request that reaches the public network; it carries no ledger data.
                        from money.exchange_rates import ExchangeRates
                        result = ExchangeRates(ledger.db, provider=rates_provider, clock=rates_clock).refresh()
                    elif parsed.path == '/api/accounts/conversion-rules':
                        from money.conversion_rules import save_rule
                        if parsed.query:
                            raise ValueError('Conversion rule saves do not accept query filters.')
                        result = save_rule(ledger, **data)
                    elif parsed.path == '/api/accounts':
                        if (parsed.query or set(data) - {'name', 'operation_id', 'account_type'}
                                or not {'name', 'operation_id'}.issubset(data)):
                            raise ValueError('Provide account name, operation ID and optional type.')
                        result = ledger.create_account(data['name'], data['operation_id'],
                                                       data.get('account_type', 'regular'))
                    elif parsed.path == '/api/imports/range':
                        result = ledger.edit_import_range(data['import_id'], data['covers'],
                                                          data['expected_revision'], data['operation_id'])
                    elif parsed.path == '/api/accounts/close':
                        result = ledger.close_account(data['account_id'], data['closed_on'],
                                                      data['expected_revision'], data['operation_id'])
                    elif parsed.path == '/api/commit':
                        result = ledger.commit(data['token'], data['selected'], data.get('covers'))
                    elif parsed.path == '/api/update':
                        expected = data['expected']
                        if not isinstance(expected, dict):
                            raise ValueError('Provide the original review fields.')
                        result = ledger.update(data['id'], data['changes'], expected=expected,
                            expected_review_version=data.get('expected_review_version'))
                    elif parsed.path in ('/api/transaction-type-rules/preview',
                                         '/api/transaction-type-rules/update'):
                        if categorization is None:
                            return self.send(503, {'error': 'Transaction type rules are unavailable.'})
                        if parsed.query:
                            raise ValueError('Transaction type rules are unavailable.')
                        update = parsed.path.endswith('/update')
                        allowed = {'rule_id', 'revision', 'action'}
                        if data.get('action') == 'update_type':
                            allowed.add('kind')
                        if update:
                            allowed.add('preview_token')
                            if data.get('action') == 'delete':
                                allowed.add('operation_id')
                        if set(data) != allowed:
                            raise ValueError('Provide only the transaction type rule correction fields.')
                        if update:
                            result = categorization.update_transaction_type_rule(**data)
                        else:
                            result = categorization.preview_transaction_type_rule(**data)
                    elif parsed.path == '/api/merchant-rules':
                        result = ledger.save_merchant_rule(**data)
                    elif parsed.path == '/api/merchants':
                        result = ledger.create_merchant(data.get('name'), data.get('country', ''))
                    elif parsed.path == '/api/merchant-review/decide':
                        if merchant_review is None:
                            return self.send(503, {'error': 'Merchant review is not configured.'})
                        search = data.get('search')
                        if search is not None and (not isinstance(search, str) or len(search) > 200):
                            raise ValueError('Merchant search must be at most 200 characters.')
                        result = merchant_review.decide(**data)
                    elif parsed.path == '/api/merchant-review/export':
                        if merchant_review is None:
                            return self.send(503, {'error': 'Merchant review is not configured.'})
                        return self.send_review_export()
                    elif parsed.path == '/api/categorization/start':
                        if categorization is None:
                            return self.send(503, {'error': 'Categorization is not configured.'})
                        result = categorization.start(data.get('source', 'ledger'),
                            _bounded_int(str(data.get('limit', 1000)), 'limit', 1, 1000))
                        return self.send(202, result)
                    elif parsed.path == '/api/categorization/transaction-category':
                        if categorization is None:
                            return self.send(503, {'error': 'Categorization is not configured.'})
                        if parsed.query or set(data) != {
                                'group_id', 'revision', 'transaction_id', 'review_version',
                                'category', 'operation_id'}:
                            raise ValueError('Provide only the required transaction category save fields.')
                        result = categorization.save_transaction_category(**data)
                    elif parsed.path == '/api/categorization/approve':
                        if categorization is None:
                            return self.send(503, {'error': 'Categorization is not configured.'})
                        _validate_category_approval(data)
                        result = categorization.approve(
                            source=data.get('source', 'ledger'),
                            selections=data.get('selections'),
                            remember_exact=data.get('remember_exact', False),
                            learn=data.get('learn', False),
                            match_scope=data.get('match_scope', 'exact'),
                            exclude_groups=data.get('exclude_groups', []))
                        return self.send(200, result)
                    elif parsed.path in ('/api/categorization/rules/preview',
                                         '/api/categorization/rules/update'):
                        if categorization is None:
                            return self.send(503, {'error': 'Categorization is not configured.'})
                        update = parsed.path.endswith('/update')
                        request = _validate_category_rule_change(data, update=update)
                        if update:
                            result = categorization.change_rule(**request)
                        else:
                            result = categorization.preview_rule(**request)
                        return self.send(200, result)
                    else:
                        return self.send(404, {'error': 'Not found.'})
                    return self.send(200, result)
                if parsed.path == '/api/workspace':
                    _query(parsed.query, set())
                    return self.send(200, {'workspace_id': backups.workspace_id if backups else workspace_id,
                        'restore_frozen': backups.frozen if backups else False,
                        'max_backup_package_bytes': MAX_PACKAGE_BYTES})
                if parsed.path in ('/api/backups/download', '/api/backups/recovery', '/api/restore/status'):
                    if backups is None:
                        return self.send(503, {'error': 'Verified database owner is required for backup and restore.'})
                    if parsed.path == '/api/backups/download':
                        query = _query(parsed.query, {'token'}, {'token'})
                        return self.send(200, backups.download(query['token']), 'application/octet-stream',
                            {'Content-Disposition': 'attachment; filename="money-backup.money-backup"'})
                    if parsed.path == '/api/backups/recovery':
                        query = _query(parsed.query, {'operation_id'}, {'operation_id'})
                        return self.send(200, backups.recovery_download(query['operation_id']), 'application/octet-stream',
                            {'Content-Disposition': 'attachment; filename="money-recovery.money-backup"'})
                    query = _query(parsed.query, {'operation_id'}, {'operation_id'})
                    return self.send(200, backups.status(query['operation_id']))
                if parsed.path in ('/api/dashboard', '/api/dashboard/transactions'):
                    query = _query(parsed.query, {'month', 'all', 'basis'} if
                        parsed.path == '/api/dashboard' else {'month', 'basis', 'regularity',
                            'category', 'merchant', 'offset', 'limit', 'snapshot_id'}, {'month'})
                    service = Reporting(ledger, backups.workspace_id if backups else workspace_id)
                    if parsed.path == '/api/dashboard':
                        flag = query.get('all', '0')
                        if flag not in ('0', '1'):
                            raise ValueError('All flag must be 0 or 1.')
                        result = service.dashboard(query['month'], flag == '1', query.get('basis', 'actual'))
                    else:
                        result = service.transactions(query['month'], basis=query.get('basis', 'actual'),
                            regularity=query.get('regularity', 'regular'), category=query.get('category'),
                            merchant=query.get('merchant'),
                            offset=_bounded_int(query.get('offset', '0'), 'offset', 0, 1_000_000),
                            limit=_bounded_int(query.get('limit', '20'), 'limit', 1, 100),
                            snapshot_id=query.get('snapshot_id'))
                    return self.send(200, result)
                if parsed.path in ('/api/budgets', '/api/planning/operations', '/api/recurring',
                                   '/api/plans/groups', '/api/reimbursements'):
                    service = Planning(ledger)
                    if parsed.path in ('/api/budgets', '/api/recurring'):
                        query = _query(parsed.query, {'month', 'horizon', 'horizon_months', 'from_date',
                            'upcoming_offset', 'upcoming_limit', 'entity_offset', 'entity_limit',
                            'candidate_offset', 'candidate_limit'} if parsed.path == '/api/recurring'
                                       else {'month', 'basis'}, {'month'})
                        result = ((Reporting(ledger, backups.workspace_id if backups else workspace_id).budget_comparison(
                                      query['month'], query['basis']) if 'basis' in query else service.budget(query['month']))
                                  if parsed.path == '/api/budgets'
                                  else _recurring_read(ledger, query))
                    elif parsed.path == '/api/planning/operations':
                        query = _query(parsed.query, {'operation_id'}, {'operation_id'})
                        result = service.operation(query['operation_id'])
                    elif parsed.path == '/api/plans/groups':
                        _query(parsed.query, set())
                        result = service.groups()
                    else:
                        query = _query(parsed.query, {'incoming_transaction_id', 'offset', 'limit'})
                        incoming = query.get('incoming_transaction_id')
                        result = service.reimbursements(_bounded_int(incoming, 'Incoming transaction ID',
                            1, 2**53 - 1) if incoming is not None else None,
                            offset=_bounded_int(query.get('offset', '0'), 'offset', 0, 1_000_000),
                            limit=_bounded_int(query.get('limit', '100'), 'limit', 1, 100))
                    return self.send(200, result)
                if parsed.path == '/api/paypal/reconciliation/operations':
                    query = _query(parsed.query, {'operation_id'}, {'operation_id'})
                    return self.send(200, dict(Planning(ledger).operation(query['operation_id']),
                                               workspace_id=current_workspace))
                if parsed.path == '/api/paypal/reconciliation':
                    from money.paypal_reconciliation import PayPalReconciliation
                    query = _query(parsed.query, {'offset', 'limit', 'snapshot_id'})
                    return self.send(200, PayPalReconciliation(ledger, current_workspace).inventory(
                        offset=_bounded_int(query.get('offset', '0'), 'Offset', 0, 1_000_000),
                        limit=_bounded_int(query.get('limit', '20'), 'Limit', 1, 100),
                        snapshot_id=query.get('snapshot_id')))
                if parsed.path == '/api/paypal/native-purchases/operations':
                    from money.paypal_native_review import NativeReview
                    query = _query(parsed.query, {'operation_id'}, {'operation_id'})
                    return self.send(200, NativeReview(ledger, current_workspace).operation(
                        query['operation_id']))
                if parsed.path == '/api/paypal/native-purchases':
                    from money.paypal_native_review import native_purchases
                    query = _query(parsed.query, {'state', 'offset', 'limit'})
                    return self.send(200, dict(native_purchases(
                        ledger.db, state=query.get('state', 'all'),
                        offset=_bounded_int(query.get('offset', '0'), 'Offset', 0, 1_000_000),
                        limit=_bounded_int(query.get('limit', '20'), 'Limit', 1, 100)),
                        workspace_id=current_workspace))
                if parsed.path == '/api/paypal/currency-match/operations':
                    from money.currency_matching import CurrencyMatching
                    query = _query(parsed.query, {'operation_id'}, {'operation_id'})
                    return self.send(200, CurrencyMatching(ledger, current_workspace).operation(
                        query['operation_id']))
                if parsed.path == '/api/paypal/currency-candidates':
                    from money.currency_candidates import candidates
                    query = _query(parsed.query, {'group_id', 'event_key', 'offset', 'limit', 'snapshot_id'},
                                   {'group_id', 'event_key'})
                    return self.send(200, candidates(
                        ledger.db, query['group_id'], query['event_key'],
                        offset=_bounded_int(query.get('offset', '0'), 'Offset', 0, 1_000_000),
                        limit=_bounded_int(query.get('limit', '20'), 'Limit', 1, 100),
                        snapshot_id=query.get('snapshot_id')))
                if parsed.path == '/api/exchange-rates/status':
                    from money.exchange_rates import ExchangeRates
                    _query(parsed.query, set())
                    return self.send(200, ExchangeRates(ledger.db).status())
                if parsed.path == '/api/accounts/conversion-rules':
                    from money.conversion_rules import read_rules
                    query = _query(parsed.query, {'account_id', 'include_history'}, {'account_id'})
                    if query.get('include_history', '0') not in ('0', '1'):
                        raise ValueError('Include history must be 0 or 1.')
                    return self.send(200, read_rules(
                        ledger.db, _bounded_int(query['account_id'], 'Account ID', 1, 2**53 - 1),
                        include_history=query.get('include_history', '0') == '1'))
                if parsed.path == '/api/accounts/expected-charge':
                    from money.conversion_rules import expected_charge
                    query = _query(parsed.query, {'account_id', 'date', 'currency', 'amount_minor',
                                                  'precision'},
                                   {'account_id', 'date', 'currency', 'amount_minor'})
                    amount = query['amount_minor']
                    magnitude = _bounded_int(amount.removeprefix('-'), 'Amount', 1, 2**53 - 1)
                    precision = query.get('precision')
                    return self.send(200, expected_charge(
                        ledger.db, _bounded_int(query['account_id'], 'Account ID', 1, 2**53 - 1),
                        query['date'], query['currency'], -magnitude if amount.startswith('-') else magnitude,
                        precision=_bounded_int(precision, 'Precision', 0, 2) if precision is not None else None))
                if parsed.path == '/api/accounts':
                    if parsed.query:
                        raise ValueError('Account listing does not accept filters.')
                    return self.send(200, ledger.accounts())
                if parsed.path in ('/api/categorization/rules/transactions',
                                   '/api/transaction-type-rules/transactions'):
                    if categorization is None:
                        return self.send(503, {'error': 'Rule inspection is unavailable.'})
                    query = _query(parsed.query,
                        {'rule_id', 'revision', 'source', 'view', 'offset', 'limit', 'snapshot_id'},
                        {'rule_id', 'revision'})
                    return self.send(200, categorization.rule_transactions(
                        'category' if parsed.path.startswith('/api/categorization/') else 'type',
                        _bounded_int(query['rule_id'], 'Rule ID', 1, 2**53 - 1),
                        _bounded_int(query['revision'], 'Rule revision', 1, 2**53 - 1),
                        source=_categorization_source(query.get('source', 'ledger')),
                        view=query.get('view', 'applied'),
                        offset=_bounded_int(query.get('offset', '0'), 'offset', 0, 1_000_000),
                        limit=_bounded_int(query.get('limit', '20'), 'limit', 1, 100),
                        snapshot_id=query.get('snapshot_id')))
                if parsed.path == '/api/transaction-type-rules':
                    if categorization is None:
                        return self.send(503, {'error': 'Transaction type rules are unavailable.'})
                    query = _query(parsed.query, {'include_deleted'})
                    if query.get('include_deleted', '0') not in ('0', '1'):
                        raise ValueError('Include deleted must be 0 or 1.')
                    return self.send(200, categorization.transaction_type_rules(
                        include_deleted=query.get('include_deleted', '0') == '1'))
                if parsed.path == '/api/transfers':
                    if parsed.query:
                        raise ValueError('Transfer review does not accept filters.')
                    return self.send(200, ledger.review_transfers())
                if parsed.path == '/api/accounts/creation':
                    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                     errors='strict', max_num_fields=1)
                    if set(query) != {'operation_id'} or len(query['operation_id']) != 1:
                        raise ValueError('Provide one account operation ID.')
                    return self.send(200, ledger.account_creation(query['operation_id'][0]))
                if parsed.path == '/api/imports/status':
                    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                     errors='strict', max_num_fields=2)
                    if (set(query) != {'account_id', 'digest'}
                            or any(len(values) != 1 for values in query.values())):
                        raise ValueError('Provide one account ID and import digest.')
                    account_id = _bounded_int(query['account_id'][0], 'account_id', 1, 2**53 - 1)
                    return self.send(200, ledger.import_status(account_id, query['digest'][0]))
                if parsed.path == '/api/imports/ranges':
                    if parsed.query:
                        raise ValueError('Import ranges does not accept filters.')
                    return self.send(200, ledger.import_ranges())
                if parsed.path == '/api/coverage/timeline':
                    if parsed.query:
                        raise ValueError('Coverage timeline does not accept filters.')
                    return self.send(200, ledger.coverage_timeline())
                if parsed.path == '/api/accounts/closures':
                    if parsed.query:
                        raise ValueError('Account closures do not accept filters.')
                    return self.send(200, ledger.account_closures())
                if parsed.path == '/api/coverage/receipt':
                    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                     errors='strict', max_num_fields=1)
                    if set(query) != {'operation_id'} or len(query['operation_id']) != 1:
                        raise ValueError('Provide one operation ID.')
                    return self.send(200, ledger.coverage_receipt(query['operation_id'][0]))
                if parsed.path == '/api/paypal/problems':
                    if parsed.query:
                        raise ValueError('PayPal problems does not accept filters.')
                    return self.send(200, ledger.paypal_problems())
                if parsed.path == '/api/paypal/groups':
                    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                     errors='strict', max_num_fields=1)
                    if set(query) != {'id'} or len(query['id']) != 1:
                        raise ValueError('Provide one PayPal group ID.')
                    try:
                        return self.send(200, ledger.paypal_group(query['id'][0]))
                    except LookupError:
                        return self.send(404, {'error': 'PayPal group not found.'})
                if parsed.path == '/api/transactions':
                    return self.send(200, ledger.transactions())
                if parsed.path == '/api/imports/source':
                    query = _query(parsed.query, {'import_id', 'source_row'}, {'import_id', 'source_row'})
                    numbers = []
                    for name in ('import_id', 'source_row'):
                        text = query[name]
                        if not text.isascii() or not text.isdecimal() or len(text) > 16:
                            raise ValueError('Provide a positive safe import ID and source row.')
                        numbers.append(int(text))
                    return self.send(200, ledger.import_source(*numbers))
                if parsed.path == '/api/transactions/source':
                    try:
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=1)
                        if set(query) != {'id'} or len(query['id']) != 1:
                            raise ValueError()
                        identifier = query['id'][0]
                        if (not identifier.isascii() or not identifier.isdecimal()
                                or len(identifier) > 16 or not 1 <= int(identifier) <= 2**53 - 1):
                            raise ValueError()
                    except (ValueError, UnicodeError):
                        raise ValueError('Provide one positive safe transaction ID.') from None
                    return self.send(200, ledger.transaction_source(int(identifier)))
                if parsed.path.startswith('/api/categorization/'):
                    if categorization is None:
                        return self.send(503, {'error': 'Categorization is not configured.'})
                    if parsed.path == '/api/categorization/info':
                        return self.send(200, categorization.info())
                    if parsed.path == '/api/categorization/job':
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=1)
                        if set(query) != {'id'} or len(query['id']) != 1 or len(query['id'][0]) > 100:
                            raise ValueError('Provide one categorization job id.')
                        return self.send(200, categorization.job(query['id'][0]))
                    if parsed.path == '/api/categorization/transaction-category':
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=1)
                        if set(query) != {'transaction_id'} or len(query['transaction_id']) != 1:
                            raise ValueError('Provide one positive safe transaction ID.')
                        identifier = query['transaction_id'][0]
                        if (not identifier.isascii() or not identifier.isdecimal()
                                or len(identifier) > 16 or not 1 <= int(identifier) <= 2**53 - 1):
                            raise ValueError('Provide one positive safe transaction ID.')
                        return self.send(200, categorization.transaction_category(int(identifier)))
                    if parsed.path == '/api/categorization/transactions':
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=4)
                        if (set(query) - {'group_id', 'revision', 'offset', 'limit'}
                                or not {'group_id', 'revision'}.issubset(query)
                                or any(len(values) != 1 for values in query.values())):
                            raise ValueError('Provide one review group and revision with optional pagination.')
                        return self.send(200, categorization.group_transactions(
                            query['group_id'][0],
                            _bounded_int(query['revision'][0], 'revision', 1, 2**53 - 1),
                            offset=_bounded_int(query.get('offset', ['0'])[0], 'offset', 0, 1_000_000),
                            limit=_bounded_int(query.get('limit', ['20'])[0], 'limit', 1, 100)))
                    if parsed.path == '/api/categorization/groups':
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=4)
                        if set(query) - {'source', 'status', 'offset', 'limit'} or any(
                                len(values) != 1 for values in query.values()):
                            raise ValueError('Use each categorization filter at most once.')
                        return self.send(200, categorization.groups(
                            source=query.get('source', ['ledger'])[0],
                            status=query.get('status', ['proposed'])[0],
                            offset=_bounded_int(query.get('offset', ['0'])[0], 'offset', 0, 1_000_000),
                            limit=_bounded_int(query.get('limit', ['20'])[0], 'limit', 1, 100)))
                    if parsed.path == '/api/categorization/rules':
                        query = _query(parsed.query, {'source', 'include_deleted'})
                        if query.get('include_deleted', '0') not in ('0', '1'):
                            raise ValueError('Include deleted must be 0 or 1.')
                        source = _categorization_source(query.get('source', 'ledger'))
                        return self.send(200, categorization.rules(source=source,
                            include_deleted=query.get('include_deleted', '0') == '1'))
                    return self.send(404, {'error': 'Not found.'})
                if parsed.path.startswith('/api/merchant-review'):
                    if merchant_review is None:
                        if parsed.path == '/api/merchant-review/info':
                            return self.send(200, {'setup': {'configured': False},
                                                   'index_status': {'available': False}})
                        return self.send(503, {'error': 'Merchant review is not configured.'})
                    if parsed.path == '/api/merchant-review/info':
                        result = merchant_review.info()
                        result.setdefault('setup', {})['configured'] = True
                        return self.send(200, result)
                    if parsed.path == '/api/merchant-review/groups':
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=4)
                        if set(query) - {'country', 'status', 'offset', 'limit'} or any(
                                len(values) != 1 for values in query.values()):
                            raise ValueError('Use each supported merchant review filter at most once.')
                        offset = _bounded_int(query.get('offset', ['0'])[0], 'offset', 0, 1_000_000)
                        limit = _bounded_int(query.get('limit', ['20'])[0], 'limit', 1, 20)
                        return self.send(200, merchant_review.groups(
                            query.get('country', [''])[0] or None,
                            query.get('status', ['pending'])[0], offset, limit))
                    if parsed.path == '/api/merchant-review/options':
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=2)
                        if set(query) - {'id', 'search'} or 'id' not in query or any(
                                len(values) != 1 for values in query.values()):
                            raise ValueError('Provide one review group id and optional search.')
                        group_id = query['id'][0]
                        search = query.get('search', [''])[0]
                        if len(group_id) > 100 or len(search) > 200:
                            raise ValueError('Review group id or merchant search is too long.')
                        return self.send(200, merchant_review.options(group_id, search=search or None))
                    if parsed.path == '/api/merchant-review/export':
                        return self.send_review_export()
                    return self.send(404, {'error': 'Not found.'})
                if parsed.path == '/api/user-merchants':
                    return self.send(200, ledger.user_merchants())
                if parsed.path == '/api/merchant-rules/resolve':
                    query = parse_qs(parsed.query, keep_blank_values=True)
                    result = ledger.resolve_merchant_rule(
                        query.get('description', [''])[0], account=query.get('account', [''])[0],
                        institution=query.get('institution', [''])[0])
                    return self.send(200, result)
                if parsed.path in ('/api/summary', '/api/report'):
                    keys = {'month', 'all'}
                    if parsed.path == '/api/report':
                        keys.add('pending')
                    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                     errors='strict', max_num_fields=len(keys))
                    if set(query) - keys or any(len(values) != 1 for values in query.values()):
                        raise ValueError('Use each supported report filter at most once.')
                    month = query.get('month', [''])[0]
                    flags = {key: query.get(key, ['0'])[0] for key in keys - {'month'}}
                    if any(value not in ('0', '1') for value in flags.values()):
                        raise ValueError('Report flags must be 0 or 1.')
                    include_irregular = flags['all'] == '1'
                    if parsed.path == '/api/summary':
                        return self.send(200, ledger.summary(month, include_irregular))
                    return self.send(200, ledger.report(month, include_irregular, flags['pending'] == '1'))
                if web_root is not None:
                    asset = self._production_asset(parsed.path)
                    if asset is not None:
                        file_path, mime = asset
                        return self.send(200, file_path.read_bytes(), mime)
                    return self.send(404, {'error': 'Not found.'})
                files = {'/': ('index.html', 'text/html; charset=utf-8'),
                         '/app.js': ('app.js', 'application/javascript'), '/style.css': ('style.css', 'text/css')}
                if parsed.path in files:
                    name, mime = files[parsed.path]
                    return self.send(200, (WEB / name).read_bytes(), mime)
                return self.send(404, {'error': 'Not found.'})
            except (TimeoutError, ConnectionError):
                self.close_connection = True
            except TransactionSourceNotFound:
                self.send(404, {'error': 'Transaction not found.'})
            except TransactionSourceUnavailable:
                self.send(503, {'error': 'Original source evidence is unavailable.'})
            except ReviewConflict as e:
                self.send(409, {'error': str(e)})
            except PlanningConflict as e:
                self.send(409, {'error': str(e)})
            except AccountConflict as e:
                self.send(409, {'error': str(e)})
            except MerchantReviewConflict as e:
                self.send(409, {'error': str(e)})
            except CategorizationConflict as e:
                self.send(409, {'error': str(e)})
            except (ValueError, KeyError, TypeError) as e:
                status = 409 if str(e) in {
                    'Review group changed; reload options.',
                    'Candidate options are stale; reload options.',
                } else 400
                self.send(status, {'error': str(e)})
            except Exception:
                if backups is not None and parsed.path == '/api/restore':
                    self.send(500, {'error': 'Restore did not finish normally. Check the exact operation status; do not resubmit.',
                                    'code': 'restore_status_required'})
                else:
                    self.send(500, {'error': 'Operation failed; no details logged. Restart and retry.'})

        def do_GET(self):
            self.dispatch()

        def do_POST(self):
            self.dispatch(True)

        def _production_asset(self, request_path):
            if request_path == '/':
                return web_root / 'index.html', 'text/html; charset=utf-8'
            try:
                decoded = unquote(request_path, errors='strict')
            except (UnicodeDecodeError, ValueError):
                return None
            if (not decoded.startswith('/assets/') or '\\' in decoded or
                    any(part in ('', '.', '..') for part in decoded.split('/')[1:]) or
                    any(ord(char) < 32 for char in decoded)):
                return None
            relative = Path(decoded.lstrip('/'))
            if len(relative.parts) != 2 or any(part.startswith('.') for part in relative.parts):
                return None
            if not re.fullmatch(
                    r'assets/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(?:js|css|mjs|svg|woff2?|ttf|otf|png|jpe?g|webp|avif|gif|ico)',
                    relative.as_posix()):
                return None
            candidate = web_root / relative
            try:
                resolved = candidate.resolve(strict=True)
                resolved.relative_to(web_root)
            except (OSError, ValueError):
                return None
            if not resolved.is_file():
                return None
            mime = {
                '.js': 'application/javascript', '.mjs': 'application/javascript',
                '.css': 'text/css', '.svg': 'image/svg+xml',
                '.woff': 'font/woff', '.woff2': 'font/woff2',
                '.ttf': 'font/ttf', '.otf': 'font/otf',
                '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
                '.webp': 'image/webp', '.avif': 'image/avif',
                '.gif': 'image/gif', '.ico': 'image/x-icon',
            }[resolved.suffix.lower()]
            if mime.startswith('text/') or mime in ('application/javascript', 'image/svg+xml'):
                mime += '; charset=utf-8'
            return resolved, mime
    return Handler


def _query(raw, allowed, required=frozenset()):
    values = parse_qs(raw, keep_blank_values=True, strict_parsing=True,
                      errors='strict', max_num_fields=max(1, len(allowed)))
    if set(values) - allowed or not required <= set(values) or any(
            len(items) != 1 for items in values.values()):
        raise ValueError('Provide each supported query filter exactly once when required.')
    return {key: items[0] for key, items in values.items()}


def _recurring_read(ledger, query):
    if 'horizon' in query and 'horizon_months' in query:
        raise ValueError('Provide horizon_months once, not both horizon aliases.')
    return Recurring(ledger).read(query['month'],
        horizon=_bounded_int(query.get('horizon_months', query.get('horizon', '1')), 'horizon_months', 1, 24),
        from_date=query.get('from_date'),
        upcoming_offset=_bounded_int(query.get('upcoming_offset', '0'), 'upcoming_offset', 0, 1_000_000),
        upcoming_limit=_bounded_int(query.get('upcoming_limit', '100'), 'upcoming_limit', 1, 100),
        entity_offset=_bounded_int(query.get('entity_offset', '0'), 'entity_offset', 0, 1_000_000),
        entity_limit=_bounded_int(query.get('entity_limit', '100'), 'entity_limit', 1, 100),
        candidate_offset=_bounded_int(query.get('candidate_offset', '0'), 'candidate_offset', 0, 1_000_000),
        candidate_limit=_bounded_int(query.get('candidate_limit', '100'), 'candidate_limit', 1, 100))


def _bounded_int(value, name, minimum, maximum):
    if not value.isascii() or not value.isdecimal() or len(value) > max(10, len(str(maximum))):
        raise ValueError(f'{name} must be an integer from {minimum} to {maximum}.')
    result = int(value)
    if not minimum <= result <= maximum:
        raise ValueError(f'{name} must be an integer from {minimum} to {maximum}.')
    return result


def _categorization_source(value):
    if not isinstance(value, str) or value not in ('ledger', 'samples'):
        raise ValueError('Categorization source must be ledger or samples.')
    return value


def _positive_json_integer(value, name):
    if type(value) is not int or not 1 <= value <= 2**63 - 1:
        raise ValueError(f'{name} must be a positive integer.')
    return value


def _validate_category_approval(data):
    allowed = {'source', 'selections', 'remember_exact', 'learn', 'match_scope', 'exclude_groups'}
    if set(data) - allowed:
        raise ValueError('Unexpected categorization approval fields.')
    _categorization_source(data.get('source', 'ledger'))
    if type(data.get('remember_exact', False)) is not bool or type(data.get('learn', False)) is not bool:
        raise ValueError('Categorization learning options must be boolean.')
    if data.get('match_scope', 'exact') not in ('exact', 'branches'):
        raise ValueError('Match scope must be exact or branches.')
    selections = data.get('selections')
    if not isinstance(selections, list) or not 1 <= len(selections) <= 100:
        raise ValueError('Select between 1 and 100 groups.')
    for item in selections:
        if not isinstance(item, dict) or set(item) - {'group_id', 'revision', 'kind', 'category'}:
            raise ValueError('Each selection must contain a group id and revision with optional choices.')
        group_id = item.get('group_id')
        if not isinstance(group_id, str) or not group_id or len(group_id) > 200:
            raise ValueError('Categorization group id must be text up to 200 characters.')
        _positive_json_integer(item.get('revision'), 'Proposal revision')
        if 'kind' in item and (not isinstance(item['kind'], str) or len(item['kind']) > 30):
            raise ValueError('Transaction type must be text.')
        if 'category' in item and item['category'] is not None and (
                not isinstance(item['category'], str) or len(item['category']) > 100):
            raise ValueError('Category must be text up to 100 characters.')
    excluded = data.get('exclude_groups', [])
    if not isinstance(excluded, list) or len(excluded) > 1000:
        raise ValueError('At most 1000 edited groups can be protected.')
    seen = set()
    selected_ids = {item['group_id'] for item in selections}
    for item in excluded:
        if not isinstance(item, dict) or set(item) != {'group_id', 'revision'}:
            raise ValueError('Each excluded group must contain only group_id and revision.')
        group_id = item['group_id']
        if not isinstance(group_id, str) or not group_id or len(group_id) > 200:
            raise ValueError('Categorization group id must be text up to 200 characters.')
        _positive_json_integer(item['revision'], 'Excluded proposal revision')
        if group_id in seen or group_id in selected_ids:
            raise ValueError('Excluded groups must be unique and not selected.')
        seen.add(group_id)


def _validate_category_rule_change(data, *, update):
    required = {'source', 'rule_id', 'revision', 'action'}
    if update:
        required.add('preview_token')
    if not required.issubset(data):
        raise ValueError('Categorization rule change is missing required fields.')
    action = data['action']
    if action not in ('update_category', 'disable', 'delete', 'exclude_alias', 'update_scope'):
        raise ValueError('Invalid categorization rule action.')
    if update and action == 'delete':
        required.add('operation_id')
    allowed = required | ({'category'} if action == 'update_category' else
                          {'match_scope'} if action == 'update_scope' else
                          {'alias_id'} if action == 'exclude_alias' else set())
    if set(data) != allowed:
        raise ValueError('Unexpected fields for categorization rule action.')
    request = {
        'source': _categorization_source(data['source']),
        'rule_id': _positive_json_integer(data['rule_id'], 'Rule id'),
        'revision': _positive_json_integer(data['revision'], 'Rule revision'),
        'action': action,
    }
    if action == 'update_category':
        category = data['category']
        if not isinstance(category, str) or not category or len(category) > 100:
            raise ValueError('Rule category must be text up to 100 characters.')
        request['category'] = category
    elif action == 'update_scope':
        if data.get('match_scope') not in ('exact', 'branches'):
            raise ValueError('Match scope must be exact or branches.')
        request['match_scope'] = data['match_scope']
    elif action == 'exclude_alias':
        request['alias_id'] = _positive_json_integer(data['alias_id'], 'Alias id')
    if update:
        token = data['preview_token']
        if not isinstance(token, str) or not token or len(token) > 200:
            raise ValueError('Rule preview token must be text up to 200 characters.')
        request['preview_token'] = token
        if action == 'delete':
            from money.planning import operation_id
            request['operation_id'] = operation_id(data['operation_id'])
    return request


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--db', type=Path, default=Path('data/money.db'))
    parser.add_argument('--web-root', type=Path,
                        help='serve a built frontend instead of the legacy web assets')
    parser.add_argument('--review-labels', type=Path)
    parser.add_argument('--review-db', type=Path, default=Path('data/merchant-evaluation/review.sqlite'))
    parser.add_argument('--merchant-index', type=Path)
    parser.add_argument('--category-endpoint', default='http://127.0.0.1:9292/v1/completions')
    parser.add_argument('--category-model', default='intern-decision-4b-q8')
    parser.add_argument('--category-timeout', type=float, default=30.0,
                        help='local categorization request deadline in seconds (default: 30; maximum: 60)')
    parser.add_argument('--categorization-samples', type=Path)
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error('--port must be between 0 and 65535.')
    if not 0 < args.category_timeout <= 60:
        parser.error('--category-timeout must be greater than zero and at most 60 seconds.')
    paths = [args.db.resolve()]
    if args.review_labels:
        paths.extend([args.review_db.resolve(), args.review_labels.resolve()])
    if args.merchant_index:
        paths.append(args.merchant_index.resolve())
    if len(set(paths)) != len(paths):
        parser.error('Budget database, review workspace, labels and index must use separate paths.')
    try:
        web_root = _validate_web_root(args.web_root)
    except (OSError, ValueError):
        parser.error('--web-root must be an existing built asset directory containing index.html.')
    os.umask(0o077)
    try:
        server = HTTPServer(('127.0.0.1', args.port), BaseHTTPRequestHandler)
    except OSError as error:
        parser.exit(1, f'Cannot open the local listener: {error.strerror}\n')
    with server:
        lease = None
        try:
            args.db.parent.mkdir(parents=True, exist_ok=True)
            lease = OwnerLease(args.db)
            ledger = Ledger(args.db, merchant_index_path=args.merchant_index)
        except (OSError, ValueError, sqlite3.Error):
            if lease is not None:
                lease.close()
            parser.exit(1, 'Cannot open the budget database. Check its path and permissions.\n')
        origin = f'http://127.0.0.1:{server.server_port}'
        merchant_review = None
        if args.review_labels:
            try:
                merchant_review = MerchantReview(args.review_db, args.review_labels, args.merchant_index)
            except (OSError, ValueError, sqlite3.Error):
                ledger.db.close()
                parser.exit(1, 'Cannot open merchant review. Check the prepared labels, separate workspace and index paths.\n')
        adapter = CategoryDecisionAdapter(args.category_endpoint, args.category_model,
                                          timeout=args.category_timeout)
        categorization = CategorizationJobs(ledger_path=args.db, adapter=adapter,
                                            sample_labels_path=args.categorization_samples,
                                            merchant_index_path=args.merchant_index)
        backups = Backups(ledger, lease, categorization)
        server.RequestHandlerClass = handler_for(ledger, origin, merchant_review, categorization, web_root, backups)
        print(f'Money app: {origin} — local only. Ctrl+C to stop.', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            ledger.db.close()
            categorization.close()
            if merchant_review:
                merchant_review.close()
            backups.close()
            lease.close()


if __name__ == '__main__':
    main()
