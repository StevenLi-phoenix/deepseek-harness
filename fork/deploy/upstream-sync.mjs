#!/usr/bin/env node
// The mechanical bookkeeping of an upstream sync, after `git merge <tag>` (packages/fork/UPSTREAM.md, "Upgrade procedure").
// Runs in the repository root (the current directory). upstream-sync-finish.sh calls it; check-upstream-sync.sh tests it.
//   tag <branch>             print the upstream tag a sync branch `upstream-sync/<tag>` names; exit 2 for any other name
//   bump [--check]           set the version of every packages/fork/* manifest to the root version (--check: list, exit 1)
//   ledger <tag> <date> [--check]
//                            write "upstream `<tag>`, <date>" into the ledger's "Last sync" row; a row that already names the
//                            tag stays as it is, so a second run on another day changes nothing (--check: exit 1 if it would change)
//   pairs <base> <tag>       print the English file of each bilingual pair (X.md + X.zh.md + X.i18n.yaml) whose working-tree
//                            content matches neither the fork's side (merge base of HEAD and <base>) nor the upstream tag:
//                            the pairs a conflict resolution or a regeneration changed, whose pairing record must be re-written
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const TAG = /^dsh-v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/
const LEDGER = 'packages/fork/UPSTREAM.md'
const LAST_SYNC = /^\| Last sync \| (.*) \|$/m

const fail = (message, code = 1) => {
  console.error(`upstream-sync: ${message}`)
  process.exit(code)
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

function tag(branch) {
  const name = branch?.startsWith('upstream-sync/') ? branch.slice('upstream-sync/'.length) : ''
  if (!TAG.test(name)) fail(`not a sync branch: ${JSON.stringify(branch)} (expected upstream-sync/dsh-v<version>)`, 2)
  console.log(name)
}

function bump(check) {
  const version = readJson('package.json').version
  if (typeof version !== 'string' || version === '') fail('the root package.json has no version')
  const stale = []
  for (const dir of readdirSync('packages/fork', { withFileTypes: true })) {
    const path = join('packages/fork', dir.name, 'package.json')
    if (!dir.isDirectory() || !existsSync(path)) continue
    const old = readJson(path).version
    if (old === version) continue
    stale.push(`${path}: ${old} -> ${version}`)
    if (check) continue
    // Only the top-level version line changes, so the manifest keeps its formatting and key order.
    const text = readFileSync(path, 'utf8')
    const line = new RegExp(`^(\\s*"version"\\s*:\\s*)"${String(old).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'm')
    if (!line.test(text)) fail(`${path}: no "version" line to change`)
    writeFileSync(path, text.replace(line, `$1"${version}"`))
  }
  for (const line of stale) console.log(`${check ? 'stale' : 'bumped'} ${line}`)
  if (check && stale.length > 0) process.exit(1)
  if (stale.length === 0) console.log(`every packages/fork manifest is at ${version}`)
}

function ledger(name, date, check) {
  if (!TAG.test(name ?? '')) fail(`not an upstream tag: ${JSON.stringify(name)}`, 2)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) fail(`not a date: ${JSON.stringify(date)} (expected YYYY-MM-DD)`, 2)
  const text = readFileSync(LEDGER, 'utf8')
  const row = text.match(LAST_SYNC)
  if (!row) fail(`${LEDGER} has no "| Last sync | ... |" row`)
  if (row[1].includes(`\`${name}\``)) return console.log(`${LEDGER}: Last sync already names ${name}`)
  if (check) fail(`${LEDGER}: Last sync is "${row[1]}", not ${name}`)
  writeFileSync(LEDGER, text.replace(LAST_SYNC, `| Last sync | upstream \`${name}\`, ${date} |`))
  console.log(`${LEDGER}: Last sync is now upstream ${name}, ${date}`)
}

function pairs(base, name) {
  if (!base || !name) fail('usage: pairs <base> <tag>', 2)
  const forkSide = git('merge-base', 'HEAD', base).trim()
  const changed = (rev) => new Set(git('diff', '--name-only', '--no-renames', rev, '--').split('\n').filter(Boolean))
  const fromFork = changed(forkSide)
  const fromUpstream = changed(`${name}^{commit}`)
  const english = new Set()
  for (const path of fromFork) {
    if (!fromUpstream.has(path)) continue
    const stem = path.match(/^(.*?)(?:\.zh\.md|\.i18n\.yaml|\.md)$/)?.[1]
    if (stem && existsSync(`${stem}.md`) && existsSync(`${stem}.i18n.yaml`)) english.add(`${stem}.md`)
  }
  for (const path of [...english].sort()) console.log(path)
}

const [command, ...args] = process.argv.slice(2)
const check = args.includes('--check')
const positional = args.filter((arg) => arg !== '--check')
switch (command) {
  case 'tag': tag(positional[0]); break
  case 'bump': bump(check); break
  case 'ledger': ledger(positional[0], positional[1], check); break
  case 'pairs': pairs(positional[0], positional[1]); break
  default: fail('usage: upstream-sync.mjs tag <branch> | bump [--check] | ledger <tag> <date> [--check] | pairs <base> <tag>', 2)
}
