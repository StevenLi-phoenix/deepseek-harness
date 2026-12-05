# shellcheck shell=bash
# What both DSH upgrade paths share: self-upgrade.sh on the mini and the container host's upgrade.sh
# (container/systemd/dsh-event-upgrade.sh, installed beside this file as /usr/local/libexec/dsh-event/upgrade-common.sh).
# They ask the running process through its Remote API which turns run, wait for them within a bound, and tell the main
# agent the outcome with an `operator.dsh-upgrade` event; both hot paths ask it to reload changed plugins (reconcile). Sourced;
# the caller sets URL (the process's HTTP base), DRAIN_S, DRAIN_POLL_S and RECONCILE_BUNDLE, and defines:
#   log <text>        one log line
#   web_token         prints the first-login token of the running process, or fails
#   operator_token    prints EVENT_INGEST_TOKEN_OPERATOR, or fails
# No token reaches a command line, where any local user could read it: curl takes each from its config on stdin.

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

# Hold a restart for a grace period so short turns end on their own, then restart whatever still runs. Bounded at 10 minutes: the
# scheduled repair queue runs 10-46 minutes every 30 minutes and the job lead's runs last up to two hours, so "no turn runs" was
# rarely true and a deploy waited its whole 110 minutes (2026-12-02: 26 and 20+ minutes for two restarts, both ended by luck). What
# a restart cuts is re-run by its next schedule tick, and the job lead resumes from the job repo and tracker. DRAINED says what
# was cut, for the report.
# shellcheck disable=SC2034 # DRAINED is read by the caller.
drain_turns() {
  local deadline=$((SECONDS + DRAIN_S)) count labels
  DRAINED=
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

# Tell the main agent the outcome: the new turn this starts is how it learns it, since its own turn ended with the restart, or
# it finished its turn after asking. usage: notify <one-line outcome, at most 290 characters are sent>
notify() {
  local token body code
  token=$(operator_token) || token=
  [ -n "$token" ] || { log "no operator token; not notifying"; return 0; }
  body=$(/usr/bin/python3 -I -c 'import json,sys,time; print(json.dumps({"kind":"operator.dsh-upgrade","key":"dsh-upgrade-%d" % time.time(),"subject":"DSH 部署","title":sys.argv[1][:290],"text":"用一句话在微信告诉主人这个结果。"}))' "$1")
  if code=$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
      | curl -s -m 15 -K - -o /dev/null -w '%{http_code}' -X POST "$URL/hooks/events" -H 'Content-Type: application/json' -d "$body"); then
    log "notified the main agent (HTTP $code)"
  else
    log "notify failed"
  fi
}
