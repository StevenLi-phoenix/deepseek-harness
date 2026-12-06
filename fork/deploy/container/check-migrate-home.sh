#!/bin/bash
# Offline regression check of migrate-home.py and chromium-secrets.cjs in throwaway directories (no ssh, no docker): a
# full copy leaves out the Chromium locks and caches, the macOS programs in bin and virtualenvs, and keeps the profile
# data, the agent's scripts, the course repository, the collector and the ledgers; a copy over an earlier one sends only
# the missing and different entries, deletes the extra ones, and then compares equal; `remove` never follows a link out
# of the root; the re-encryption turns macOS mock-keychain values into Linux ones once, keeps the journal, and `verify`
# accepts the re-encrypted databases. Needs python3, tar, and node with node:sqlite (22.13+).
# usage: check-migrate-home.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
HELPER="$HERE/migrate-home.py"
CONVERTER="$HERE/chromium-secrets.cjs"
BOOT=$(sed -n "s/^BOOT='\(.*\)'\$/\1/p" "$HERE/migrate-home.sh")
[ -n "$BOOT" ] || { echo "check-migrate-home: FAIL: no BOOT line in migrate-home.sh" >&2; exit 1; }
WORK=$(mktemp -d "${TMPDIR:-/tmp}/check-migrate-home.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
fail() { echo "check-migrate-home: FAIL: $*" >&2; exit 1; }
U=$(id -u); G=$(id -g)
with_data() { printf '%s\n' "$(wc -c < "$HELPER" | tr -d ' ')"; cat "$HELPER" "$1"; }
helper() { python3 "$HELPER" "$@" 2>>"$WORK/helper.log"; }
manifests() {
  helper manifest --root "$SRC" --select > "$WORK/source.jsonl"
  helper manifest --root "$DEST" > "$WORK/dest.jsonl"
}

SRC="$WORK/src"; DEST="$WORK/dest"; mkdir -p "$DEST"
P="$SRC/.dsh/data/headless-browser/profile"
mkdir -p "$P/Default/Cache/Cache_Data" "$P/Default/Code Cache/js" "$P/Default/Local Storage/leveldb" "$P/Default/IndexedDB/x" \
  "$P/Default/Service Worker/CacheStorage" "$P/ShaderCache" "$P/Crashpad" "$SRC/work/a" "$SRC/work/node_modules/m" "$SRC/.dsh/run"
for f in "$P/Default/Cache/Cache_Data/f" "$P/Default/Code Cache/js/f" "$P/ShaderCache/f" "$P/Crashpad/f" "$P/Default/Local Storage/leveldb/000003.log" \
  "$P/Default/IndexedDB/x/f" "$P/Default/Service Worker/CacheStorage/f" "$P/Default/Preferences" "$P/Local State" "$SRC/work/a/keep" \
  "$SRC/work/a/change" "$SRC/work/a/drop" "$SRC/work/node_modules/m/f" "$SRC/.dsh/run/pid" "$SRC/.dsh/settings.json"; do
  echo "$f" > "$f"
done
ln -s otherhost-123 "$P/SingletonLock"; ln -s 42 "$P/SingletonCookie"; ln -s /tmp/x/SingletonSocket "$P/SingletonSocket"
# The agent's scripts, a course repository with its virtualenv, the collector beside the local models, and the ledgers.
mkdir -p "$SRC/bin" "$SRC/Codes/course/.venv-tch/lib" "$SRC/opt/courses-collector" "$SRC/opt/models" "$SRC/logs/dsh-sync-conflict"
for f in "$SRC/bin/claude-dsh" "$SRC/bin/agent-script" "$SRC/bin/macmon" "$SRC/Codes/course/notes.md" "$SRC/Codes/course/.venv-tch/pyvenv.cfg" \
  "$SRC/Codes/course/.venv-tch/lib/f" "$SRC/opt/courses-collector/run.py" "$SRC/opt/models/weights" "$SRC/logs/repair-queue.md" \
  "$SRC/logs/.self-improve-triage.json" "$SRC/logs/dsh-sync-conflict/a.txt" "$SRC/logs/repair-queue-done.archive-1.md" "$SRC/logs/stdout.log"; do
  echo "$f" > "$f"
done
ln -s /Applications/Godot.app/Contents/MacOS/Godot "$SRC/bin/godot"

# A full copy.
helper stream --home "$SRC" --uid "$U" --gid "$G" | tar -x -f - -C "$DEST"
manifests
helper compare "$WORK/source.jsonl" "$WORK/dest.jsonl" --uid "$U" --gid "$G" > "$WORK/compare.txt" || fail "a full copy does not compare equal: $(cat "$WORK/compare.txt")"
D="$DEST/.dsh/data/headless-browser/profile"
for gone in SingletonLock SingletonCookie SingletonSocket ShaderCache Crashpad Default/Cache "Default/Code Cache"; do
  [ ! -e "$D/$gone" ] && [ ! -L "$D/$gone" ] || fail "the copy holds $gone"
done
for kept in "Local State" Default/Preferences "Default/Local Storage/leveldb/000003.log" Default/IndexedDB/x/f "Default/Service Worker/CacheStorage/f"; do
  [ -f "$D/$kept" ] || fail "the copy lacks $kept"
done
[ ! -e "$DEST/work/node_modules" ] && [ ! -e "$DEST/.dsh/run" ] || fail "the copy holds node_modules or .dsh/run"
for gone in bin/macmon bin/godot Codes/course/.venv-tch opt/models logs/stdout.log; do
  [ ! -e "$DEST/$gone" ] && [ ! -L "$DEST/$gone" ] || fail "the copy holds $gone"
done
for kept in bin/claude-dsh bin/agent-script Codes/course/notes.md opt/courses-collector/run.py logs/repair-queue.md \
  logs/.self-improve-triage.json logs/dsh-sync-conflict/a.txt logs/repair-queue-done.archive-1.md; do
  [ -f "$DEST/$kept" ] || fail "the copy lacks $kept"
done

# A copy over the earlier one: the source changed, and a run on the destination left files behind.
echo new > "$SRC/work/a/new"; echo changed >> "$SRC/work/a/change"; rm "$SRC/work/a/drop"; chmod 600 "$SRC/work/a/keep"
rm "$SRC/.dsh/settings.json"; mkdir "$SRC/.dsh/settings.json"; echo inner > "$SRC/.dsh/settings.json/inner"
mkdir -p "$D/Default/Cache/x" "$DEST/work/a/extra-dir/deep" "$DEST/.dsh/profiles/event/node_modules"
echo junk > "$D/Default/Cache/x/f"; echo junk > "$DEST/work/a/extra-dir/deep/f"; echo junk > "$DEST/work/a/extra"
SRC_BEFORE=$(helper manifest --root "$SRC")
manifests
helper compare "$WORK/source.jsonl" "$WORK/dest.jsonl" --uid "$U" --gid "$G" --allow-changes --plan "$WORK" > "$WORK/plan.txt"
/usr/bin/grep -q '^plan: remove 8 destination entries (with what is below them), then transfer 5 entries (4 files' "$WORK/plan.txt" \
  || fail "unexpected plan: $(/usr/bin/grep '^plan' "$WORK/plan.txt")"
with_data "$WORK/remove" | python3 -c "$BOOT" remove --root "$DEST" 2>>"$WORK/helper.log"
with_data "$WORK/transfer" | python3 -c "$BOOT" stream --home "$SRC" --uid "$U" --gid "$G" --paths-on-stdin 2>>"$WORK/helper.log" | tar -x -f - -C "$DEST"
manifests
helper compare "$WORK/source.jsonl" "$WORK/dest.jsonl" --uid "$U" --gid "$G" > "$WORK/compare.txt" || fail "the delta copy does not compare equal: $(cat "$WORK/compare.txt")"
[ "$(helper manifest --root "$SRC")" = "$SRC_BEFORE" ] || fail "the source changed"

# remove: never through a link, never out of the root.
mkdir -p "$WORK/outside"; echo victim > "$WORK/outside/victim"; ln -s "$WORK/outside" "$DEST/work/link"
printf 'work/link/victim\0../outside/victim\0/etc/passwd' > "$WORK/bad"
if with_data "$WORK/bad" | python3 -c "$BOOT" remove --root "$DEST" 2>>"$WORK/helper.log"; then fail "remove accepted a path out of the root"; fi
[ -f "$WORK/outside/victim" ] || fail "remove deleted a file outside the root"
rm "$DEST/work/link"

# Re-encryption: a macOS mock-keychain cookie and password become Linux ones; the journal stays; a second run converts nothing.
mkdir -p "$DEST/.dsh/data/headless-browser/profile/Default"
node - "$D/Default" <<'NODE'
const { createCipheriv, createHash, pbkdf2Sync } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { writeFileSync } = require('node:fs')
const dir = process.argv[2]
const mac = (plain) => { const c = createCipheriv('aes-128-cbc', pbkdf2Sync('mock_password', 'saltysalt', 1003, 16, 'sha1'), Buffer.alloc(16, 0x20)); return Buffer.concat([Buffer.from('v10'), c.update(plain), c.final()]) }
const cookies = new DatabaseSync(`${dir}/Cookies`)
cookies.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)')
cookies.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?)').run('.example.com', 'sid', '', mac(Buffer.concat([createHash('sha256').update('.example.com').digest(), Buffer.from('cookie-value')])))
cookies.close()
writeFileSync(`${dir}/Cookies-journal`, '')
const logins = new DatabaseSync(`${dir}/Login Data`)
logins.exec('CREATE TABLE logins (origin_url TEXT, password_value BLOB, note TEXT)')
logins.prepare('INSERT INTO logins VALUES (?, ?, ?)').run('https://example.com', mac(Buffer.from('pass-word')), 'v10 is plain text here')
logins.close()
NODE
CONV="$WORK/conv"; mkdir -p "$CONV/.dsh/data/headless-browser" "$WORK/raw/.dsh/data/headless-browser"
cp -R "$D" "$CONV/.dsh/data/headless-browser/profile"; cp -R "$D" "$WORK/raw/.dsh/data/headless-browser/profile"
node "$CONVERTER" --root "$CONV" > "$WORK/convert.txt" || fail "the re-encryption failed: $(cat "$WORK/convert.txt")"
/usr/bin/grep -q '2 value(s) re-encrypted, 0 already Linux, 1 unreadable' "$WORK/convert.txt" || fail "unexpected re-encryption: $(tail -1 "$WORK/convert.txt")"
node - "$CONV/.dsh/data/headless-browser/profile/Default" <<'NODE' || fail "the re-encrypted values do not decrypt with the Linux key"
const { createDecipheriv, createHash, pbkdf2Sync } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const dir = process.argv[2]
const linux = (value) => { const d = createDecipheriv('aes-128-cbc', pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1'), Buffer.alloc(16, 0x20)); return Buffer.concat([d.update(Buffer.from(value).subarray(3)), d.final()]) }
const cookie = linux(new DatabaseSync(`${dir}/Cookies`).prepare('SELECT encrypted_value FROM cookies').get().encrypted_value)
if (!cookie.subarray(0, 32).equals(createHash('sha256').update('.example.com').digest()) || cookie.subarray(32).toString() !== 'cookie-value') process.exit(1)
const login = new DatabaseSync(`${dir}/Login Data`).prepare('SELECT password_value, note FROM logins').get()
if (linux(login.password_value).toString() !== 'pass-word' || login.note !== 'v10 is plain text here') process.exit(1)
NODE
[ -f "$CONV/.dsh/data/headless-browser/profile/Default/Cookies-journal" ] || fail "the re-encryption deleted the Cookies journal"
node "$CONVERTER" --root "$CONV" | /usr/bin/grep -q '0 value(s) re-encrypted, 2 already Linux' || fail "a second re-encryption changed values"
helper manifest --root "$WORK/raw" > "$WORK/before.jsonl"
helper manifest --root "$CONV" > "$WORK/after.jsonl"
helper compare "$WORK/before.jsonl" "$WORK/after.jsonl" --uid "$U" --gid "$G" > /dev/null && fail "strict compare accepted the re-encrypted databases"
helper compare "$WORK/before.jsonl" "$WORK/after.jsonl" --uid "$U" --gid "$G" --reencrypted-ok > "$WORK/compare.txt" || fail "verify refused the re-encrypted databases: $(cat "$WORK/compare.txt")"

echo "check-migrate-home: ok"
