#!/usr/bin/env node
// Changelog fragments: one file per pull request under fork/changelog.d/, folded into fork/CHANGELOG.md at a release or
// when the fragments pile up. Every pull request used to add its entry at the top of `[Unreleased]`, so each merge to
// main made every other open pull request conflict on that one place, and each conflict meant merging main and
// re-running the whole round of checks. A fragment is a new file, which two pull requests never both touch.
//
//   node fork/ci/changelog.mjs check          every fragment is well formed (runs in Fork CI)
//   node fork/ci/changelog.mjs fold           move the fragments into `[Unreleased]` of fork/CHANGELOG.md and delete them
//   node fork/ci/changelog.mjs self-test      fold a sample in a temporary directory (runs in Fork CI)
//
// File name: the pull request's branch name, `<branch>.md`. A fragment is the Keep a Changelog text of its pull request: one `### <Section>` heading per section it touches,
// each followed by one-line `- ` entries (one line per entry, dated as in CHANGELOG.md). `fold` puts the entries at the
// top of their sections in `[Unreleased]` and deletes the fragments; commit that on its own.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SECTIONS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security']
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Fragment file names of `directory`, in name order; the directory's README is not one. */
export function fragmentFiles(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory).filter(name => name.endsWith('.md') && name !== 'README.md').sort()
}

/**
 * Parse one fragment.
 * @param {string} text - the fragment.
 * @param {string} name - its file name, for messages.
 * @returns {Map<string, string[]>} entries by section, in file order.
 * @throws when the text is empty, has an entry before a heading, an unknown section, a heading without entries, or text that is neither.
 */
export function parseFragment(text, name) {
  const sections = new Map()
  let current
  for (const [index, line] of text.split('\n').entries()) {
    const where = `${name}:${index + 1}`
    if (line.trim() === '') continue
    const heading = /^### (.+?)\s*$/.exec(line)
    if (heading !== null) {
      if (!SECTIONS.includes(heading[1])) throw new Error(`${where}: unknown section "${heading[1]}"; use one of ${SECTIONS.join(', ')}`)
      current = heading[1]
      if (!sections.has(current)) sections.set(current, [])
      continue
    }
    if (!line.startsWith('- ') || line.length < 3) throw new Error(`${where}: a line is a "### <Section>" heading or a one-line "- " entry`)
    if (current === undefined) throw new Error(`${where}: an entry comes before any "### <Section>" heading`)
    sections.get(current).push(line.trimEnd())
  }
  if (sections.size === 0) throw new Error(`${name}: no entries`)
  for (const [section, entries] of sections) {
    if (entries.length === 0) throw new Error(`${name}: section "${section}" has no entries`)
  }
  if (!text.endsWith('\n') || text.endsWith('\n\n')) throw new Error(`${name}: the file ends with exactly one newline`)
  return sections
}

/**
 * Put fragment entries at the top of their sections in `[Unreleased]`. A section the release block lacks is added after its last one.
 * @param {string} changelog - the CHANGELOG text.
 * @param {Map<string, string[]>} entries - entries by section, newest first.
 * @returns {string} the new text.
 */
export function foldInto(changelog, entries) {
  const lines = changelog.split('\n')
  const start = lines.findIndex(line => /^## \[Unreleased\]/.test(line))
  if (start < 0) throw new Error('CHANGELOG.md has no "## [Unreleased]" heading')
  let end = lines.findIndex((line, index) => index > start && /^## /.test(line))
  if (end < 0) end = lines.length
  for (const [section, added] of entries) {
    const heading = lines.findIndex((line, index) => index > start && index < end && line === `### ${section}`)
    if (heading >= 0) {
      lines.splice(heading + 1, 0, ...added)
      end += added.length
      continue
    }
    // A new section goes before the next release heading, after a blank line.
    let at = end
    while (at > start + 1 && lines[at - 1] === '') at--
    lines.splice(at, 0, '', `### ${section}`, ...added)
    end += added.length + 2
  }
  return lines.join('\n')
}

/** Read every fragment of `directory`; entries of one section keep file-name order, the earlier file first. */
function readFragments(directory) {
  const merged = new Map()
  const names = fragmentFiles(directory)
  for (const name of names) {
    for (const [section, entries] of parseFragment(readFileSync(join(directory, name), 'utf8'), name)) {
      merged.set(section, [...merged.get(section) ?? [], ...entries])
    }
  }
  return { names, merged }
}

function check(directory) {
  const { names } = readFragments(directory)
  console.log(`changelog: ${names.length} fragment(s) well formed`)
}

function fold(directory, changelogPath) {
  const { names, merged } = readFragments(directory)
  if (names.length === 0) {
    console.log('changelog: no fragments to fold')
    return
  }
  writeFileSync(changelogPath, foldInto(readFileSync(changelogPath, 'utf8'), merged))
  for (const name of names) unlinkSync(join(directory, name))
  console.log(`changelog: folded ${names.length} fragment(s) into ${changelogPath}`)
}

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'changelog-fragments-'))
  try {
    const fragments = join(dir, 'changelog.d')
    mkdirSync(fragments)
    const changelogPath = join(dir, 'CHANGELOG.md')
    writeFileSync(changelogPath, '# Changelog\n\n## [Unreleased]\n\n### Changed\n- old\n\n### Fixed\n- older\n\n## [1.0.0] - 2026-01-01\n\n### Changed\n- released\n')
    writeFileSync(join(fragments, 'a.md'), '### Changed\n- first\n\n### Security\n- hardened\n')
    writeFileSync(join(fragments, 'b.md'), '### Changed\n- second\n')
    writeFileSync(join(fragments, 'README.md'), 'not a fragment')
    fold(fragments, changelogPath)
    const expected = '# Changelog\n\n## [Unreleased]\n\n### Changed\n- first\n- second\n- old\n\n### Fixed\n- older\n\n### Security\n- hardened\n\n## [1.0.0] - 2026-01-01\n\n### Changed\n- released\n'
    const actual = readFileSync(changelogPath, 'utf8')
    if (actual !== expected) throw new Error(`self-test: fold produced\n${actual}`)
    if (fragmentFiles(fragments).length !== 0) throw new Error('self-test: fragments were not removed')
    for (const [text, message] of [
      ['', 'no entries'], ['- x\n', 'before any'], ['### Odd\n- x\n', 'unknown section'], ['### Added\n', 'has no entries'],
      ['### Added\nprose\n', 'one-line'], ['### Added\n- x', 'one newline'],
    ]) {
      let error = ''
      try { parseFragment(text, 'bad.md') } catch (failure) { error = String(failure.message) }
      if (!error.includes(message)) throw new Error(`self-test: ${JSON.stringify(text)} must fail with "${message}", got "${error}"`)
    }
    console.log('changelog: self-test passed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command] = process.argv.slice(2)
  const directory = join(root, 'fork', 'changelog.d')
  try {
    if (command === 'check') check(directory)
    else if (command === 'fold') fold(directory, join(root, 'fork', 'CHANGELOG.md'))
    else if (command === 'self-test') selfTest()
    else throw new Error('usage: changelog.mjs check | fold | self-test')
  } catch (error) {
    console.error(`changelog: ${error.message}`)
    process.exit(1)
  }
}
