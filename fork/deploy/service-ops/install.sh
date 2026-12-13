#!/bin/bash
# Install or update service-ops on the mini from this directory (a checkout of fork/deploy/service-ops). Run on the
# mini as the owner's account, which owns /Users/Shared/service-ops and runs AMS (a LaunchAgent in gui/501; the services
# run as the owner too, no separate service account). Every replaced file keeps a hidden backup beside it.
# Secrets are separate one-time steps (RUNBOOK "Operating the mini's services from the container").
#   usage: install.sh [--no-reload]
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CODE_DIR=/Users/Shared/service-ops
WORK_DIR=$HOME/srv/opt/service-ops
DECL_DIR=$HOME/srv/.ams/services/service-ops
AMS_STATE=$HOME/srv/.ams
AMS_BIN=$HOME/srv/ams/.venv/bin/ams
STAMP=$(date +%Y%m%d%H%M%S)
reload=1
for arg in "$@"; do
  case "$arg" in
    --no-reload) reload=0 ;;
    *) echo "usage: install.sh [--no-reload]" >&2; exit 2 ;;
  esac
done
log() { echo "service-ops install: $*"; }

# The repository names the owner's home @OWNER_HOME@ (it is public); fill it from $HOME, the owner's account.
case "$HOME" in /Users/?*) ;; *) echo "service-ops install: run as the owner (HOME=$HOME)" >&2; exit 1 ;; esac
RENDER=$(mktemp -d)
trap 'rm -rf "$RENDER"' EXIT
for f in services.toml service.toml; do
  sed "s#@OWNER_HOME@#$HOME#g" "$HERE/$f" >"$RENDER/$f"
  if grep -q '@[A-Z_]*@' "$RENDER/$f"; then echo "service-ops install: $f has an unfilled placeholder" >&2; exit 1; fi
done

/Users/Shared/ams-apps/python/cpython-3.13.18-macos-aarch64-none/bin/python3.13 -I -c \
  'import sys, tomllib; sys.path.insert(0, sys.argv[1]); import service_ops; service_ops.load_config(sys.argv[2])' \
  "$HERE" "$RENDER/services.toml"
log "services.toml is valid"

mkdir -p "$CODE_DIR"
chmod 755 "$CODE_DIR"
for f in service_ops.py services.toml; do
  src=$HERE/$f
  [ "$f" = services.toml ] && src=$RENDER/$f
  if [ -f "$CODE_DIR/$f" ] && ! cmp -s "$src" "$CODE_DIR/$f"; then
    cp -p "$CODE_DIR/$f" "$CODE_DIR/.$f.bak.$STAMP"
    log "backed up $CODE_DIR/$f as .$f.bak.$STAMP"
  fi
  install -m 644 "$src" "$CODE_DIR/$f"
done
log "code and allow-list in $CODE_DIR"

mkdir -p "$WORK_DIR/state" "$WORK_DIR/runs" "$WORK_DIR/src" "$WORK_DIR/tmp" "$DECL_DIR"
existed=0
if test -f "$DECL_DIR/service.toml"; then existed=1; fi
if test -f "$DECL_DIR/service.toml" && ! cmp -s "$RENDER/service.toml" "$DECL_DIR/service.toml"; then
  cp -p "$DECL_DIR/service.toml" "$DECL_DIR/.service.toml.bak.$STAMP"
  log "backed up the declaration as .service.toml.bak.$STAMP"
fi
install -m 644 "$RENDER/service.toml" "$DECL_DIR/service.toml"
log "declaration in $DECL_DIR/service.toml"

# A running unit keeps its old code until it restarts; a restart ends a request in flight, so run this between requests.
if [ "$reload" = 1 ]; then
  ( cd / && /usr/bin/env AMS_STATE_DIR="$AMS_STATE" "$AMS_BIN" ctl reload )
  if [ "$existed" = 1 ]; then
    ( cd / && /usr/bin/env AMS_STATE_DIR="$AMS_STATE" "$AMS_BIN" ctl restart service-ops )
  fi
fi
