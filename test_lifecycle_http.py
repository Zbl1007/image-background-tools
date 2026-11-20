"""Process-level checks: real sockets must close and the child must exit."""
import http.client
import json
import socket
import subprocess
import sys
import time
import unittest
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

ROOT = Path(__file__).resolve().parent


class LifecycleHTTPTests(unittest.TestCase):
    def setUp(self):
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            self.port = s.getsockname()[1]
        self.url = f'http://127.0.0.1:{self.port}'
        self.process = subprocess.Popen([sys.executable, str(ROOT / 'server.py'), '--port', str(self.port), '--close-grace', '.5', '--startup-grace', '2', '--stream-interval', '.1'], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        self.streams = []
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            try:
                self.token = self.health()['token']
                return
            except OSError:
                time.sleep(.05)
        self.fail('server did not start')

    def tearDown(self):
        for connection, response in self.streams:
            response.close(); connection.close()
        if self.process.poll() is None:
            self.process.terminate()
        self.process.communicate(timeout=5)

    def health(self):
        with urlopen(self.url + '/api/health', timeout=1) as response:
            return json.load(response)

    def post(self, path, data=None, token=None):
        request = Request(self.url + path, method='POST', data=json.dumps(data).encode() if data else b'',
            headers={'Origin': self.url, 'X-Tool-Token': token if token is not None else self.token, 'Content-Type': 'application/json'})
        with urlopen(request, timeout=2) as response:
            return json.load(response)

    def stream(self, page):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=3)
        connection.request('GET', f'/api/session?token={self.token}&page={page}')
        response = connection.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.readline(), b'retry: 1000\n')
        self.streams.append((connection, response))
        return connection, response

    def assert_stopped(self):
        self.assertEqual(self.process.wait(timeout=5), 0)
        with self.assertRaises(OSError):
            socket.create_connection(('127.0.0.1', self.port), timeout=.3)

    def test_no_page_opened_exits(self):
        self.assert_stopped()

    def test_two_pages_and_page_close(self):
        self.stream('one'); self.stream('two')
        self.post('/api/page-close', {'page':'one'})
        time.sleep(.8)
        self.assertIsNone(self.process.poll())
        self.assertEqual(self.health()['pages'], 1)
        self.post('/api/page-close', {'page':'two'})
        self.assert_stopped()

    def test_abrupt_disconnection_without_close_notice(self):
        _, response = self.stream('crashed')
        response.fp.raw._sock.shutdown(socket.SHUT_RDWR)
        response.close()
        self.assert_stopped()

    def test_refresh_gets_new_connection(self):
        self.stream('old')
        self.post('/api/page-close', {'page':'old'})
        self.stream('new')
        time.sleep(.8)
        self.assertEqual(self.health()['pages'], 1)
        self.post('/api/page-close', {'page':'new'})
        self.assert_stopped()

    def test_explicit_quit_and_authentication(self):
        self.stream('active')
        with self.assertRaises(HTTPError) as raised:
            self.post('/api/quit', token='invalid')
        self.assertEqual(raised.exception.code, 403)
        self.assertIsNone(self.process.poll())
        self.assertTrue(self.post('/api/quit')['ok'])
        self.assert_stopped()

    def test_pdf_assets_are_scoped_and_have_correct_mime(self):
        self.stream('assets')
        for asset, mime in [('legacy/build/pdf.min.mjs', 'text/javascript'), ('legacy/build/pdf.worker.min.mjs', 'text/javascript'), ('wasm/openjpeg.wasm', 'application/wasm'), ('cmaps/UniGB-UCS2-H.bcmap', 'application/octet-stream')]:
            with urlopen(self.url + '/assets/pdfjs/' + asset) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.headers['Content-Type'], mime)
                self.assertGreater(len(response.read()), 100)
        for path in ['/assets/pdfjs/../../server.py', '/assets/pdfjs/%2e%2e/%2e%2e/server.py', '/vendor/pdfjs/package.json', '/models/birefnet-portrait.onnx', '/assets/pdfjs/manifest.json']:
            with self.assertRaises(HTTPError) as raised:
                urlopen(self.url + path)
            self.assertEqual(raised.exception.code, 404)


if __name__ == '__main__':
    unittest.main(verbosity=2)
