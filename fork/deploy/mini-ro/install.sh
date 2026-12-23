#!/usr/bin/env bash
# Install or update mini-ro on the mini, as the owner's account, from this directory of a checkout (RUNBOOK "Read-only
# commands on the mini"). It copies the sandbox profile, the runner and the shims to ~/srv/opt/mini-ro, which the
# sandbox can read and nobody it runs can write, and runs the sandbox checks against the installed copy.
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

# Replace authorized_keys with its lines minus ours, plus $1 when given; a dated copy stays beside it.
write_keys() {
  local new="$KEYS.mini-ro.$$"
  touch "$KEYS"
  cp -p "$KEYS" "$HOME/.ssh/.authorized_keys.bak.$(date +%Y%m%d%H%M%S)"
  { grep -v " $TAG\$" "$KEYS" || true; if [ -n "${1:-}" ]; then printf '%s\n' "$1"; fi; } > "$new"
  chmod 600 "$new"
  mv "$new" "$KEYS"
}

if [ "$action" = revoke ]; then write_keys; log 'key removed'; exit 0; fi

if [ "$action" = authorize ]; then
  read -r type blob _ < "$key"
  [ "$type" = ssh-ed25519 ] && [[ "$blob" =~ ^[A-Za-z0-9+/=]+$ ]] || die "$key is not an ed25519 public key"
  [[ "$from" =~ ^[0-9a-fA-F.:,/]*$ ]] || die "--from takes addresses only"
  # Without the forced command an earlier line for the same key would be a full shell.
  if grep -v " $TAG\$" "$KEYS" 2>/dev/null | grep -qF "$blob"; then die 'this key already has another line in authorized_keys; use a new key'; fi
fi

mkdir -p "$DEST/shims" "$HOME/srv/var/mini-ro" "$HOME/srv/logs/mini-ro"
chmod 700 "$HOME/srv/var/mini-ro" "$HOME/srv/logs/mini-ro"
for file in mini_ro.py mini-ro.sb check_mini_ro.py shims/ps shims/top shims/log; do
  mode=644; case "$file" in shims/*) mode=755 ;; esac
  install -m "$mode" "$HERE/$file" "$DEST/$file.new"
  mv "$DEST/$file.new" "$DEST/$file"
done
log "files in $DEST"
# A macOS update can change what the sandbox enforces: a failing check leaves the key out.
/usr/bin/python3 -I "$DEST/check_mini_ro.py" || die 'the sandbox checks failed; no key was added'

if [ "$action" = authorize ]; then
  write_keys "restrict,${from:+from=\"$from\",}command=\"/usr/bin/python3 -I $DEST/mini_ro.py\" $type $blob $TAG"
  log 'key added'
fi
