#!/usr/bin/env python3
"""Where do the tokens go?

Reads the DSH session logs under ~/.dsh/sessions and reports token spend and
prompt composition. One command, no arguments needed:

    token-report.py                 # 24h + 7d tables, top 10
    token-report.py --hours 6 --top 5
    token-report.py --days 0        # skip the 7d table

Token accounting comes from the `usage` block of every assistant/message
record: inputTokens (uncached prompt), cacheReadTokens (cached prefix of the
prompt), outputTokens. The prompt the model actually receives is
inputTokens + cacheReadTokens; that is the number that measures context bloat,
so it is what "prompt" means below.

Composition is an estimate from the log, not from the provider: the byte sizes
of the system prompt, the tool definitions in request/header, tool results,
user messages and assistant text/reasoning, converted to tokens at ~3.8
ASCII chars/token and ~1.5 CJK chars/token.

Every session whose per-turn prompt (first step of the turn) keeps growing is
flagged HISTORY: the whole conversation is replayed on every step, and the
cache only makes those tokens cheaper, not free.
"""
import argparse
import collections
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

SESSIONS = os.path.expanduser("~/.dsh/sessions")
LOG_NAME = "session.v4.jsonl.zstd"
SCHEDULE_RE = re.compile(r"\[SCHEDULE (?:REMINDER|MESSAGE)\]", re.I)
SCHEDULE_ID_RE = re.compile(r'schedule_id_json:\s*\\?"([^"\\]+)')
CJK_RE = re.compile(r"[\u3000-\u9fff\uff00-\uffef]")


def est_tokens(text):
    """Rough token count: ASCII at 3.8 chars/token, CJK at 1.5."""
    if not text:
        return 0
    cjk = len(CJK_RE.findall(text))
    ascii_len = len(text) - cjk
    return int(ascii_len / 3.8 + cjk / 1.5)


def text_of(msg):
    """Concatenate the text of a message's content blocks (incl. reasoning)."""
    out = []
    for block in msg.get("content") or []:
        t = block.get("text")
        if t:
            out.append(t)
    return "".join(out)


class Session:
    __slots__ = (
        "id", "dir", "cwd", "preset", "depth", "title", "scheduled", "schedule_ids",
        "turns", "first_seen", "last_seen", "step_tokens", "sys_tokens", "tool_def_tokens",
        "tool_result_tokens", "user_tokens", "assistant_tokens", "tool_calls",
        "turn_steps", "max_tool_result", "compactions", "max_prompt", "compaction_times",
    )

    def __init__(self, sid, path):
        self.id = sid
        self.dir = path
        self.cwd = "?"
        self.preset = "?"
        self.depth = 0
        self.title = ""
        self.scheduled = False
        self.schedule_ids = set()
        self.turns = set()
        self.first_seen = None
        self.last_seen = None
        # windowed: bucket -> [input, cacheRead, output, steps]
        self.step_tokens = []  # (time_ms, turn, step, input, cacheRead, output)
        self.sys_tokens = 0
        self.tool_def_tokens = 0
        self.tool_result_tokens = 0
        self.user_tokens = 0
        self.assistant_tokens = 0
        self.tool_calls = 0
        self.turn_steps = collections.Counter()
        self.max_tool_result = 0
        self.compactions = 0
        self.max_prompt = 0
        self.compaction_times = []


def read_log(path):
    with subprocess.Popen(["zstd", "-dc", path], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as proc:
        for raw in proc.stdout:
            try:
                yield json.loads(raw)
            except ValueError:
                continue


def scan(paths):
    sessions = {}
    for path in paths:
        sid = os.path.basename(os.path.dirname(path))
        s = Session(sid, os.path.dirname(path))
        seen_sys = set()
        for rec in read_log(path):
            t = rec.get("type")
            ts = rec.get("time")
            if ts and (s.first_seen is None or ts < s.first_seen):
                s.first_seen = ts
            if ts and (s.last_seen is None or ts > s.last_seen):
                s.last_seen = ts
            data = rec.get("data") or {}
            if t == "session":
                s.cwd = rec.get("cwd") or data.get("cwd") or "?"
                s.preset = rec.get("agentPreset") or data.get("agentPreset") or "?"
                s.depth = rec.get("delegationDepth") or 0
            elif t == "session/title":
                s.title = data.get("title") or s.title
            elif t == "assistant/message":
                usage = data.get("usage") or {}
                inp = int(usage.get("inputTokens") or 0)
                cr = int(usage.get("cacheReadTokens") or 0)
                cw = int(usage.get("cacheWriteTokens") or 0)
                out = int(usage.get("outputTokens") or 0)
                turn = data.get("turn") or 0
                step = data.get("step") or 0
                s.turns.add(turn)
                s.turn_steps[turn] += 1
                s.step_tokens.append((ts or 0, turn, step, inp + cw, cr, out))
                if inp + cr > s.max_prompt:
                    s.max_prompt = inp + cr
                s.assistant_tokens += est_tokens(text_of(data.get("message") or {}))
                for b in (data.get("message") or {}).get("content") or []:
                    if b.get("type") == "tool-call":
                        s.tool_calls += 1
            elif t == "tool/result":
                txt = text_of(data.get("message") or {})
                n = len(txt)
                if n > s.max_tool_result:
                    s.max_tool_result = n
                s.tool_result_tokens += est_tokens(txt)
            elif t == "user/message":
                txt = text_of(data)
                if txt:
                    s.user_tokens += est_tokens(txt)
                    if SCHEDULE_RE.search(txt):
                        s.scheduled = True
                        m = SCHEDULE_ID_RE.search(txt)
                        if m:
                            s.schedule_ids.add(m.group(1))
            elif t == "compaction/start":
                s.compactions += 1
                s.compaction_times.append(ts or 0)
            elif t == "system/message":
                txt = text_of(data.get("message") or {})
                h = hash(txt)
                if txt and h not in seen_sys:
                    seen_sys.add(h)
                    s.sys_tokens += est_tokens(txt)
            elif t == "request/header":
                tools = (data.get("header") or {}).get("tools") or []
                n = est_tokens(json.dumps(tools, ensure_ascii=False))
                if n > s.tool_def_tokens:
                    s.tool_def_tokens = n
        sessions[sid] = s
    return sessions


def window_totals(s, since_ms):
    """(prompt_in, output, steps) for records at or after since_ms."""
    inp = out = steps = 0
    for ts, _turn, _step, i, cr, o in s.step_tokens:
        if ts < since_ms:
            continue
        inp += i + cr
        out += o
        steps += 1
    return inp, out, steps


def first_step_prompts(s):
    """First-step prompt tokens per turn, in turn order (history replay trace)."""
    per_turn = {}
    for ts, turn, step, i, cr, _o in s.step_tokens:
        cur = per_turn.get(turn)
        if cur is None or step < cur[0]:
            per_turn[turn] = (step, i + cr)
    return [(t, per_turn[t][1]) for t in sorted(per_turn)]


def growth(s):
    """Slope of first-step prompt over turns: (first, last, per-turn delta)."""
    tps = first_step_prompts(s)
    if len(tps) < 3:
        return None
    first = tps[0][1]
    last = tps[-1][1]
    return first, last, (last - first) / max(1, len(tps) - 1)


def kfmt(n):
    if n >= 1_000_000:
        return "%.1fM" % (n / 1e6)
    if n >= 1_000:
        return "%.0fk" % (n / 1e3)
    return str(int(n))


def short(s, n):
    s = (s or "").replace("\n", " ")
    return s if len(s) <= n else s[: n - 1] + "…"


def tag(s):
    flags = []
    if s.scheduled:
        flags.append("sched")
    if s.depth:
        flags.append("sub%d" % s.depth)
    g = growth(s)
    if g and g[2] > 1500 and g[1] > 2 * g[0]:
        flags.append("HISTORY")
    if s.max_tool_result > 20000:
        flags.append("bigout")
    return ",".join(flags) or "-"


def report(sessions, hours, top, include_composition=True):
    now = time.time() * 1000
    since = now - hours * 3600 * 1000
    rows = []
    tot_in = tot_out = tot_steps = 0
    for s in sessions.values():
        inp, out, steps = window_totals(s, since)
        if steps == 0:
            continue
        tot_in += inp
        tot_out += out
        tot_steps += steps
        rows.append((inp, out, steps, s))
    rows.sort(key=lambda r: -r[0])
    n_sessions = len(rows)
    print("=" * 118)
    label = "%dh" % hours if hours < 48 else "%dd" % (hours // 24)
    print("WINDOW last %-4s  sessions=%-4d steps=%-5d  prompt(tokens)=%-9s output=%-8s "
          "prompt/step=%s" % (
              label, n_sessions, tot_steps, kfmt(tot_in), kfmt(tot_out),
              kfmt(tot_in / tot_steps) if tot_steps else "-"))
    if tot_in:
        print("  avg %s prompt tokens and %s output per active session" % (
            kfmt(tot_in / n_sessions), kfmt(tot_out / n_sessions)))
    print("-" * 118)
    if not rows:
        print("  (no activity in window)")
        return rows, tot_in, tot_out

    print("%-3s %9s %7s %6s %-11s %-8s %-30s %s" % (
        "#", "prompt", "output", "steps", "flag", "preset", "cwd", "title / id  (compactions)"))
    for i, (inp, out, steps, s) in enumerate(rows[:top], 1):
        share = 100.0 * inp / tot_in if tot_in else 0
        title = short(s.title or "(untitled)", 34)
        print("%-3d %8s %6s %6d %-11s %-8s %-30s %s" % (
            i, kfmt(inp) + (" %2.0f%%" % share), kfmt(out), steps, tag(s),
            short(s.preset, 8), short(s.cwd.replace("/Users/dsh-runtime/", "~/"), 30),
            "%s [%s] %dc" % (title, s.id[:8], s.compactions)))
    rest = rows[top:]
    if rest:
        print("  … other %d sessions: %s prompt, %s output" % (
            len(rest), kfmt(sum(r[0] for r in rest)), kfmt(sum(r[1] for r in rest))))
    top3 = sum(r[0] for r in rows[:3])
    if tot_in:
        print("  top3 share of prompt: %.0f%%" % (100.0 * top3 / tot_in))

    if include_composition:
        print("-" * 118)
        print("COMPOSITION (est. tokens held by the context, and how it got there)")
        print("%-3s %-34s %7s %7s %8s %7s %7s %8s %s" % (
            "#", "session", "sys", "tools", "toolres", "user", "asst", "prompt/step", "turn growth"))
        for i, (inp, out, steps, s) in enumerate(rows[:top], 1):
            g = growth(s)
            gt = "-"
            if g:
                gt = "%s→%s (%+.0fk/turn)" % (kfmt(g[0]), kfmt(g[1]), g[2] / 1000)
            print("%-3d %-34s %7s %7s %8s %7s %7s %8s %s" % (
                i, short((s.title or s.id), 34), kfmt(s.sys_tokens), kfmt(s.tool_def_tokens),
                kfmt(s.tool_result_tokens), kfmt(s.user_tokens), kfmt(s.assistant_tokens),
                kfmt(inp / steps) if steps else "-", gt))

    events = []
    for inp, out, steps, s in rows:
        for ts in s.compaction_times:
            if ts < since:
                continue
            before = [t[3] + t[4] for t in s.step_tokens if t[0] <= ts]
            after = [t[3] + t[4] for t in s.step_tokens if t[0] > ts]
            events.append((ts, s, before[-1] if before else 0, after[0] if after else 0))
    if events:
        events.sort()
        print("-" * 118)
        print("COMPACTIONS in window: %d  (prompt tokens just before -> just after)" % len(events))
        for ts, s, before, after in events[-10:]:
            when = datetime.fromtimestamp(ts / 1000).strftime("%m-%d %H:%M")
            print("  %s  %-30s %8s -> %-8s  %s" % (
                when, short((s.title or s.id), 30), kfmt(before), kfmt(after), tag(s)))
    else:
        print("-" * 118)
        print("COMPACTIONS in window: 0 (nothing condensed, so every step re-sends the whole history)")

    sched = [(r[0], r[1], r[2], r[3]) for r in rows if r[3].scheduled or r[3].schedule_ids]
    sched.sort(key=lambda r: -r[0])
    if sched:
        print("-" * 118)
        print("SCHEDULED-TASK SESSIONS (%d in window, %s prompt, %.0f%% of window)" % (
            len(sched), kfmt(sum(r[0] for r in sched)),
            100.0 * sum(r[0] for r in sched) / tot_in if tot_in else 0))
        print("%-3s %9s %7s %6s %-28s %-30s %s" % (
            "#", "prompt", "output", "steps", "preset", "schedule id", "title"))
        for i, (inp, out, steps, s) in enumerate(sched[:top], 1):
            sid = ",".join(sorted(s.schedule_ids))[:26] or "-"
            print("%-3d %9s %7s %6d %-28s %-30s %s" % (
                i, kfmt(inp), kfmt(out), steps, short(s.preset, 28), sid,
                short(s.title or s.id, 40)))
    return rows, tot_in, tot_out


def main():
    ap = argparse.ArgumentParser(description="DSH token spend report")
    ap.add_argument("--hours", type=float, default=24, help="primary window (default 24)")
    ap.add_argument("--days", type=float, default=7, help="second window in days (0 = skip)")
    ap.add_argument("--top", type=int, default=10)
    ap.add_argument("--root", default=SESSIONS)
    ap.add_argument("--quiet", action="store_true", help="no composition tables")
    args = ap.parse_args()

    t0 = time.time()
    paths = []
    for dirpath, _dirs, files in os.walk(args.root):
        if LOG_NAME in files:
            paths.append(os.path.join(dirpath, LOG_NAME))
    if not paths:
        sys.exit("no session logs under %s" % args.root)
    sessions = scan(paths)
    print("scanned %d session logs in %.1fs" % (len(paths), time.time() - t0))
    report(sessions, args.hours, args.top, not args.quiet)
    if args.days:
        print()
        report(sessions, args.days * 24, args.top, include_composition=False)


if __name__ == "__main__":
    main()
