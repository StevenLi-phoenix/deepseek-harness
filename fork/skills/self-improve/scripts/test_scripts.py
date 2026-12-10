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
                                               "content": [{"type": "text", "text": "Error: path 123 missing"}]}),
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

    def test_show_marks_the_record(self):
        out = run(["--root", self.root, "show", "session-a", "5", "--before", "2", "--after", "1"])
        self.assertIn(">>      5", out)
        self.assertIn("job_repo ERROR", out)


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.file = os.path.join(self.tmp.name, "logs", "self-improve.jsonl")

    def tearDown(self):
        self.tmp.cleanup()

    def call(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            ledger.main(["--file", self.file] + list(argv))
        return out.getvalue().strip()

    def open_entry(self, *extra):
        return self.call("open", "--family", "jobs", "--target", "bare references/ path", "--evidence", "s@1",
                         "--artifact", "tool-job-apply/repo.ts", "--hypothesis", "h", "--metric", "outcomes.py",
                         "--before", "34", "--guard", "outcomes.py --family jobs", "--guard-before", "turns=10", *extra)

    def test_lifecycle(self):
        eid = self.open_entry()
        self.call("change", eid, "https://github.com/o/r/pull/7")
        self.assertEqual(ledger.load(self.file)[eid]["status"], "shipped")
        with self.assertRaises(SystemExit):
            self.call("close", eid, "--verdict", "keep", "--note", "no numbers")
        self.call("close", eid, "--verdict", "keep", "--after", "0", "--guard-after", "turns=11", "--note", "ok")
        e = ledger.load(self.file)[eid]
        self.assertEqual((e["status"], e["after"]), ("kept", "0"))
        self.assertIn(eid, self.call("search", "references"))

    def test_open_needs_every_field(self):
        with self.assertRaises(SystemExit):
            self.call("open", "--family", "jobs", "--target", "t", "--evidence", " ", "--artifact", "a",
                      "--hypothesis", "h", "--metric", "m", "--before", "b", "--guard", "g", "--guard-before", "gb")

    def test_rolled_back_target_needs_new_evidence(self):
        eid = self.open_entry()
        self.call("close", eid, "--verdict", "rollback", "--note", "guard fell")
        with self.assertRaises(SystemExit):
            self.open_entry()
        with self.assertRaises(SystemExit):
            self.open_entry("--retry-of", eid)
        self.assertTrue(self.open_entry("--retry-of", eid, "--new-evidence", "new failure family"))

    def test_rejected_pull_request_closes_entry(self):
        eid = self.open_entry()
        self.call("change", eid, "see https://github.com/o/r/pull/40")
        original = ledger.pr_state
        ledger.pr_state = lambda url: ("CLOSED", False, "only saves a disk read")
        try:
            self.call("refresh")
        finally:
            ledger.pr_state = original
        e = ledger.load(self.file)[eid]
        self.assertEqual(e["status"], "rejected")
        self.assertIn("only saves a disk read", e["notes"][-1])

    def test_list_shows_unfinished_first(self):
        eid = self.open_entry()
        out = self.call("list")
        self.assertTrue(out.startswith("UNFINISHED"))
        self.assertIn(eid, out.split("CLOSED")[0])


if __name__ == "__main__":
    unittest.main()
