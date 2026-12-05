#!/bin/sh
# The caller supplies the browser session cookies as env. COURSES_PAT comes from the env or,
# when unset, from the DSH secret file, so the calling agent never handles it.
set -eu
dsh_home="${DSH_HOME:-$HOME/.dsh}"
if [ -z "${COURSES_PAT:-}" ] && [ -r "$dsh_home/.env" ]; then
  COURSES_PAT=$(sed -n 's/^COURSES_PAT=//p' "$dsh_home/.env" | tail -n 1)
  export COURSES_PAT
fi
state="$dsh_home/data/courses"
cd "$(dirname "$0")"
# --ack only edits the pending changes list: no credentials, no report.
for arg in "$@"; do
  if [ "$arg" = "--ack" ]; then
    exec "${PYTHON:-python3}" -m courses_collector "$@"
  fi
done
if [ -z "${BS_COOKIE:-}" ] || [ -z "${COURSES_PAT:-}" ]; then
  printf '%s\n' 'courses-collector: runtime BS_COOKIE and COURSES_PAT are both required' >&2
  exit 2
fi
# A later --report in "$@" (the six-hour run's own report) overrides this default.
exec "${PYTHON:-python3}" -m courses_collector --report "$state/collector-report.json" "$@"
