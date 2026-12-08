// Apply the workspace patches that the running service needs to a prefix installed from packed tarballs, and check them.
// usage: node apply-runtime-patches.mjs <prefix>          apply, then check
//        node apply-runtime-patches.mjs --check <prefix>  check only
// install-app.sh installs the packed build with `npm install`, which downloads third-party packages again, so the
// `patchedDependencies` of pnpm-workspace.yaml (applied only by a workspace install) never reach the prefix. This lists
// the patches the service runs on, applies each one to every installed copy of its package, and fails when the pinned
// version moved, no copy is installed, or the patch does not apply: a build without them must not be installed.
//
// Which `patchedDependencies` are runtime ones (decided 2026-12-08):
// - playwright-core: yes. headless-browser `cdpStealth` needs it; without it the option fails every browser launch.
// - @earendil-works/pi-ai: no. It replays Gemini thought signatures over Chat Completions; no profile or bundle of the
//   fork names a Gemini endpoint, and the patch is qualified against 1.8.0 only while npm resolves ^1.8.0.
// - node-pty: no. It adds the Desktop embedded runtime's spawn-helper lookup and Windows worker cleanup; on Linux and
//   macOS the lookup falls through to the stock path.
// - the rest (@botiverse/oar, @electron/osx-sign, @fortune-sheet/*, @yao-pkg/pkg, app-builder-lib, exceljs, lexical,
//   mdast-util-gfm-autolink-literal, micromark-extension-gfm-autolink-literal): bundled into the client or build-host
//   tools; the packed tarballs already carry their output.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// The check is the plugin's own: the same function and marker its `cdpStealth` launch runs.
import { setCdpStealth } from '../../packages/browser-use/headless-browser/src/cdp-stealth.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** The patches the service runs on, by installed package and the package that must see them. */
export const RUNTIME_PATCHES = [
  { name: 'playwright-core', version: '1.63.0-alpha-2026-08-31', consumer: '@deepseek-ai/dsh-headless-browser' },
]

const patchFile = ({ name, version }) => join(ROOT, 'patches', `${name.replace('/', '__')}@${version}.patch`)

/** Every installed copy of one package under a node_modules directory, nested ones included. */
export function copiesOf(nodeModules, name, found = []) {
  if (!existsSync(nodeModules)) return found
  for (const entry of readdirSync(nodeModules)) {
    if (entry.startsWith('.')) continue
    const dirs = entry.startsWith('@') ? readdirSync(join(nodeModules, entry)).map(inner => join(nodeModules, entry, inner)) : [join(nodeModules, entry)]
    for (const dir of dirs) {
      if (!statSync(dir).isDirectory()) continue
      if (dir.endsWith(`/${name}`) && existsSync(join(dir, 'package.json'))) found.push(dir)
      copiesOf(join(dir, 'node_modules'), name, found)
    }
  }
  return found
}

const versionOf = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version

/** Fail unless the version the patch was made for is the version the workspace pins. */
function assertPinned(patch) {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'packages/browser-use/headless-browser/package.json'), 'utf8'))
  const pinned = manifest.dependencies?.[patch.name]
  if (pinned !== patch.version) {
    throw new Error(`${patch.name} is pinned to ${String(pinned)} but its runtime patch is for ${patch.version}: rebase patches/${patch.name}@*.patch onto the new version and update RUNTIME_PATCHES`)
  }
  if (!existsSync(patchFile(patch))) throw new Error(`missing ${patchFile(patch)}`)
}

function apply(prefix, patch) {
  assertPinned(patch)
  const copies = copiesOf(join(prefix, 'node_modules'), patch.name).filter(dir => versionOf(dir) === patch.version)
  if (copies.length === 0) throw new Error(`no ${patch.name}@${patch.version} is installed in ${prefix}; the patch has nothing to apply to`)
  for (const dir of copies) {
    try {
      execFileSync('git', ['apply', '--check', patchFile(patch)], { cwd: dir, stdio: 'pipe' })
      execFileSync('git', ['apply', patchFile(patch)], { cwd: dir, stdio: 'pipe' })
    } catch (error) {
      throw new Error(`patches/${patch.name}@${patch.version}.patch does not apply to ${dir}: ${String(error.stderr ?? error.message).trim()}`)
    }
    console.log(`apply-runtime-patches: patched ${dir}`)
  }
}

async function check(prefix, patch) {
  const consumerManifest = join(prefix, 'node_modules', patch.consumer, 'package.json')
  if (!existsSync(consumerManifest)) throw new Error(`${patch.consumer} is not installed in ${prefix}`)
  // Resolve as the plugin does at run time: from its own package directory.
  const resolved = createRequire(consumerManifest).resolve(`${patch.name}/lib/coreBundle`)
  const dir = dirname(dirname(resolved))
  if (versionOf(dir) !== patch.version) throw new Error(`${patch.consumer} resolves ${patch.name}@${versionOf(dir)}, not ${patch.version}`)
  // The plugin's cdpStealth check, on the bundle it would load.
  await setCdpStealth(true, { env: {}, readBundle: async () => readFileSync(resolved, 'utf8') })
  for (const copy of copiesOf(join(prefix, 'node_modules'), patch.name).filter(entry => versionOf(entry) === patch.version)) {
    await setCdpStealth(true, { env: {}, readBundle: async () => readFileSync(join(copy, 'lib/coreBundle.js'), 'utf8') })
  }
  console.log(`apply-runtime-patches: ${patch.consumer} loads the patched ${patch.name}@${patch.version} (${dir})`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const checkOnly = args[0] === '--check'
  const prefix = checkOnly ? args[1] : args[0]
  if (prefix === undefined) throw new Error('usage: apply-runtime-patches.mjs [--check] <prefix>')
  for (const patch of RUNTIME_PATCHES) {
    if (!checkOnly) apply(resolve(prefix), patch)
    await check(resolve(prefix), patch)
  }
}
