#!/usr/bin/env bash
# Install or update mini-ro on the mini, as the owner's account, from this directory of a checkout (RUNBOOK "Read-only
# commands on the mini"). Each run puts a complete copy (profile, runner, shims) into its own directory under
# ~/srv/opt/mini-ro/versions, runs the sandbox checks against it there, and only then points `current`, which the key's
# line runs, at it in one rename. When the checks fail the installed version stays, unless it fails them now too (a macOS
# update can change what the sandbox enforces): then `current` goes and the key runs nothing.
#   install.sh                                       install or update the files
#   install.sh --authorize <key.pub> [--from <address>]   also let this one public key in, bound to mini-ro
#   install.sh --revoke                              remove that key's line; the files stay
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
DEST=$HOME/srv/opt/mini-ro
KEYS=$HOME/.ssh/authorized_keys
TAG='mini-ro-dsh'
log() { echo "mini-ro install: $*"; }
die() { echo "mini-ro install: $*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || die 'run it on the mini'
action='' key='' from=''
while [ $# -gt 0 ]; do
  case "$1" in
    --authorize) action=authorize; key=${2:?--authorize needs a public key file}; shift ;;
    --from) from=${2:?--from needs an address}; shift ;;
    --revoke) action=revoke ;;
    *) die "unknown option $1" ;;
  esac
  shift
done

# authorized_keys without our line, into $1. A read error must not pass for "no line left" (grep 2, not 1): what follows
# replaces the file that lets the owner in.
other_keys() {
  local status=0
  (umask 077 && : > "$1")
  if [ -e "$KEYS" ] || [ -L "$KEYS" ]; then grep -v " $TAG\$" "$KEYS" > "$1" || status=$?; fi
  [ "$status" -le 1 ] || { rm -f "$1"; die "cannot read $KEYS; it is unchanged"; }
}

# Replace authorized_keys with its lines minus ours, plus $1 when given; a dated copy stays beside it.
write_keys() {
  local new="$KEYS.mini-ro.$$"
  other_keys "$new"
  if [ -n "${1:-}" ]; then printf '%s\n' "$1" >> "$new"; fi
  if [ -e "$KEYS" ]; then cp -p "$KEYS" "$HOME/.ssh/.authorized_keys.bak.$(date +%Y%m%d%H%M%S)"; fi
  mv "$new" "$KEYS"
}

if [ "$action" = revoke ]; then write_keys; log 'key removed'; exit 0; fi

if [ "$action" = authorize ]; then
  read -r type blob _ < "$key"
  [ "$type" = ssh-ed25519 ] && [[ "$blob" =~ ^[A-Za-z0-9+/=]+$ ]] || die "$key is not an ed25519 public key"
  [[ "$from" =~ ^[0-9a-fA-F.:,/]*$ ]] || die "--from takes addresses only"
  # Without the forced command an earlier line for the same key would be a full shell.
  others="$KEYS.mini-ro.$$"
  other_keys "$others"
  status=0
  grep -qF "$blob" "$others" || status=$?
  rm -f "$others"
  [ "$status" -ne 0 ] || die 'this key already has another line in authorized_keys; use a new key'
  [ "$status" -eq 1 ] || die "cannot search $KEYS"
fi

# The key's line holds these paths inside double quotes, unquoted for the login shell.
[[ "$DEST" =~ ^[A-Za-z0-9_./-]+$ ]] || die "$DEST has characters the key's line cannot hold"

mkdir -p "$DEST/versions" "$HOME/srv/var/mini-ro" "$HOME/srv/logs/mini-ro"
chmod 700 "$HOME/srv/var/mini-ro" "$HOME/srv/logs/mini-ro"
VERSION=$(mktemp -d "$DEST/versions/$(date +%Y%m%d%H%M%S).XXXXXX")
mkdir "$VERSION/shims"
for file in mini_ro.py mini-ro.sb check_mini_ro.py shims/ps shims/top shims/log; do
  mode=644; case "$file" in shims/*) mode=755 ;; esac
  install -m "$mode" "$HERE/$file" "$VERSION/$file"
done

passes() { /usr/bin/python3 -I -B "$1/check_mini_ro.py"; }
log "checking $VERSION"
if ! passes "$VERSION"; then
  rm -rf "$VERSION"
  [ -L "$DEST/current" ] || die 'the sandbox checks failed; nothing is installed'
  log 'the sandbox checks failed; checking the installed version again'
  if passes "$DEST/current"; then die 'the new version failed the sandbox checks; the installed one passes and stays'; fi
  rm "$DEST/current"
  die 'the installed version fails the sandbox checks too: switched off, the key runs nothing until an install passes'
fi

# One rename: a call sees the old version or the new one. `mv` would move into the directory the link names.
PREVIOUS=$(readlink "$DEST/current" || true)
ln -s "$VERSION" "$DEST/current.$$"
/usr/bin/python3 -I -c 'import os, sys; os.replace(sys.argv[1], sys.argv[2])' "$DEST/current.$$" "$DEST/current"
log "installed $VERSION"
# Calls still running use the version they began with, for 15 minutes at most; an hour after it was replaced it goes.
if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ]; then touch "$PREVIOUS"; fi
find "$DEST/versions" -mindepth 1 -maxdepth 1 -type d -mmin +60 ! -path "$VERSION" -exec rm -rf {} +

if [ "$action" = authorize ]; then
  # `cd` settles the version for the whole call: runner, profile and shims all come from that directory.
  write_keys "restrict,${from:+from=\"$from\",}command=\"cd $DEST/current && exec /usr/bin/python3 -I -B ./mini_ro.py\" $type $blob $TAG"
  log 'key added'
fi
