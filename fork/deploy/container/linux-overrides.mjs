#!/usr/bin/env node
// The Linux container host's profile overrides (linux-overrides.yml beside this script; fork/deploy/RUNBOOK.md, "Linux
// container host"). A patch row's `config` replaces the whole config of the row below it, so the overrides reach the
// running service in two places:
//   layer <composed.yml> <out-dir>   At image build: write the deployment layer bundle @deepseek-ai/linux-container. Each
//                                    row is the composed row of `dsh event --dump-default-config` with the override keys
//                                    merged in; setup-profile.sh mounts it right after the shipped bundles, below the
//                                    owner's patch, so a Web UI save still lands in the owner's patch and wins.
//   owner <owner patch> <state file> At container start: merge the override keys into the owner's rows of the same id
//                                    (other keys and comments stay), once per version of the overrides; the state file
//                                    records the version, so a key the owner changes later keeps the owner's value.
//   verify <composed.yml>            Exit 1 unless the composition (`--dump-config`) carries every override value.
//   --self-test                      Run the merge rules on fixtures.
// Options: --overrides <file> (default: linux-overrides.yml beside this script), --prefix <installed prefix> (where `yaml`
// resolves; default: this checkout). Output names rows and keys, never values.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const LAYER_NAME = '@deepseek-ai/linux-container'

/** A `!!js` expression, kept as its source text. */
class JsExpr {
  constructor(source) { this.source = source }
}

const JS_TAG = {
  tag: 'tag:yaml.org,2002:js',
  identify: value => value instanceof JsExpr,
  resolve: source => new JsExpr(source),
  stringify: item => item.value.source,
}

function log(message) {
  process.stdout.write(`linux-overrides: ${message}\n`)
}

/**
 * Load the `yaml` package of an installed prefix or of this checkout.
 * @param {string | undefined} prefix - installed prefix.
 * @returns {typeof import('yaml')} the module.
 */
function loadYaml(prefix) {
  const anchors = [prefix && join(prefix, 'package.json'), join(HERE, '../../../packages/settings/settings/package.json')]
  for (const anchor of anchors) {
    if (!anchor || !existsSync(anchor)) continue
    try {
      return createRequire(anchor)('yaml')
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
    }
  }
  throw new Error(`linux-overrides: no yaml package next to ${anchors.filter(Boolean).join(' or ')}`)
}

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof JsExpr)
}

/**
 * Merge override keys into a config: objects merge key by key, anything else replaces, `null` removes the key.
 * @param {unknown} base - the config below.
 * @param {object} over - the override keys.
 * @returns {object} a new config.
 */
export function mergeConfig(base, over) {
  const out = isPlain(base) ? { ...base } : {}
  for (const [key, value] of Object.entries(over)) {
    if (value === null) delete out[key]
    else if (isPlain(value)) out[key] = mergeConfig(out[key], value)
    else out[key] = value
  }
  return out
}

/** Every key path an override sets or removes, with its value (`null`: remove). */
function leaves(over, path = []) {
  return Object.entries(over).flatMap(([key, value]) => isPlain(value) ? leaves(value, [...path, key]) : [[[...path, key], value]])
}

function readOverrides(yaml, file) {
  const text = readFileSync(file, 'utf8')
  const rows = yaml.parse(text, { customTags: [JS_TAG] })
  if (!Array.isArray(rows)) throw new Error(`linux-overrides: ${file} must be a list of rows`)
  for (const row of rows) {
    if (!isPlain(row) || typeof row.id !== 'string') throw new Error(`linux-overrides: every row of ${file} needs an id`)
    if (row.config !== undefined && !isPlain(row.config)) throw new Error(`linux-overrides: the config of ${row.id} in ${file} must be a map`)
  }
  return { rows, digest: createHash('sha256').update(text).digest('hex').slice(0, 16) }
}

/** The row with this id in a composed entry list, groups included. */
function findRow(entries, id) {
  for (const entry of entries) {
    if (!isPlain(entry)) continue
    if (entry.id === id) return entry
    if (entry.group && Array.isArray(entry.config)) {
      const inner = findRow(entry.config, id)
      if (inner !== undefined) return inner
    }
  }
  return undefined
}

/**
 * The deployment layer's rows: each override row's composed row with the override keys merged in.
 * @param {object[]} composed - the composed entry list.
 * @param {object[]} overrides - the override rows.
 * @returns {object[]} patch rows.
 */
export function layerRows(composed, overrides) {
  return overrides.map((over) => {
    const target = findRow(composed, over.id)
    if (target === undefined) throw new Error(`linux-overrides: the composition has no row ${over.id}; a bundle renamed or dropped it`)
    const row = { id: over.id }
    for (const [key, value] of Object.entries(over)) {
      if (key === 'id') continue
      row[key] = key === 'config' ? mergeConfig(target.config, value) : value
    }
    return row
  })
}

function layer(yaml, composedFile, outDir, overrides) {
  const composed = yaml.parse(readFileSync(composedFile, 'utf8'), { customTags: [JS_TAG] })
  if (!Array.isArray(composed)) throw new Error(`linux-overrides: ${composedFile} is not an entry list`)
  const rows = layerRows(composed, overrides.rows)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'package.json'), `${JSON.stringify({
    name: LAYER_NAME,
    version: '1.0.0',
    private: true,
    description: `Deployment layer of the Linux container host, generated from linux-overrides.yml (version ${overrides.digest}).`,
    dsh: { bundle: { patch: ['./cordis.patch.yml'] } },
  }, null, 2)}\n`)
  const header = '# Generated by fork/deploy/container/linux-overrides.mjs at image build from linux-overrides.yml (version '
    + `${overrides.digest}): each row is the composed row with the Linux container's keys merged in. Do not edit.\n`
  writeFileSync(join(outDir, 'cordis.patch.yml'), header + yaml.stringify(rows, { customTags: [JS_TAG], lineWidth: 0 }))
  log(`wrote ${LAYER_NAME} to ${outDir}: ${rows.map(row => row.id).join(', ')}`)
}

/**
 * Merge the override keys into the owner's rows of a patch document.
 * @param {typeof import('yaml')} yaml - the yaml module.
 * @param {string} text - the owner's patch.
 * @param {object[]} overrides - the override rows.
 * @returns {{ text: string, changes: string[] }} the new text and one `id.key` line per change.
 */
export function mergeOwner(yaml, text, overrides) {
  const doc = yaml.parseDocument(text, { customTags: [JS_TAG] })
  if (doc.errors.length > 0) throw new Error(`linux-overrides: the owner patch does not parse: ${doc.errors[0].message}`)
  if (doc.contents === null) return { text, changes: [] }
  if (!yaml.isSeq(doc.contents)) throw new Error('linux-overrides: the owner patch must be a YAML list')
  const rows = doc.contents.items.filter(item => yaml.isMap(item))
  const changes = []
  for (const over of overrides) {
    const mine = rows.filter(row => row.get('id') === over.id)
    for (const [key, value] of Object.entries(over)) {
      if (key === 'id') continue
      // Later rows win key by key, so the last row that sets the key is the one in effect.
      const row = mine.findLast(candidate => candidate.has(key))
      if (row === undefined) continue
      if (key !== 'config') {
        if (!isDeepStrictEqual(row.get(key), value)) {
          row.set(key, doc.createNode(value))
          changes.push(`${over.id}.${key}`)
        }
        continue
      }
      if (!yaml.isMap(row.get('config', true))) {
        throw new Error(`linux-overrides: the owner's ${over.id} row has a config that is not a map; merge ${Object.keys(value).join(', ')} into it by hand`)
      }
      for (const [path, leaf] of leaves(value)) {
        const full = ['config', ...path]
        for (let depth = 2; depth < full.length; depth += 1) {
          const parent = row.getIn(full.slice(0, depth), true)
          if (parent !== undefined && !yaml.isMap(parent)) row.setIn(full.slice(0, depth), doc.createNode({}))
        }
        const node = row.getIn(full, true)
        const current = node === undefined ? undefined : (yaml.isNode(node) ? node.toJS(doc) : node)
        if (leaf === null) {
          if (row.hasIn(full)) {
            row.deleteIn(full)
            changes.push(`${over.id}.${path.join('.')} (removed)`)
          }
        } else if (!isDeepStrictEqual(current, leaf)) {
          row.setIn(full, doc.createNode(leaf))
          changes.push(`${over.id}.${path.join('.')}`)
        }
      }
    }
  }
  return { text: changes.length === 0 ? text : String(doc), changes }
}

function owner(yaml, patchFile, stateFile, overrides) {
  let state
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') log(`ignoring the unreadable state file ${stateFile}: ${error.message}`)
  }
  if (state?.version === overrides.digest) {
    log(`owner patch already holds overrides version ${overrides.digest}; the owner's later values stay`)
    return
  }
  const text = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : ''
  const { text: next, changes } = mergeOwner(yaml, text, overrides.rows)
  if (changes.length > 0) {
    const temporary = `${patchFile}.linux-overrides.tmp`
    writeFileSync(temporary, next, { mode: 0o600 })
    renameSync(temporary, patchFile)
    log(`merged overrides version ${overrides.digest} into the owner's rows of ${patchFile}: ${changes.join(', ')}`)
  } else {
    log(`the owner's rows of ${patchFile} need none of overrides version ${overrides.digest}; the deployment layer carries them`)
  }
  writeFileSync(stateFile, `${JSON.stringify({ version: overrides.digest, changed: changes, at: new Date().toISOString() })}\n`, { mode: 0o600 })
}

function verify(yaml, composedFile, overrides) {
  const composed = yaml.parse(readFileSync(composedFile, 'utf8'), { customTags: [JS_TAG] })
  let failed = 0
  for (const over of overrides.rows) {
    const row = findRow(composed, over.id)
    const checks = Object.entries(over).filter(([key]) => key !== 'id').flatMap(([key, value]) => key === 'config'
      ? leaves(value).map(([path, leaf]) => [path, leaf, path.reduce((at, part) => isPlain(at) ? at[part] : undefined, row?.config)])
      : [[[key], value, row?.[key]]])
    for (const [path, want, got] of checks) {
      const ok = want === null ? got === undefined : isDeepStrictEqual(got, want)
      if (!ok) failed += 1
      log(`${ok ? 'ok' : 'MISSING'} ${over.id}.${path.join('.')}`)
    }
  }
  if (failed > 0) throw new Error(`linux-overrides: ${failed} override value(s) do not reach the composition`)
}

function selfTest(yaml) {
  const overrides = readOverrides(yaml, join(HERE, 'linux-overrides.yml')).rows
  const composed = [
    { id: 'headless-browser', name: 'x', config: { maxTabs: 20, screenReads: false } },
    { id: 'group', group: true, config: [{ id: 'web-search-searxng', config: { baseURL: 'http://127.0.0.1:8888' } }] },
    { id: 'voice', config: { asr: { enabled: false, baseUrl: new JsExpr('old') } } },
    { id: 'sysmon' },
    { id: 'qq' },
    { id: 'qq-login' },
    { id: 'bash-sandbox', name: 'x', config: { timeoutMs: 60000 } },
  ]
  const rows = layerRows(composed, overrides)
  const byId = Object.fromEntries(rows.map(row => [row.id, row]))
  const expect = (condition, what) => { if (!condition) throw new Error(`linux-overrides self-test: ${what}`) }
  expect(isDeepStrictEqual(byId['headless-browser'].config, { maxTabs: 8, screenReads: false, tabIdleMinutes: 10, cdpStealth: true, channel: 'chrome', gpu: 'angle-egl', headless: false, timezone: 'America/New_York', chromiumSandbox: true, cookies: false, auditMode: 'audit', autoGif: true, recordTypedText: true, auditMaxMB: 20480 }), 'the layer keeps the bundle keys')
  expect(byId['web-search-searxng'].config.baseURL === 'http://searxng:8080', 'a row inside a group is found')
  expect(byId.voice.config.asr.enabled === false && byId.voice.config.asr.baseUrl instanceof JsExpr && byId.voice.config.tts.ffmpegPath === '/usr/bin/ffmpeg', 'nested keys merge')
  expect(isDeepStrictEqual(byId.sysmon.config, { mounts: [{ mount: '/Users/dsh-runtime', label: 'Server disk (DSH data)' }] }), 'arrays replace')
  expect(isDeepStrictEqual(mergeConfig({ macmonPath: '/x', cacheMs: 1 }, { macmonPath: null }), { cacheMs: 1 }), 'null removes')
  expect(byId.qq.disabled === true && byId.qq.config === undefined, 'a row without config stays without one')
  expect(isDeepStrictEqual(byId['bash-sandbox'].config, { timeoutMs: 60000, oomScoreAdj: 1000 }), 'the shell commands get the out-of-memory score')
  expect(yaml.stringify(rows, { customTags: [JS_TAG] }).includes("!!js process.env.VOICE_ASR_URL || 'http://127.0.0.1:8099'"), 'the !!js tag survives')
  let missing
  try { layerRows([], overrides) } catch (error) { missing = error }
  expect(missing !== undefined, 'a row missing from the composition fails')

  const owned = [
    '# the owner patch',
    '- id: headless-browser',
    '  config:',
    '    maxTabs: 12',
    '    screenReads: true # a comment the merge keeps',
    '    chromiumSandbox: false',
    '- id: voice',
    '  config:',
    '    asr: { enabled: true, baseUrl: http://127.0.0.1:8099 }',
    '    tts: /opt/homebrew/bin/ffmpeg',
    '- id: sysmon',
    '  config:',
    '    macmonPath: /Users/dsh-runtime/bin/macmon',
    '    cacheMs: 5000',
    '- id: qq',
    '  config: { pollMs: 10 }',
    '- id: qq-login',
    '  disabled: false',
    '- id: web-search-searxng',
    '  disabled: false',
    '',
  ].join('\n')
  const { text, changes } = mergeOwner(yaml, owned, overrides)
  const merged = Object.fromEntries(yaml.parse(text, { customTags: [JS_TAG] }).map(row => [row.id, row]))
  expect(text.includes('# the owner patch') && text.includes('# a comment the merge keeps'), 'comments stay')
  expect(isDeepStrictEqual(merged['headless-browser'].config, { maxTabs: 8, screenReads: true, chromiumSandbox: true, tabIdleMinutes: 10, cdpStealth: true, channel: 'chrome', gpu: 'angle-egl', headless: false, timezone: 'America/New_York', cookies: false, auditMode: 'audit', autoGif: true, recordTypedText: true, auditMaxMB: 20480 }), 'owner keys stay and the override key wins')
  expect(merged.voice.config.asr.enabled === true && merged.voice.config.asr.baseUrl instanceof JsExpr && merged.voice.config.tts.ffmpegPath === '/usr/bin/ffmpeg', 'nested owner keys merge, a scalar in the path becomes a map')
  expect(isDeepStrictEqual(merged.sysmon.config, {
    macmonPath: '/Users/dsh-runtime/bin/macmon', cacheMs: 5000, mounts: [{ mount: '/Users/dsh-runtime', label: 'Server disk (DSH data)' }],
  }), 'owner keys stay and mounts are replaced')
  expect(merged.qq.disabled === undefined && merged['qq-login'].disabled === true, 'disabled is changed only where the owner sets it')
  expect(merged['web-search-searxng'].config === undefined, 'a row without config gets none; the layer supplies it')
  expect(changes.length === 17, `seventeen changes reported, got ${changes.length}: ${changes.join(', ')}`)
  const removed = mergeOwner(yaml, owned, [{ id: 'sysmon', config: { macmonPath: null } }])
  expect(removed.changes.join() === 'sysmon.macmonPath (removed)' && !removed.text.includes('macmonPath'), 'null removes an owner key')
  expect(mergeOwner(yaml, text, overrides).changes.length === 0, 'a second merge changes nothing')
  expect(mergeOwner(yaml, '', overrides).changes.length === 0, 'an empty patch stays empty')
  let rejected
  try { mergeOwner(yaml, '- id: headless-browser\n  config: !!js ({})\n', overrides) } catch (error) { rejected = error }
  expect(rejected !== undefined, 'a config computed by !!js is refused')

  const dir = mkdtempSync(join(tmpdir(), 'linux-overrides-'))
  try {
    const patch = join(dir, 'cordis.patch.yml')
    const state = join(dir, 'state.json')
    writeFileSync(patch, owned)
    const file = { rows: overrides, digest: 'test' }
    owner(yaml, patch, state, file)
    const once = readFileSync(patch, 'utf8')
    writeFileSync(patch, once.replace('chromiumSandbox: true', 'chromiumSandbox: false'))
    owner(yaml, patch, state, file)
    expect(readFileSync(patch, 'utf8').includes('chromiumSandbox: false'), 'the same version is not merged twice, so a later owner value stays')
    owner(yaml, patch, state, { rows: overrides, digest: 'next' })
    expect(readFileSync(patch, 'utf8').includes('chromiumSandbox: true'), 'a new version merges again')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  log('self-test ok')
}

function main(argv) {
  const options = { overrides: join(HERE, 'linux-overrides.yml'), prefix: undefined }
  const positional = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--overrides' || arg === '--prefix') options[arg.slice(2)] = argv[++index]
    else positional.push(arg)
  }
  const yaml = loadYaml(options.prefix)
  const [command, ...rest] = positional
  if (command === '--self-test') return selfTest(yaml)
  const overrides = readOverrides(yaml, options.overrides)
  if (command === 'layer' && rest.length === 2) return layer(yaml, rest[0], rest[1], overrides)
  if (command === 'owner' && rest.length === 2) return owner(yaml, rest[0], rest[1], overrides)
  if (command === 'verify' && rest.length === 1) return verify(yaml, rest[0], overrides)
  process.stderr.write('usage: linux-overrides.mjs layer <composed.yml> <out-dir> | owner <owner patch> <state file> | verify <composed.yml> | --self-test  [--overrides <file>] [--prefix <dir>]\n')
  process.exitCode = 2
}

try {
  main(process.argv.slice(2))
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
