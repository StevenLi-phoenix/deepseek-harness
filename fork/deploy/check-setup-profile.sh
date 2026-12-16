#!/bin/bash
# Regression check for setup-profile.sh against an installed prefix, in throwaway DSH homes:
# a fresh home gets the owner layer and the event bundle; a pre-bundle composition copy is moved
# aside; a re-run keeps the owner's settings and extra dependencies and drops links whose package is gone;
# a home copied from another host gets its whole bundle list on the first run; a deployment layer mounts after the
# shipped bundles; fresh and migrated homes compose the same profile.
# usage: check-setup-profile.sh <installed prefix>
set -euo pipefail
PREFIX=$(cd "${1:?installed prefix}" && pwd)
SETUP="$PREFIX/fork/deploy/setup-profile.sh"
BIN="$PREFIX/node_modules/@deepseek-ai/dsh/lib/bin.js"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/setup-profile.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
fail() { echo "check-setup-profile: FAIL: $*" >&2; exit 1; }
# Compose without starting; comments name file paths, so only entries are compared.
compose() { (cd "$1" && DSH_HOME="$1" node "$BIN" event --dump-config | /usr/bin/grep -v '^#'); }

FRESH="$WORK/fresh"; mkdir -p "$FRESH"
"$SETUP" "$FRESH" "$PREFIX" >/dev/null
PATCH="$FRESH/profiles/event/cordis.patch.yml"
cmp -s "$PATCH" "$PREFIX/fork/profiles/event/cordis.patch.yml" || fail "fresh owner layer differs from the shipped template"
/usr/bin/grep -q '"@deepseek-ai/dsh-event-bundle"' "$FRESH/profiles/event/package.json" || fail "event bundle missing from the manifest"
/usr/bin/grep -q '"@deepseek-ai/dsh-headless-browser": "file:' "$FRESH/profiles/event/package.json" || fail "headless-browser is not linked in a fresh home"
# Every bundle the build ships under fork/bundles/ is one fork layer of the manifest.
LAYERS=$(find "$PREFIX/fork/bundles" -mindepth 2 -maxdepth 2 -name package.json | wc -l | tr -d ' ')
node -e 'const m=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));const want=Number(process.argv[2]);const fork=m.dsh.profile.bundles.filter(n=>!["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app"].includes(n));if(fork.length!==want)throw new Error(`expected ${want} fork bundle layers (one per fork/bundles/*), found ${fork.length}`);if(fork[0]!=="@deepseek-ai/dsh-event-bundle")throw new Error(`the skeleton must mount first, found ${fork[0]}`)' "$FRESH/profiles/event/package.json" "$LAYERS" || fail "the profile does not list the $LAYERS fork bundle layers with the skeleton first"
compose "$FRESH" > "$WORK/fresh.yml"
for id in event-bus github-sensor wechat preset-unattended; do
  /usr/bin/grep -q "^- id: $id\$" "$WORK/fresh.yml" || fail "composition lacks $id"
done
/usr/bin/grep -q "@deepseek-ai/dsh-owner-memory" "$WORK/fresh.yml" || fail "unattended preset lacks owner-memory"
/usr/bin/grep -q "@deepseek-ai/dsh-turn-taint" "$WORK/fresh.yml" || fail "unattended preset lacks turn-taint"
/usr/bin/grep -q "@deepseek-ai/dsh-tool-monitor" "$WORK/fresh.yml" || fail "unattended preset lacks tool-monitor"
/usr/bin/grep -q "@deepseek-ai/dsh-cc-bridge" "$WORK/fresh.yml" || fail "unattended preset lacks cc-bridge"
/usr/bin/grep -q "^- id: event-ingest$" "$WORK/fresh.yml" || fail "composition lacks event-ingest"
/usr/bin/grep -q "@deepseek-ai/dsh-sysmon" "$WORK/fresh.yml" || fail "composition lacks sysmon"
/usr/bin/grep -q "^- id: restart-drain\$" "$WORK/fresh.yml" || fail "composition lacks restart-drain"
/usr/bin/grep -q "^- id: nyx-device\$" "$WORK/fresh.yml" || fail "composition lacks nyx-device"
/usr/bin/grep -q "@deepseek-ai/dsh-nyx-device/cua" "$WORK/fresh.yml" || fail "nyx preset lacks the CUA provider"
/usr/bin/grep -q "@deepseek-ai/dsh-owner-memory-admin" "$WORK/fresh.yml" || fail "composition lacks owner-memory-admin"
/usr/bin/grep -q "@deepseek-ai/dsh-owner-memory/settings" "$WORK/fresh.yml" || fail "composition lacks the owner-memory settings route"
/usr/bin/grep -q "@deepseek-ai/dsh-event-console" "$WORK/fresh.yml" || fail "composition lacks event-console"
/usr/bin/grep -q "^- id: cc-admin$" "$WORK/fresh.yml" || fail "composition lacks cc-admin"
/usr/bin/grep -q "@deepseek-ai/dsh-plugin-config" "$WORK/fresh.yml" || fail "composition lacks plugin-config"
/usr/bin/grep -q "^- id: owner-relay\$" "$WORK/fresh.yml" || fail "composition lacks owner-relay"
/usr/bin/grep -q "^- id: bili\$" "$WORK/fresh.yml" || fail "composition lacks bili"
/usr/bin/grep -q "^- id: preset-bili\$" "$WORK/fresh.yml" || fail "composition lacks preset-bili"
/usr/bin/grep -q "@deepseek-ai/dsh-tool-bili" "$WORK/fresh.yml" || fail "bili preset lacks tool-bili"
/usr/bin/grep -q "@deepseek-ai/dsh-tool-up" "$WORK/fresh.yml" || fail "up preset lacks tool-up"
/usr/bin/grep -q "^- id: qq\$" "$WORK/fresh.yml" || fail "composition lacks qq"
/usr/bin/grep -q "^- id: qq-login\$" "$WORK/fresh.yml" || fail "composition lacks qq-login"
/usr/bin/grep -q "^- id: speaking-style\$" "$WORK/fresh.yml" || fail "composition lacks speaking-style"
/usr/bin/grep -q "id: speaking-style-prompt" "$WORK/fresh.yml" || fail "unattended preset lacks speaking-style-prompt"
/usr/bin/grep -q "^- id: speaking-style-settings\$" "$WORK/fresh.yml" || fail "composition lacks speaking-style-settings"
/usr/bin/grep -q "^- id: preset-qq-digest\$" "$WORK/fresh.yml" || fail "composition lacks preset-qq-digest"
/usr/bin/grep -q "^- id: preset-qqbot\$" "$WORK/fresh.yml" || fail "composition lacks preset-qqbot"
/usr/bin/grep -q "^- id: wechat-guest\$" "$WORK/fresh.yml" || fail "composition lacks wechat-guest"
/usr/bin/grep -q "^- id: preset-wechat-guest\$" "$WORK/fresh.yml" || fail "composition lacks preset-wechat-guest"
/usr/bin/grep -q "@deepseek-ai/dsh-tool-qq" "$WORK/fresh.yml" || fail "unattended preset lacks tool-qq"
/usr/bin/grep -q "^- id: integrity-watch$" "$WORK/fresh.yml" || fail "composition lacks integrity-watch"
/usr/bin/grep -q "^- id: presence$" "$WORK/fresh.yml" || fail "composition lacks presence"
/usr/bin/grep -q "^- id: wechat-settings$" "$WORK/fresh.yml" || fail "composition lacks wechat-settings"
/usr/bin/grep -q "^- id: content-guard$" "$WORK/fresh.yml" || fail "composition lacks content-guard"
/usr/bin/grep -q "^- id: content-guard-settings$" "$WORK/fresh.yml" || fail "composition lacks the content-guard settings route"
/usr/bin/grep -q "^- id: time-gap$" "$WORK/fresh.yml" || fail "composition lacks time-gap"
/usr/bin/grep -q "^- id: owner-signature$" "$WORK/fresh.yml" || fail "composition lacks owner-signature"
/usr/bin/grep -q "^- id: courses$" "$WORK/fresh.yml" || fail "composition lacks courses"
/usr/bin/grep -q "^- id: courses-settings$" "$WORK/fresh.yml" || fail "composition lacks courses-settings"
/usr/bin/grep -q "^- id: gmail$" "$WORK/fresh.yml" || fail "composition lacks gmail"
/usr/bin/grep -q "^- id: gmail-settings$" "$WORK/fresh.yml" || fail "composition lacks gmail-settings"
/usr/bin/grep -q "^- id: subagent-activity$" "$WORK/fresh.yml" || fail "composition lacks subagent-activity"

for skill in "$PREFIX"/fork/skills/*/; do
  [ -d "$skill" ] || continue
  name=$(basename "$skill")
  [ -L "$FRESH/skills/$name" ] && [ -f "$FRESH/skills/$name/SKILL.md" ] || fail "$name skill not linked into the home"
done
# The courses collector links from the build into the home, and a hand-installed copy moves aside once.
if [ -d "$PREFIX/fork/courses-collector" ]; then
  [ "$(readlink "$WORK/opt/courses-collector")" = "$PREFIX/fork/courses-collector" ] || fail "the courses collector is not linked into the home"
  HAND="$WORK/hand/.dsh"; mkdir -p "$HAND" "$WORK/hand/opt/courses-collector"; echo old >"$WORK/hand/opt/courses-collector/DAILY.md"
  "$SETUP" "$HAND" "$PREFIX" >/dev/null
  [ -L "$WORK/hand/opt/courses-collector" ] && ls -d "$WORK"/hand/opt/courses-collector.replaced-* >/dev/null 2>&1 \
    || fail "a hand-installed courses collector must move aside for the link"
fi

OLD="$WORK/old"; mkdir -p "$OLD/profiles/event"
{ echo '# fork event profile — composition layer (code-owned).'; echo '[]'; } > "$OLD/profiles/event/cordis.patch.yml"
"$SETUP" "$OLD" "$PREFIX" >/dev/null
ls "$OLD/profiles/event/cordis.patch.yml.pre-bundle."* >/dev/null 2>&1 || fail "pre-bundle copy was not moved aside"
cmp -s "$OLD/profiles/event/cordis.patch.yml" "$PREFIX/fork/profiles/event/cordis.patch.yml" || fail "migrated owner layer differs from the shipped template"
compose "$OLD" > "$WORK/old.yml"
diff -q "$WORK/fresh.yml" "$WORK/old.yml" >/dev/null || fail "fresh and migrated homes compose differently"

printf '%s\n' '- id: ui-settings-general' '  config:' '    welcomeNoticeVersion: check' >> "$PATCH"
cp "$PATCH" "$WORK/owner.yml"
node -e 'const f=process.argv[1],m=JSON.parse(require("fs").readFileSync(f));m.dependencies["extra-plugin"]="1.0.0";require("fs").writeFileSync(f,JSON.stringify(m))' "$FRESH/profiles/event/package.json"
"$SETUP" "$FRESH" "$PREFIX" >/dev/null
cmp -s "$PATCH" "$WORK/owner.yml" || fail "re-run replaced the owner layer"
/usr/bin/grep -q '"extra-plugin"' "$FRESH/profiles/event/package.json" || fail "re-run dropped an owner dependency"

# A link into the product whose package is gone (renamed since the last run) is dropped with its bundle entry.
GONE="$PREFIX/node_modules/@deepseek-ai/dsh-renamed-away"
node -e 'const f=process.argv[1],m=JSON.parse(require("fs").readFileSync(f));m.dependencies["@deepseek-ai/dsh-renamed-away"]="file:"+process.argv[2];m.dsh.profile.bundles.push("@deepseek-ai/dsh-renamed-away");require("fs").writeFileSync(f,JSON.stringify(m))' "$FRESH/profiles/event/package.json" "$GONE"
ln -s "$GONE" "$FRESH/profiles/event/node_modules/@deepseek-ai/dsh-renamed-away"
"$SETUP" "$FRESH" "$PREFIX" >/dev/null
! /usr/bin/grep -q 'dsh-renamed-away' "$FRESH/profiles/event/package.json" || fail "re-run kept a dead link or its bundle"
[ ! -L "$FRESH/profiles/event/node_modules/@deepseek-ai/dsh-renamed-away" ] || fail "re-run kept the dead symlink"
/usr/bin/grep -q '"extra-plugin"' "$FRESH/profiles/event/package.json" || fail "pruning dropped an owner dependency"

# A home copied from another host: every `file:` link points into that host's build, and the copy left the links out.
# One run must give the full bundle list again (it once kept only the non-link bundles until a second start).
MOVED="$WORK/moved/.dsh"; mkdir -p "$MOVED/profiles/event"
cp "$PREFIX/fork/profiles/event/cordis.patch.yml" "$MOVED/profiles/event/cordis.patch.yml"
node -e 'const fs=require("fs"),[from,to,prefix]=process.argv.slice(1),m=JSON.parse(fs.readFileSync(from,"utf8"));for(const[k,v]of Object.entries(m.dependencies))if(typeof v==="string"&&v.startsWith("file:"))m.dependencies[k]=v.split(prefix).join("/Users/Shared/dsh/builds.noindex/elsewhere");m.dsh.profile.bundles.push("@deepseek-ai/dsh-owner-added-bundle");fs.writeFileSync(to,JSON.stringify(m))' \
  "$FRESH/profiles/event/package.json" "$MOVED/profiles/event/package.json" "$PREFIX"
/usr/bin/grep -q '/Users/Shared/dsh/builds.noindex/elsewhere' "$MOVED/profiles/event/package.json" || fail "the moved-home fixture has no foreign links"
"$SETUP" "$MOVED" "$PREFIX" > "$WORK/moved.log"
node -e 'const fs=require("fs"),[fresh,moved]=process.argv.slice(1).map(f=>JSON.parse(fs.readFileSync(f,"utf8")).dsh.profile.bundles);const want=[...fresh,"@deepseek-ai/dsh-owner-added-bundle"];if(JSON.stringify(moved)!==JSON.stringify(want))throw new Error(`moved home bundles after one run: ${moved.length} (${moved.join(" ")}), want ${want.length}`)' \
  "$FRESH/profiles/event/package.json" "$MOVED/profiles/event/package.json" || fail "a moved home lost bundles on its first run"
/usr/bin/grep -q 'relinked to this build' "$WORK/moved.log" || fail "a moved home's dead links were not reported as relinked"
# The owner-added name stands for a bundle the plugin manager installed; this prefix has none, so it leaves before composing.
node -e 'const fs=require("fs"),f=process.argv[1],m=JSON.parse(fs.readFileSync(f,"utf8"));m.dsh.profile.bundles=m.dsh.profile.bundles.filter(n=>n!=="@deepseek-ai/dsh-owner-added-bundle");fs.writeFileSync(f,JSON.stringify(m))' "$MOVED/profiles/event/package.json"
compose "$MOVED" > "$WORK/moved.yml"
diff -q "$WORK/fresh.yml" "$WORK/moved.yml" >/dev/null || fail "a moved home composes differently from a fresh one after one run"

# A deployment layer named on the command line mounts right after the shipped bundles, ahead of owner additions.
LAYER="$WORK/layer"; mkdir -p "$LAYER"
printf '%s\n' '{"name":"@deepseek-ai/check-deployment-layer","private":true,"dsh":{"bundle":{"patch":["./cordis.patch.yml"]}}}' > "$LAYER/package.json"
printf '%s\n' '[]' > "$LAYER/cordis.patch.yml"
"$SETUP" "$MOVED" "$PREFIX" "$LAYER" >/dev/null
node -e 'const fs=require("fs"),[fresh,moved]=process.argv.slice(1).map(f=>JSON.parse(fs.readFileSync(f,"utf8")));const want=[...fresh.dsh.profile.bundles,"@deepseek-ai/check-deployment-layer"];if(JSON.stringify(moved.dsh.profile.bundles)!==JSON.stringify(want))throw new Error(`layer order: ${moved.dsh.profile.bundles.join(" ")}`);if(!String(moved.dependencies["@deepseek-ai/check-deployment-layer"]).startsWith("file:"))throw new Error("layer not linked")' \
  "$FRESH/profiles/event/package.json" "$MOVED/profiles/event/package.json" || fail "the deployment layer is not linked right after the shipped bundles"

# The GitHub identity layer: shims and credential helper link to the build, the map ships in the profile, and the
# git config names the bot; the owner's gh login is not touched by setup.
[ -L "$FRESH/bin/gh" ] && [ -L "$FRESH/bin/git-credential-github-identity" ] || fail "github identity shims missing"
cmp -s "$FRESH/profiles/event/github-identity.json" "$PREFIX/fork/profiles/event/github-identity.json" || fail "github identity map differs from the shipped one"
[ "$(/usr/bin/git config --file "$WORK/.gitconfig" credential.https://github.com.useHttpPath)" = true ] || fail "git credential config lacks useHttpPath"
/usr/bin/git config --file "$WORK/.gitconfig" --get-all credential.https://github.com.helper | /usr/bin/grep -qF "$FRESH/bin/git-credential-github-identity" || fail "git credential helper not set"
[ "$(/usr/bin/git config --file "$WORK/.gitconfig" user.name)" = 'dsh-shuangge[bot]' ] || fail "git author is not the bot"

echo "check-setup-profile: ok ($PREFIX)"
