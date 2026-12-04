#!/usr/bin/env node
// Warns when the owner's profile patch shadows a fork bundle's config. A patch row replaces the whole config of the row it
// targets (docs/architecture.md), so a bundle value the owner's row leaves out or sets differently never reaches the
// running service: the bundle's 20-tab cap sat behind the owner's `maxTabs: 12` for a night of stalled application
// lanes (2026-12-04), and the subagent row dropped `rootNames` the same way (2026-12-02). Report only: an owner value can
// be meant, so this prints each shadowed key with both values and exits 0; 2 = usage or parse error.
//   usage: check-profile-shadow.mjs [owner-patch] [bundles-dir]
//          defaults: ~/.dsh/profiles/event/cordis.patch.yml and fork/bundles beside this script
//          check-profile-shadow.mjs --self-test
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
// yaml is a dependency of the settings package, so it resolves from there after `pnpm install`.
const { parse } = createRequire(join(ROOT, 'packages/settings/settings/package.json'))('yaml')
const JS_TAG = [{ tag: 'tag:yaml.org,2002:js', resolve: value => `!!js ${value}` }]

/**
 * Parse one patch file into its top-level entries.
 * @param {string} text - the YAML text.
 * @returns {object[]} the entries, empty for an empty file.
 */
function entries(text) {
  const doc = parse(text, { customTags: JS_TAG })
  return Array.isArray(doc) ? doc : []
}

/**
 * Collect the config each bundle sets per row id: inserted rows and id-targeted overrides, later layers winning.
 * @param {Array<{file: string, text: string}>} bundles - bundle patch files in mount order.
 * @returns {Map<string, {file: string, config: object}>} row id to the bundle's config.
 */
export function bundleConfigs(bundles) {
  const rows = new Map()
  const take = (row, file) => {
    if (row && typeof row.id === 'string' && row.config && typeof row.config === 'object') rows.set(row.id, { file, config: row.config })
  }
  for (const { file, text } of bundles) {
    for (const entry of entries(text)) {
      if (Array.isArray(entry?.insert)) entry.insert.forEach(row => take(row, file))
      else take(entry, file)
    }
  }
  return rows
}

/**
 * Every bundle key an owner row drops or sets to another value.
 * @param {string} ownerText - the owner's profile patch.
 * @param {Map<string, {file: string, config: object}>} bundles - from {@link bundleConfigs}.
 * @returns {Array<{id: string, file: string, key: string, bundle: unknown, owner: unknown}>} shadowed keys; owner is
 *   undefined when the owner's row leaves the key out.
 */
export function shadowedKeys(ownerText, bundles) {
  const found = []
  for (const entry of entries(ownerText)) {
    if (typeof entry?.id !== 'string' || !entry.config || typeof entry.config !== 'object') continue
    const bundle = bundles.get(entry.id)
    if (bundle === undefined) continue
    for (const [key, value] of Object.entries(bundle.config)) {
      if (!isDeepStrictEqual(entry.config[key], value)) found.push({ id: entry.id, file: bundle.file, key, bundle: value, owner: entry.config[key] })
    }
  }
  return found
}

/**
 * Read the fork bundle patches in directory order (the event README lists the mount order; ties do not matter here
 * because two bundles setting the same row's config would already conflict at boot).
 * @param {string} dir - fork/bundles.
 * @returns {Array<{file: string, text: string}>} the bundle patch files.
 */
function readBundles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(join(dir, d.name, 'cordis.patch.yml')))
    .map(d => ({ file: `fork/bundles/${d.name}/cordis.patch.yml`, text: readFileSync(join(dir, d.name, 'cordis.patch.yml'), 'utf8') }))
}

/** Short, single-line rendering of a config value. */
function show(value) {
  if (value === undefined) return '(left out)'
  const text = JSON.stringify(value)
  return text.length > 80 ? `${text.slice(0, 77)}...` : text
}

function selfTest() {
  const bundles = bundleConfigs([{ file: 'b.yml', text: '- insert:\n    - id: hb\n      config:\n        maxTabs: 20\n        screenReads: false\n- id: sub\n  config:\n    rootNames: [lead]\n' }])
  const found = shadowedKeys('- id: hb\n  config:\n    maxTabs: 12\n    screenReads: false\n- id: sub\n  config:\n    other: 1\n- id: mine\n  config:\n    x: !!js "1"\n', bundles)
  const want = [['hb', 'maxTabs', 20, 12], ['sub', 'rootNames', ['lead'], undefined]]
  const got = found.map(f => [f.id, f.key, f.bundle, f.owner])
  if (!isDeepStrictEqual(got, want)) {
    console.error(`check-profile-shadow self-test failed: ${JSON.stringify(got)}`)
    process.exit(1)
  }
  console.log('check-profile-shadow: self-test ok')
}

function main(argv) {
  if (argv[0] === '--self-test') return selfTest()
  const ownerPath = argv[0] ?? join(homedir(), '.dsh/profiles/event/cordis.patch.yml')
  const bundleDir = argv[1] ?? join(ROOT, 'fork/bundles')
  if (!existsSync(ownerPath)) {
    console.log(`check-profile-shadow: no owner patch at ${ownerPath}; nothing to compare`)
    return
  }
  let found
  try {
    found = shadowedKeys(readFileSync(ownerPath, 'utf8'), bundleConfigs(readBundles(bundleDir)))
  } catch (error) {
    console.error(`check-profile-shadow: ${error.message}`)
    process.exit(2)
  }
  if (found.length === 0) {
    console.log('check-profile-shadow: the owner patch shadows no fork bundle value')
    return
  }
  console.log(`check-profile-shadow: WARNING ${found.length} fork bundle value(s) do not reach the service, because the owner's row replaces that config:`)
  for (const f of found) console.log(`  ${f.id}.${f.key}: bundle ${show(f.bundle)} (${f.file}), owner ${show(f.owner)}`)
  console.log('  Restate the bundle value in the owner row, or keep the owner value on purpose with a comment saying why.')
}

main(process.argv.slice(2))
