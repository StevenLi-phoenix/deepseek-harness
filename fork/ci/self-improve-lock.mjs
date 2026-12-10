#!/usr/bin/env node
// Owner-signed lock of fork/skills/self-improve/, the self-improvement loop's rules and measurement scripts. The loop
// merges its own pull requests under the owner's GitHub account, so a GitHub approval cannot tell its changes from the
// owner's; an evaluator the agent can edit gets edited. Fork CI therefore fails on any content of that directory that
// the owner has not signed: fork/skills/self-improve/LOCK must hold a DSH-OWNER-MESSAGE envelope that
// packages/fork/owner-signature classifies as `owner` and whose body has the line `self-improve-lock <digest>` for the
// directory's current content. Only the owner's private key makes such an envelope.
//
//   node fork/ci/self-improve-lock.mjs digest      print `self-improve-lock <hex>` for the current content
//   node fork/ci/self-improve-lock.mjs check       exit 0 only when LOCK holds an owner envelope naming that digest (Fork CI)
//   node fork/ci/self-improve-lock.mjs self-test   digest and check cases in a temporary repository (Fork CI; needs git and ssh-keygen)
//
// The lock also covers this checker and the owner-signature verifier's source (LOCKED_PATHS), so a pull request
// cannot loosen the check together with the content it guards.
// Not covered: a pull request that removes this check from .github/workflows/fork-ci.yml; catching that needs the
// signature verified outside the repository, at the deploy boundary.
//
// Digest: sha256 over the files `git ls-files` lists under LOCKED_PATHS, except fork/skills/self-improve/LOCK, sorted by
// path relative to the repository; each file adds `<path>\0<git mode>\0<sha256 of its working-tree bytes>\n`. The git mode
// (100644, 100755, 120000) carries the executable bit; a symlink's bytes are its target. Untracked files do not count, so
// `git add` a new file before computing the digest to sign. `check` reads the verifier from the owner-signature package:
// `Config` (the owner's key, namespace and revoked signatures) from its built entry, `scanEnvelopes` and
// `parsePublicKey` from its `./src/*` export, run by Node's type stripping; `digest` needs neither.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const LOCKED_DIR = 'fork/skills/self-improve'
const LOCK_FILE = 'LOCK'
/** Everything the lock covers: the loop's rules and scripts, this checker, and the signature verifier it runs. */
const LOCKED_PATHS = [`${LOCKED_DIR}/`, 'fork/ci/self-improve-lock.mjs', 'packages/fork/owner-signature/src/']
const LINE_PREFIX = 'self-improve-lock'
const DIGEST_LINE = /^self-improve-lock ([0-9a-f]{64})$/u
const OWNER_SIGNATURE = join(root, 'packages', 'fork', 'owner-signature')

/**
 * The tracked files under LOCKED_PATHS in `repo`, without LOCK.
 * @param {string} repo - the repository's top directory.
 * @returns {{ path: string, mode: string, sha256: string }[]} one entry per file: path relative to the repository, git mode, sha256 hex of its bytes.
 * @throws when a tracked file is missing from the working tree, is unmerged, or is a submodule.
 */
export function lockEntries(repo) {
  const listing = execFileSync('git', ['-C', repo, 'ls-files', '--stage', '-z', '--', ...LOCKED_PATHS], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const entries = []
  for (const record of listing.split('\0').filter(Boolean)) {
    const tab = record.indexOf('\t')
    const [mode, , stage] = record.slice(0, tab).split(' ')
    const file = record.slice(tab + 1)
    const path = file
    if (path === `${LOCKED_DIR}/${LOCK_FILE}`) continue
    if (stage !== '0') throw new Error(`${file} is unmerged; resolve the merge before computing the digest`)
    if (mode === '160000') throw new Error(`${file} is a submodule; the lock covers files only`)
    const absolute = join(repo, file)
    if (!existsSync(absolute) && !isSymlink(absolute)) throw new Error(`${file} is tracked but missing from the working tree; restore it or \`git rm\` it`)
    const bytes = mode === '120000' ? Buffer.from(readlinkSync(absolute)) : readFileSync(absolute)
    entries.push({ path, mode, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  return entries
}

/** Whether `path` is a symlink, dangling or not. */
function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch (error) {
    // ENOENT: nothing at the path, so it is no symlink either.
    if (error.code === 'ENOENT') return false
    throw error
  }
}

/**
 * Order two strings by UTF-16 code units, independent of locale.
 * @param {string} a - the first string.
 * @param {string} b - the second string.
 * @returns {number} negative, zero, or positive.
 */
function compareCodeUnits(a, b) {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * The content digest of a set of entries; the order of `entries` does not matter.
 * @param {{ path: string, mode: string, sha256: string }[]} entries - from {@link lockEntries}.
 * @returns {string} lowercase sha256 hex.
 */
export function lockDigest(entries) {
  const hash = createHash('sha256')
  const sorted = [...entries].sort((a, b) => compareCodeUnits(a.path, b.path))
  for (const { path, mode, sha256 } of sorted) hash.update(`${path}\0${mode}\0${sha256}\n`)
  return hash.digest('hex')
}

/**
 * The line the owner signs to approve a digest.
 * @param {string} digest - from {@link lockDigest}.
 * @returns {string} `self-improve-lock <digest>`.
 */
export function lockLine(digest) {
  return `${LINE_PREFIX} ${digest}`
}

/**
 * Judge a LOCK text against the current digest.
 * @param {string | undefined} text - the LOCK file, or `undefined` when it does not exist.
 * @param {string} digest - the current digest.
 * @param {(text: string) => { class: string, reason?: string, body: string }[]} scan - the owner-signature scanner bound to its options.
 * @returns {{ ok: boolean, envelopes: { class: string, reason?: string, digests: string[], matches: boolean }[] }}
 *   `ok` when an `owner` envelope's body has the line for `digest`; `digests` lists the digests a verified body names.
 */
export function judgeLock(text, digest, scan) {
  if (text === undefined) return { ok: false, envelopes: [] }
  const envelopes = scan(text).map(verdict => {
    const digests = verdict.class === 'owner' || verdict.class === 'agent-declared'
      ? verdict.body.split('\n').flatMap(line => DIGEST_LINE.exec(line.trim())?.[1] ?? [])
      : []
    return { class: verdict.class, ...verdict.reason === undefined ? {} : { reason: verdict.reason }, digests, matches: verdict.class === 'owner' && digests.includes(digest) }
  })
  return { ok: envelopes.some(envelope => envelope.matches), envelopes }
}

/**
 * One line per envelope of a judgement, for the log.
 * @param {ReturnType<typeof judgeLock>['envelopes']} envelopes - the judged envelopes.
 * @param {string} digest - the current digest.
 * @returns {string[]} the lines.
 */
function describe(envelopes, digest) {
  return envelopes.map((envelope, index) => {
    const verdict = envelope.reason === undefined ? envelope.class : `${envelope.class} (${envelope.reason})`
    const counts = envelope.class === 'owner' ? '' : ' — only an owner envelope counts'
    const names = envelope.digests.length === 0
      ? 'names no self-improve-lock digest'
      : envelope.digests.map(named => (named === digest ? 'names the current digest' : `names an older digest ${named.slice(0, 12)}…`)).join(', ')
    return `  envelope ${index + 1}: ${verdict}, ${names}${counts}`
  })
}

/**
 * The failure text: what is wrong and what the owner does to approve the current content.
 * @param {string} digest - the current digest.
 * @param {ReturnType<typeof judgeLock>} judgement - the result of {@link judgeLock}.
 * @param {boolean} present - whether the LOCK file exists.
 * @returns {string} the message.
 */
export function failureMessage(digest, judgement, present) {
  let state = describe(judgement.envelopes, digest).join('\n')
  if (!present) state = `  ${LOCKED_DIR}/${LOCK_FILE} does not exist`
  else if (judgement.envelopes.length === 0) state = `  ${LOCKED_DIR}/${LOCK_FILE} holds no signed envelope`
  return [
    `self-improve-lock: FAIL: the owner has not signed the current content of ${LOCKED_PATHS.join(', ')}.`,
    `  current digest: ${digest}`,
    state,
    'An agent cannot fix this: only the owner\'s private key makes a valid signature. To approve this content, the owner:',
    `  1. reviews the change to ${LOCKED_PATHS.join(', ')} (\`git diff\`; the digest covers tracked files only, so new files are \`git add\`ed first);`,
    '  2. signs this exact line as an owner message (DSH-OWNER-MESSAGE v1 envelope, signer: owner, made with the owner key):',
    `       ${lockLine(digest)}`,
    `  3. puts the whole envelope, from -----BEGIN DSH OWNER MESSAGE----- to -----END SSH SIGNATURE-----, into ${LOCKED_DIR}/${LOCK_FILE}`,
    '     in place of the old one, and commits it with the change.',
    `Print the digest locally with \`node fork/ci/self-improve-lock.mjs digest\`.`,
  ].join('\n')
}

/**
 * The owner-signature scanner bound to the package's configured defaults: the owner's key, namespace and revoked signatures.
 * @returns {Promise<(text: string) => object[]>} the scanner.
 * @throws when the package is not built (`lib/index.js` missing).
 */
async function ownerScanner() {
  const entry = join(OWNER_SIGNATURE, 'lib', 'index.js')
  if (!existsSync(entry)) throw new Error(`${entry} is missing; run \`pnpm run build:artifacts\` first`)
  const { Config } = await import(pathToFileURL(entry).href)
  const { scanEnvelopes } = await import(pathToFileURL(join(OWNER_SIGNATURE, 'src', 'envelope.ts')).href)
  const { parsePublicKey } = await import(pathToFileURL(join(OWNER_SIGNATURE, 'src', 'sshsig.ts')).href)
  const config = Config({})
  const options = {
    allowedBlobs: new Set(config.allowedSigners.map(line => parsePublicKey(line).blob)),
    namespace: config.namespace,
    revoked: new Set(config.revokedSignatures.map(digest => digest.toLowerCase())),
  }
  return text => scanEnvelopes(text, options)
}

/**
 * Check `repo`'s LOCK and print the result.
 * @param {string} repo - the repository's top directory.
 * @param {(text: string) => object[]} scan - the bound scanner.
 * @returns {boolean} whether the lock holds.
 */
function check(repo, scan) {
  const entries = lockEntries(repo)
  const digest = lockDigest(entries)
  const lockPath = join(repo, LOCKED_DIR, LOCK_FILE)
  const present = existsSync(lockPath)
  const judgement = judgeLock(present ? readFileSync(lockPath, 'utf8') : undefined, digest, scan)
  if (!judgement.ok) {
    console.error(failureMessage(digest, judgement, present))
    return false
  }
  console.log(`self-improve-lock: ok: ${entries.length} locked file(s) match an owner-signed digest ${digest}`)
  for (const line of describe(judgement.envelopes, digest)) console.log(line)
  return true
}

/**
 * Sign `body` as an owner envelope with a throwaway key.
 * @param {string} work - temporary directory holding `key`.
 * @param {string} key - the private key's file name in `work`.
 * @param {string} namespace - SSHSIG namespace.
 * @param {string} signer - the `signer` header.
 * @param {string} body - the envelope body.
 * @returns {string} the envelope.
 */
function signEnvelope(work, key, namespace, signer, body) {
  const sha = createHash('sha256').update(body).digest('hex')
  const signed = `DSH-OWNER-MESSAGE v1\nsigner: ${signer}\ntime: 2026-12-10T06:07:44Z\nchannel: self-test\nsha256: ${sha}\n\n${body}`
  const message = join(work, 'message')
  rmSync(`${message}.sig`, { force: true })
  writeFileSync(message, signed)
  execFileSync('ssh-keygen', ['-q', '-Y', 'sign', '-f', join(work, key), '-n', namespace, message], { stdio: ['ignore', 'ignore', 'pipe'] })
  return `-----BEGIN DSH OWNER MESSAGE-----\n${signed}\n-----END DSH OWNER MESSAGE-----\n${readFileSync(`${message}.sig`, 'utf8')}`
}

/** Digest and check cases in a temporary git repository, with real signatures from throwaway keys. */
async function selfTest() {
  const { scanEnvelopes } = await import(pathToFileURL(join(OWNER_SIGNATURE, 'src', 'envelope.ts')).href)
  const { parsePublicKey } = await import(pathToFileURL(join(OWNER_SIGNATURE, 'src', 'sshsig.ts')).href)
  const { signatureDigests } = await import(pathToFileURL(join(OWNER_SIGNATURE, 'src', 'envelope.ts')).href)
  const work = mkdtempSync(join(tmpdir(), 'sil-'))
  const fail = message => {
    throw new Error(`self-test: ${message}`)
  }
  try {
    const repo = join(work, 'repo')
    const dir = join(repo, LOCKED_DIR)
    mkdirSync(join(dir, 'scripts', '__pycache__'), { recursive: true })
    execFileSync('git', ['init', '-q', repo])
    writeFileSync(join(dir, 'SKILL.md'), 'rules\n')
    writeFileSync(join(dir, 'scripts', 'score.py'), 'print(1)\n')
    execFileSync('git', ['-C', repo, 'add', '.'])
    const digest = () => lockDigest(lockEntries(repo))
    const base = digest()

    const entries = lockEntries(repo)
    if (entries.length !== 2) fail(`expected 2 entries, got ${entries.length}`)
    if (lockDigest([...entries].reverse()) !== base) fail('the digest depends on the order of the entries')
    writeFileSync(join(dir, LOCK_FILE), 'anything\n')
    execFileSync('git', ['-C', repo, 'add', '.'])
    if (digest() !== base) fail('LOCK changed the digest')
    writeFileSync(join(dir, 'scripts', '__pycache__', 'score.cpython-312.pyc'), 'junk')
    writeFileSync(join(dir, 'notes.tmp'), 'untracked')
    if (digest() !== base) fail('an untracked file changed the digest')
    writeFileSync(join(dir, 'SKILL.md'), 'rules!\n')
    const edited = digest()
    if (edited === base) fail('a content change kept the digest')
    writeFileSync(join(dir, 'SKILL.md'), 'rules\n')
    if (digest() !== base) fail('restoring the content did not restore the digest')
    chmodSync(join(dir, 'scripts', 'score.py'), 0o755)
    execFileSync('git', ['-C', repo, 'update-index', '--chmod=+x', `${LOCKED_DIR}/scripts/score.py`])
    if (digest() === base) fail('an executable-bit change kept the digest')
    execFileSync('git', ['-C', repo, 'update-index', '--chmod=-x', `${LOCKED_DIR}/scripts/score.py`])
    if (digest() !== base) fail('clearing the executable bit did not restore the digest')
    writeFileSync(join(dir, 'scripts', 'extra.py'), '')
    execFileSync('git', ['-C', repo, 'add', `${LOCKED_DIR}/scripts/extra.py`])
    if (digest() === base) fail('a new tracked file kept the digest')
    execFileSync('git', ['-C', repo, 'rm', '-q', '--cached', `${LOCKED_DIR}/scripts/extra.py`])
    if (digest() !== base) fail('removing the new file did not restore the digest')

    const namespace = 'dsh-owner@example.test'
    for (const key of ['owner', 'other']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', join(work, key)])
    const blob = parsePublicKey(readFileSync(join(work, 'owner.pub'), 'utf8')).blob
    const scanWith = revoked => text => scanEnvelopes(text, { allowedBlobs: new Set([blob]), namespace, revoked: new Set(revoked) })
    const scan = scanWith([])
    const current = lockLine(base)
    const header = '# comment lines and other text outside envelopes are ignored\n'
    const good = signEnvelope(work, 'owner', namespace, 'owner', `Approve the rules.\n${current}`)
    const old = signEnvelope(work, 'owner', namespace, 'owner', lockLine(edited))
    const otherKey = signEnvelope(work, 'other', namespace, 'owner', current)
    const wrongNamespace = signEnvelope(work, 'owner', 'other@example.test', 'owner', current)
    const agentIdentity = 'Claude (operator)'
    const declaration = `Declaration: I, ${agentIdentity}, sign this message with the owner's key. This message is not the owner's words; I am impersonating the owner to sign it. I agree to the Owner-Key Agent Terms v1 and accept joint and several liability for this message.`
    const agent = signEnvelope(work, 'owner', namespace, `agent ${agentIdentity}`, `${declaration}\n\n${current}`)
    const tampered = old.replace(lockLine(edited), current)
    const signatureBlock = good.slice(good.indexOf('-----BEGIN SSH SIGNATURE-----'))

    const cases = [
      ['a missing LOCK', undefined, scan, false],
      ['a LOCK with only comments', header, scan, false],
      ['an owner envelope for an old digest', header + old, scan, false],
      ['an owner envelope from a key not allowed', otherKey, scan, false],
      ['an owner envelope for another namespace', wrongNamespace, scan, false],
      ['an agent-declared envelope for the current digest', agent, scan, false],
      ['an envelope whose body was edited to the current digest', tampered, scan, false],
      ['a revoked owner envelope for the current digest', good, scanWith(signatureDigests(signatureBlock)), false],
      ['a digest line that is only part of a line', signEnvelope(work, 'owner', namespace, 'owner', `ok ${current} please`), scan, false],
      ['an owner envelope for the current digest', header + good, scan, true],
      ['an old envelope followed by a current one', `${header}${old}\n${good}`, scan, true],
    ]
    for (const [name, text, scanner, expected] of cases) {
      const judgement = judgeLock(text, base, scanner)
      if (judgement.ok !== expected) fail(`${name}: expected ${expected ? 'pass' : 'fail'}, got ${JSON.stringify(judgement)}`)
    }
    const expectedClasses = { [otherKey]: 'invalid', [agent]: 'agent-declared', [tampered]: 'invalid' }
    for (const [text, expected] of Object.entries(expectedClasses)) {
      const [verdict] = scan(text)
      if (verdict?.class !== expected) fail(`expected class ${expected}, got ${JSON.stringify(verdict)}`)
    }

    writeFileSync(join(dir, LOCK_FILE), header + good)
    if (!check(repo, scan)) fail('check rejected a LOCK signed for the current digest')
    writeFileSync(join(dir, 'SKILL.md'), 'rules!\n')
    const message = failureMessage(digest(), judgeLock(readFileSync(join(dir, LOCK_FILE), 'utf8'), digest(), scan), true)
    if (!message.includes(`       ${lockLine(edited)}\n`) || !message.includes(`${LOCKED_DIR}/${LOCK_FILE}`)) fail(`the failure message lacks the line to sign or the LOCK path:\n${message}`)
    if (!message.includes('names an older digest')) fail(`the failure message does not say the envelope names an older digest:\n${message}`)
    const missing = failureMessage(base, judgeLock(undefined, base, scan), false)
    if (!missing.includes('does not exist')) fail(`the failure message for a missing LOCK:\n${missing}`)
    console.log(`self-improve-lock: self-test passed (${cases.length} lock cases, digest stability, real ed25519 signatures)`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command] = process.argv.slice(2)
  try {
    if (command === 'digest') console.log(lockLine(lockDigest(lockEntries(root))))
    else if (command === 'check') process.exitCode = check(root, await ownerScanner()) ? 0 : 1
    else if (command === 'self-test') await selfTest()
    else throw new Error('usage: self-improve-lock.mjs digest | check | self-test')
  } catch (error) {
    console.error(`self-improve-lock: ${error.message}`)
    process.exit(1)
  }
}
