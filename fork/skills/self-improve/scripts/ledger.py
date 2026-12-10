#!/usr/bin/env python3
"""The self-improve ledger: one entry per attempted change, append-only, measured by fixed rules.

Every operation appends one JSON line to ~/logs/self-improve.jsonl; an entry's state is the fold of its lines.

    ledger.py report                       # what to do first: rejections, re-audits, measurements due
    ledger.py list [--all]                 # unfinished entries, then the latest verdicts
    ledger.py search <text>                # earlier attempts on the same artifact or failure class
    ledger.py open --family F --target T --signatures e1a2b3c4d[,t…] [--metrics repeat_warnings,…]
                   --artifacts A[,B] --root-cause R --expected E --invariants I --falsifier X
                   --tier reliability|knowledge|owner-visible|cost --evidence "D@session@seq,…"
                   [--parent ID] [--retry-of ID --new-evidence E]
    ledger.py change <id> <pull request URL or commit>
    ledger.py deployed <id> [--at 2026-12-10T08:30:00Z]
    ledger.py measure <id>                 # count the target and the guards since deployment; record the verdict
    ledger.py close <id> --verdict keep|rollback|abandon --cause C --note N
                   [--work REPOSITORY@BRANCH --blocked-step COMMAND]   # abandon --cause external
    ledger.py note <id> <text>
    ledger.py refresh                      # pull request states through gh; a closed unmerged one is a rejection

The round that makes a change does not choose how it is judged. `open` counts the target (failure-class ids from
outcomes.py, or family counters where lower is better) and the guards (the family's work volume and failure rate)
over the 7 days before; `measure` counts the same over the time since deployment, and `judge` decides:

- inconclusive: less than a day since deployment, the family no longer appears in the logs (renamed?), or at the
  old rate fewer than 5 target occurrences were expected since deployment;
- rollback: work volume per day fell by more than a quarter (turns and scheduled runs; tool calls too unless the
  target is a tool error or a repeated call, whose fix removes calls), counted only where the old rate predicts at
  least 3 since deployment; or the share of failed turns rose by more than a quarter and by at least 3 turns;
- keep: the target fell to at most 40% of what the old rate predicts;
- no-effect: the target stayed at 80% or more of the prediction; otherwise inconclusive.
Rates are per turn when both windows have turns, otherwise per day.

`close --verdict keep` needs a `keep` from a `measure` taken after the latest `change` and `deployed`; a kept entry
is measured again a week later (re-audit) over the whole time since deployment. `deployed` cannot be backdated before
the latest change was recorded or set in the future. One unfinished entry per family and five in total: a family's second change
waits until its first is judged, so each verdict belongs to one change.

Work that is done but cannot ship for an outside reason (a push the host cannot run, a broken deploy path, a service
that is down) is closed `abandon --cause external` with the command that failed (`--blocked-step`) and where the work
waits (`--work`); an entry abandoned for another cause may be closed again that way once the round learns the reason
was outside. `report` lists such an entry under DO FIRST until a later entry retries it (`open --retry-of`) or targets the same
failure in the same family, or it is 21 days old, so the next round reruns the failed command instead of judging the obstacle from an old note.
"""
import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_FILE = os.path.join(os.path.expanduser("~"), "logs", "self-improve.jsonl")
CLOSED = ("kept", "rolled-back", "abandoned", "rejected")
VERDICT_STATUS = {"keep": "kept", "rollback": "rolled-back", "abandon": "abandoned"}
CAUSES = ("owner-rejected", "guard-regressed", "no-effect", "broke-something", "superseded", "external",
          "insufficient-evidence", "kept")
TIERS = ("reliability", "knowledge", "owner-visible", "cost")
LOWER_IS_BETTER = ("failed", "tool_errors", "repeat_warnings", "llm_retries", "compactions", "scheduled_failed")
VOLUME = ("turns", "tool_calls", "scheduled_runs")
DAY_MS = 86_400_000
BEFORE_DAYS = 7
REAUDIT_DAYS = 7
STALE_DAYS = 21
MAX_UNFINISHED = 5
PR_RE = re.compile(r"https://github\.com/[^/\s]+/[^/\s]+/pull/\d+")


def now_ms():
    return int(time.time() * 1000)


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(text):
    return int(datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp() * 1000)


def norm_path(path):
    return os.path.normpath(path.strip()).lstrip("./") if path.strip() else ""


def csv(text):
    return [x.strip() for x in (text or "").split(",") if x.strip()]


# ---------------------------------------------------------------- storage

def load(path):
    """Fold the ledger lines into entries, in the order they were opened."""
    entries = {}
    if not os.path.exists(path):
        return entries
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                sys.stderr.write("ledger: line %d is not JSON; skipped\n" % n)
                continue
            apply(entries, ev)
    return entries


def apply(entries, ev):
    if not isinstance(ev, dict):
        return
    op, eid = ev.get("op"), ev.get("id")
    if op == "open":
        if eid in entries:
            sys.stderr.write("ledger: a second open of %s is ignored\n" % eid)
            return
        e = {k: v for k, v in ev.items() if k != "op"}
        e.update(status="open", changes=[], notes=[], measures=[], opened=ev.get("ts"), valid_after=ev.get("ms", 0))
        entries[eid] = e
        return
    e = entries.get(eid)
    if e is None:
        return
    if op == "change":
        e["changes"].append(ev["ref"])
        e["changed_ms"] = ev.get("ms", 0)
        e["valid_after"] = ev.get("ms", 0)
        e.pop("deployed_ms", None)
        if e["status"] == "open":
            e["status"] = "shipped"
    elif op == "deployed":
        e["deployed_ms"] = ev["at_ms"]
        e["valid_after"] = ev.get("ms", 0)
    elif op == "measure":
        e["measures"].append(ev)
    elif op == "close":
        e["status"] = ev["status"]
        e["closed"] = ev.get("ts")
        e["closed_ms"] = ev.get("ms")
        e["cause"] = ev.get("cause")
        for k in ("work", "blocked_step"):
            if ev.get(k):
                e[k] = ev[k]
        if ev.get("note"):
            e["notes"].append("%s %s: %s" % (ev.get("ts", "")[:10], ev.get("cause") or ev["status"], ev["note"]))
    elif op == "note":
        e["notes"].append("%s %s" % (ev.get("ts", "")[:10], ev["text"]))


def append(path, ev):
    ms = now_ms()
    ev = dict(ev, ts=iso(ms), ms=ms)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a+b") as f:
        f.seek(0, os.SEEK_END)
        if f.tell():
            f.seek(-1, os.SEEK_END)
            if f.read(1) != b"\n":
                f.write(b"\n")
        f.write((json.dumps(ev, ensure_ascii=False) + "\n").encode("utf-8"))
    return ev


class Locked:
    """Exclusive lock on the ledger for one read-check-append sequence."""

    def __init__(self, path):
        self.path = path + ".lock"

    def __enter__(self):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        self.f = open(self.path, "a")
        fcntl.flock(self.f, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        fcntl.flock(self.f, fcntl.LOCK_UN)
        self.f.close()


def new_id(entries):
    day = datetime.now(timezone.utc).strftime("%Y%m%d")
    n = sum(1 for k in entries if k.startswith("si-%s-" % day)) + 1
    return "si-%s-%d" % (day, n)


# ---------------------------------------------------------------- measurement

def run_outcomes(family, since_ms, until_ms):
    """outcomes.py --json for one window; the family filter is a substring, so the caller picks the exact family."""
    cmd = [sys.executable, os.path.join(HERE, "outcomes.py"), "--json", "--family", family,
           "--since-ms", str(int(since_ms)), "--until-ms", str(int(until_ms))]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    if out.returncode != 0:
        sys.exit("ledger: outcomes.py failed: %s" % out.stderr.strip()[-400:])
    return json.loads(out.stdout)


def snapshot(e, since_ms, until_ms):
    """The counts an entry is judged by, for one window."""
    data = run_outcomes(e["family"], since_ms, until_ms)
    present = e["family"] in (data.get("families") or {})
    fam = (data.get("families") or {}).get(e["family"], {}).get("current") or {}
    target = {}
    for sid in e.get("signatures") or []:
        by_fam = ((data.get("signatures") or {}).get(sid) or {}).get("families") or {}
        target[sid] = (by_fam.get(e["family"]) or {}).get("current", 0)
    for m in e.get("metrics") or []:
        target["metric:" + m] = fam.get(m, 0)
    return {"since_ms": int(since_ms), "until_ms": int(until_ms), "days": (until_ms - since_ms) / DAY_MS,
            "present": present, "removes_calls": any(x[0] in "er" for x in e.get("signatures") or [])
            or bool(set(e.get("metrics") or []) & {"tool_errors", "repeat_warnings"}),
            "target": target, "family": {k: fam.get(k, 0) for k in VOLUME + ("failed",)}}


def judge(before, after):
    """Fixed verdict from two snapshots; see the module docstring for the rule."""
    if after["days"] < 1:
        return "inconclusive", "less than a day since deployment"
    if not after.get("present", True):
        return "inconclusive", "the family has no records since deployment (renamed, or not run)"
    b_turns, a_turns = before["family"]["turns"], after["family"]["turns"]
    per_turn = b_turns > 0 and a_turns > 0
    exp_b = b_turns if per_turn else before["days"]
    exp_a = a_turns if per_turn else after["days"]
    b_target = sum(before["target"].values())
    a_target = sum(after["target"].values())
    expected = (b_target / exp_b) * exp_a if exp_b else 0.0
    reasons = []
    volume = [k for k in VOLUME if not (k == "tool_calls" and after.get("removes_calls"))]
    for k in volume:
        b = before["family"][k] / max(before["days"], 1e-9)
        a = after["family"][k] / max(after["days"], 1e-9)
        if b * after["days"] >= 3 and a < 0.75 * b:
            reasons.append("%s per day fell from %.1f to %.1f" % (k, b, a))
    b_fail = before["family"]["failed"] / b_turns if b_turns else 0.0
    a_fail = after["family"]["failed"] / a_turns if a_turns else 0.0
    if a_turns and a_fail > 1.25 * b_fail and after["family"]["failed"] - b_fail * a_turns >= 3:
        reasons.append("failed turns rose from %.1f%% to %.1f%%" % (100 * b_fail, 100 * a_fail))
    summary = "target %d against %.1f expected at the old rate" % (a_target, expected)
    if reasons:
        return "rollback", "; ".join(reasons + [summary])
    if expected < 5:
        return "inconclusive", summary + "; fewer than 5 expected, wait for more runs"
    if a_target <= 0.4 * expected:
        return "keep", summary
    if a_target >= 0.8 * expected:
        return "no-effect", summary
    return "inconclusive", summary + "; between 40% and 80% of expected"


# ---------------------------------------------------------------- commands

def unfinished(entries):
    return [e for e in entries.values() if e["status"] not in CLOSED]


def last_measure(e):
    """The latest measure taken after the entry's latest change and deployment, or None."""
    valid = [m for m in e["measures"] if m.get("ms", 0) > e.get("valid_after", 0)]
    return valid[-1] if valid else None


def todo(e, now):
    """What the next round must do with an entry, or None."""
    m = last_measure(e)
    if e["status"] in ("open", "shipped") and not (e.get("before") or {}).get("present", True):
        return ("opened in family %r, which had no sessions, so it can never be measured: close it `abandon --cause "
                "superseded`, then open it again with the family as outcomes.py prints it and `--retry-of %s`; its "
                "work and pull request carry over" % (e.get("family"), e["id"]))
    if e["status"] == "open":
        return "no change recorded: ship it (`change`) or close it"
    if e["status"] == "shipped":
        if not e.get("deployed_ms"):
            if not PR_RE.fullmatch((e["changes"][-1] if e["changes"] else "").strip()):
                return ("not deployed, and the latest change is not a bare pull request URL: record the pull "
                        "request with `change`, then wait for its checks in this round, merge when green, deploy, "
                        "and record `deployed`")
            return ("not deployed: if its pull request is open, wait for its checks in this round, merge when "
                    "green, deploy, and record `deployed`; if it is merged, deploy if needed and record `deployed`")
        if now - e["deployed_ms"] > STALE_DAYS * DAY_MS and not (m and m["verdict"] == "keep"):
            return "stale for %d days: close as rollback or abandon" % STALE_DAYS
        if m and m["verdict"] in ("rollback", "no-effect"):
            return "measured %s: roll the change back, then close" % m["verdict"]
        if m and m["verdict"] == "keep":
            return "measured keep: close with --verdict keep"
        return "measure after the change has run (`measure`)"
    if e["status"] == "kept":
        since_keep = now - (e.get("closed_ms") or now)
        reaudits = [x for x in e["measures"] if x.get("ms", 0) > (e.get("closed_ms") or 0)]
        if reaudits and reaudits[-1]["verdict"] in ("rollback", "no-effect"):
            return "re-audit measured %s: roll back and reopen as a new entry" % reaudits[-1]["verdict"]
        if since_keep >= REAUDIT_DAYS * DAY_MS and not reaudits:
            return "re-audit due (`measure`)"
    return None


def same_failure(a, b):
    """Whether two entries target the same failure class in the same family."""
    return a.get("family") == b.get("family") and bool(
        set(a.get("signatures") or []) & set(b.get("signatures") or [])
        or set(a.get("metrics") or []) & set(b.get("metrics") or []))


def waiting(entries, now):
    """Entries abandoned for an outside obstacle from the last STALE_DAYS days that no later entry took over: none
    retried it, and none opened after it targets the same failure (a retry may name an older entry of the chain)."""
    retried = {e.get("retry_of") for e in entries.values()}
    return [e for e in entries.values()
            if e["status"] == "abandoned" and e.get("cause") == "external" and e.get("blocked_step")
            and e["id"] not in retried and now - (e.get("closed_ms") or 0) < STALE_DAYS * DAY_MS
            and not any(x.get("ms", 0) > e.get("ms", 0) and same_failure(x, e) for x in entries.values())]


def line(e):
    return "%s  %-11s %-24s %s → %s" % (e["id"], e["status"], (e.get("family") or "")[:24], e.get("target", ""),
                                       ",".join(e.get("artifacts") or []))


def cmd_report(args, entries):
    now = now_ms()
    due = [(e, todo(e, now)) for e in entries.values()]
    due = [(e, t) for e, t in due if t]
    rejected = [e for e in entries.values() if e["status"] == "rejected" and now - (e.get("closed_ms") or 0) < 3 * DAY_MS]
    blocked = waiting(entries, now)
    print("DO FIRST (%d)" % (len(due) + len(rejected) + len(blocked)))
    for e in rejected:
        print("  %s rejected by the owner: %s" % (e["id"], (e["notes"][-1] if e["notes"] else "")[:300]))
    for e, t in due:
        print("  %s [%s] %s" % (e["id"], e.get("family"), t))
    for e in blocked:
        print("  %s [%s] blocked by an outside obstacle: rerun `%s` yourself; if it passes, `open --retry-of %s` "
              "with its output as --new-evidence and ship %s; if not, `note` the output"
              % (e["id"], e.get("family"), e["blocked_step"], e["id"],
                 "the finished work in " + e["work"] if e.get("work") else "the change again"))
    for e in unfinished(entries):
        if e.get("retry_of"):
            print("  %s retries %s (tell the owner): %s" % (e["id"], e["retry_of"], (e.get("new_evidence") or "")[:200]))
    busy = sorted({e["family"] for e in unfinished(entries)})
    print("FAMILIES WITH AN UNFINISHED CHANGE (no new entry there): %s" % (", ".join(busy) or "none"))
    print("FREE SLOTS: %d of %d" % (max(0, MAX_UNFINISHED - len(unfinished(entries))), MAX_UNFINISHED))
    closed = sorted((e for e in entries.values() if e["status"] in CLOSED), key=lambda e: e.get("closed_ms") or 0)
    print("RECENT VERDICTS")
    for e in closed[-8:]:
        print("  %s %-11s %-14s %s" % (e["id"], e["status"], e.get("cause") or "", e.get("target", "")[:80]))
    areas = {}
    for e in entries.values():
        for a in e.get("artifacts") or []:
            key = "/".join(a.split("/")[:3])
            st = areas.setdefault(key, {"kept": 0, "failed": 0, "total": 0})
            st["total"] += 1
            if e["status"] == "kept":
                st["kept"] += 1
            elif e["status"] in ("rolled-back", "rejected", "abandoned"):
                st["failed"] += 1
    if areas:
        print("AREAS (changes kept / tried; later changes in an area that keeps working are worth more)")
        for key, st in sorted(areas.items(), key=lambda kv: (-kv[1]["kept"], kv[1]["failed"]))[:10]:
            print("  %2d / %2d kept, %2d failed  %s" % (st["kept"], st["total"], st["failed"], key))


def cmd_list(args, entries):
    now = now_ms()
    rest = unfinished(entries)
    print("UNFINISHED (%d)" % len(rest))
    for e in rest:
        print("  " + line(e))
        print("      %s" % (todo(e, now) or ""))
        for c in e["changes"]:
            print("      change: %s" % c)
        m = last_measure(e)
        if m:
            print("      last measure: %s — %s" % (m["verdict"], m["why"]))
    closed = [e for e in entries.values() if e["status"] in CLOSED]
    shown = closed if args.all else closed[-10:]
    print("CLOSED — %d%s" % (len(closed), "" if args.all else ", latest %d" % len(shown)))
    for e in shown:
        print("  " + line(e))
        t = todo(e, now)
        if t:
            print("      %s" % t)
        if e.get("blocked_step"):
            print("      waits in %s; blocked at `%s`" % (e.get("work") or "(no finished work)", e["blocked_step"]))
        if e["notes"]:
            print("      %s" % e["notes"][-1][:300])


def cmd_search(args, entries):
    needle = args.text.lower()
    hits = [e for e in entries.values() if needle in json.dumps(e, ensure_ascii=False).lower()]
    print("%d entries mention %r" % (len(hits), args.text))
    for e in hits:
        print("  " + line(e))
        print("      root cause: %s" % e.get("root_cause"))
        print("      expected: %s" % e.get("expected"))
        for m in e["measures"]:
            print("      measure %s: %s — %s" % (iso(m["ms"])[:10], m["verdict"], m["why"]))
        for n in e["notes"]:
            print("      note: %s" % n[:300])


def cmd_open(args, entries):
    fields = dict(family=args.family, target=args.target, artifacts=[norm_path(a) for a in csv(args.artifacts)],
                  signatures=csv(args.signatures), metrics=csv(args.metrics), root_cause=args.root_cause,
                  expected=args.expected, invariants=args.invariants, falsifier=args.falsifier, tier=args.tier,
                  evidence=csv(args.evidence), parent=args.parent)
    missing = [k for k in ("family", "target", "artifacts", "root_cause", "expected", "invariants", "falsifier",
                           "evidence") if not fields[k] or (isinstance(fields[k], str) and not fields[k].strip())]
    if not (fields["signatures"] or fields["metrics"]):
        missing.append("signatures or metrics")
    if missing:
        sys.exit("ledger: open needs %s" % ", ".join(missing))
    bad = [m for m in fields["metrics"] if m not in LOWER_IS_BETTER]
    if bad:
        sys.exit("ledger: --metrics takes counters where lower is better: %s" % ", ".join(LOWER_IS_BETTER))
    if any(not re.match(r"^[etr][0-9a-f]{8}$", s) for s in fields["signatures"]):
        sys.exit("ledger: --signatures takes failure-class ids from outcomes.py such as e1a2b3c4d")
    if args.parent and args.parent not in entries:
        sys.exit("ledger: no parent entry %s" % args.parent)
    rest = unfinished(entries)
    if any(e["family"] == args.family for e in rest):
        sys.exit("ledger: %s already has an unfinished change; judge it first so each verdict belongs to one change"
                 % args.family)
    if len(rest) >= MAX_UNFINISHED:
        sys.exit("ledger: %d unfinished entries; measure and close some first" % len(rest))
    blocked = [e for e in entries.values()
               if e["status"] in ("rejected", "rolled-back", "abandoned")
               and {norm_path(a) for a in e.get("artifacts") or []} & set(fields["artifacts"])
               and (set(e.get("signatures") or []) & set(fields["signatures"])
                    or set(e.get("metrics") or []) & set(fields["metrics"]) or e.get("target") == args.target)]
    if blocked and not (args.retry_of in {e["id"] for e in blocked} and (args.new_evidence or "").strip()):
        ids = ", ".join("%s (%s)" % (e["id"], e["status"]) for e in blocked)
        sys.exit("ledger: the same failure on the same artifact was already tried: %s. Read why with `search`; retry "
                 "only with --retry-of <id> and --new-evidence saying what is different (mechanism or evidence)." % ids)
    now = now_ms()
    before = snapshot(dict(fields), now - BEFORE_DAYS * DAY_MS, now)
    if not before["present"]:
        origin = entries.get(args.retry_of) or entries.get(args.parent) or {}
        sys.exit("ledger: family %r has no sessions in outcomes.py over the last %d days, so the change could never "
                 "be measured; use the family name as outcomes.py prints it%s"
                 % (args.family, BEFORE_DAYS, " (%s is in %r)" % (origin["id"], origin.get("family"))
                    if origin else ""))
    with Locked(args.file):
        fresh = load(args.file)
        if any(x["family"] == args.family for x in unfinished(fresh)) or len(unfinished(fresh)) >= MAX_UNFINISHED:
            sys.exit("ledger: another entry was opened meanwhile; run `report` and decide again")
        eid = new_id(fresh)
        ev = dict(op="open", id=eid, before=before, **fields)
        if args.retry_of:
            ev.update(retry_of=args.retry_of, new_evidence=args.new_evidence)
        append(args.file, ev)
    print(eid)
    print("before (7 days): target %s; volume %s" % (before["target"], before["family"]))


def need(entries, eid):
    if eid not in entries:
        sys.exit("ledger: no entry %s" % eid)
    return entries[eid]


def cmd_change(args, entries):
    e = need(entries, args.id)
    if e["status"] in CLOSED:
        sys.exit("ledger: %s is %s; open a new entry" % (args.id, e["status"]))
    append(args.file, dict(op="change", id=args.id, ref=args.ref))


def cmd_deployed(args, entries):
    e = need(entries, args.id)
    if e["status"] != "shipped":
        sys.exit("ledger: %s is %s; record a change first" % (args.id, e["status"]))
    now = now_ms()
    at = parse_iso(args.at) if args.at else now
    if at > now:
        sys.exit("ledger: --at is in the future")
    if at < e.get("changed_ms", 0):
        sys.exit("ledger: --at is before the change was recorded (%s)" % iso(e["changed_ms"]))
    append(args.file, dict(op="deployed", id=args.id, at_ms=at))


def cmd_measure(args, entries):
    e = need(entries, args.id)
    if e["status"] not in ("shipped", "kept"):
        sys.exit("ledger: %s is %s; only shipped or kept entries are measured" % (args.id, e["status"]))
    start = e.get("deployed_ms")
    if not start:
        sys.exit("ledger: %s has no deployment time; run `deployed` first" % args.id)
    now = now_ms()
    if now - start < DAY_MS / 4:
        sys.exit("ledger: deployed %.1f hours ago; measure after the change has run" % ((now - start) / 3_600_000))
    after = snapshot(e, start, now)
    verdict, why = judge(e["before"], after)
    append(args.file, dict(op="measure", id=args.id, after=after, verdict=verdict, why=why))
    print("%s: %s — %s" % (args.id, verdict, why))


def cmd_close(args, entries):
    e = need(entries, args.id)
    external = args.verdict == "abandon" and args.cause == "external"
    if e["status"] in CLOSED and not (e["status"] == "abandoned" and external):
        sys.exit("ledger: %s is already %s (an abandoned entry may be closed again as `abandon --cause external` "
                 "when the reason turns out to be outside)" % (args.id, e["status"]))
    if not (args.note or "").strip():
        sys.exit("ledger: close needs --note saying why, for whoever tries this again")
    if external and not (args.blocked_step or "").strip():
        sys.exit("ledger: abandon --cause external needs --blocked-step, the command that failed, which the next "
                 "round reruns to see whether the obstacle is gone; add --work REPOSITORY@BRANCH when finished work "
                 "waits there")
    if args.verdict == "keep":
        m = last_measure(e)
        if not (m and m["verdict"] == "keep"):
            sys.exit("ledger: keep needs a latest `measure` verdict of keep (now: %s)" % (m["verdict"] if m else "none"))
        cause = "kept"
    else:
        if args.cause not in CAUSES or args.cause == "kept":
            sys.exit("ledger: %s needs --cause, one of %s" % (args.verdict, ", ".join(c for c in CAUSES if c != "kept")))
        cause = args.cause
    ev = dict(op="close", id=args.id, status=VERDICT_STATUS[args.verdict], cause=cause, note=args.note)
    if external:
        ev.update(blocked_step=args.blocked_step.strip(), work=(args.work or "").strip())
    append(args.file, ev)


def cmd_note(args, entries):
    need(entries, args.id)
    append(args.file, dict(op="note", id=args.id, text=args.text))


def pr_state(url):
    """(state, merged, last comment) of a pull request through gh, or None when gh cannot tell."""
    try:
        out = subprocess.run(["gh", "pr", "view", url, "--json", "state,mergedAt,comments"],
                             capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        sys.stderr.write("ledger: gh failed for %s: %s\n" % (url, exc))
        return None
    if out.returncode != 0:
        sys.stderr.write("ledger: gh failed for %s: %s\n" % (url, out.stderr.strip()[:200]))
        return None
    data = json.loads(out.stdout)
    comments = data.get("comments") or []
    last = comments[-1].get("body", "") if comments else ""
    return data.get("state"), bool(data.get("mergedAt")), last


def cmd_refresh(args, entries):
    for e in entries.values():
        if e["status"] in CLOSED:
            continue
        for ref in e["changes"][-1:]:
            m = PR_RE.fullmatch(ref.strip())
            if not m:
                continue
            st = pr_state(m.group(0))
            if st is None:
                continue
            state, merged, last = st
            if state == "CLOSED" and not merged:
                why = re.sub(r"\s+", " ", last).strip()[:400] or "closed without a comment"
                append(args.file, dict(op="close", id=e["id"], status="rejected", cause="owner-rejected",
                                       note="pull request %s closed unmerged: %s" % (m.group(0), why)))
                print("%s rejected: %s" % (e["id"], why))
                break
            if merged and not any(m.group(0) in n and "merged" in n for n in e["notes"]):
                append(args.file, dict(op="note", id=e["id"], text="%s merged" % m.group(0)))
                print("%s merged %s" % (e["id"], m.group(0)))


def main(argv=None):
    ap = argparse.ArgumentParser(description="The self-improve ledger")
    ap.add_argument("--file", default=DEFAULT_FILE)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("report")
    p = sub.add_parser("list")
    p.add_argument("--all", action="store_true")
    p = sub.add_parser("search")
    p.add_argument("text")
    p = sub.add_parser("open")
    for name in ("family", "target", "artifacts", "root-cause", "expected", "invariants", "falsifier", "evidence"):
        p.add_argument("--" + name, required=True)
    p.add_argument("--signatures", default="")
    p.add_argument("--metrics", default="")
    p.add_argument("--tier", choices=TIERS, required=True)
    p.add_argument("--parent", default="")
    p.add_argument("--retry-of", default="")
    p.add_argument("--new-evidence", default="")
    p = sub.add_parser("change")
    p.add_argument("id")
    p.add_argument("ref")
    p = sub.add_parser("deployed")
    p.add_argument("id")
    p.add_argument("--at", default="")
    p = sub.add_parser("measure")
    p.add_argument("id")
    p = sub.add_parser("close")
    p.add_argument("id")
    p.add_argument("--verdict", choices=sorted(VERDICT_STATUS), required=True)
    p.add_argument("--cause", default="")
    p.add_argument("--note", default="")
    p.add_argument("--work", default="")
    p.add_argument("--blocked-step", default="")
    p = sub.add_parser("note")
    p.add_argument("id")
    p.add_argument("text")
    sub.add_parser("refresh")
    args = ap.parse_args(argv)
    entries = load(args.file)
    {"report": cmd_report, "list": cmd_list, "search": cmd_search, "open": cmd_open, "change": cmd_change,
     "deployed": cmd_deployed, "measure": cmd_measure, "close": cmd_close, "note": cmd_note,
     "refresh": cmd_refresh}[args.cmd](args, entries)


if __name__ == "__main__":
    main()
