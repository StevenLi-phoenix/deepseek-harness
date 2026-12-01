"""On-demand OpenAI-compatible front for `mlx_lm.server`, the model behind DSH's `web_fetch` page digest.

The front always listens on loopback and costs a few MB. The first chat request starts the model process; after
`DIGEST_IDLE_S` seconds with no request running it is stopped, which returns all of its memory. `/health` answers
without loading the model.

The mini has 16 GB shared by DSH, its browser and the other AMS services. Measured on the mini: 5.45 GB of weights,
6.9 GB peak for one 43k-token page, about 1.4 GB more per concurrent long page. So memory decides when it may run. A load is refused (503, and `/health` answers 503) while the kernel reports memory
pressure above normal, while less than `DIGEST_MIN_AVAILABLE_MB` is free or reclaimable, or during
`DIGEST_COOLDOWN_S` after a pressure unload. While loaded, critical pressure stops the model at once and warn
pressure held for `DIGEST_WARN_UNLOAD_S` stops it once no request is running. DSH's `web_fetch` treats a refused
digest as unavailable and returns the page text. The model process does not wire its buffers (mlx_lm wires up to
the GPU working-set size by default), so the kernel can still reclaim them under pressure.
"""
import ctypes
import hmac
import json
import logging
import re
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
MIN_AVAILABLE_MB = int(os.environ.get('DIGEST_MIN_AVAILABLE_MB', '2500'))
COOLDOWN_S = int(os.environ.get('DIGEST_COOLDOWN_S', '300'))
WARN_UNLOAD_S = int(os.environ.get('DIGEST_WARN_UNLOAD_S', '20'))
CACHE_LIMIT_MB = int(os.environ.get('DIGEST_CACHE_LIMIT_MB', '512'))
DECODE_CONCURRENCY = os.environ.get('DIGEST_DECODE_CONCURRENCY', '2')
WATCH_S = 2

# kern.memorystatus_vm_pressure_level: 1 normal, 2 warn, 4 critical (Activity Monitor's green, yellow, red).
PRESSURE_NAMES = {1: 'normal', 2: 'warn', 4: 'critical'}
_libc = ctypes.CDLL(None, use_errno=True)

# The model process: mlx_lm.server with buffer wiring turned off and a small free-buffer cache.
CHILD_CODE = '''
import sys
import mlx.core as mx
import mlx_lm.generate, mlx_lm.server, mlx_lm.utils
for module in (mlx_lm.generate, mlx_lm.server, mlx_lm.utils):
    module.maybe_set_recommended_wired_limit = lambda: None
mx.set_cache_limit(int(sys.argv[1]) * 2**20)
sys.argv = ['mlx_lm.server', *sys.argv[2:]]
mlx_lm.server.main()
'''


def pressure_level():
    """The kernel's memory-pressure level, or 0 when it cannot be read."""
    value, size = ctypes.c_int(0), ctypes.c_size_t(ctypes.sizeof(ctypes.c_int))
    if _libc.sysctlbyname(b'kern.memorystatus_vm_pressure_level', ctypes.byref(value), ctypes.byref(size), None, 0):
        return 0
    return value.value


def available_mb():
    """Free, inactive, speculative and purgeable pages from vm_stat, in MB; None when vm_stat fails."""
    try:
        out = subprocess.run(['/usr/bin/vm_stat'], capture_output=True, text=True, timeout=5, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    page = int(re.search(r'page size of (\d+) bytes', out).group(1))
    counts = dict((name, int(n)) for name, n in re.findall(r'^Pages (free|inactive|speculative|purgeable):\s+(\d+)', out, re.M))
    return sum(counts.values()) * page // 2**20


def load_refusal():
    """Why a model load would push the mini into memory pressure now, or None when it may load."""
    level = pressure_level()
    if level > 1:
        return f'memory pressure {PRESSURE_NAMES.get(level, level)}'
    free = available_mb()
    if free is not None and free < MIN_AVAILABLE_MB:
        return f'only {free} MB available, a load needs {MIN_AVAILABLE_MB} MB'
    return None


class Model:
    """Owns the model process. `use()` keeps it loaded for the length of one request."""

    def __init__(self):
        self.lock = threading.Lock()
        self.child = None
        self.port = 0
        self.active = 0
        self.last_used = time.monotonic()
        self.blocked_until = 0.0
        self.warn_since = None
        self.level = 1

    def refusal(self):
        """Why a request that needs a load is turned away now, or None."""
        child = self.child
        if child is not None and child.poll() is None:
            return None
        left = self.blocked_until - time.monotonic()
        if left > 0:
            return f'cooling down {left:.0f} s after a memory-pressure unload'
        return load_refusal()

    def _start(self):
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            self.port = probe.getsockname()[1]
        started = time.monotonic()
        log.info('loading model: pressure %s, %s MB available', PRESSURE_NAMES.get(pressure_level(), '?'), available_mb())
        child = self.child = subprocess.Popen([
            sys.executable, '-c', CHILD_CODE, str(CACHE_LIMIT_MB),
            '--model', MODEL, '--host', '127.0.0.1', '--port', str(self.port),
            '--chat-template-args', '{"enable_thinking":false}', '--decode-concurrency', DECODE_CONCURRENCY,
            '--prompt-concurrency', '1', '--prompt-cache-size', '0', '--prefill-step-size', '1024',
            '--log-level', 'WARNING',
        ], stdout=sys.stderr)
        while time.monotonic() - started < LOAD_S:
            if child is not self.child:
                raise RuntimeError('model stopped while loading (memory pressure)')
            if child.poll() is not None:
                raise RuntimeError(f'model process exited with {child.returncode} while loading')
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
                why = self.refusal()
                if why is not None:
                    raise RuntimeError(f'model not loaded: {why}')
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

    def watch(self):
        """Every WATCH_S: log pressure changes, unload under pressure, and unload after IDLE_S idle."""
        while True:
            time.sleep(WATCH_S)
            level = pressure_level()
            now = time.monotonic()
            loaded = self.child is not None and self.child.poll() is None
            if level != self.level:
                log.info('memory pressure %s -> %s (model %s, %d running, %s MB available)',
                         PRESSURE_NAMES.get(self.level, self.level), PRESSURE_NAMES.get(level, level),
                         'loaded' if loaded else 'unloaded', self.active, available_mb())
                self.level = level
            self.warn_since = (self.warn_since or now) if level == 2 else None
            if loaded and level >= 4:
                # Not under the lock: a load in progress holds it, and the model must go now.
                self.blocked_until = now + COOLDOWN_S
                log.warning('memory pressure critical with %d running: stopping the model, loads paused %d s',
                            self.active, COOLDOWN_S)
                self.stop('memory pressure critical')
                continue
            with self.lock:
                if self.child is None or self.active:
                    continue
                if self.warn_since is not None and now - self.warn_since >= WARN_UNLOAD_S:
                    self.blocked_until = now + COOLDOWN_S
                    self.stop(f'memory pressure warn for {WARN_UNLOAD_S} s, loads paused {COOLDOWN_S} s')
                elif now - self.last_used >= IDLE_S:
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
            why = model.refusal()
            if why is not None:
                return self.reply(503, {'status': 'unavailable', 'loaded': False, 'reason': why})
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
    threading.Thread(target=model.watch, daemon=True).start()
    log.info('listening on 127.0.0.1:%d, idle unload after %d s, loads need %d MB available and normal memory pressure',
             PORT, IDLE_S, MIN_AVAILABLE_MB)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
