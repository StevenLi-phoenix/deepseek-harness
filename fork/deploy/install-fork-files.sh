#!/bin/bash
# Copy the fork's scripts, profile, bundles, skills, and courses collector from a checkout into an installed build, so the
# service user (who cannot read the operator's home) sets up exactly the composition this build was tested with.
# usage: install-fork-files.sh <checkout> <installed prefix>
set -euo pipefail
ROOT=${1:?checkout}
PREFIX=${2:?installed prefix}
mkdir -p "$PREFIX/fork/deploy" "$PREFIX/fork/profiles" "$PREFIX/fork/bundles"
for script in setup-profile.sh github-identity.py wechat-login.mjs qqbot-login.mjs memory-import.mjs memory-admin.mjs disk-watch.mjs journal-gate.mjs; do
  [ ! -f "$ROOT/fork/deploy/$script" ] || cp "$ROOT/fork/deploy/$script" "$PREFIX/fork/deploy/"
done
[ ! -d "$ROOT/fork/profiles/event" ] || /usr/bin/rsync -rlpc --delete "$ROOT/fork/profiles/event/" "$PREFIX/fork/profiles/event/"
/usr/bin/rsync -rlpc --delete "$ROOT/fork/bundles/" "$PREFIX/fork/bundles/"
[ ! -d "$ROOT/fork/skills" ] || /usr/bin/rsync -rlpc --delete "$ROOT/fork/skills/" "$PREFIX/fork/skills/"
# The courses collector the schedules run (setup-profile.sh links it into the home); its state lives in DSH_HOME.
[ ! -d "$ROOT/fork/courses-collector" ] || /usr/bin/rsync -rlpc --delete --exclude __pycache__ --exclude .venv --exclude .pytest_cache \
  "$ROOT/fork/courses-collector/" "$PREFIX/fork/courses-collector/"
