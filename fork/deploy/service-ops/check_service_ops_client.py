#!/usr/bin/env python3
"""Offline regression check for the agent's `service-ops` client (fork/skills/service-code/service-ops).

The ams backend (the default) talks to a local stand-in of the mini's service-ops unit; the service-manager backend runs
a fake `service-manager` that answers from a scenario file with the CLI's `--json` shapes (src/ctl in the
service-manager repository: hub answers passed through, errors as {"ok":false,"error":{kind,message,hint,status}} with
exit 0 ok, 1 failed, 2 usage, 3 hub unreachable) and records each call's argv and whether the token reached its
environment. Covers backend selection, token handling (never on argv), every verb, the health wait after a restart,
masking, and how each CLI error and exit code becomes an outcome and an exit code of the client.

usage: python3 fork/deploy/service-ops/check_service_ops_client.py
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CLIENT = Path(__file__).resolve().parents[2] / "skills" / "service-code" / "service-ops"
TOKEN = "smt_" + "k" * 40
HUB = "http://hub.invalid:8790"

# The fake CLI. Scenario file: {"<command>": [answer, ...]} where each answer is {"exit": n, "stdout": <json or list of
# json lines>} and the last answer repeats. `services` answers may carry "now_ms": true to stamp status_ms/started_at_ms
# with the current time (a snapshot taken after the restart).
FAKE_CLI = r'''#!/usr/bin/env python3
import json, os, sys, time
here = os.path.dirname(os.path.abspath(__file__))
scenario = json.load(open(os.path.join(here, "scenario.json")))
argv = sys.argv[1:]
cmd = argv[0]
with open(os.path.join(here, "calls.jsonl"), "a") as fh:
    fh.write(json.dumps({"argv": argv, "token_in_env": os.environ.get("SERVICE_MANAGER_TOKEN") == "''' + TOKEN + r'''",
                         "hub_in_env": os.environ.get("SERVICE_MANAGER_HUB", "")}) + "\n")
count_file = os.path.join(here, f"count-{cmd}")
n = int(open(count_file).read()) if os.path.exists(count_file) else 0
open(count_file, "w").write(str(n + 1))
answers = scenario.get(cmd)
if answers is None:
    print(json.dumps({"ok": False, "error": {"kind": "usage", "message": f"unknown command {cmd!r}; try `service-manager help`",
                                             "hint": "run `service-manager help`", "status": None, "exit_code": 2}}))
    sys.exit(2)
answer = answers[min(n, len(answers) - 1)]
out = answer.get("stdout")
if answer.get("now_ms") and isinstance(out, list):
    for s in out:
        s["status_ms"] = int(time.time() * 1000) + 5
        if s.get("started_at_ms") == "now":
            s["started_at_ms"] = int(time.time() * 1000)
if isinstance(out, list) and answer.get("lines"):
    for line in out:
        print(json.dumps(line))
elif out is not None:
    print(json.dumps(out))
sys.exit(answer.get("exit", 0))
'''


def svc(sid="asr", pid=100, state="running", health="healthy", node_state="online", started=1_000, status_ms=2_000):
    return {"id": sid, "node": "mini", "declared": True, "desired": "running", "managed": True, "runtime_state": state,
            "health": health, "pid": pid, "restarts": 0, "last_exit": None, "started_at_ms": started,
            "status_ms": status_ms, "node_state": node_state, "stale": False}


def cli_error(kind, message, status=None, code=1):
    return {"exit": code, "stdout": {"ok": False, "error": {"kind": kind, "message": message, "hint": "next step",
                                                            "status": status, "exit_code": code}}}


class ServiceManagerBackend(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name) / "dsh"
        (self.home / "bin").mkdir(parents=True)
        self.cli = self.home / "bin" / "service-manager"
        self.cli.write_text(FAKE_CLI)
        self.cli.chmod(0o755)
        self.write_env(f"SERVICE_OPS_BACKEND=service-manager\nSERVICE_MANAGER_HUB={HUB}\nSERVICE_MANAGER_TOKEN={TOKEN}\n")

    def tearDown(self):
        self.tmp.cleanup()

    def write_env(self, text):
        (self.home / ".env").write_text(text)

    def scenario(self, **answers):
        (self.home / "bin" / "scenario.json").write_text(json.dumps(answers))

    def calls(self):
        path = self.home / "bin" / "calls.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def run_client(self, *args, env=None):
        environ = {k: v for k, v in os.environ.items() if not k.startswith(("SERVICE_MANAGER_", "SERVICE_OPS_"))}
        environ.update({"DSH_HOME": str(self.home), "SERVICE_OPS_HEALTH_WAIT_S": "3", "SERVICE_OPS_HEALTH_POLL_S": "0.2"})
        environ.update(env or {})
        proc = subprocess.run([str(CLIENT), *args], env=environ, capture_output=True, text=True, timeout=60)
        self.assertNotIn(TOKEN, proc.stdout + proc.stderr)
        return json.loads(proc.stdout), proc.returncode

    def test_token_and_hub_reach_the_cli_by_environment_only(self):
        self.scenario(services=[{"stdout": [svc()]}], alerts=[{"stdout": []}])
        result, code = self.run_client("asr", "status")
        self.assertEqual((code, result["outcome"], result["backend"]), (0, "ok", "service-manager"))
        for call in self.calls():
            self.assertTrue(call["token_in_env"])
            self.assertEqual(call["hub_in_env"], HUB)
            self.assertNotIn(TOKEN, " ".join(call["argv"]))
            self.assertIn("--json", call["argv"])
        log = (self.home / "logs" / "service-ops.jsonl").read_text()
        self.assertIn('"outcome": "ok"', log)
        self.assertNotIn(TOKEN, log)

    def test_environment_outranks_the_env_file(self):
        self.write_env(f"SERVICE_MANAGER_TOKEN={TOKEN}\n")
        self.scenario(services=[{"stdout": [svc()]}], alerts=[{"stdout": []}])
        result, code = self.run_client("asr", "status", env={"SERVICE_OPS_BACKEND": "service-manager", "SERVICE_MANAGER_HUB": HUB})
        self.assertEqual((code, result["backend"]), (0, "service-manager"))

    def test_status_names_the_fields_and_only_this_services_alerts(self):
        alerts = [{"fingerprint": "f1", "rule": "health", "severity": "error", "summary": "down", "labels": {"service": "asr"}},
                  {"fingerprint": "f2", "rule": "health", "severity": "error", "summary": "x", "labels": {"service": "bili-svc"}}]
        self.scenario(services=[{"stdout": [svc("bili-svc", pid=7), svc(health="unhealthy")]}], alerts=[{"stdout": alerts}])
        result, code = self.run_client("asr", "status")
        self.assertEqual(code, 0)
        self.assertEqual((result["state"], result["health"], result["healthy"], result["pid"]), ("running", "unhealthy", False, 100))
        self.assertEqual([a["fingerprint"] for a in result["alerts"]], ["f1"])
        self.assertEqual(self.calls()[1]["argv"][:3], ["alerts", "--state", "firing"])

    def test_a_service_the_hub_does_not_manage_is_not_found(self):
        self.scenario(services=[{"stdout": [svc("bili-svc")]}])
        result, code = self.run_client("dsh-gw", "status")
        self.assertEqual((code, result["outcome"]), (1, "not-found"))

    def test_logs_mask_secret_shaped_values_and_pass_options(self):
        out = {"command_id": 3, "node": "mini", "kind": "logs", "status": "ok", "message": None,
               "output": {"streams": {"stderr": ["password=hunter2 Authorization: Bearer abcdefghijklmnop"], "stdout": ["ready"]},
                          "truncated": True}}
        self.scenario(logs=[{"stdout": out}])
        result, code = self.run_client("asr", "logs", "--since", "30m", "--grep", "ERR")
        self.assertEqual((code, result["truncated"], result["streams"]["stdout"]), (0, True, ["ready"]))
        line = result["streams"]["stderr"][0]
        self.assertNotIn("hunter2", line)
        self.assertNotIn("abcdefghijklmnop", line)
        argv = self.calls()[0]["argv"]
        self.assertEqual(argv[:4], ["logs", "asr", "--tail", "200"])
        self.assertIn("--since", argv)
        self.assertIn("--grep", argv)

    def test_restart_waits_for_a_fresh_healthy_snapshot_of_a_new_process(self):
        restarted = {"command_id": 9, "node": "mini", "kind": "restart", "status": "ok", "message": None,
                     "output": {"action": "restarted", "old_pid": 100, "pid": 101}}
        self.scenario(services=[{"stdout": [svc()]}, {"stdout": [svc()]}, {"stdout": [svc(pid=101, started="now")], "now_ms": True}],
                      restart=[{"stdout": restarted}])
        result, code = self.run_client("asr", "restart")
        self.assertEqual((code, result["outcome"], result["pid"], result["previous_pid"]), (0, "restarted", 101, 100))
        restart_call = next(c for c in self.calls() if c["argv"][0] == "restart")
        # The CLI's deadline outlasts the hub's 30 s hold, so a slow restart answers `pending` instead of "unreachable".
        self.assertEqual(restart_call["argv"][restart_call["argv"].index("--timeout") + 1], "75")

    def test_a_pending_restart_still_counts_once_the_service_is_healthy(self):
        pending = {"command_id": 9, "node": "mini", "kind": "restart", "status": "pending", "message": "no result yet"}
        self.scenario(services=[{"stdout": [svc()]}, {"stdout": [svc(pid=101, started="now")], "now_ms": True}],
                      restart=[{"stdout": pending}])
        result, code = self.run_client("asr", "restart")
        self.assertEqual((code, result["outcome"], result["command_status"]), (0, "restarted", "pending"))

    def test_a_restart_that_never_runs_healthy_fails(self):
        restarted = {"command_id": 9, "node": "mini", "kind": "restart", "status": "ok", "output": {"action": "restarted"}}
        self.scenario(services=[{"stdout": [svc()]}, {"stdout": [svc(pid=101, health="unhealthy", started="now")], "now_ms": True}],
                      restart=[{"stdout": restarted}])
        result, code = self.run_client("asr", "restart")
        self.assertEqual((code, result["outcome"], result["healthy"]), (1, "restart-unhealthy", False))

    def test_restart_dry_run_changes_nothing(self):
        self.scenario(services=[{"stdout": [svc()]}])
        result, code = self.run_client("asr", "restart", "dry-run")
        self.assertEqual((code, result["outcome"]), (0, "dry-run"))
        self.assertNotIn("restart", [c["argv"][0] for c in self.calls()])

    def test_deploy_without_a_deploy_command_is_unsupported(self):
        self.scenario(services=[{"stdout": [svc()]}])
        result, code = self.run_client("asr", "deploy", "a" * 40)
        self.assertEqual((code, result["outcome"]), (1, "unsupported"))
        self.assertEqual(self.calls()[-1]["argv"][:4], ["deploy", "asr", "--rev", "a" * 40])

    def test_deploy_through_a_cli_that_has_it(self):
        self.scenario(services=[{"stdout": [svc()]}, {"stdout": [svc(pid=101, started="now")], "now_ms": True}],
                      deploy=[{"stdout": {"command_id": 4, "status": "ok", "output": {}}}])
        result, code = self.run_client("asr", "deploy", "b" * 40)
        self.assertEqual((code, result["outcome"], result["commit"]), (0, "deployed", "b" * 40))

    def test_bad_requests_never_reach_the_cli(self):
        for args in (["asr", "deploy", "abc"], ["asr", "frob"], ["Bad_Name", "status"], ["asr", "restart", "now"],
                     ["asr", "logs", "--tail", "0"], ["asr", "logs", "--follow"]):
            result, code = self.run_client(*args)
            self.assertEqual((code, result["outcome"]), (2, "usage"), args)
        self.assertEqual([c["argv"][0] for c in self.calls()], [])

    def test_events_are_parsed_from_json_lines_and_untrusted_text_is_masked(self):
        events = [{"specversion": "1.0", "id": "e1", "type": "log.error", "service": "asr",
                   "data": {"untrusted": {"line": "api_key=sk-abcdefghijklmnopqrstu failed"}}},
                  {"notice": "cursor_expired"}]
        self.scenario(events=[{"stdout": events, "lines": True}])
        result, code = self.run_client("asr", "events")
        self.assertEqual((code, [e["id"] for e in result["events"]]), (0, ["e1"]))
        self.assertNotIn("sk-abcdefghijklmnopqrstu", json.dumps(result))
        self.assertEqual(self.calls()[0]["argv"][:5], ["events", "--service", "asr", "--limit", "20"])

    def test_each_cli_error_becomes_an_outcome_and_an_exit_code(self):
        cases = [
            (cli_error("unreachable", "hub unreachable: connect: refused", code=3), "unreachable", 3),
            (cli_error("usage", "no hub configured; pass --hub", code=2), "not-configured", 3),
            (cli_error("failed", "/v1/services: HTTP 401: unknown token", 401), "unauthorized", 3),
            (cli_error("failed", "HTTP 403: token lacks scope operate:asr", 403), "forbidden", 1),
            (cli_error("failed", "HTTP 404: unknown service asr", 404), "not-found", 1),
            (cli_error("failed", "HTTP 409: drain check failed", 409), "rejected", 1),
            (cli_error("failed", "HTTP 423: maintenance", 423), "maintenance", 1),
            (cli_error("failed", "HTTP 502: no new process", 502), "failed", 1),
            (cli_error("failed", "HTTP 504: expired", 504), "node-unreachable", 1),
            ({"exit": 1, "stdout": None}, "error", 1),
        ]
        for answer, outcome, exit_code in cases:
            self.scenario(services=[{"stdout": [svc()]}], restart=[answer])
            result, code = self.run_client("asr", "restart")
            self.assertEqual((result["outcome"], code), (outcome, exit_code), answer)
            self.assertFalse(result["ok"])

    def test_missing_pieces_are_channel_faults(self):
        self.write_env(f"SERVICE_OPS_BACKEND=service-manager\nSERVICE_MANAGER_HUB={HUB}\n")
        result, code = self.run_client("asr", "status")
        self.assertEqual((code, result["outcome"]), (3, "no-token"))
        self.write_env(f"SERVICE_OPS_BACKEND=service-manager\nSERVICE_MANAGER_TOKEN={TOKEN}\n")
        result, code = self.run_client("asr", "status")
        self.assertEqual((code, result["outcome"]), (3, "not-configured"))
        self.cli.unlink()
        self.write_env(f"SERVICE_OPS_BACKEND=service-manager\nSERVICE_MANAGER_HUB={HUB}\nSERVICE_MANAGER_TOKEN={TOKEN}\n")
        result, code = self.run_client("asr", "status", env={"PATH": "/usr/bin:/bin"})
        self.assertEqual((code, result["outcome"]), (3, "not-installed"))
        result, code = self.run_client("asr", "status", env={"SERVICE_OPS_BACKEND": "k8s"})
        self.assertEqual((code, result["outcome"]), (3, "not-configured"))


class AmsBackend(unittest.TestCase):
    """The default: unchanged requests to the mini's service-ops unit, its answer passed through."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        (self.home / ".env").write_text("SERVICE_OPS_TOKEN=ops-token-value\nSERVICE_MANAGER_HUB=http://unused:1\n")
        seen = self.seen = []

        class Unit(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def answer(self):
                seen.append((self.command, self.path, self.headers.get("authorization")))
                ok = not self.path.endswith("/restart")
                body = json.dumps({"ok": ok, "outcome": "ok" if ok else "restart-failed", "service": "asr",
                                   "verb": self.path.split("/")[5]}).encode()
                self.send_response(200 if ok else 500)
                self.send_header("content-type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = answer

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Unit)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/service-ops"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def run_client(self, *args, env=None):
        environ = {k: v for k, v in os.environ.items() if not k.startswith(("SERVICE_MANAGER_", "SERVICE_OPS_"))}
        environ.update({"DSH_HOME": str(self.home), "SERVICE_OPS_URL": self.url, **(env or {})})
        proc = subprocess.run([str(CLIENT), *args], env=environ, capture_output=True, text=True, timeout=30)
        return json.loads(proc.stdout), proc.returncode

    def test_is_the_default_and_sends_the_same_requests(self):
        result, code = self.run_client("asr", "status")
        self.assertEqual((code, result["outcome"], result["backend"]), (0, "ok", "ams"))
        result, code = self.run_client("asr", "restart", "dry-run")
        self.assertEqual(code, 0)
        result, code = self.run_client("asr", "restart")
        self.assertEqual((code, result["outcome"]), (1, "restart-failed"))
        self.assertEqual([(m, p) for m, p, _ in self.seen],
                         [("GET", "/service-ops/v1/services/asr/status"), ("POST", "/service-ops/v1/services/asr/restart/dry-run"),
                          ("POST", "/service-ops/v1/services/asr/restart")])
        self.assertTrue(all(auth == "Bearer ops-token-value" for _, _, auth in self.seen))

    def test_the_flag_selects_ams_explicitly_and_refuses_service_manager_only_verbs(self):
        result, code = self.run_client("asr", "events", env={"SERVICE_OPS_BACKEND": "ams"})
        self.assertEqual((code, result["outcome"]), (2, "usage"))
        result, code = self.run_client("asr", "logs", "--tail", "5")
        self.assertEqual((code, result["outcome"]), (2, "usage"))
        self.assertEqual(self.seen, [])

    def test_an_unreachable_unit_says_so(self):
        result, code = self.run_client("asr", "status", env={"SERVICE_OPS_URL": "http://127.0.0.1:9/service-ops"})
        self.assertEqual((code, result["outcome"]), (1, "unreachable"))


if __name__ == "__main__":
    started = time.monotonic()
    unittest.main(verbosity=1)
