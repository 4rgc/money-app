"""Loopback-only HTTP adapter. No remote requests or runtime dependencies."""
import argparse
import csv
import io
import json
import os
import re
import sqlite3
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


def handler_for(ledger, origin, merchant_review=None, categorization=None, web_root=None):
    web_root = _validate_web_root(web_root) if web_root is not None else None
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
                if write:
                    if self.headers.get('Origin') != origin or self.headers.get('Content-Type') != 'application/json':
                        return self.send(403, {'error': 'Same-origin JSON requests required.'})
                    size = int(self.headers.get('Content-Length', '0'))
                    if not 0 < size <= 12_016_384:
                        return self.send(413, {'error': 'Request exceeds size limit.'})
                    raw = self.rfile.read(size)
                    if len(raw) != size:
                        raise ValueError('Incomplete request body.')
                    data = json.loads(raw.decode('utf-8'))
                    if not isinstance(data, dict):
                        raise ValueError('Expected a JSON object.')
                    if parsed.path == '/api/preview':
                        if 'account_id' in data and data['account_id'] is None:
                            raise ValueError('Account ID must be a positive safe integer.')
                        if 'account_id' in data and 'account' in data and data['account'] is None:
                            raise ValueError('Account ID and name do not match.')
                        result = ledger.preview(data['source'], data.get('account'), data['mapping'],
                                                account_id=data.get('account_id'))
                    elif parsed.path == '/api/accounts':
                        if parsed.query or set(data) != {'name', 'operation_id'}:
                            raise ValueError('Provide only account name and operation ID.')
                        result = ledger.create_account(data['name'], data['operation_id'])
                    elif parsed.path == '/api/commit':
                        result = ledger.commit(data['token'], data['selected'])
                    elif parsed.path == '/api/update':
                        expected = data['expected']
                        if not isinstance(expected, dict):
                            raise ValueError('Provide the original review fields.')
                        result = ledger.update(data['id'], data['changes'], expected=expected)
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
                if parsed.path == '/api/accounts':
                    if parsed.query:
                        raise ValueError('Account listing does not accept filters.')
                    return self.send(200, ledger.accounts())
                if parsed.path == '/api/accounts/creation':
                    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                     errors='strict', max_num_fields=1)
                    if set(query) != {'operation_id'} or len(query['operation_id']) != 1:
                        raise ValueError('Provide one account operation ID.')
                    return self.send(200, ledger.account_creation(query['operation_id'][0]))
                if parsed.path == '/api/transactions':
                    return self.send(200, ledger.transactions())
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
                        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True,
                                         errors='strict', max_num_fields=1)
                        if set(query) - {'source'} or any(len(values) != 1 for values in query.values()):
                            raise ValueError('Use the categorization rule source at most once.')
                        source = _categorization_source(query.get('source', ['ledger'])[0])
                        return self.send(200, categorization.rules(source=source))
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


def _bounded_int(value, name, minimum, maximum):
    if not value.isascii() or not value.isdecimal() or len(value) > 10:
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
    if action not in ('update_category', 'disable', 'exclude_alias', 'update_scope'):
        raise ValueError('Invalid categorization rule action.')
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
        try:
            args.db.parent.mkdir(parents=True, exist_ok=True)
            ledger = Ledger(args.db, merchant_index_path=args.merchant_index)
        except (OSError, sqlite3.Error):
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
        server.RequestHandlerClass = handler_for(ledger, origin, merchant_review, categorization, web_root)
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


if __name__ == '__main__':
    main()
