#!/usr/bin/env python3
"""Outcome signals for the self-improve skill: where DSH's own work failed.

Reads the Session logs under ~/.dsh/sessions (read-only) and reports, per task
family, what happened in the window against the window before it:

    outcomes.py                       # last 7 days against the 7 before
    outcomes.py --days 3 --family 投递  # one family, shorter window
    outcomes.py --json                # numbers only (ledger.py measures through this)
    outcomes.py --json --since-ms A --until-ms B   # an exact window, against the one before it
    outcomes.py show <session-id> <seq> [--before 15] [--after 15]

Sections: family table (work volume and failures), failed turns, tool-error
clusters, repeated-call warnings, trusted messages (the owner's, or an
operator's such as a monitoring session) with what DSH said just before, and the last results of every scheduled task. The script collects and
counts; judging what went wrong is the reader's job.

A family is the scheduled task's title for Sessions whose first message came
from that schedule,
"subagent: <preset> @ <dir>" for delegated Sessions, and otherwise the Session
title. Trusted messages are user messages whose rpcId is not marked untrusted.
Every failure class has a stable id (`e` tool error, `t` failed turn, `r`
repeated call) that ledger entries name as their target, and every occurrence
falls in a fixed half by a hash of its position: D to diagnose from, V to check
a change against cases that did not shape it.
A seeded Session counts only the records written after its creation.
"""
import argparse
import collections
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime

HOME = os.path.expanduser("~")
SESSIONS = os.path.join(HOME, ".dsh", "sessions")
SCHEDULES = os.path.join(HOME, ".dsh", "storages", "schedule.json")
LOG_NAMES = ("session.v4.jsonl.zstd", "session.v4.jsonl")
SCHEDULE_ID_RE = re.compile(r'schedule_id_json:\s*\\?"([^"\\]+)')
# Ordering hint only: matching messages are listed first. Every owner message is a candidate.
CORRECTION_RE = re.compile(
    r"不对|错了|不是这|别再|不要再|为什么|怎么又|又是|还没|没用|没意义|没有意义|撤回|回滚|删掉|停掉|"
    r"烂|屎|傻|垃圾|重新|不行|应该|胡|乱|瞎|白做|没做|没投|没发|"
    r"\bwrong\b|\brevert\b|\bstop\b|\bwhy\b|don't|didn't|not what",
    re.I,
)
INCOMPLETE = []  # logs zstd could not decode to the end
# Messages that start work in a Session (plus every `*-wechat` relay kind); context notices and reminders do not.
CONVERSATION_KINDS = ("schedule", "user", "agent-message", "wechat", "subagent-settled")


def read_log(path):
    """Yield the JSON records of one Session log; zstd logs go through the zstd CLI."""
    if path.endswith(".zstd"):
        proc = subprocess.Popen(["zstd", "-dc", path], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        stream = proc.stdout
    else:
        proc = None
        stream = open(path, "rb")
    try:
        for raw in stream:
            try:
                yield json.loads(raw)
            except ValueError:
                continue
    finally:
        stream.close()
        if proc and proc.wait() != 0:
            # A log being written ends in an unfinished frame; what decoded before it is kept.
            INCOMPLETE.append(path)


def find_logs(root, since_ms):
    """Session log paths modified at or after since_ms (older logs hold no event in the window)."""
    out = []
    for d in glob.glob(os.path.join(root, "*", "session-*")):
        for name in LOG_NAMES:
            p = os.path.join(d, name)
            if os.path.exists(p) and os.path.getmtime(p) * 1000 >= since_ms:
                out.append(p)
                break
    return out


def schedule_titles(path):
    """Map schedule id -> title from the Schedule storage file, whatever its nesting."""
    titles = {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return titles

    def walk(o):
        if isinstance(o, dict):
            rec = o.get("record")
            if isinstance(rec, dict) and rec.get("id") and "title" in rec:
                titles[rec["id"]] = rec.get("title") or rec["id"]
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
        elif isinstance(o, str) and o.startswith("{") and '"record"' in o:
            try:
                walk(json.loads(o))
            except ValueError:
                pass

    walk(data)
    return titles


def text_blocks(message, kinds=("text",)):
    """Join the text of a message's content blocks of the given types."""
    out = []
    for b in (message or {}).get("content") or []:
        if b.get("type") in kinds and b.get("text"):
            out.append(b["text"])
    return "".join(out)


def one_line(s, n):
    s = re.sub(r"\s+", " ", s or "").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def _collapse(line):
    line = re.sub(r"[0-9a-fA-F]{8}-[0-9a-fA-F-]{27,}", "<id>", line)
    # Random names (temp files, request ids): 8+ word characters with at least two digits and two letters.
    line = re.sub(r"\b(?=\w*\d\w*\d)(?=\w*[a-zA-Z]\w*[a-zA-Z])\w{8,}\b", "<rand>", line)
    # Numbers of up to three digits (HTTP status, exit codes, signals) name the cause; longer ones are ids and sizes.
    return re.sub(r"\d{4,}", "#", line)


def error_signature(text):
    """One cause, one cluster: ids, long numbers and random names collapse; short codes and the second line stay."""
    lines = [ln.strip() for ln in (text or "").strip().splitlines() if ln.strip()]
    if not lines:
        return ""
    first = _collapse(re.sub(r"^Error:\s*", "", lines[0]))
    if len(lines) > 1:
        first = "%s | %s" % (one_line(first, 120), one_line(_collapse(lines[1]), 60))
    return one_line(first, 190)


def ts(ms):
    return datetime.fromtimestamp(ms / 1000).strftime("%m-%d %H:%M") if ms else "?"


def sig_id(prefix, *parts):
    """Stable id of one failure class: `e` tool error, `t` failed turn, `r` repeated call."""
    return prefix + hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:8]


def split(sid, seq):
    """Fixed half of the evidence an occurrence belongs to: D to diagnose from, V to check a change against."""
    return "D" if int(hashlib.sha256(("%s@%s" % (sid, seq)).encode()).hexdigest()[:2], 16) % 2 == 0 else "V"


class Metrics:
    FIELDS = ("sessions", "turns", "failed", "aborted_restart", "steps", "tool_calls", "tool_errors",
              "repeat_warnings", "llm_retries", "compactions", "owner_messages", "scheduled_runs",
              "scheduled_failed")

    def __init__(self):
        self.ids = set()
        self.c = collections.Counter()

    def as_dict(self):
        d = {k: self.c[k] for k in self.FIELDS if k != "sessions"}
        d["sessions"] = len(self.ids)
        return d


class Scan:
    """Everything the report needs, gathered in one pass over the logs."""

    def __init__(self, since, prev_since, titles, family_filter, until=None):
        self.since = since
        self.prev_since = prev_since
        self.until = until if until is not None else float("inf")
        self.titles = titles
        self.family_filter = family_filter
        self.cur = collections.defaultdict(Metrics)
        self.prev = collections.defaultdict(Metrics)
        self.failed_turns = []  # (time, family, sid, seq, kind, detail, signature id)
        self.errors = collections.defaultdict(
            lambda: {"n": 0, "sessions": set(), "families": set(), "ex": {}, "id": ""})
        self.repeats = collections.Counter()  # (family, summary, signature id)
        # signature id -> family -> [current count, previous count]
        self.sigs = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0]))
        self.sig_labels = {}
        self.owner = []  # (time, family, sid, seq, before, text)
        self.runs = collections.defaultdict(list)  # family -> [(time, sid, seq, end, steps, final)]

    def scan(self, path):
        sid = os.path.basename(os.path.dirname(path))
        records = list(read_log(path))
        head = next((r for r in records if r.get("type") == "session"), {})
        if head.get("isSeeded") and head.get("createdAt"):
            # A seeded Session starts with a copy of another Session's history; count only its own records.
            records = [r for r in records if r.get("type") == "session" or (r.get("time") or 0) >= head["createdAt"]]
        depth = head.get("delegationDepth") or 0
        preset = head.get("agentPreset") or "?"
        cwd = head.get("cwd") or "?"
        title = ""
        first_kind = None
        sched = []
        for r in records:
            t = r.get("type")
            data = r.get("data") or {}
            if t == "session/title":
                title = data.get("title") or title
            elif t == "user/message":
                kind = (data.get("source") or {}).get("kind")
                if first_kind is None and (kind in CONVERSATION_KINDS or str(kind).endswith("-wechat")):
                    first_kind = kind
                if kind == "schedule":
                    m = SCHEDULE_ID_RE.search(text_blocks(data))
                    if m and m.group(1) not in sched:
                        sched.append(m.group(1))
        known = [s for s in sched if s in self.titles] or sched
        if first_kind == "schedule" and known:
            # Sessions a schedule created or owns; a chat Session that also takes schedule deliveries keeps its title.
            family = "定时: " + " / ".join(self.titles.get(s, s) for s in known)
        elif depth:
            family = "subagent: %s @ %s" % (preset, os.path.basename(cwd.rstrip("/")) or cwd)
        else:
            family = title or "%s @ %s" % (preset, os.path.basename(cwd.rstrip("/")) or cwd)
        if self.family_filter and self.family_filter.lower() not in family.lower():
            return

        call_names = {}
        last_text = ""
        run = None  # current scheduled run: [time, seq, steps, final]
        for r in records:
            t = r.get("type")
            when = r.get("time") or 0
            seq = r.get("seq")
            data = r.get("data") or {}
            if when > self.until:
                continue
            if when >= self.since:
                bucket = self.cur[family]
            elif when >= self.prev_since:
                bucket = self.prev[family]
            else:
                bucket = None
            if bucket is not None and t not in ("session", "session/title"):
                bucket.ids.add(sid)
            current = when >= self.since

            def count(sid_, label):
                self.sig_labels[sid_] = label
                if bucket is not None:
                    self.sigs[sid_][family][0 if current else 1] += 1

            if t == "tool/call":
                call_names[data.get("callId")] = data.get("name") or "?"
                if bucket is not None:
                    bucket.c["tool_calls"] += 1
            elif t == "assistant/message":
                if bucket is not None:
                    bucket.c["steps"] += 1
                txt = text_blocks(data.get("message"))
                if txt.strip():
                    last_text = txt
                    if run is not None:
                        run[3] = txt
                if run is not None:
                    run[2] += 1
            elif t == "tool/result":
                msg = data.get("message") or {}
                if msg.get("isError"):
                    if bucket is not None:
                        bucket.c["tool_errors"] += 1
                    name = call_names.get(msg.get("toolCallId"), "?")
                    sig = error_signature(text_blocks(msg))
                    eid = sig_id("e", name, sig)
                    count(eid, "%s: %s" % (name, sig))
                    if current:
                        e = self.errors[(name, sig)]
                        e["id"] = eid
                        e["n"] += 1
                        e["sessions"].add(sid)
                        e["families"].add(family)
                        e["ex"][split(sid, seq)] = "%s@%s" % (sid, seq)
            elif t == "turn/start":
                if bucket is not None:
                    bucket.c["turns"] += 1
            elif t == "turn/end":
                reason = data.get("reason") or {}
                kind = reason.get("kind") or "?"
                if kind == "aborted":
                    sub = (reason.get("reason") or {}).get("kind") or "?"
                    kind = "aborted:restart" if sub == "disposed" else "aborted:" + sub
                failed = kind not in ("completed", "aborted:restart")
                if bucket is not None:
                    if failed:
                        bucket.c["failed"] += 1
                    elif kind == "aborted:restart":
                        bucket.c["aborted_restart"] += 1
                if failed:
                    err = reason.get("error") or {}
                    tid = sig_id("t", kind, str(err.get("code") or ""), error_signature(err.get("message") or "")[:80])
                    count(tid, "turn %s %s" % (kind, one_line(str(err.get("code") or ""), 40)))
                if current and kind != "completed":
                    err = reason.get("error") or {}
                    detail = one_line("%s %s" % (err.get("code") or "", err.get("message") or ""), 140) or one_line(last_text, 140)
                    tid = sig_id("t", kind, str(err.get("code") or ""), error_signature(err.get("message") or "")[:80])
                    self.failed_turns.append((when, family, sid, seq, kind, detail, tid))
                if run is not None:
                    if bucket is not None:
                        bucket.c["scheduled_runs"] += 1
                        if failed:
                            bucket.c["scheduled_failed"] += 1
                    if current:
                        self.runs[family].append((run[0], sid, run[1], kind, run[2], run[3]))
                    run = None
            elif t == "user/message":
                src = data.get("source") or {}
                kind = src.get("kind")
                txt = text_blocks(data)
                if kind == "schedule" and bucket is not None:
                    run = [when, seq, 0, ""]
                elif kind == "repeat-tool-reminder":
                    if bucket is not None:
                        bucket.c["repeat_warnings"] += 1
                    summary = src.get("summary") or "?"
                    tool = re.sub(r"\s*×\s*\d+\s*$", "", summary)
                    rid = sig_id("r", tool)
                    count(rid, "repeated call: %s" % tool)
                    if current:
                        self.repeats[(family, summary, rid)] += 1
                elif kind == "user" and not str(src.get("rpcId") or "").startswith("untrusted:") and not txt.startswith("[SCHEDULE"):
                    if bucket is not None:
                        bucket.c["owner_messages"] += 1
                    if current:
                        self.owner.append((when, family, sid, seq, last_text, txt))
            elif t == "llm/retry":
                if bucket is not None:
                    bucket.c["llm_retries"] += 1
            elif t == "compaction/start":
                if bucket is not None:
                    bucket.c["compactions"] += 1


def delta(cur, prev):
    if not prev:
        return str(cur)
    return "%d(%+d)" % (cur, cur - prev)


def report(s, args):
    days = args.days
    fams = sorted(set(s.cur) | set(s.prev), key=lambda f: -(s.cur[f].c["failed"] * 10 + s.cur[f].c["tool_errors"]))
    print("FAMILIES — last %gd, (change against the %gd before)" % (days, days))
    print("%-44s %8s %8s %9s %9s %10s %10s %7s %7s %6s" % (
        "family", "sessions", "turns", "failed", "restarts", "tool calls", "tool errs", "repeats", "retries", "owner"))
    for f in fams:
        c, p = s.cur[f].as_dict(), s.prev[f].as_dict()
        if not any(c.values()):
            continue
        print("%-44s %8s %8s %9s %9s %10s %10s %7s %7s %6s" % (
            one_line(f, 44), delta(c["sessions"], p["sessions"]), delta(c["turns"], p["turns"]),
            delta(c["failed"], p["failed"]), delta(c["aborted_restart"], p["aborted_restart"]),
            delta(c["tool_calls"], p["tool_calls"]), delta(c["tool_errors"], p["tool_errors"]),
            delta(c["repeat_warnings"], p["repeat_warnings"]), delta(c["llm_retries"], p["llm_retries"]),
            delta(c["owner_messages"], p["owner_messages"])))
    print("  failed = turns that ended in error, were stopped by the owner, or were interrupted; restarts are listed apart.")
    print("  [id] is a failure class's stable id for the ledger; D@/V@ are its diagnose and verify examples.")

    print()
    failed = [x for x in s.failed_turns if x[4] != "aborted:restart"]
    print("FAILED TURNS — %d (newest first; restarts omitted)" % len(failed))
    for when, fam, sid, seq, kind, detail, tid in sorted(failed, reverse=True)[: args.top]:
        print("  %s  [%s] %-14s %-28s %s %s@%s  %s" % (
            ts(when), tid, kind, one_line(fam, 28), split(sid, seq), sid, seq, detail))

    print()
    errs = sorted(s.errors.items(), key=lambda kv: -(kv[1]["n"] * len(kv[1]["sessions"])))
    print("TOOL-ERROR CLUSTERS — %d clusters (count × sessions first)" % len(errs))
    for (name, sig), e in errs[: args.top]:
        print("  [%s] %4d× in %3d sessions  %-24s %s" % (e["id"], e["n"], len(e["sessions"]), one_line(name, 24), sig))
        ex = "  ".join("%s@ %s" % (k, v) for k, v in sorted(e["ex"].items()))
        print("        families: %s  %s" % (one_line(", ".join(sorted(e["families"])), 80), ex))

    if s.repeats:
        print()
        print("REPEATED-CALL WARNINGS (the loop guard saw the same call again)")
        for (fam, summary, rid), n in s.repeats.most_common(args.top):
            print("  [%s] %4d× %-36s %s" % (rid, n, one_line(fam, 36), summary))

    print()
    owner = sorted(s.owner, key=lambda o: (0 if CORRECTION_RE.search(o[5]) else 1, -o[0]))
    print("OWNER AND OPERATOR WORDS — %d trusted messages (possible corrections first, marked !); what DSH said just before is under each" % len(owner))
    for when, fam, sid, seq, before, txt in owner[: args.owner_top]:
        mark = "!" if CORRECTION_RE.search(txt) else " "
        print("%s %s  %s@%s  [%s]" % (mark, ts(when), sid, seq, one_line(fam, 24)))
        print("      DSH:   %s" % one_line(before, 160))
        print("      owner: %s" % one_line(txt, 240))
    if len(owner) > args.owner_top:
        print("  … %d more; --owner-top N to list them" % (len(owner) - args.owner_top))

    if s.runs:
        print()
        print("SCHEDULED RUNS — last %d per task: when, ending, steps, the final answer" % args.runs)
        for fam in sorted(s.runs):
            print("  %s" % fam)
            for when, sid, seq, end, steps, final in sorted(s.runs[fam], reverse=True)[: args.runs]:
                print("    %s  %-14s %4d steps  %s@%s  %s" % (ts(when), end, steps, sid, seq, one_line(final, 150)))


def as_json(s):
    fams = set(s.cur) | set(s.prev)
    return {
        "window": {"previous_since": s.prev_since, "since": s.since,
                   "until": None if s.until == float("inf") else s.until},
        "families": {f: {"current": s.cur[f].as_dict(), "previous": s.prev[f].as_dict()} for f in sorted(fams)},
        "signatures": {
            sid_: {"label": s.sig_labels.get(sid_, ""),
                   "families": {f: {"current": c[0], "previous": c[1]} for f, c in sorted(by_fam.items())}}
            for sid_, by_fam in sorted(s.sigs.items())
        },
        "incomplete_logs": len(INCOMPLETE),
        "tool_error_clusters": [
            {"id": e["id"], "tool": name, "error": sig, "count": e["n"], "sessions": len(e["sessions"])}
            for (name, sig), e in sorted(s.errors.items(), key=lambda kv: -kv[1]["n"])
        ],
    }


def show(args):
    """Print the events around one record of one Session, each on one short line."""
    matches = [p for name in LOG_NAMES for p in glob.glob(os.path.join(args.root, "*", args.session, name))]
    if not matches:
        sys.exit("no log for %s under %s" % (args.session, args.root))
    records = list(read_log(matches[0]))
    idx = next((i for i, r in enumerate(records) if r.get("seq") == args.seq), None)
    if idx is None:
        sys.exit("seq %s not in %s" % (args.seq, args.session))
    names = {}
    for r in records:
        if r.get("type") == "tool/call":
            d = r.get("data") or {}
            names[d.get("callId")] = d.get("name")
    for r in records[max(0, idx - args.before): idx + args.after + 1]:
        t = r.get("type")
        d = r.get("data") or {}
        if t in ("step/start", "step/end", "job/registered", "job/settled", "agent/inbox/spliced"):
            continue
        mark = ">>" if r is records[idx] else "  "
        if t == "tool/call":
            body = "%s %s" % (d.get("name"), one_line(str(d.get("arguments")), args.width))
        elif t == "tool/result":
            m = d.get("message") or {}
            body = "%s%s %s" % (names.get(m.get("toolCallId"), "?"), " ERROR" if m.get("isError") else "",
                                one_line(text_blocks(m), args.width))
        elif t == "assistant/message":
            body = one_line(text_blocks(d.get("message")), args.width)
        elif t == "user/message":
            body = "(%s) %s" % ((d.get("source") or {}).get("kind"), one_line(text_blocks(d), args.width))
        else:
            body = one_line(json.dumps(d, ensure_ascii=False), args.width)
        print("%s %6s %s %-18s %s" % (mark, r.get("seq"), ts(r.get("time")), t, body))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Outcome signals for DSH's self-improvement")
    ap.add_argument("--root", default=SESSIONS)
    sub = ap.add_subparsers(dest="cmd")
    sh = sub.add_parser("show", help="events around one record")
    sh.add_argument("session")
    sh.add_argument("seq", type=int)
    sh.add_argument("--before", type=int, default=15)
    sh.add_argument("--after", type=int, default=15)
    sh.add_argument("--width", type=int, default=300)
    ap.add_argument("--days", type=float, default=7)
    ap.add_argument("--family", default="", help="only families whose name contains this text")
    ap.add_argument("--schedules", default=SCHEDULES)
    ap.add_argument("--top", type=int, default=20)
    ap.add_argument("--owner-top", type=int, default=40)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--now", type=float, default=None, help=argparse.SUPPRESS)
    ap.add_argument("--since-ms", type=float, default=None,
                    help="window start (epoch ms); with --until-ms it replaces --days, and the previous window has the same length")
    ap.add_argument("--until-ms", type=float, default=None, help="window end (epoch ms)")
    args = ap.parse_args(argv)
    if args.cmd == "show":
        show(args)
        return
    now = args.now if args.now is not None else time.time() * 1000
    until = args.until_ms if args.until_ms is not None else now
    since = args.since_ms if args.since_ms is not None else until - args.days * 86400 * 1000
    prev_since = since - (until - since)
    t0 = time.time()
    s = Scan(since, prev_since, schedule_titles(args.schedules), args.family,
             until=args.until_ms)
    logs = find_logs(args.root, prev_since)
    for p in logs:
        s.scan(p)
    if args.json:
        print(json.dumps(as_json(s), ensure_ascii=False, indent=1))
    else:
        print("scanned %d Session logs in %.1fs" % (len(logs), time.time() - t0))
        report(s, args)


if __name__ == "__main__":
    main()
