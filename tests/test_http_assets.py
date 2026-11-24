import http.client
import json
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import HTTPServer
from pathlib import Path

from money.server import handler_for


class ProductionAssetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/tmp/opencode')
        self.root = Path(self.temp.name) / 'dist'
        (self.root / 'assets').mkdir(parents=True)
        (self.root / 'index.html').write_text('<!doctype html><script src="/assets/app.js"></script>')
        (self.root / 'assets' / 'app-12345678.js').write_text('console.log("fictional")')
        (self.root / 'assets' / 'app-12345678.css').write_text('body { color: green }')
        self.origin = 'http://127.0.0.1:0'
        self.server = HTTPServer(('127.0.0.1', 0), handler_for(
            object(), self.origin, web_root=self.root))
        self.origin = f'http://127.0.0.1:{self.server.server_port}'
        self.server.RequestHandlerClass = handler_for(object(), self.origin, web_root=self.root)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.thread.join(timeout=3)
        self.server.server_close()
        self.temp.cleanup()

    def request(self, path):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        connection.request('GET', path)
        response = connection.getresponse()
        result = response.status, response.read(), dict(response.getheaders())
        connection.close()
        return result

    def test_production_assets_have_mime_security_and_no_api_spa_fallback(self):
        status, body, headers = self.request('/')
        self.assertEqual(status, 200)
        self.assertIn(b'<!doctype html>', body)
        self.assertIn("style-src-attr 'unsafe-inline'", headers['Content-Security-Policy'])
        self.assertIn("script-src 'self'", headers['Content-Security-Policy'])
        self.assertNotIn('unsafe-eval', headers['Content-Security-Policy'])
        self.assertEqual(self.request('/assets/app-12345678.js')[2]['Content-Type'], 'application/javascript; charset=utf-8')
        self.assertEqual(self.request('/assets/app-12345678.css')[2]['Content-Type'], 'text/css; charset=utf-8')
        for path in ('/api/missing', '/%2e%2e/README.md', '/assets/%2e%2e/index.html',
                     '/assets/../../README.md', '/.git/config', '/assets/app.js.map'):
            status, body, headers = self.request(path)
            self.assertEqual(status, 404, path)
            if path.startswith('/api/'):
                self.assertIn('application/json', headers['Content-Type'])
                self.assertEqual(json.loads(body), {'error': 'Not found.'})

    def test_symlink_cannot_escape_production_root(self):
        target = Path(self.temp.name) / 'private.txt'
        target.write_text('never served')
        (self.root / 'assets' / 'escape-12345678.js').symlink_to(target)
        self.assertEqual(self.request('/assets/escape-12345678.js')[0], 404)

    def test_invalid_web_root_fails_before_database_creation(self):
        db = Path(self.temp.name) / 'should-not-exist.sqlite'
        result = subprocess.run([
            sys.executable, '-m', 'money.server', '--port', '0', '--db', str(db),
            '--web-root', str(Path(self.temp.name) / 'missing'),
        ], capture_output=True, text=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('--web-root', result.stderr)
        self.assertFalse(db.exists())
