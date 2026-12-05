#!/usr/bin/env python3
"""Offline regression check for service_ops.py: a throwaway git remote, a fake `ams`, a fake health endpoint and a fake
event ingest. Covers the refusals (token, unlisted service, malformed sha, extra argument, query, body, a sha off the
branch), the four verbs, a deploy that is already running, one that ships, one that fails health and rolls back, one
request at a time per service, masking, and one event per restart or deploy.

usage: python3 fork/deploy/service-ops/check_service_ops.py
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import service_ops  # noqa: E402

TOKEN = "t" * 40

FAKE_AMS = r'''#!/usr/bin/env python3
import json, sys
state_path = sys.argv[0] + ".json"
state = json.load(open(state_path))
op = sys.argv[2]
if op == "status":
    print(json.dumps({"ok": True, "services": state}))
elif op == "restart":
    sid = sys.argv[3]
    state[sid]["pid"] += 1
    state[sid]["attempt"] += 1
    json.dump(state, open(state_path, "w"))
    with open(sys.argv[0] + ".log", "a") as log:
        log.write(f"2026-12-04 23:00:00,000 INFO ams.supervisor: {sid} started pid={state[sid]['pid']} attempt=1\n")
        log.write(f"2026-12-04 23:00:01,000 INFO ams.services: [{sid}:stderr] password=hunter2 Authorization: Bearer abcdefghijklmnop\n")
        log.write(f"2026-12-04 23:00:02,000 INFO ams.services: [other:stderr] not {sid}'s line\n")
else:
    sys.exit(2)
'''


# The gateway host: answers the probe with one ESTABLISHED IPv4 connection to 10.0.0.7:443 (resolved) and one through a
# mapped IPv6 address to 10.0.0.8:443 (a peer the watcher already saw), and records the restart it is asked to run.
FAKE_SSH = r'''#!/bin/sh
script=$(cat)
dir=$(dirname "$0")
case "$script" in
  *PROBE*) printf '%s\n' "== STATE" "status=running running=true" "== GW" "dsh-gw Up 2 hours" "== IPS" "10.0.0.7 STREAM ilink" \
    "== TCP" "  sl  local_address rem_address   st" "   0: 0100000A:D431 0700000A:01BB 01 0" \
    "== TCP6" "  sl  local_address rem_address   st" "   0: 0000000000000000FFFF00000100000A:D432 0000000000000000FFFF00000800000A:01BB 01 0" "== END" ;;
  *BUSY-CHECK*) cat "$dir/busy" ;;
  *LOGS*) echo "2026-12-04T23:00:00Z ready"; echo "2026-12-04T23:00:01Z sending with api_key=sk-abcdefghijklmnopqrstu" ;;
  *RESTART*) echo restarted >> "$dir/restarts" ;;
  *) exit 9 ;;
esac
'''


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(cwd), *args], check=True, capture_output=True, text=True,
                          env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                               "GIT_COMMITTER_EMAIL": "t@t"}).stdout.strip()


class Recorder(BaseHTTPRequestHandler):
    """Health (GET: 200 while dest/health.txt says ok) and event ingest (POST: records the body)."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        ok = (self.server.dest / "health.txt").read_text().strip() == "ok"  # type: ignore[attr-defined]
        self.send_response(200 if ok else 500)
        self.end_headers()

    def do_POST(self):
        body = self.rfile.read(int(self.headers["content-length"]))
        self.server.events.append((self.headers["authorization"], json.loads(body)))  # type: ignore[attr-defined]
        self.send_response(202)
        self.end_headers()
        self.wfile.write(b'{"outcome":"accepted"}')


class ServiceOpsCheck(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="service-ops."))
        tmp = cls.tmp
        remote, work = tmp / "remote", tmp / "work"
        cls.dest = tmp / "dest"
        cls.dest.mkdir()
        (cls.dest / "health.txt").write_text("ok\n")
        git(tmp, "init", "-q", "-b", "main", str(work))
        (work / "health.txt").write_text("ok\n")
        git(work, "add", ".")
        git(work, "commit", "-q", "-m", "one")
        cls.one = git(work, "rev-parse", "HEAD")
        (work / "README").write_text("two\n")
        git(work, "add", ".")
        git(work, "commit", "-q", "-m", "two")
        cls.two = git(work, "rev-parse", "HEAD")
        git(work, "checkout", "-q", "-b", "broken")
        (work / "health.txt").write_text("bad\n")
        git(work, "commit", "-q", "-am", "breaks health")
        cls.broken = git(work, "rev-parse", "HEAD")
        git(work, "checkout", "-q", "-b", "norecipe", cls.two)
        git(work, "rm", "-q", "health.txt")
        git(work, "commit", "-q", "-m", "the recipe cannot copy health.txt")
        cls.norecipe = git(work, "rev-parse", "HEAD")
        git(work, "checkout", "-q", "--orphan", "elsewhere")
        git(work, "commit", "-q", "--allow-empty", "-m", "unrelated")
        cls.unrelated = git(work, "rev-parse", "HEAD")
        git(work, "checkout", "-q", "main")
        git(work, "reset", "-q", "--hard", cls.one)
        git(tmp, "clone", "-q", "--bare", str(work), str(remote))
        git(remote, "update-ref", "refs/heads/main", cls.two)

        cls.recorder = ThreadingHTTPServer(("127.0.0.1", 0), Recorder)
        cls.recorder.dest = cls.dest  # type: ignore[attr-defined]
        cls.recorder.events = []  # type: ignore[attr-defined]
        threading.Thread(target=cls.recorder.serve_forever, daemon=True).start()
        port = cls.recorder.server_address[1]

        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        (bin_dir / "ssh").write_text(FAKE_SSH)
        (bin_dir / "ssh").chmod(0o755)
        (bin_dir / "busy").write_text("IDLE\n")
        cls.bin_dir = bin_dir
        (tmp / "snapshots").mkdir()
        (tmp / "snapshots" / "20261204T000000Z-aaaa.txt").write_text("old\n")
        (tmp / "snapshots" / "20261205T000000Z-bbbb.txt").write_text("# snapshot\nGW_TOKEN=hunter2hunter2\n")
        (tmp / "peers").write_text("10.0.0.8\n")
        ams = tmp / "ams"
        ams.write_text(FAKE_AMS)
        ams.chmod(0o755)
        base = {"status": "running", "healthy": True, "uptime_s": 100.0, "attempt": 1, "consecutive_failures": 0,
                "desired": "up", "waiting_for": []}
        Path(f"{ams}.json").write_text(json.dumps({"app": {**base, "pid": 10}, "other": {**base, "pid": 20}}))
        Path(f"{ams}.log").write_text("")
        (tmp / "ops" / "state").mkdir(parents=True)
        (tmp / "ops" / "state" / "app.json").write_text(json.dumps({"commit": cls.one, "source": "seed"}))
        config = tmp / "services.toml"
        config.write_text(f'''
[unit]
ams = "{ams}"
ams_log = "{ams}.log"
home = "{tmp}"
path = "{bin_dir}:{os.environ["PATH"]}"
work_dir = "{tmp / "ops"}"

[repos.app]
url = "{remote}"
branch = "main"
services = ["app"]
recipe = 'cp "$SRC/health.txt" "{cls.dest}/health.txt"'

[services.app]
repo = "app"
health = "http://127.0.0.1:{port}/health"
settle_s = 0
health_wait_s = 3

[services.other]
health = "running"
settle_s = 0

[services.gw]
kind = "docker-ssh"
health_wait_s = 15
[services.gw.remote]
host = "root@router"
ssh_key = "/nonexistent/key"
known_hosts = "/nonexistent/known_hosts"
snapshot_dir = "{tmp / "snapshots"}"
peers_file = "{tmp / "peers"}"
probe = "echo PROBE"
logs = "echo LOGS"
busy = "echo BUSY-CHECK"
restart = "echo RESTART"
''')
        cls.ops = service_ops.Ops(service_ops.load_config(str(config)), f"http://127.0.0.1:{port}/hooks/events", "ingest-token")
        cls.server = service_ops.serve(cls.ops, TOKEN, "127.0.0.1", 0)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.recorder.shutdown()
        shutil.rmtree(cls.tmp)

    def call(self, method: str, path: str, token: str | None = TOKEN, body: bytes | None = None) -> tuple[int, dict]:
        headers = {"authorization": f"Bearer {token}"} if token else {}
        request = urllib.request.Request(self.base + path, method=method, headers=headers, data=body)
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def test_refusals(self):
        cases = [
            ("GET", "/v1/services/app/status", None, None, 401, "unauthorized"),
            ("GET", "/v1/services/app/status", "wrong", None, 401, "unauthorized"),
            ("GET", "/v1/services/nope/status", TOKEN, None, 404, "rejected"),
            ("POST", f"/v1/services/app/deploy/{self.two[:12]}", TOKEN, None, 400, "rejected"),
            ("POST", f"/v1/services/app/deploy/{self.two.upper()}", TOKEN, None, 400, "rejected"),
            ("POST", f"/v1/services/app/deploy/{self.two}/now", TOKEN, None, 400, "rejected"),
            ("POST", "/v1/services/app/restart/now", TOKEN, None, 400, "rejected"),
            ("GET", "/v1/services/app/logs?lines=5000", TOKEN, None, 400, "rejected"),
            ("POST", "/v1/services/app/restart", TOKEN, b'{"cmd":"rm -rf /"}', 400, "rejected"),
            ("POST", "/v1/services/app/exec", TOKEN, None, 404, "rejected"),
            ("GET", "/v1/services/app/restart", TOKEN, None, 405, "rejected"),
            ("POST", f"/v1/services/other/deploy/{self.two}", TOKEN, None, 400, "rejected"),
            ("POST", f"/v1/services/app/deploy/{self.unrelated}", TOKEN, None, 400, "rejected"),
        ]
        for method, path, token, body, status, outcome in cases:
            with self.subTest(path=path, token=token, body=body):
                got_status, got = self.call(method, path, token, body)
                self.assertEqual((got_status, got["outcome"]), (status, outcome), got)

    def test_verbs_and_deploys(self):
        events = self.recorder.events  # type: ignore[attr-defined]
        status, got = self.call("GET", "/v1/services/app/status")
        self.assertEqual((status, got["healthy"], got["commit"], got["commit_source"]), (200, True, self.one, "seed"))

        status, got = self.call("POST", "/v1/services/app/restart")
        self.assertEqual((status, got["outcome"]), (200, "restarted"), got)
        self.assertEqual(events[-1][1]["kind"], "host.service-ops.info")
        self.assertEqual(events[-1][0], "Bearer ingest-token")

        status, got = self.call("GET", "/v1/services/app/logs")
        joined = "\n".join(got["lines"])
        self.assertIn("app started pid=", joined)
        self.assertNotIn("hunter2", joined)
        self.assertNotIn("abcdefghijklmnop", joined)
        self.assertNotIn("other:stderr", joined)

        status, got = self.call("POST", f"/v1/services/app/deploy/{self.one}")
        self.assertEqual((got["outcome"], got["commit"]), ("already-running", self.one), got)

        status, got = self.call("POST", f"/v1/services/app/deploy/{self.two}")
        self.assertEqual((got["outcome"], got["previous"], got["commit"], got["healthy"]), ("deployed", self.one, self.two, True), got)
        self.assertEqual(self.call("GET", "/v1/services/app/status")[1]["commit"], self.two)

        count = len(events)
        status, got = self.call("POST", f"/v1/services/app/deploy/{self.broken}")
        self.assertEqual((got["ok"], got["outcome"], got["commit"], got["healthy"]), (False, "rolled-back", self.two, True), got)
        self.assertEqual((self.dest / "health.txt").read_text().strip(), "ok")
        self.assertEqual(len(events), count + 1)
        self.assertEqual((events[-1][1]["kind"], events[-1][1]["subject"]), ("host.service-ops.warn", "app"))
        self.assertEqual(self.call("GET", "/v1/services/app/status")[1]["commit"], self.two)

        status, got = self.call("POST", f"/v1/services/app/deploy/{self.norecipe}")
        self.assertEqual((got["outcome"], got["commit"], got["healthy"]), ("rolled-back", self.two, True), got)
        self.assertTrue(any("No such file" in line for line in got["recipe_output"]), got["recipe_output"])

    def test_gateway_target(self):
        status, got = self.call("GET", "/v1/services/gw/status")
        self.assertEqual((status, got["healthy"], got["live"]["channel"]["established"]), (200, True, 2), got)
        self.assertEqual(got["snapshot"]["file"].rsplit("/", 1)[1], "20261205T000000Z-bbbb.txt")
        self.assertNotIn("hunter2", got["snapshot"]["text"])
        status, got = self.call("GET", "/v1/services/gw/logs")
        self.assertEqual(len(got["lines"]), 2)
        self.assertNotIn("sk-abc", "\n".join(got["lines"]))
        events = self.recorder.events  # type: ignore[attr-defined]
        count = len(events)
        status, got = self.call("POST", "/v1/services/gw/restart/dry-run")
        self.assertEqual((got["outcome"], got["would_run"]), ("dry-run", ["ssh root@router: echo RESTART"]), got)
        self.assertFalse((self.bin_dir / "restarts").exists())
        self.assertEqual(len(events), count)
        (self.bin_dir / "busy").write_text("BUSY\n")
        status, got = self.call("POST", "/v1/services/gw/restart")
        self.assertEqual((status, got["outcome"]), (409, "busy"))
        self.assertFalse((self.bin_dir / "restarts").exists())
        (self.bin_dir / "busy").write_text("IDLE\n")
        status, got = self.call("POST", "/v1/services/gw/restart")
        self.assertEqual((got["outcome"], got["healthy"]), ("restarted", True), got)
        self.assertEqual((self.bin_dir / "restarts").read_text(), "restarted\n")
        self.assertEqual(events[-1][1]["subject"], "gw")
        status, got = self.call("POST", "/v1/services/gw/deploy/" + "a" * 40)
        self.assertEqual((status, got["outcome"]), (400, "rejected"))

    def test_one_request_at_a_time(self):
        held = self.ops.acquire(["app"])
        try:
            status, got = self.call("POST", "/v1/services/app/restart")
            self.assertEqual((status, got["outcome"]), (409, "busy"))
            self.assertEqual(self.call("GET", "/v1/services/other/status")[0], 200)
        finally:
            for lock in held:
                lock.release()

    def test_mask(self):
        self.assertEqual(service_ops.mask("token=abc123 ok"), "token=*** ok")
        self.assertEqual(service_ops.mask('"api_key": "sk-abcdefghijklmnopqrstu"'), '"api_key": "***"')
        sha = "0123456789abcdef0123456789abcdef01234567"
        self.assertEqual(service_ops.mask(f"commit {sha} at /Users/Shared/ams-apps/autocut/src/autocut/worker"),
                         f"commit {sha} at /Users/Shared/ams-apps/autocut/src/autocut/worker")
        self.assertEqual(service_ops.mask("key ghp_" + "a1B2" * 9), "key ***")


if __name__ == "__main__":
    unittest.main(verbosity=1)
