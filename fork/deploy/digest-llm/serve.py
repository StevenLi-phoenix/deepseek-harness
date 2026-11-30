"""On-demand OpenAI-compatible front for `mlx_lm.server`, the model behind DSH's `web_fetch` page digest.

The front always listens on loopback and costs a few MB. The first chat request starts the model process; after
`DIGEST_IDLE_S` seconds with no request running it is stopped, which returns all of its memory. `/health` answers
without loading the model.
"""
import hmac
import json
import logging
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s', stream=sys.stderr)
log = logging.getLogger('digest-llm')

PORT = int(os.environ.get('DIGEST_PORT', '18765'))
KEY = os.environ['DIGEST_KEY']
MODEL = os.environ['DIGEST_MODEL_PATH']
IDLE_S = int(os.environ.get('DIGEST_IDLE_S', '120'))
LOAD_S = int(os.environ.get('DIGEST_LOAD_S', '60'))
REQUEST_S = int(os.environ.get('DIGEST_REQUEST_S', '240'))
MAX_BODY = 2_000_000


class Model:
    """Owns the model process. `use()` keeps it loaded for the length of one request."""

    def __init__(self):
        self.lock = threading.Lock()
        self.child = None
        self.port = 0
        self.active = 0
        self.last_used = time.monotonic()

    def _start(self):
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            self.port = probe.getsockname()[1]
        started = time.monotonic()
        self.child = subprocess.Popen([
            sys.executable, '-m', 'mlx_lm', 'server', '--model', MODEL, '--host', '127.0.0.1', '--port', str(self.port),
            '--chat-template-args', '{"enable_thinking":false}', '--decode-concurrency', '4',
            '--prompt-concurrency', '2', '--prompt-cache-size', '0', '--prefill-step-size', '1024',
            '--log-level', 'WARNING',
        ], stdout=sys.stderr)
        while time.monotonic() - started < LOAD_S:
            if self.child.poll() is not None:
                raise RuntimeError(f'model process exited with {self.child.returncode} while loading')
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{self.port}/health', timeout=2):
                    log.info('model loaded in %.1f s', time.monotonic() - started)
                    return
            except OSError:
                time.sleep(0.25)
        self.stop('load timeout')
        raise RuntimeError(f'model not ready within {LOAD_S} s')

    def acquire(self):
        with self.lock:
            if self.child is None or self.child.poll() is not None:
                self._start()
            self.active += 1
            return self.port

    def release(self):
        with self.lock:
            self.active -= 1
            self.last_used = time.monotonic()

    def stop(self, why):
        child, self.child = self.child, None
        if child is None or child.poll() is not None:
            return
        child.terminate()
        try:
            child.wait(10)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
        log.info('model unloaded (%s)', why)

    def reap(self):
        while True:
            time.sleep(10)
            with self.lock:
                if self.child is not None and self.active == 0 and time.monotonic() - self.last_used >= IDLE_S:
                    self.stop(f'idle {IDLE_S} s')


model = Model()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == '/health':
            self.reply(200, {'status': 'ok', 'loaded': model.child is not None})
        else:
            self.reply(404, {'error': 'not found'})

    def do_POST(self):
        if not hmac.compare_digest(self.headers.get('authorization', '').encode(), f'Bearer {KEY}'.encode()):
            log.warning('refused a request with a wrong or missing key')
            return self.reply(401, {'error': 'unauthorized'})
        if self.path != '/v1/chat/completions':
            return self.reply(404, {'error': 'not found'})
        length = int(self.headers.get('content-length') or 0)
        if not 0 < length <= MAX_BODY:
            return self.reply(413, {'error': 'request body size'})
        try:
            request = json.loads(self.rfile.read(length))
            request['model'] = MODEL
            request['stream'] = False
        except (ValueError, TypeError):
            return self.reply(400, {'error': 'invalid JSON'})
        started = time.monotonic()
        try:
            port = model.acquire()
        except RuntimeError as error:
            log.error('%s', error)
            return self.reply(503, {'error': str(error)})
        try:
            upstream = urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions',
                                              json.dumps(request).encode(), {'content-type': 'application/json'})
            with urllib.request.urlopen(upstream, timeout=REQUEST_S) as response:
                status, body = response.status, response.read()
        except urllib.error.HTTPError as error:
            status, body = error.code, error.read()
        except OSError as error:
            log.error('model request failed: %s', error)
            status, body = 502, json.dumps({'error': 'model request failed'}).encode()
        finally:
            model.release()
        try:
            usage = json.loads(body).get('usage') or {}
        except ValueError:
            usage = {}
        log.info('chat %d in %.1f s, tokens in=%s out=%s', status, time.monotonic() - started,
                 usage.get('prompt_tokens'), usage.get('completion_tokens'))
        try:
            self.reply(status, body)
        except OSError:
            log.warning('caller left before the answer')


def shutdown(*_):
    model.stop('service stop')
    os._exit(0)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    threading.Thread(target=model.reap, daemon=True).start()
    log.info('listening on 127.0.0.1:%d, idle unload after %d s', PORT, IDLE_S)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
