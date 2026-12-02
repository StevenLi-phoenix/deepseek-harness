#!/bin/sh
# The caller's secret-aware launcher supplies the existing cookies and PAT as env.
set -eu
if [ -z "${BS_COOKIE:-}" ] || [ -z "${COURSES_PAT:-}" ]; then
  printf '%s\n' 'courses-collector: runtime BS_COOKIE and COURSES_PAT are both required' >&2
  exit 2
fi
state="${DSH_HOME:-$HOME/.dsh}/data/courses"
cd "$(dirname "$0")"
# The local virtual environment carries the optional browser dependency; PYTHON overrides it.
python="${PYTHON:-}"
if [ -z "$python" ]; then
  if [ -x .venv/bin/python ]; then python=.venv/bin/python; else python=python3; fi
fi
exec "$python" -m courses_collector --report "$state/collector-report.json" "$@"
