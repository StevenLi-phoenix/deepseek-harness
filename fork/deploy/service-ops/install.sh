#!/bin/bash
# Install or update service-ops on the mini from this directory (a checkout of fork/deploy/service-ops). Run on the
# mini as the owner's account, which owns /Users/Shared/service-ops (the code and the allow-list stay read-only to the
# service user); the service user's side goes through `sudo -n -u dsh-runtime`. Every replaced file keeps a hidden
# backup beside it. Secrets are separate one-time steps (RUNBOOK "Operating the mini's services from the container").
#   usage: install.sh [--no-reload]
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CODE_DIR=/Users/Shared/service-ops
WORK_DIR=/Users/dsh-runtime/opt/service-ops
DECL_DIR=/Users/dsh-runtime/.ams/services/service-ops
STAMP=$(date +%Y%m%d%H%M%S)
reload=1
for arg in "$@"; do
  case "$arg" in
    --no-reload) reload=0 ;;
    *) echo "usage: install.sh [--no-reload]" >&2; exit 2 ;;
  esac
done
as_service() { sudo -n -u dsh-runtime /usr/bin/env HOME=/Users/dsh-runtime "$@"; }
log() { echo "service-ops install: $*"; }

/Users/Shared/ams-apps/python/cpython-3.13.18-macos-aarch64-none/bin/python3.13 -I -c \
  'import sys, tomllib; sys.path.insert(0, sys.argv[1]); import service_ops; service_ops.load_config(sys.argv[2])' \
  "$HERE" "$HERE/services.toml"
log "services.toml is valid"

mkdir -p "$CODE_DIR"
chmod 755 "$CODE_DIR"
for f in service_ops.py services.toml; do
  if [ -f "$CODE_DIR/$f" ] && ! cmp -s "$HERE/$f" "$CODE_DIR/$f"; then
    cp -p "$CODE_DIR/$f" "$CODE_DIR/.$f.bak.$STAMP"
    log "backed up $CODE_DIR/$f as .$f.bak.$STAMP"
  fi
  install -m 644 "$HERE/$f" "$CODE_DIR/$f"
done
log "code and allow-list in $CODE_DIR"

as_service mkdir -p "$WORK_DIR/state" "$WORK_DIR/runs" "$WORK_DIR/src" "$WORK_DIR/tmp" "$DECL_DIR"
existed=0
if as_service test -f "$DECL_DIR/service.toml"; then existed=1; fi
if as_service test -f "$DECL_DIR/service.toml" && ! as_service cmp -s "$HERE/service.toml" "$DECL_DIR/service.toml"; then
  as_service cp -p "$DECL_DIR/service.toml" "$DECL_DIR/.service.toml.bak.$STAMP"
  log "backed up the declaration as .service.toml.bak.$STAMP"
fi
as_service tee "$DECL_DIR/service.toml" < "$HERE/service.toml" > /dev/null
log "declaration in $DECL_DIR/service.toml"

# A running unit keeps its old code until it restarts; a restart ends a request in flight, so run this between requests.
if [ "$reload" = 1 ]; then
  ( cd / && as_service AMS_STATE_DIR=/Users/dsh-runtime/.ams /Users/dsh-runtime/ams/.venv/bin/ams ctl reload )
  if [ "$existed" = 1 ]; then
    ( cd / && as_service AMS_STATE_DIR=/Users/dsh-runtime/.ams /Users/dsh-runtime/ams/.venv/bin/ams ctl restart service-ops )
  fi
fi
