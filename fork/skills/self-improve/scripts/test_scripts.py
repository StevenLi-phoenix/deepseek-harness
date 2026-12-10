"""Offline checks for the self-improve scripts: python3 -m unittest discover -s fork/skills/self-improve/scripts"""
import contextlib
import io
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ledger  # noqa: E402
import outcomes  # noqa: E402

DAY = 86_400_000
# The scan skips logs modified before the window, so the fixture's clock is the real one.
NOW = int(time.time() * 1000)


def rec(t, time, seq, **data):
    return {"type": t, "time": time, "seq": seq, "data": data}


def user(time, seq, text, kind="user", rpc="r-1", **src):
    return rec("user/message", time, seq, content=[{"type": "text", "text": text}],
               source=dict(kind=kind, rpcId=rpc, **src))


def say(time, seq, text):
    return rec("assistant/message", time, seq, turn=1, message={"content": [{"type": "text", "text": text}]})


def write_session(root, sid, records, head=None):
    d = os.path.join(root, "--ws--", sid)
    os.makedirs(d)
    head = dict({"type": "session", "id": sid, "cwd": "/w/me", "agentPreset": "unattended", "delegationDepth": 0}, **(head or {}))
    with open(os.path.join(d, "session.v4.jsonl"), "w", encoding="utf-8") as f:
        for r in [head] + records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def run(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        outcomes.main(argv)
    return out.getvalue()


class OutcomesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.join(self.tmp.name, "sessions")
        sched = os.path.join(self.tmp.name, "schedule.json")
        with open(sched, "w", encoding="utf-8") as f:
            json.dump({"tables": {"t": {"record": {"id": "schedule-1", "title": "daily sync"}}}}, f)
        t = NOW - DAY
        sched_msg = '[SCHEDULE REMINDER]\nschedule_id_json: "schedule-1"\n'
        write_session(self.root, "session-a", [
            rec("session/title", t, 1, title="sync"),
            rec("turn/start", t, 2, turn=1),
            user(t, 3, sched_msg, kind="schedule"),
            rec("tool/call", t, 4, callId="c1", name="job_repo"),
            rec("tool/result", t, 5, message={"toolCallId": "c1", "isError": True,
                                               "content": [{"type": "text", "text": "Error: path 12345 missing"}]}),
            say(t, 6, "could not finish"),
            rec("turn/end", t, 7, turn=1, reason={"kind": "error", "error": {"code": "QUOTA", "message": "402"}}),
            rec("turn/start", t - 8 * DAY, 8, turn=2),
            rec("turn/end", t - 8 * DAY, 9, turn=2, reason={"kind": "completed"}),
        ])
        write_session(self.root, "session-chat", [
            rec("session/title", t, 1, title="chat"),
            user(t, 2, "hello"),
            say(t, 3, "done, applied to 3 jobs"),
            user(t, 4, "不对，你一个都没投", rpc="r-2"),
            user(t, 5, "relay text", rpc="untrusted:job:1"),
            user(t, 6, sched_msg, kind="schedule"),
            user(t, 7, "same", kind="repeat-tool-reminder", summary="bash × 3"),
            rec("turn/end", t, 8, turn=1, reason={"kind": "aborted", "reason": {"kind": "disposed"}}),
        ])
        # A seeded copy of session-chat: records older than createdAt are history, not its own work.
        write_session(self.root, "session-seeded", [
            user(t - 10, 4, "不对，你一个都没投", rpc="r-2"),
            rec("turn/start", t + 10, 9, turn=2),
        ], head={"isSeeded": True, "createdAt": t})
        self.args = ["--root", self.root, "--schedules", sched, "--now", str(NOW)]

    def tearDown(self):
        self.tmp.cleanup()

    def test_families_and_counts(self):
        data = json.loads(run(self.args + ["--json"]))
        fams = data["families"]
        self.assertIn("定时: daily sync", fams)
        self.assertIn("chat", fams, "a chat Session taking schedule deliveries keeps its title")
        cur = fams["定时: daily sync"]["current"]
        self.assertEqual((cur["turns"], cur["failed"], cur["tool_errors"]), (1, 1, 1))
        self.assertEqual(fams["定时: daily sync"]["previous"]["turns"], 1)
        chat = fams["chat"]["current"]
        self.assertEqual((chat["owner_messages"], chat["repeat_warnings"], chat["failed"], chat["aborted_restart"]),
                         (2, 1, 0, 1))
        self.assertEqual(data["tool_error_clusters"][0]["error"], "path # missing")

    def test_seeded_history_not_counted(self):
        data = json.loads(run(self.args + ["--json"]))
        seeded = [f for f in data["families"] if "unattended" in f]
        self.assertEqual(len(seeded), 1)
        self.assertEqual(data["families"][seeded[0]]["current"]["owner_messages"], 0)

    def test_report_lists_corrections_first_with_context(self):
        out = run(self.args)
        owner = out.split("OWNER AND OPERATOR WORDS")[1]
        first = owner.splitlines()[1]
        self.assertTrue(first.startswith("!"), first)
        self.assertIn("done, applied to 3 jobs", owner)
        self.assertNotIn("relay text", owner)
        self.assertIn("session-a@7", out.split("FAILED TURNS")[1])
        self.assertIn("could not finish", out.split("SCHEDULED RUNS")[1])

    def test_family_filter(self):
        data = json.loads(run(self.args + ["--json", "--family", "daily"]))
        self.assertEqual(list(data["families"]), ["定时: daily sync"])

    def test_signatures_keep_short_codes_and_the_second_line(self):
        sig = outcomes.error_signature
        self.assertNotEqual(sig("HTTP 404 from api"), sig("HTTP 500 from api"))
        self.assertNotEqual(sig("Command failed\nENOENT"), sig("Command failed\nEACCES"))
        self.assertEqual(sig("read /tmp/tmp8f3k2a9d1c/x failed"), sig("read /tmp/tmp1b2c3d4e5f/x failed"))
        self.assertEqual(sig("row 123456 missing"), sig("row 98765 missing"))

    def test_out_of_order_records_and_unknown_endings(self):
        t = NOW - DAY
        write_session(self.root, "session-odd", [
            rec("session/title", t, 1, title="odd"),
            rec("turn/start", NOW + DAY, 2, turn=1),
            rec("turn/start", t, 3, turn=2),
            rec("turn/end", t, 4, turn=2, reason={"kind": "timeout"}),
            rec("turn/start", t, 5, turn=3),
            rec("turn/end", t, 6, turn=3, reason={"kind": "aborted", "reason": {"kind": "disposed"}}),
        ])
        cur = json.loads(run(self.args + ["--json", "--until-ms", str(NOW)]))["families"]["odd"]["current"]
        self.assertEqual((cur["turns"], cur["failed"], cur["aborted_restart"]), (2, 1, 1))

    def test_show_marks_the_record(self):
        out = run(["--root", self.root, "show", "session-a", "5", "--before", "2", "--after", "1"])
        self.assertIn(">>      5", out)
        self.assertIn("job_repo ERROR", out)


class LedgerTest(unittest.TestCase):
    """The ledger judges by fixed rules over outcomes.py counts; outcomes.py and the clock are replaced here."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.file = os.path.join(self.tmp.name, "logs", "self-improve.jsonl")
        self.windows = []
        # per window: turns, target count, failed turns, tool calls per day
        self.counts = {"before": (40, 70, 2, 10), "after": (40, 70, 2, 10)}
        self.clock = ledger.now_ms()
        self.patched = (ledger.run_outcomes, ledger.now_ms)
        ledger.run_outcomes = self.fake_outcomes
        ledger.now_ms = lambda: int(self.clock)

    def tearDown(self):
        ledger.run_outcomes, ledger.now_ms = self.patched
        self.tmp.cleanup()

    def fake_outcomes(self, family, since_ms, until_ms):
        phase = "before" if not self.windows else "after"
        self.windows.append((since_ms, until_ms))
        turns, target, failed, calls = self.counts[phase]
        days = (until_ms - since_ms) / ledger.DAY_MS
        if family == "nowhere":  # a family name outcomes.py never prints
            return {"families": {}, "signatures": {}}
        return {"families": {family: {"current": {"turns": turns, "tool_calls": int(calls * days),
                                                  "scheduled_runs": int(days), "failed": failed,
                                                  "repeat_warnings": target}}},
                "signatures": {"e0000000a": {}, "e1a2b3c4d": {"families": {family: {"current": target}}},
                               "r1a2b3c4d": {"families": {family: {"current": target}}}}}

    def call(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            ledger.main(["--file", self.file] + list(argv))
        return out.getvalue().strip()

    def open_entry(self, *extra, family="jobs", sig="e1a2b3c4d", artifacts="tool-job-apply/repo.ts"):
        out = self.call("open", "--family", family, "--target", "bare references/ path", "--signatures", sig,
                        "--artifacts", artifacts, "--root-cause", "skill names a relative path",
                        "--expected", "refusals near 0", "--invariants", "allowlist unchanged",
                        "--falsifier", "refusals stay", "--tier", "reliability", "--evidence", "D@s@1", *extra)
        return out.splitlines()[0]

    def ship(self, eid, ref="https://github.com/o/r/pull/7", days=7):
        self.call("change", eid, ref)
        self.call("deployed", eid)
        self.clock += days * ledger.DAY_MS

    def test_keep_needs_a_measured_keep(self):
        eid = self.open_entry()
        self.ship(eid)
        with self.assertRaises(SystemExit):
            self.call("close", eid, "--verdict", "keep", "--note", "looks fixed")
        self.counts["after"] = (40, 5, 2, 10)
        self.assertIn("keep", self.call("measure", eid))
        self.call("close", eid, "--verdict", "keep", "--note", "refusals gone")
        e = ledger.load(self.file)[eid]
        self.assertEqual((e["status"], e["cause"]), ("kept", "kept"))
        before_window = self.windows[0]
        self.assertAlmostEqual((before_window[1] - before_window[0]) / ledger.DAY_MS, 7, places=3)

    def test_a_keep_does_not_carry_over_to_a_new_change(self):
        eid = self.open_entry()
        self.ship(eid)
        self.counts["after"] = (40, 5, 2, 10)
        self.call("measure", eid)
        self.call("change", eid, "https://github.com/o/r/pull/8")
        with self.assertRaises(SystemExit):
            self.call("close", eid, "--verdict", "keep", "--note", "measured on the first change")

    def test_volume_drop_rolls_back_even_when_target_falls(self):
        eid = self.open_entry()
        self.ship(eid)
        self.counts["after"] = (8, 0, 0, 10)
        out = self.call("measure", eid)
        self.assertIn("rollback", out)
        self.assertIn("turns", out)

    def test_fewer_calls_is_not_less_work_when_the_target_is_a_repeated_call(self):
        eid = self.open_entry(sig="r1a2b3c4d")
        self.ship(eid)
        self.counts["after"] = (40, 5, 2, 5)  # tool calls halved: the repeats are gone
        self.assertIn("keep", self.call("measure", eid))

    def test_short_window_is_inconclusive(self):
        eid = self.open_entry()
        self.ship(eid, days=0.5)
        self.counts["after"] = (2, 0, 0, 10)
        self.assertIn("inconclusive", self.call("measure", eid))

    def test_deployed_time_cannot_be_backdated_or_future(self):
        eid = self.open_entry()
        self.call("change", eid, "https://github.com/o/r/pull/7")
        with self.assertRaises(SystemExit):
            self.call("deployed", eid, "--at", ledger.iso(self.clock - ledger.DAY_MS))
        with self.assertRaises(SystemExit):
            self.call("deployed", eid, "--at", ledger.iso(self.clock + ledger.DAY_MS))
        self.assertIn("deployed", self.call("report"))

    def test_judge_rules(self):
        def snap(turns, target, failed, days=7, calls=70, runs=7, present=True, removes=False):
            return {"days": days, "target": {"x": target}, "present": present, "removes_calls": removes,
                    "family": {"turns": turns, "tool_calls": calls, "scheduled_runs": runs, "failed": failed}}
        self.assertEqual(ledger.judge(snap(100, 3, 1), snap(100, 0, 1))[0], "inconclusive")
        self.assertEqual(ledger.judge(snap(100, 30, 1), snap(100, 12, 1))[0], "keep")
        self.assertEqual(ledger.judge(snap(100, 30, 1), snap(100, 25, 1))[0], "no-effect")
        self.assertEqual(ledger.judge(snap(100, 30, 1), snap(100, 18, 1))[0], "inconclusive")
        self.assertEqual(ledger.judge(snap(100, 30, 2), snap(100, 0, 12))[0], "rollback")
        self.assertEqual(ledger.judge(snap(100, 30, 1), snap(100, 0, 1, calls=30))[0], "rollback")
        self.assertEqual(ledger.judge(snap(100, 30, 1), snap(100, 0, 1, calls=30, removes=True))[0], "keep")
        self.assertEqual(ledger.judge(snap(100, 30, 1), snap(0, 0, 0, present=False))[0], "inconclusive")
        # no turns before: both rates are per day, never days against turns (5 a week -> 5 expected, not 35.7)
        self.assertIn("5.0 expected", ledger.judge(snap(0, 5, 0), snap(40, 1, 0))[1])
        # a family with 2 scheduled runs a week is not judged on one quiet day
        self.assertEqual(ledger.judge(snap(100, 30, 1, runs=2), snap(15, 1, 0, days=1, runs=0, calls=10))[0],
                         "inconclusive")

    def test_open_rules(self):
        with self.assertRaises(SystemExit):
            self.call("open", "--family", "jobs", "--target", "t", "--signatures", "not-an-id", "--artifacts", "a",
                      "--root-cause", "r", "--expected", "e", "--invariants", "i", "--falsifier", "f",
                      "--tier", "reliability", "--evidence", "D@s@1")
        self.open_entry()
        with self.assertRaises(SystemExit):
            self.open_entry()
        for i in range(4):
            self.open_entry(family="f%d" % i)
        with self.assertRaises(SystemExit):
            self.open_entry(family="f9")

    def test_tried_target_needs_new_evidence(self):
        for verdict, cause in (("rollback", "guard-regressed"), ("abandon", "no-effect")):
            with self.subTest(verdict=verdict):
                art = "%s/repo.ts" % verdict
                eid = self.open_entry(family=verdict, artifacts=art)
                self.call("close", eid, "--verdict", verdict, "--cause", cause, "--note", "did not work")
                with self.assertRaises(SystemExit):
                    self.open_entry(family=verdict, artifacts="./" + art)
                with self.assertRaises(SystemExit):
                    self.open_entry("--retry-of", eid, family=verdict, artifacts=art)
                self.assertTrue(self.open_entry("--retry-of", eid, "--new-evidence", "fix the skill text instead",
                                                family=verdict, artifacts=art))
        self.assertIn("retries", self.call("report"))

    def test_work_blocked_outside_is_listed_until_retried(self):
        eid = self.open_entry()
        step = "git -C ~/src/repo push --dry-run origin fix/x"
        with self.assertRaises(SystemExit):  # no command to rerun
            self.call("close", eid, "--verdict", "abandon", "--cause", "external", "--note", "push killed")
        self.call("close", eid, "--verdict", "abandon", "--cause", "external", "--note", "push killed",
                  "--work", "~/src/repo@fix/x", "--blocked-step", step)
        report = self.call("report")
        self.assertIn("DO FIRST (1)", report)
        self.assertIn("rerun `%s`" % step, report)
        self.assertIn("~/src/repo@fix/x", report)
        self.assertIn("blocked at", self.call("list"))
        self.open_entry("--retry-of", eid, "--new-evidence", "dry-run push passes now")
        self.assertNotIn("blocked by an outside obstacle", self.call("report"))

    def test_blocked_work_is_dropped_once_a_later_entry_takes_over_the_failure(self):
        first = self.open_entry()
        self.call("close", first, "--verdict", "abandon", "--cause", "no-effect", "--note", "wrong file")
        self.clock += 1000
        blocked = self.open_entry("--retry-of", first, "--new-evidence", "the leash is the cause")
        self.call("close", blocked, "--verdict", "abandon", "--cause", "external", "--note", "push killed",
                  "--blocked-step", "git push --dry-run")
        self.assertIn("blocked by an outside obstacle", self.call("report"))
        self.clock += 1000
        self.open_entry("--retry-of", first, "--new-evidence", "push passes now")  # names the older entry
        self.assertNotIn("blocked by an outside obstacle", self.call("report"))

    def test_abandoned_entry_can_be_closed_again_as_external(self):
        eid = self.open_entry()
        self.call("close", eid, "--verdict", "abandon", "--cause", "insufficient-evidence", "--note", "push killed")
        self.assertNotIn("blocked by an outside obstacle", self.call("report"))
        with self.assertRaises(SystemExit):  # only as external
            self.call("close", eid, "--verdict", "abandon", "--cause", "no-effect", "--note", "again")
        self.call("close", eid, "--verdict", "abandon", "--cause", "external", "--note", "the push was blocked",
                  "--work", "~/src/repo@fix/x", "--blocked-step", "git push --dry-run")
        e = ledger.load(self.file)[eid]
        self.assertEqual((e["status"], e["cause"], e["work"]), ("abandoned", "external", "~/src/repo@fix/x"))
        self.assertIn("blocked by an outside obstacle", self.call("report"))
        self.clock += (ledger.STALE_DAYS + 1) * ledger.DAY_MS
        self.assertNotIn("blocked by an outside obstacle", self.call("report"))
        kept = self.open_entry(family="mail", artifacts="mail/repo.ts")
        self.ship(kept)
        self.counts["after"] = (40, 5, 2, 10)
        self.call("measure", kept)
        self.call("close", kept, "--verdict", "keep", "--note", "fixed")
        with self.assertRaises(SystemExit):  # a kept entry is not reopened this way
            self.call("close", kept, "--verdict", "abandon", "--cause", "external", "--note", "n",
                      "--blocked-step", "git push --dry-run")

    def test_rollback_needs_a_cause(self):
        eid = self.open_entry()
        with self.assertRaises(SystemExit):
            self.call("close", eid, "--verdict", "rollback", "--note", "no")

    def refresh_with(self, states):
        original = ledger.pr_state
        ledger.pr_state = lambda url: states[url]
        try:
            self.call("refresh")
        finally:
            ledger.pr_state = original

    def test_rejected_pull_request_closes_entry(self):
        eid = self.open_entry()
        self.call("change", eid, "https://github.com/o/r/pull/40")
        self.refresh_with({"https://github.com/o/r/pull/40": ("CLOSED", False, "only saves a disk read")})
        e = ledger.load(self.file)[eid]
        self.assertEqual((e["status"], e["cause"]), ("rejected", "owner-rejected"))
        self.assertIn("only saves a disk read", e["notes"][-1])
        self.assertIn("rejected by the owner", self.call("report"))

    def test_refresh_judges_only_the_latest_bare_pull_request(self):
        eid = self.open_entry()
        self.call("change", eid, "https://github.com/o/r/pull/1")
        self.call("change", eid, "https://github.com/o/r/pull/2")
        other = self.open_entry(family="mail")
        self.call("change", other, "commit abc, see https://github.com/o/r/pull/1")
        self.refresh_with({"https://github.com/o/r/pull/1": ("CLOSED", False, "superseded"),
                           "https://github.com/o/r/pull/2": ("MERGED", True, "")})
        entries = ledger.load(self.file)
        self.assertEqual(entries[eid]["status"], "shipped")
        self.assertEqual(entries[other]["status"], "shipped")

    def test_fold_ignores_a_second_open_and_survives_a_torn_line(self):
        eid = self.open_entry()
        self.call("change", eid, "https://github.com/o/r/pull/7")
        with open(self.file, "a", encoding="utf-8") as f:
            f.write(json.dumps({"op": "open", "id": eid, "family": "x"}) + "\n[1, 2]\n{\"op\": \"note\", \"id\"")
        self.call("note", eid, "after a torn line")
        e = ledger.load(self.file)[eid]
        self.assertEqual(e["status"], "shipped")
        self.assertIn("after a torn line", e["notes"][-1])

    def test_family_must_exist_in_the_logs(self):
        eid = self.open_entry()
        self.call("close", eid, "--verdict", "abandon", "--cause", "external", "--note", "push killed",
                  "--blocked-step", "git push --dry-run")
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as cm:
            self.open_entry("--retry-of", eid, "--new-evidence", "push passes", family="nowhere")
        self.assertIn("'jobs'", str(cm.exception.code))
        # an entry opened before this check, in a family with no sessions, is reopened rather than left unmeasurable
        with open(self.file, "a", encoding="utf-8") as f:
            f.write(json.dumps({"op": "open", "id": "si-old-1", "family": "nowhere", "target": "t", "artifacts": [],
                                "signatures": [], "metrics": [], "before": {"present": False}}) + "\n")
        self.assertIn("can never be measured", self.call("report"))

    def test_undeployed_change_asks_to_wait_for_checks_and_merge(self):
        eid = self.open_entry()
        self.call("change", eid, "https://github.com/o/r/tree/fix/x")
        self.assertIn("not a bare pull request URL", self.call("report"))
        self.call("change", eid, "https://github.com/o/r/pull/95")
        out = self.call("report")
        self.assertIn("wait for its checks in this round, merge when green", out)
        self.assertNotIn("not a bare pull request URL", out)

    def test_report_names_what_to_do(self):
        eid = self.open_entry()
        self.ship(eid)
        out = self.call("report")
        self.assertIn("measure after the change has run", out)
        self.assertIn("jobs", out.split("UNFINISHED CHANGE")[1].splitlines()[0])


if __name__ == "__main__":
    unittest.main()
