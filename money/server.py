"""Loopback-only HTTP adapter. No remote requests or runtime dependencies."""
import argparse
import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from money.ledger import Ledger, ReviewConflict

WEB = Path(__file__).resolve().parent.parent / 'web'


def handler_for(ledger, origin):
    class Handler(BaseHTTPRequestHandler):
        timeout = 2

        def log_message(self, *_):
            pass  # Never log financial payloads or URL query strings.

        def send(self, status, data, content_type='application/json'):
            body = json.dumps(data).encode() if content_type == 'application/json' else data
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            self.end_headers()
            self.wfile.write(body)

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
                        result = ledger.preview(data['source'], data['account'], data['mapping'])
                    elif parsed.path == '/api/commit':
                        result = ledger.commit(data['token'], data['selected'])
                    elif parsed.path == '/api/update':
                        expected = data['expected']
                        if not isinstance(expected, dict):
                            raise ValueError('Provide the original review fields.')
                        result = ledger.update(data['id'], data['changes'], expected=expected)
                    else:
                        return self.send(404, {'error': 'Not found.'})
                    return self.send(200, result)
                if parsed.path == '/api/transactions':
                    return self.send(200, ledger.transactions())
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
                files = {'/': ('index.html', 'text/html; charset=utf-8'),
                         '/app.js': ('app.js', 'application/javascript'), '/style.css': ('style.css', 'text/css')}
                if parsed.path in files:
                    name, mime = files[parsed.path]
                    return self.send(200, (WEB / name).read_bytes(), mime)
                return self.send(404, {'error': 'Not found.'})
            except (TimeoutError, ConnectionError):
                self.close_connection = True
            except ReviewConflict as e:
                self.send(409, {'error': str(e)})
            except (ValueError, KeyError, TypeError) as e:
                self.send(400, {'error': str(e)})
            except Exception:
                self.send(500, {'error': 'Operation failed; no details logged. Restart and retry.'})

        def do_GET(self):
            self.dispatch()

        def do_POST(self):
            self.dispatch(True)
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--db', type=Path, default=Path('data/money.db'))
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error('--port must be between 0 and 65535.')
    os.umask(0o077)
    try:
        server = HTTPServer(('127.0.0.1', args.port), BaseHTTPRequestHandler)
    except OSError as error:
        parser.exit(1, f'Cannot open the local listener: {error.strerror}\n')
    with server:
        try:
            args.db.parent.mkdir(parents=True, exist_ok=True)
            ledger = Ledger(args.db)
        except (OSError, sqlite3.Error):
            parser.exit(1, 'Cannot open the budget database. Check its path and permissions.\n')
        origin = f'http://127.0.0.1:{server.server_port}'
        server.RequestHandlerClass = handler_for(ledger, origin)
        print(f'Money app: {origin} — local only. Ctrl+C to stop.', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            ledger.db.close()


if __name__ == '__main__':
    main()
