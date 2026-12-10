#!/usr/bin/env python3
"""The self-improve ledger: one entry per attempted change, append-only.

Every operation appends one JSON line to ~/logs/self-improve.jsonl; an entry's
state is the fold of its lines, so nothing written is ever rewritten.

    ledger.py list [--all]                 # unfinished entries first, then the latest verdicts
    ledger.py search <text>                # earlier attempts on the same artifact or failure
    ledger.py open --family F --target T --evidence E --artifact A --hypothesis H \\
                   --metric CMD --before V --guard CMD --guard-before V [--retry-of ID --new-evidence E]
    ledger.py change <id> <pull request URL or commit>
    ledger.py close <id> --verdict keep|rollback|abandon [--after V --guard-after V] --note N
    ledger.py note <id> <text>
    ledger.py refresh                      # read the state of recorded pull requests through gh

Statuses: open (no change yet) -> shipped (a change is recorded) -> kept,
rolled-back, abandoned, or rejected (its pull request was closed unmerged).
`open` refuses a target already rejected or rolled back on the same artifact
unless it names that entry with --retry-of and states --new-evidence.
`close --verdict keep` needs the after numbers of both the metric and the guard.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

DEFAULT_FILE = os.path.join(os.path.expanduser("~"), "logs", "self-improve.jsonl")
CLOSED = ("kept", "rolled-back", "abandoned", "rejected")
VERDICT_STATUS = {"keep": "kept", "rollback": "rolled-back", "abandon": "abandoned"}
PR_RE = re.compile(r"https://github\.com/[^/\s]+/[^/\s]+/pull/\d+")


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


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
    op, eid = ev.get("op"), ev.get("id")
    if op == "open":
        e = {k: v for k, v in ev.items() if k not in ("op",)}
        e.update(status="open", changes=[], notes=[], opened=ev.get("ts"))
        entries[eid] = e
        return
    e = entries.get(eid)
    if e is None:
        return
    if op == "change":
        e["changes"].append(ev["ref"])
        if e["status"] == "open":
            e["status"] = "shipped"
    elif op == "close":
        e["status"] = ev["status"]
        e["closed"] = ev.get("ts")
        for k in ("after", "guard_after"):
            if ev.get(k):
                e[k] = ev[k]
        if ev.get("note"):
            e["notes"].append("%s %s" % (ev.get("ts", "")[:10], ev["note"]))
    elif op == "note":
        e["notes"].append("%s %s" % (ev.get("ts", "")[:10], ev["text"]))


def append(path, ev):
    ev = dict(ev, ts=ev.get("ts") or now())
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(ev, ensure_ascii=False) + "\n")
    return ev


def new_id(entries):
    day = datetime.now(timezone.utc).strftime("%Y%m%d")
    n = sum(1 for k in entries if k.startswith("si-%s-" % day)) + 1
    return "si-%s-%d" % (day, n)


def age_days(e):
    try:
        opened = datetime.strptime(e["opened"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except (KeyError, TypeError, ValueError):
        return 0
    return (datetime.now(timezone.utc) - opened).days


def line(e):
    return "%s  %-11s %-22s %s → %s" % (e["id"], e["status"], (e.get("family") or "")[:22], e.get("target", ""), e.get("artifact", ""))


def cmd_list(args, entries):
    unfinished = [e for e in entries.values() if e["status"] not in CLOSED]
    print("UNFINISHED — measure and close these before starting new work (%d)" % len(unfinished))
    for e in unfinished:
        need = "needs a change (open) or a verdict" if e["status"] == "open" else "shipped: measure after a real run, then close"
        print("  " + line(e))
        print("      %d days old; %s" % (age_days(e), need))
        print("      metric: %s   before: %s" % (e.get("metric"), e.get("before")))
        print("      guard:  %s   before: %s" % (e.get("guard"), e.get("guard_before")))
        for c in e["changes"]:
            print("      change: %s" % c)
    closed = [e for e in entries.values() if e["status"] in CLOSED]
    shown = closed if args.all else closed[-10:]
    print("CLOSED — %d%s" % (len(closed), "" if args.all else ", latest %d" % len(shown)))
    for e in shown:
        print("  " + line(e))
        if e["notes"]:
            print("      %s" % e["notes"][-1][:300])


def cmd_search(args, entries):
    needle = args.text.lower()
    hits = [e for e in entries.values() if needle in json.dumps(e, ensure_ascii=False).lower()]
    print("%d entries mention %r" % (len(hits), args.text))
    for e in hits:
        print("  " + line(e))
        print("      hypothesis: %s" % e.get("hypothesis"))
        print("      before %s / after %s; guard before %s / after %s" % (
            e.get("before"), e.get("after"), e.get("guard_before"), e.get("guard_after")))
        for n in e["notes"]:
            print("      note: %s" % n[:300])


def cmd_open(args, entries):
    fields = dict(family=args.family, target=args.target, evidence=args.evidence, artifact=args.artifact,
                  hypothesis=args.hypothesis, metric=args.metric, before=args.before, guard=args.guard,
                  guard_before=args.guard_before)
    empty = [k for k, v in fields.items() if not (v or "").strip()]
    if empty:
        sys.exit("ledger: open needs non-empty %s" % ", ".join(empty))
    blocked = [e for e in entries.values()
               if e["status"] in ("rejected", "rolled-back") and e.get("artifact") == args.artifact
               and e.get("target") == args.target]
    if blocked and not (args.retry_of in {e["id"] for e in blocked} and (args.new_evidence or "").strip()):
        ids = ", ".join(e["id"] for e in blocked)
        sys.exit("ledger: %s on %s was already %s (%s). Read why with `search`; retry only with "
                 "--retry-of <id> and --new-evidence." % (args.target, args.artifact, blocked[-1]["status"], ids))
    eid = new_id(entries)
    ev = dict(op="open", id=eid, **fields)
    if args.retry_of:
        ev.update(retry_of=args.retry_of, new_evidence=args.new_evidence)
    append(args.file, ev)
    print(eid)


def need(entries, eid):
    if eid not in entries:
        sys.exit("ledger: no entry %s" % eid)
    return entries[eid]


def cmd_change(args, entries):
    e = need(entries, args.id)
    if e["status"] in CLOSED:
        sys.exit("ledger: %s is %s; open a new entry" % (args.id, e["status"]))
    append(args.file, dict(op="change", id=args.id, ref=args.ref))


def cmd_close(args, entries):
    e = need(entries, args.id)
    if e["status"] in CLOSED:
        sys.exit("ledger: %s is already %s" % (args.id, e["status"]))
    if args.verdict == "keep" and not ((args.after or "").strip() and (args.guard_after or "").strip()):
        sys.exit("ledger: keep needs --after and --guard-after, measured with the recorded commands after a real run")
    if not (args.note or "").strip():
        sys.exit("ledger: close needs --note saying why")
    append(args.file, dict(op="close", id=args.id, status=VERDICT_STATUS[args.verdict], after=args.after,
                           guard_after=args.guard_after, note=args.note))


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
        for ref in e["changes"]:
            m = PR_RE.search(ref)
            if not m:
                continue
            st = pr_state(m.group(0))
            if st is None:
                continue
            state, merged, last = st
            if state == "CLOSED" and not merged:
                why = re.sub(r"\s+", " ", last).strip()[:400] or "closed without a comment"
                append(args.file, dict(op="close", id=e["id"], status="rejected",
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
    p = sub.add_parser("list")
    p.add_argument("--all", action="store_true")
    p = sub.add_parser("search")
    p.add_argument("text")
    p = sub.add_parser("open")
    for name in ("family", "target", "evidence", "artifact", "hypothesis", "metric", "before", "guard", "guard-before"):
        p.add_argument("--" + name, required=True)
    p.add_argument("--retry-of", default="")
    p.add_argument("--new-evidence", default="")
    p = sub.add_parser("change")
    p.add_argument("id")
    p.add_argument("ref")
    p = sub.add_parser("close")
    p.add_argument("id")
    p.add_argument("--verdict", choices=sorted(VERDICT_STATUS), required=True)
    p.add_argument("--after", default="")
    p.add_argument("--guard-after", default="")
    p.add_argument("--note", default="")
    p = sub.add_parser("note")
    p.add_argument("id")
    p.add_argument("text")
    sub.add_parser("refresh")
    args = ap.parse_args(argv)
    entries = load(args.file)
    {"list": cmd_list, "search": cmd_search, "open": cmd_open, "change": cmd_change, "close": cmd_close,
     "note": cmd_note, "refresh": cmd_refresh}[args.cmd](args, entries)


if __name__ == "__main__":
    main()
