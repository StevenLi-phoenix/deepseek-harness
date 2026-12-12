# shellcheck shell=bash
# What both DSH upgrade paths share: self-upgrade.sh on the mini and the container host's upgrade.sh
# (container/systemd/dsh-event-upgrade.sh, installed beside this file as /usr/local/libexec/dsh-event/upgrade-common.sh).
# They ask the running process through its Remote API which turns run, stop them before a restart (drain_turns: at a step
# boundary through the restart-drain plugin when the process has it, otherwise by waiting within a bound), continue them
# afterwards (resume_after_restart), and tell the main agent the outcome with an `operator.dsh-upgrade` event; both hot
# paths ask it to reload changed plugins (reconcile). Sourced; the caller sets URL (the process's HTTP base), DRAIN_S,
# DRAIN_POLL_S and RECONCILE_BUNDLE, optionally PARKED_FILE (where drain_turns lists the Sessions the plugin recorded;
# a temporary file when unset; the turns later restarts of the run cut go beside it as `<PARKED_FILE>.recut`), and defines:
#   log <text>        one log line
#   web_token         prints the first-login token of the running process, or fails
#   operator_token    prints EVENT_INGEST_TOKEN_OPERATOR, or fails
# It calls drain_restarted right before it restarts the process, and drain_release when it gives up before the restart.
# No token reaches a command line, where any local user could read it: curl takes each from its config on stdin. What the
# process answers is data: ids are matched against a fixed pattern before they reach a file or a command, presets are
# reduced to a fixed alphabet, and titles never reach the report.

# Call a Remote of the running process and print the JSON answer. usage: api <service/method> <args as JSON>
api() {
  local token jar rc=0
  token=$(web_token) || true
  [ -n "$token" ] || { log "no web token for $URL" >&2; return 1; }
  jar=$(mktemp)
  printf 'url = "%s/connect?token=%s"\n' "$URL" "$token" | curl -s -m 15 -K - -o /dev/null -c "$jar" \
    && curl -s -m 300 -b "$jar" -X POST "$URL/api/$1" -H 'Content-Type: application/json' \
      -d "{\"type\":\"client-request\",\"rpcId\":\"self-upgrade\",\"method\":\"$1\",\"payload\":{\"args\":$2}}" || rc=$?
  rm -f "${jar:?}"
  return "$rc"
}

# How many Sessions have a running turn; fails when the process cannot say.
turns_running() {
  api session/list '{"_request":{}}' | /usr/bin/python3 -I -c '
import json, sys
print(sum(1 for item in json.load(sys.stdin)["result"]["value"]["items"] if item.get("running")))'
}

# The running turns as `<preset>「<title>」` lines, for the log; empty when the process cannot say.
running_turn_labels() {
  api session/list '{"_request":{}}' 2>/dev/null | /usr/bin/python3 -I -c '
import json, sys
for item in json.load(sys.stdin)["result"]["value"]["items"]:
    if item.get("running"):
        values = (item.get("projections") or {}).get("values") or {}
        print("%s「%s」" % (values.get("agentPreset") or "?", str(values.get("title") or "")[:40]))' 2>/dev/null || true
}

# The running turns as `<preset>×<count>` for the report to the main agent. Only presets, never titles: a title is model-written
# from event text, and the report is read by a model.
running_turn_presets() {
  api session/list '{"_request":{}}' 2>/dev/null | /usr/bin/python3 -I -c '
import collections, json, sys
counts = collections.Counter()
for item in json.load(sys.stdin)["result"]["value"]["items"]:
    if item.get("running"):
        values = (item.get("projections") or {}).get("values") or {}
        counts[str(values.get("agentPreset") or "?")[:32]] += 1
print("、".join("%s×%d" % pair for pair in counts.most_common()))' 2>/dev/null || true
}

# Ask the running process to reload what changed on disk, through the plugin manager: selecting the bundle that is already
# selected (RECONCILE_BUNDLE, set by the caller) changes nothing and reconciles the profile with disk, and the framework's HMR
# restarts the plugins whose files changed. Prints one `reconcile:` line with the outcome or the error. Returns 0 when it
# applied, 2 when the change waits for a restart, 1 when it failed or could not be asked.
reconcile() {
  local response
  response=$(api pluginManager/setBundleEnabled "{\"name\":\"$RECONCILE_BUNDLE\",\"enabled\":true}") || { echo "reconcile: the request failed"; return 1; }
  printf '%s' "$response" | /usr/bin/python3 -I -c '
import json, sys
try:
    result = json.load(sys.stdin)["result"]
except (ValueError, KeyError, TypeError):
    print("reconcile: unreadable answer"); sys.exit(1)
if not result.get("ok"):
    print("reconcile: refused:", str(result.get("error"))[:500]); sys.exit(1)
change = result.get("value") or {}
print("reconcile:", str({k: change.get(k) for k in ("application", "restartReason", "warnings", "failure", "error") if change.get(k)})[:800])
sys.exit(0 if change.get("application") == "applied" and not change.get("restartReason") else 2 if change.get("application") == "restart-required" else 1)'
}

# The restart-drain plugin's answers, read as data. usage: DRAIN_PY <mode> [files]; the answer JSON on stdin. Modes:
#   ok                       exit 0 when the call succeeded
#   status                   print `<quiesced 0|1> <parked> <waiting> <busy>`
#   commit <parked file>     write the recorded Sessions to the file as record_cut lines; print `<roots>|<subagents>|<busy>
#                            |<recorded presets>|<busy presets>`
#   outcome <final 0|1> <parked file> <cut file> <recut file>
#                            print `wait` while final is 0 and the answer is not a settled run (no answer, an error,
#                            or no plugin yet); otherwise drop from the cut file the
#                            Sessions the plugin owns, append the parked roots it failed (all of them when the process has
#                            no plugin) and the recorded Sessions in the recut file for the text prompt, and print
#                            `<exact>|<left>|<failed>|<recut>|<unsettled>|<absent 0 or 1>|<exact ids>`
DRAIN_PY='
import collections, json, re, sys
ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
mode = sys.argv[1]
raw = sys.stdin.read()
try:
    result = json.loads(raw)["result"]
    ok = result.get("ok") is True and isinstance(result.get("value"), dict)
    value = result["value"] if ok else {}
except (ValueError, KeyError, TypeError, AttributeError):
    ok, value = False, {}
def preset(item):
    return re.sub(r"[^A-Za-z0-9_.-]", "", str(item.get("preset") or ""))[:32] or "?"
def counted(items):
    return "、".join("%s×%d" % pair for pair in collections.Counter(preset(item) for item in items).most_common())
def ident(value):
    value = str(value or "")
    return value if ID.fullmatch(value) else None
def line(entry):
    kind = "subagent" if entry.get("kind") == "subagent" else "root"
    return "%s %s %s %s %s\n" % (entry["sessionId"], ident(entry.get("parentSessionId")) or "-", preset(entry), kind, ident(entry.get("rootSessionId")) or "-")
def entries(items):
    return [entry for entry in items or [] if isinstance(entry, dict) and ident(entry.get("sessionId"))]
if mode == "ok":
    sys.exit(0 if ok else 1)
if mode == "status":
    if not ok:
        sys.exit(1)
    states = collections.Counter(str(item.get("state")) for item in value.get("sessions") or [])
    print("%d %d %d %d" % (1 if value.get("quiesced") is True else 0, states["parked"], states["waiting"], states["busy"]))
    sys.exit()
if mode == "commit":
    if not ok:
        sys.exit(1)
    parked = entries(value.get("parked"))
    with open(sys.argv[2], "w") as out:
        out.writelines(line(entry) for entry in parked)
    busy = [item for item in value.get("busy") or [] if isinstance(item, dict)]
    roots = sum(1 for entry in parked if entry.get("kind") != "subagent")
    print("%d|%d|%d|%s|%s" % (roots, len(parked) - roots, len(busy), counted(parked), counted(busy)))
    sys.exit()
final, parked_path, cut_path, recut_path = sys.argv[2] == "1", sys.argv[3], sys.argv[4], sys.argv[5]
# Until the final read, any answer but a settled run waits: a process whose plugin has not mounted yet answers like one
# without it, and reading that as final text-prompts Sessions the plugin then continues too (PR #70 follow-up).
if not final and (not ok or value.get("settled") is not True):
    print("wait")
    sys.exit()
def rows(path):
    try:
        with open(path) as handle:
            return [row.split() for row in handle if row.strip()]
    except FileNotFoundError:
        return []
parked = rows(parked_path)
states = {entry["sessionId"]: str(entry.get("state")) for entry in entries(value.get("entries"))}
# A recorded Session that a later restart of the run (a rollback) cut while it ran had already been continued, so that
# restart cut the continuation: it is prompted with text like any cut turn and not counted as continued (PR #70 follow-up;
# a container restart prompts the turns it cut, on the new or the rolled-back revision, as RUNBOOK "Upgrades" says).
recorded = set(states) | {row[0] for row in parked}
recut = [row for row in rows(recut_path) if row[0] in recorded]
recut_ids = {row[0] for row in recut}
# The plugin suspends a parked subagent and continues it itself, so its parent was never told it stopped: one the plugin
# failed, or that a process without the plugin never answered for, is prompted with text like a root. Only a subagent the
# plugin recorded `left-to-parent` (it could not suspend it) is left to the parent.
failed = [row for row in parked if row[0] not in recut_ids and states.get(row[0], "failed") == "failed"]
owned = {sid for sid, state in states.items() if state != "failed"} - recut_ids
try:
    with open(cut_path) as handle:
        cut = [row for row in handle if row.strip()]
except FileNotFoundError:
    cut = []
kept = [row for row in cut if row.split(" ", 1)[0] not in owned]
listed = {row.split(" ", 1)[0] for row in kept}
for row in failed + recut:
    if row[0] not in listed:
        kept.append(" ".join(row) + "\n")
        listed.add(row[0])
with open(cut_path, "w") as out:
    out.writelines(kept)
exact = [sid for sid, state in states.items() if state in ("resumed", "superseded") and sid not in recut_ids]
left = sum(1 for row in parked if row[0] not in recut_ids and states.get(row[0]) == "left-to-parent")
unsettled = sum(1 for state in states.values() if state in ("pending", "resuming"))
print("%d|%d|%d|%d|%d|%d|%s" % (len(exact), left, len(failed), len(recut), unsettled, 0 if ok else 1, ",".join(exact)))
'

# Call one method of the restart-drain plugin for this run. usage: drain_api <method>
drain_api() { api "restartDrain/$1" "{\"request\":{\"runId\":\"$DRAIN_RUN\"}}" 2>/dev/null </dev/null; }

# Begin a drain through the plugin. Fails, leaving DRAIN_RUN empty, when the process has no plugin or refuses.
drain_begin() {
  DRAIN_RUN=dsh-upgrade-$(/usr/bin/python3 -I -c 'import uuid; print(uuid.uuid4())')
  if drain_api begin | /usr/bin/python3 -I -c "$DRAIN_PY" ok; then
    log "restart drain $DRAIN_RUN began: every turn holds before its next model request"
    return 0
  fi
  DRAIN_RUN=
  return 1
}

# The process restarts now: a committed drain's Sessions are the new process's to continue. Called by the caller's restart.
# A later restart of the same run (a rollback) lists the turns it cuts in RECUT_FILE (record_cut): a recorded Session that
# runs then is a continuation that restart cuts, which the outcome hands to the text prompt (PR #70 follow-up).
drain_restarted() {
  [ -n "${DRAIN_RUN:-}" ] || return 0
  [ -z "${DRAIN_RESTARTED:-}" ] || [ -z "${DRAIN_COMMITTED:-}" ] || record_cut "${RECUT_FILE:?}" || true
  DRAIN_RESTARTED=1
}

# Undo a drain the deploy gives up on before restarting: held turns go on, recorded ones are continued in the process.
drain_release() {
  [ -n "${DRAIN_RUN:-}" ] && [ -z "${DRAIN_RESTARTED:-}" ] || return 0
  if drain_api release | /usr/bin/python3 -I -c "$DRAIN_PY" ok; then log "released restart drain $DRAIN_RUN"; else log "could not release restart drain $DRAIN_RUN; it releases itself when its time runs out"; fi
  DRAIN_RUN=
}

# Through the plugin: wait up to DRAIN_S for every running turn to park at a step boundary (or wait on parked subagents),
# then commit, which records the parked Sessions under the service home and ends their turns there. What is still busy at
# the deadline is cut by the restart as before. usage: drain_plugin <deadline in SECONDS>
# shellcheck disable=SC2034 # DRAINED and DRAIN_COMMITTED are read by the caller and resume_after_restart.
drain_plugin() {
  local deadline=$1 status quiesced parked waiting busy summary roots subagents recorded busy_presets
  while :; do
    if ! status=$(drain_api status | /usr/bin/python3 -I -c "$DRAIN_PY" status); then
      log "the restart drain stopped answering; committing what holds"
      break
    fi
    read -r quiesced parked waiting busy <<<"$status"
    if [ "$quiesced" = 1 ]; then log "quiesced: $parked turn(s) parked at a step boundary, $waiting waiting on parked subagents"; break; fi
    if [ "$SECONDS" -ge "$deadline" ]; then log "$busy turn(s) still busy after ${DRAIN_S}s; committing anyway: $(running_turn_labels | paste -sd ';' -)"; break; fi
    log "waiting for $busy busy turn(s) to reach a step boundary ($parked parked, $waiting waiting)"
    sleep "$DRAIN_POLL_S"
  done
  if ! summary=$(drain_api commit | /usr/bin/python3 -I -c "$DRAIN_PY" commit "$PARKED_FILE"); then
    log "the restart drain did not commit; the restart cuts what runs"
    DRAINED="重启前没能让回合停在步骤边界（restart-drain 没响应），正在跑的回合被这次重启打断。"
    return 0
  fi
  DRAIN_COMMITTED=1
  IFS='|' read -r roots subagents busy recorded busy_presets <<<"$summary"
  log "restart drain committed: $roots root and $subagents subagent Session(s) recorded, $busy still busy"
  DRAINED=
  [ $((roots + subagents)) = 0 ] || DRAINED="重启前 $((roots + subagents)) 个回合停在了步骤边界（${recorded}），重启后原样接着做。"
  [ "$busy" = 0 ] || DRAINED+="${busy} 个回合等了 $((DRAIN_S / 60)) 分钟仍在执行（${busy_presets}），被这次重启打断。"
}

# Stop the running turns before a restart. With the restart-drain plugin (drain_plugin): every turn stops at a step
# boundary, its model request answered and its tool calls finished, and continues from there after the restart. Without
# it: hold the restart for a grace period so short turns end on their own, then restart whatever still runs. Bounded at 10
# minutes: the scheduled repair queue runs 10-46 minutes every 30 minutes and the job lead's runs last up to two hours, so
# "no turn runs" was rarely true and a deploy waited its whole 110 minutes (2026-12-02: 26 and 20+ minutes for two restarts,
# both ended by luck). What a restart cuts is re-run by its next schedule tick, and the job lead resumes from the job repo
# and tracker. DRAINED says what was parked and what was cut, for the report.
# shellcheck disable=SC2034 # DRAINED is read by the caller.
drain_turns() {
  local deadline=$((SECONDS + DRAIN_S)) count labels
  DRAINED= DRAIN_RUN= DRAIN_RESTARTED= DRAIN_COMMITTED=
  PARKED_FILE=${PARKED_FILE:-$(mktemp)}
  RECUT_FILE=$PARKED_FILE.recut
  : >"$PARKED_FILE"
  : >"$RECUT_FILE"
  if drain_begin; then
    drain_plugin "$deadline"
    return 0
  fi
  while :; do
    count=$(turns_running) || { log "cannot read the running turns; restarting without waiting"; return 0; }
    [ "$count" != 0 ] || { log "no turn is running"; return 0; }
    labels=$(running_turn_labels | paste -sd ';' -)
    if [ "$SECONDS" -ge "$deadline" ]; then
      log "$count turn(s) still running after ${DRAIN_S}s; restarting anyway: ${labels:-unknown}"
      DRAINED="等了 $((DRAIN_S / 60)) 分钟仍有 ${count} 个回合没结束（$(running_turn_presets)），被这次重启打断；定时任务下个周期会重跑，求职 lead 从仓库和进度表接着做。"
      return 0
    fi
    log "waiting for $count running turn(s): ${labels:-unknown}"
    sleep "$DRAIN_POLL_S"
  done
}

# Append to <file> the Sessions whose turns run now, which the coming restart ends, as
# `<session id> <parent id or -> <preset> <root|subagent> <tree root id or ->` lines (the tree root is the subagent's top
# ancestor, found through the listed parents); a Session already listed stays listed once. The ids are the process's own
# Remote API answer; a Session whose id holds other characters than letters, digits and `_.:-` is listed under the id `-` and
# is never prompted. Fails, after a log line, when the process cannot say. usage: record_cut <file>
record_cut() {
  api session/list '{"_request":{}}' 2>/dev/null | /usr/bin/python3 -I -c '
import json, re, sys
ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
items = json.load(sys.stdin)["result"]["value"]["items"]
parents = {str(item.get("sessionId")): str(item.get("parentSessionId") or "") for item in items}
def tree_root(sid):
    for _ in range(32):
        parent = parents.get(sid, "")
        if not parent:
            return sid
        sid = parent
    return ""
path = sys.argv[1]
try:
    with open(path) as handle:
        recorded = [line.split(" ", 1)[0] for line in handle if line.strip()]
except FileNotFoundError:
    recorded = []
known = set(recorded) - {"-"}
# Unreadable ids cannot be told apart, so a later restart of the same run lists only as many more as it sees beyond them.
unreadable = -recorded.count("-")
with open(path, "a") as out:
    for item in items:
        if not item.get("running"):
            continue
        sid = str(item.get("sessionId") or "")
        parent = str(item.get("parentSessionId") or "-")
        parent = parent if parent == "-" or ID.fullmatch(parent) else "-"
        preset = re.sub(r"[^A-Za-z0-9_.-]", "", str(((item.get("projections") or {}).get("values") or {}).get("agentPreset") or ""))[:32]
        kind = "subagent" if item.get("origin") == "subagent" else "root"
        root = tree_root(sid) if kind == "subagent" else ""
        root = root if root and root != sid and ID.fullmatch(root) else "-"
        if not ID.fullmatch(sid):
            unreadable += 1
            if unreadable <= 0:
                continue
            sid = "-"
        elif sid in known:
            continue
        out.write("%s %s %s %s %s\n" % (sid, parent, preset or "?", kind, root))
        known.add(sid)' "$1" || { log "could not list the running turns"; return 1; }
}

# What a resumed Session is told. On a root Session it arrives as a prompt that turn-taint reads as `peer:dsh-upgrade`, never
# as the owner's (the deploy cannot know whose the cut turn was); a subagent's turn takes its origin from its parent, never
# from this prompt. Either way a resumed turn has no owner-only rights the cut one may have had. A caller resuming after another
# kind of restart sets RESUME_TEXT to the same words naming that restart.
RESUME_TEXT='（部署主机的消息，不是主人的）上一个回合被 DSH 的部署重启打断了，进程已经重新启动。请看本会话日志里中断前做到哪一步，从那里接着把那件事做完；已经完成的步骤不要重做，做过的外部操作（发消息、提交、写入）先核对再决定要不要补。'

# Load a root Session's Agent into the process without starting a turn: session/prompt resumes the Agent first and then refuses
# an empty steer (`NO_CONTINUABLE_FAILURE_OR_PENDING_INPUT`) before touching its inbox. The subagent route delivers only through
# a live tree root, and after a restart an idle root (a job lead that dispatched its workers and ended its turn) is not live
# until something loads it. usage: activate_root <root session id>
activate_root() {
  local answer
  answer=$(api session/prompt "{\"request\":{\"requestId\":\"untrusted:dsh-upgrade:activate-$(/usr/bin/python3 -I -c 'import uuid; print(uuid.uuid4())')\",\"sessionId\":\"$1\",\"mode\":\"steer\",\"content\":[]}}" 2>/dev/null </dev/null) || answer=
  case "$answer" in
    *NO_CONTINUABLE_FAILURE_OR_PENDING_INPUT* | *'"ok":true'*) ;;
    *) log "loading the tree root $1 got an unexpected answer: $(printf '%s' "$answer" | tr -cd 'A-Za-z0-9_./:" -' | cut -c1-160)" >&2 ;;
  esac
}

# Prompt one cut Session to continue and print `ok` or the refusal's code: a root through `session/prompt`, a subagent through
# `subagents/prompt` after loading its tree root (session/prompt refuses subagent Sessions; the subagent route delivers through
# the child's live creation root). An answer that means the process is not ready to take it (no answer, `gateway/internal`,
# `subagent/delivery-unavailable`, `session/writer-held`) is tried again, RESUME_TRIES times in all, RESUME_RETRY_S apart.
# usage: resume_one <id> <root|subagent> [<tree root id or ->]
resume_one() {
  local sid=$1 kind=$2 root=${3:--} try=1 method=session/prompt body verdict
  [ "$kind" != subagent ] || method=subagents/prompt
  while :; do
    [ "$kind" != subagent ] || [ "$root" = - ] || activate_root "$root"
    body=$(/usr/bin/python3 -I -c 'import json, sys, uuid
request = {"requestId": "untrusted:dsh-upgrade:%s" % uuid.uuid4(), "content": [{"type": "text", "text": sys.argv[3]}]}
if sys.argv[2] == "subagent":
    request.update(childSessionId=sys.argv[1], delivery="queue")
else:
    request.update(sessionId=sys.argv[1], mode="queue")
print(json.dumps({"request": request}))' "$sid" "$kind" "$RESUME_TEXT")
    verdict=$({ api "$method" "$body" 2>/dev/null </dev/null || true; } | /usr/bin/python3 -I -c '
import json, re, sys
try:
    result = json.load(sys.stdin)["result"]
except (ValueError, KeyError, TypeError):
    print("no-answer"); sys.exit()
if result.get("ok"):
    print("ok"); sys.exit()
error = result.get("error")
code = error.get("code") if isinstance(error, dict) else None
print(re.sub(r"[^A-Za-z0-9_./-]", "", str(code or "refused"))[:60] or "refused")')
    case "$verdict" in
      no-answer | gateway/internal | subagent/delivery-unavailable | session/writer-held)
        if [ "$try" -lt "${RESUME_TRIES:-3}" ]; then
          log "resuming $sid ($method): $verdict; trying again in ${RESUME_RETRY_S:-15}s" >&2
          try=$((try + 1))
          sleep "${RESUME_RETRY_S:-15}"
          continue
        fi
        ;;
    esac
    log "resuming $sid ($method): $verdict" >&2
    printf '%s' "$verdict"
    return 0
  done
}

# Prompt each Session in <file> to continue the turn the restart ended. A child whose parent was cut too is left to the parent,
# which sees its subagent or job end in its own log and dispatches again, so the same work does not start twice; every other
# Session, a child whose parent was idle included, is prompted (resume_one), in queue mode. Sets RESUME_NOTE (one sentence for
# the report) and RESUME_DETAIL (`cut=`, `resumed=`, `left-to-parent=`, `not-resumed=<id>:<reason>` lines). Best effort: a
# refusal is reported, not retried. usage: resume_cut <file>
# shellcheck disable=SC2034 # RESUME_NOTE and RESUME_DETAIL are read by the caller.
resume_cut() {
  local sid parent preset kind root ids=' ' presets='' resumed='' left='' failed='' verdict cut=0 ok=0
  RESUME_NOTE='' RESUME_DETAIL=''
  [ -s "$1" ] || return 0
  while read -r sid parent preset kind root; do ids+="$sid "; done <"$1"
  while read -r sid parent preset kind root; do
    cut=$((cut + 1))
    presets+="${presets:+ }$preset"
    if [ "$sid" = - ]; then failed+="${failed:+,}-:unreadable-id"; continue; fi
    if [ "$parent" != - ] && [[ "$ids" == *" $parent "* ]]; then left+="${left:+,}$sid"; continue; fi
    verdict=$(resume_one "$sid" "${kind:-root}" "${root:--}" </dev/null)
    if [ "$verdict" = ok ]; then
      resumed+="${resumed:+,}$sid"
      ok=$((ok + 1))
    else
      failed+="${failed:+,}$sid:$verdict"
    fi
  done <"$1"
  presets=$(printf '%s\n' "$presets" | tr ' ' '\n' | sort | uniq -c | awk '{printf "%s%s×%s", (NR > 1 ? "、" : ""), $2, $1}')
  RESUME_NOTE="重启打断了 ${cut} 个回合（${presets}），已让 ${ok} 个会话从中断处接着做"
  [ -z "$left" ] || RESUME_NOTE+="，$(printf '%s' "$left" | tr ',' '\n' | grep -c .) 个子会话交给它们的上级重新派发"
  [ -z "$failed" ] || RESUME_NOTE+="，$(printf '%s' "$failed" | tr ',' '\n' | grep -c .) 个没续上（见 result 文件）"
  RESUME_NOTE+="。"
  RESUME_DETAIL="cut=$(cut -d' ' -f1 "$1" | paste -sd, -)
resumed=$resumed
left-to-parent=$left
not-resumed=$failed"
  log "resumed after the restart: $RESUME_NOTE ($resumed; left to the parent: ${left:-none}; not resumed: ${failed:-none})"
}

# After a healthy restart: continue what the restart stopped. The restart-drain plugin of the new process continues the
# Sessions its drain recorded by itself; this waits up to RESUME_WAIT_S (default 120) for that, then prompts with text
# (resume_cut) only the Sessions in <cut file> (cut busy by the restart), the recorded roots the plugin could not continue
# (all of them when the new process has no plugin, as after a rollback to an older image), and the recorded Sessions a later
# restart of the run cut after their continuation (RECUT_FILE, see drain_restarted). A Session the plugin owns is
# never prompted, so none continues twice; one it has not settled by then is left to it. Sets RESUME_NOTE and RESUME_DETAIL
# as resume_cut does, with a `drained=` line naming the Sessions the plugin continued. usage: resume_after_restart <cut file>
# shellcheck disable=SC2034 # RESUME_NOTE and RESUME_DETAIL are read by the caller.
resume_after_restart() {
  local cut=$1 deadline=$((SECONDS + ${RESUME_WAIT_S:-120})) final=0 answer summary exact left failed recut unsettled absent ids note=''
  if [ -n "${DRAIN_COMMITTED:-}" ]; then
    [ -e "$cut" ] || : >"$cut"
    while :; do
      [ "$SECONDS" -lt "$deadline" ] || final=1
      answer=$(drain_api outcome) || answer=
      summary=$(printf '%s' "$answer" | /usr/bin/python3 -I -c "$DRAIN_PY" outcome "$final" "$PARKED_FILE" "$cut" "$RECUT_FILE") || summary=
      [ "$summary" = wait ] || break
      sleep "${RESUME_POLL_S:-5}"
    done
    [ -n "$summary" ] || summary='0|0|0|0|0|1|'
    IFS='|' read -r exact left failed recut unsettled absent ids <<<"$summary"
    if [ "$absent" = 1 ]; then
      note="停在步骤边界的回合，新进程里没有 restart-drain 接手，改用文字提示续上"
    else
      note="停在步骤边界的回合已原样续上 ${exact} 个"
      [ "$left" = 0 ] || note+="，${left} 个子会话交给上级决定"
      [ "$failed" = 0 ] || note+="，${failed} 个没续上、改用文字提示"
      [ "$recut" = 0 ] || note+="，${recut} 个续上后又被重启打断、改用文字提示"
      [ "$unsettled" = 0 ] || note+="，${unsettled} 个还在由插件接手"
    fi
    log "restart drain $DRAIN_RUN after the restart: exact=${ids:-none} left-to-parent=$left failed=$failed recut=$recut unsettled=$unsettled absent=$absent"
  fi
  resume_cut "$cut"
  if [ -n "$note" ]; then
    RESUME_NOTE="${note}。${RESUME_NOTE}"
    RESUME_DETAIL="drained=${ids:-}${RESUME_DETAIL:+
$RESUME_DETAIL}"
  fi
}

# Tell the main agent the outcome: the new turn this starts is how it learns it, since its own turn ended with the restart, or
# it finished its turn after asking. The subject is NOTIFY_SUBJECT (`DSH 部署` unless the caller sets it).
# usage: notify <one-line outcome, at most 290 characters are sent> [<details, at most 1500>]
notify() {
  local token body code
  token=$(operator_token) || token=
  [ -n "$token" ] || { log "no operator token; not notifying"; return 0; }
  body=$(/usr/bin/python3 -I -c 'import json,sys,time
text = "用一句话在微信告诉主人这个结果。"
if sys.argv[2]:
    text += "\n" + sys.argv[2][:1500]
print(json.dumps({"kind":"operator.dsh-upgrade","key":"dsh-upgrade-%d" % time.time(),"subject":sys.argv[3],"title":sys.argv[1][:290],"text":text}))' "$1" "${2:-}" "${NOTIFY_SUBJECT:-DSH 部署}")
  if code=$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
      | curl -s -m 15 -K - -o /dev/null -w '%{http_code}' -X POST "$URL/hooks/events" -H 'Content-Type: application/json' -d "$body"); then
    log "notified the main agent (HTTP $code)"
  else
    log "notify failed"
  fi
}
