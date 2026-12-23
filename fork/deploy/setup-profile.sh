#!/bin/bash
# Lay out the event profile in a DSH home: link the fork plugins and every fork bundle from an installed
# prefix, and create the owner's patch layer once.
# usage: setup-profile.sh <DSH_HOME> <installed prefix> [<deployment layer directory>...]
# A deployment layer is a bundle directory outside fork/bundles that one kind of host adds (the Linux container's
# overrides, fork/deploy/container/linux-overrides.mjs); it is linked and named right after the shipped bundles.
# Re-running refreshes the manifest and the links. The profile's cordis.patch.yml belongs to the owner
# (Web UI settings save there) and is never replaced; a pre-bundle copy that still holds the composition
# is moved aside once. Routing state lives in storage, not in files.
set -euo pipefail
HOME_DIR=${1:?DSH_HOME}
PREFIX=${2:?installed prefix}
HERE=$(cd "$(dirname "$0")" && pwd)
PROFILE_SRC="$HERE/../profiles/event"
BUNDLES_SRC=$(cd "$HERE/../bundles" && pwd)
PROFILE="$HOME_DIR/profiles/event"
PATCH="$PROFILE/cordis.patch.yml"
mkdir -p "$PROFILE/node_modules/@deepseek-ai"
# Before the bundle existed, setup-profile.sh copied the composition here; its first line marks that copy.
if [ -f "$PATCH" ] && head -1 "$PATCH" | /usr/bin/grep -qF '# fork event profile — composition layer (code-owned)'; then
  ASIDE="$PATCH.pre-bundle.$(date +%Y%m%d%H%M%S)"
  mv "$PATCH" "$ASIDE"
  echo "setup-profile: moved the pre-bundle composition copy to $ASIDE"
fi
if [ ! -f "$PATCH" ]; then
  cp "$PROFILE_SRC/cordis.patch.yml" "$PATCH"
  echo "setup-profile: created the owner patch layer $PATCH"
fi
node - "$PROFILE_SRC/package.json" "$PROFILE/package.json" "$PREFIX" "$BUNDLES_SRC" "${@:3}" <<'NODE'
const { readFileSync, writeFileSync, symlinkSync, rmSync, existsSync, readdirSync } = require('node:fs')
const { join, resolve } = require('node:path')
const [source, target, prefix, bundlesDir, ...layerDirs] = process.argv.slice(2)
const shipped = JSON.parse(readFileSync(source, 'utf8'))
// Keep what the owner added through the plugin manager; the shipped bundles and links always win.
const current = existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : {}
// Deployment layers mount right after the shipped bundles, ahead of anything the owner added.
const layers = layerDirs.map(dir => ({ dir: resolve(dir), name: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name }))
const bundles = [...shipped.dsh.profile.bundles, ...layers.map(layer => layer.name)]
const extraBundles = (current.dsh?.profile?.bundles ?? []).filter(name => !bundles.includes(name))
const manifest = {
  ...current,
  ...shipped,
  dependencies: { ...current.dependencies },
  dsh: { ...current.dsh, ...shipped.dsh, profile: { ...current.dsh?.profile, ...shipped.dsh.profile, bundles: [...bundles, ...extraBundles] } },
}
// A `file:` dependency whose directory no longer holds a package is dead: renamed or removed since the last run, or
// pointing into another host's build (a home copied from the mini). Drop it and its link; its bundle entry goes too
// unless this run links the name again, so a renamed bundle is not composed twice under its old name, while a bundle
// this build ships keeps its place in the list.
const dropped = []
for (const [name, spec] of Object.entries(manifest.dependencies)) {
  if (typeof spec !== 'string' || !spec.startsWith('file:') || existsSync(join(spec.slice('file:'.length), 'package.json'))) continue
  delete manifest.dependencies[name]
  rmSync(join(target, '..', 'node_modules', name), { force: true, recursive: false })
  dropped.push(name)
}
const links = []
function link(name, directory) {
  if (!existsSync(join(directory, 'package.json'))) throw new Error(`setup-profile: ${name} is not installed in ${directory}`)
  const path = join(target, '..', 'node_modules', name)
  rmSync(path, { force: true, recursive: false })
  symlinkSync(directory, path)
  manifest.dependencies[name] = `file:${directory}`
  links.push(name)
}
// The installed product resolves only its own default packages; the experimental webhook runtime, its
// GitHub adapter, and the console logger are profile plugins here, linked like the fork packages.
for (const name of ['@deepseek-ai/dsh-webhook', '@deepseek-ai/dsh-webhook-github', '@deepseek-ai/cordis-plugin-logger-console', '@deepseek-ai/dsh-event-bus', '@deepseek-ai/dsh-github-sensor',
  '@deepseek-ai/dsh-wechat', '@deepseek-ai/dsh-tool-watch', '@deepseek-ai/dsh-tool-wechat', '@deepseek-ai/dsh-tool-push', '@deepseek-ai/dsh-notify-learning', '@deepseek-ai/dsh-provider-balance', '@deepseek-ai/dsh-owner-memory', '@deepseek-ai/dsh-owner-memory-admin',
  '@deepseek-ai/dsh-event-ingest', '@deepseek-ai/dsh-tool-monitor', '@deepseek-ai/dsh-cc-bridge', '@deepseek-ai/dsh-sysmon', '@deepseek-ai/dsh-plugin-config', '@deepseek-ai/dsh-event-console', '@deepseek-ai/dsh-cc-admin', '@deepseek-ai/dsh-presence', '@deepseek-ai/dsh-wechat-settings', '@deepseek-ai/dsh-bili',
  '@deepseek-ai/dsh-voice', '@deepseek-ai/dsh-tool-voice', '@deepseek-ai/dsh-voice-call', '@deepseek-ai/dsh-tool-voice-call', '@deepseek-ai/dsh-tool-up',
  '@deepseek-ai/dsh-tool-bili', '@deepseek-ai/dsh-owner-relay', '@deepseek-ai/dsh-qq', '@deepseek-ai/dsh-qq-login', '@deepseek-ai/dsh-tool-qq', '@deepseek-ai/dsh-qqbot', '@deepseek-ai/dsh-wechat-guest',
  '@deepseek-ai/dsh-turn-taint', '@deepseek-ai/dsh-integrity-watch', '@deepseek-ai/dsh-speaking-style', '@deepseek-ai/dsh-speaking-style-settings', '@deepseek-ai/dsh-content-guard', '@deepseek-ai/dsh-time-gap', '@deepseek-ai/dsh-reasoning-loop-guard', '@deepseek-ai/dsh-owner-signature',
  '@deepseek-ai/dsh-courses', '@deepseek-ai/dsh-courses-settings', '@deepseek-ai/dsh-tool-courses',
  '@deepseek-ai/dsh-gmail', '@deepseek-ai/dsh-gmail-settings', '@deepseek-ai/dsh-tool-gmail', '@deepseek-ai/dsh-tool-job-apply', '@deepseek-ai/dsh-subagent-activity', '@deepseek-ai/dsh-web-search-searxng',
  '@deepseek-ai/dsh-restart-drain', '@deepseek-ai/dsh-nyx-device']) {
  link(name, join(prefix, 'node_modules', name))
}
// headless-browser is an upstream package the installed product does not resolve by itself, and the fork's headless-browser
// bundle and job presets mount it. Link the build's copy unless the owner installed a registry version through the plugin
// manager; a `file:` entry (this script's, or one dropped above as dead) points at a build and is refreshed.
const BROWSER = '@deepseek-ai/dsh-headless-browser'
const browserSpec = manifest.dependencies[BROWSER]
if (browserSpec === undefined || (typeof browserSpec === 'string' && browserSpec.startsWith('file:'))) link(BROWSER, join(prefix, 'node_modules', BROWSER))
// The fork bundles: one directory per layer under fork/bundles/, each declaring its own package name. The
// profile composes them in the order fork/profiles/event/package.json lists them, so every bundle directory
// must be named there, and every fork bundle named there must be linked here.
const forkBundles = readdirSync(bundlesDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(bundlesDir, entry.name, 'package.json')))
  .map(entry => ({ dir: entry.name, name: JSON.parse(readFileSync(join(bundlesDir, entry.name, 'package.json'), 'utf8')).name }))
  .sort((a, b) => a.dir.localeCompare(b.dir))
if (forkBundles.length === 0) throw new Error(`setup-profile: no fork bundles in ${bundlesDir}`)
for (const bundle of forkBundles) {
  if (!bundles.includes(bundle.name)) throw new Error(`setup-profile: ${bundle.name} (fork/bundles/${bundle.dir}) is not in the profile's bundle list ${source}`)
}
for (const bundle of forkBundles) link(bundle.name, join(bundlesDir, bundle.dir))
for (const layer of layers) link(layer.name, layer.dir)
const relinked = dropped.filter(name => links.includes(name))
const removed = dropped.filter(name => !links.includes(name))
manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => !removed.includes(name))
if (relinked.length > 0) console.log(`setup-profile: ${relinked.length} dead link(s) relinked to this build: ${relinked.join(' ')}`)
if (removed.length > 0) console.log(`setup-profile: dropped ${removed.length} dead link(s) and their bundle entries: ${removed.join(' ')}`)
writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`setup-profile: ${links.length} link(s) in ${join(target, '..')}, ${forkBundles.length} of them fork bundles, ${layers.length} deployment layer(s); ${manifest.dsh.profile.bundles.length} bundle layers`)
NODE
# Owner skills shipped with the build (fork/skills/<name>): the skill-filesystem user root <DSH_HOME>/skills
# picks them up live, so linking is enough (no restart). A plain directory left by a manual install is replaced.
if [ -d "$PREFIX/fork/skills" ]; then
  mkdir -p "$HOME_DIR/skills"
  for skill in "$PREFIX"/fork/skills/*/; do
    name=$(basename "$skill")
    [ -L "$HOME_DIR/skills/$name" ] || rm -rf "${HOME_DIR:?}/skills/${name:?}"
    ln -sfn "${skill%/}" "$HOME_DIR/skills/$name"
  done
  echo "setup-profile: linked skills from $PREFIX/fork/skills into $HOME_DIR/skills"
fi
# The courses collector shipped with the build (fork/courses-collector): the schedules read its DAILY.md and SIX-HOURLY.md at
# <home>/opt/courses-collector, and tool-courses runs it from there (collectorDir), so that path links to the build and every
# deployment brings it along. It keeps its state under DSH_HOME/data/courses. A directory installed there by hand moves aside
# once, kept for its owner.
COLLECTOR="$(dirname "$HOME_DIR")/opt/courses-collector"
if [ -d "$PREFIX/fork/courses-collector" ]; then
  mkdir -p "$(dirname "$COLLECTOR")"
  if [ -e "$COLLECTOR" ] && [ ! -L "$COLLECTOR" ]; then
    ASIDE="$COLLECTOR.replaced-$(date +%Y%m%d%H%M%S)"
    mv "$COLLECTOR" "$ASIDE"
    echo "setup-profile: moved the hand-installed courses collector to $ASIDE"
  fi
  ln -sfn "$PREFIX/fork/courses-collector" "$COLLECTOR"
  echo "setup-profile: linked the courses collector $COLLECTOR -> $PREFIX/fork/courses-collector"
fi
# `service-ops` on the agent's PATH ($HOME_DIR/bin): the service-code skill's client for the mini's service-ops unit.
if [ -f "$PREFIX/fork/skills/service-code/service-ops" ]; then
  mkdir -p "$HOME_DIR/bin"
  ln -sfn "$PREFIX/fork/skills/service-code/service-ops" "$HOME_DIR/bin/service-ops"
fi
# `mini-ro` beside it: read-only commands on the mini (fork/deploy/mini-ro).
if [ -f "$PREFIX/fork/skills/service-code/mini-ro" ]; then
  mkdir -p "$HOME_DIR/bin"
  ln -sfn "$PREFIX/fork/skills/service-code/mini-ro" "$HOME_DIR/bin/mini-ro"
fi
# GitHub identity per profile (fork/deploy/github-identity.py): `gh` on PATH and git's github.com credential helper
# resolve who acts on each repository from the profile's github-identity.json, which ships with the build and is
# refreshed here. The owner's gh login stays in place and serves every repository the map leaves to the owner;
# a profile without the file acts as the owner everywhere. The service's git config names the bot as author.
IDENTITY="$PREFIX/fork/deploy/github-identity.py"
if [ -f "$IDENTITY" ]; then
  mkdir -p "$HOME_DIR/bin"
  for name in github-identity.py gh git-credential-github-identity; do ln -sfn "$IDENTITY" "$HOME_DIR/bin/$name"; done
  cp "$PROFILE_SRC/github-identity.json" "$PROFILE/github-identity.json"
  GITCONFIG="$(dirname "$HOME_DIR")/.gitconfig"
  HELPER_KEY=credential.https://github.com.helper
  /usr/bin/git config --file "$GITCONFIG" --unset-all "$HELPER_KEY" || true
  /usr/bin/git config --file "$GITCONFIG" --add "$HELPER_KEY" ''
  /usr/bin/git config --file "$GITCONFIG" --add "$HELPER_KEY" "$HOME_DIR/bin/git-credential-github-identity"
  /usr/bin/git config --file "$GITCONFIG" credential.https://github.com.useHttpPath true
  /usr/bin/git config --file "$GITCONFIG" user.name 'dsh-shuangge[bot]'
  /usr/bin/git config --file "$GITCONFIG" user.email '346633139+dsh-shuangge[bot]@users.noreply.github.com'
  echo "setup-profile: github identity map and gh/git credential helpers in $HOME_DIR/bin, git config $GITCONFIG"
fi
