/** Filesystem and Git operations for one deployment-owned, ordinary job-tracking clone. */
import { constants, lstatSync, renameSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { TextDecoder } from 'node:util'

const ORIGIN = 'https://github.com/StevenLi-phoenix/jobapplication.git'
const MAIN = 'refs/heads/main'
const MAX_LINES = 400
const SEARCH_MATCHES = 40
const SEARCH_LINE_CHARS = 400
const MAX_SCAN = 1024 * 1024
const MAX_RESULT = 64 * 1024
/** {@link JobRepository.readWhole}: the job skill was 79 KB when it was added; past this its reader is told to read on. */
const MAX_WHOLE = 128 * 1024
/** Bytes kept free for the note that ends a cut read. */
const NOTE_BYTES = 128
const MAX_COMMIT_PATHS = 100
const MAX_PATH_LENGTH = 240
const MAX_LOG_BYTES = 2048
const MAX_WRITE_BYTES = 64 * 1024
const NON_TEXT = /[^\P{Cc}\t\n\r]/u
const EDIT_FILE_LIMIT = 'Targeted edits limit both the original and resulting file to 1 MiB.'
type TargetedEdit = { kind: 'append'; text: string } | { kind: 'replace'; oldText: string; text: string }
type DocumentEdit = { kind: 'write'; text: string } | TargetedEdit
const CLONE_KEYS = new Set([
  'core.repositoryformatversion', 'core.filemode', 'core.bare', 'core.logallrefupdates',
  'core.ignorecase', 'core.precomposeunicode', 'core.symlinks', 'core.autocrlf',
  'core.eol', 'core.safecrlf', 'core.hookspath', 'core.fsmonitor',
  'remote.origin.url', 'remote.origin.pushurl', 'remote.origin.fetch',
  'branch.main.remote', 'branch.main.merge', 'user.name', 'user.email',
])
const BRANCH_TRACKING = /^branch\.[^\s]+\.(?:remote|merge)$/u
const GIT_OPTIONS = [
  '--no-pager', '--literal-pathspecs',
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'commit.gpgsign=false',
  '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
  '-c', `http.${ORIGIN}.followRedirects=false`, '-c', `http.${ORIGIN}.sslVerify=true`,
] as const

/** Runs fixed argv directly (without a shell), with trusted Git environment, bounded output and cancellation. */
export type CommandRunner = (file: 'git' | 'gh', args: readonly string[], signal: AbortSignal) => Promise<string>

/** The rule validateText applied when it refused a value. */
export type TextRule = 'empty' | 'length' | 'control' | 'shell-syntax' | 'local-path' | 'command'

/** Why validateText refused a value; `field` and `rule` are trusted names, so logs can carry them without the text. */
export class TextRuleError extends Error {
  /** Trusted name of the refused field. */
  readonly field: string
  /** The rule the value broke. */
  readonly rule: TextRule

  /**
   * @param field Trusted name of the refused field.
   * @param rule The rule the value broke.
   * @param max Maximum UTF-8 byte length of the field.
   * @param reason Where the value broke the rule and what to write instead.
   */
  constructor(field: string, rule: TextRule, max: number, reason: string) {
    super(`${field} must be one line of plain text (maximum ${max} UTF-8 bytes, no commands or local paths): ${reason}`)
    this.field = field
    this.rule = rule
  }
}

// A run of line breaks and the spaces around it; joined after sentence punctuation with a space, otherwise with "; ".
const LINE_BREAKS = /\s*[\n\r\u2028\u2029]\s*/gu
const SENTENCE_END = /[.;:!?。；：！？]$/u
const LOCAL_PATH = /(?:^|[\s('"\[=])(?:file:\/\/|~[\\/]|\.\.?[\\/]|\/[\p{L}\p{N}_.~/-]|[a-z]:[\\/]|\\\\)/iu
const SHELL_SYNTAX = /[|<>`\\]|&&|\$[({a-z_]|(?:^|\s)#!/iu
const SHELL_COMMAND = 'sudo|sh|bash|zsh|fish|csh|ksh|cmd(?:\\.exe)?|powershell|pwsh|curl|wget|chmod|chown|rm|npx|python[23]?|perl|osascript|eval|exec'
const INSTRUCTION = 'following\\s+commands?|(?:shell|terminal)(?:\\s+(?:command|script))?'
const EXECUTABLE = new RegExp(`(?:^|[;&]\\s*)(?:(?:please|then|now)\\s+)*(?:${[
  `(?:${SHELL_COMMAND})(?=\\s|$)`,
  `(?:run|execute|invoke|launch)\\s+(?:the\\s+|a\\s+)?(?:${SHELL_COMMAND}|${INSTRUCTION})\\b`,
  'git\\s+(?:push|pull|reset|checkout|clean|rebase|config)\\b',
].join('|')})`, 'iu')
const COMMAND_TAIL = /[;&]\s*(?:echo|printf|cat|mv|cp|touch|source|cd)(?=\s|$)/iu

function shellAdvice(token: string): string {
  if (token === '|') return 'write ";" instead'
  if (token === '<' || token === '>') return 'write "to", "→", "≥" or "≤" instead'
  if (token === '`') return 'drop the backticks'
  if (token === '\\') return 'drop the backslash'
  if (token === '&&') return 'write "and" instead'
  if (token === '#!') return 'drop "#!"'
  return 'drop the "$" before the letter or bracket'
}

/** Quotes the token at `index` with its 1-based character position and up to 16 characters around it. */
function located(text: string, index: number, token: string): string {
  const from = Math.max(0, index - 16)
  const to = Math.min(text.length, index + token.length + 16)
  const around = `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`
  return `"${token}" at character ${Array.from(text.slice(0, index)).length + 1} (${around})`
}

/** The word a delimiter-led match starts on: the match without its leading delimiter, through the next space. */
function wordAt(text: string, match: RegExpExecArray, delimiters: RegExp): [number, string] {
  const index = match.index + match[0].length - match[0].replace(delimiters, '').length
  return [index, text.slice(index).replace(/\s.*$/su, '').slice(0, 40)]
}

/**
 * Accepts ordinary prose as one line, not obvious shell syntax or local-path instructions; line breaks are joined.
 * This is input hygiene, not a substitute for fixed argv or an independent content policy.
 * @param value Proposed text.
 * @param field Trusted name for validation errors.
 * @param max Maximum UTF-8 byte length.
 * @returns Trimmed one-line plain text, or throws a TextRuleError that says where the text broke which rule.
 */
export function validateText(value: string, field: string, max: number): string {
  const text = value.trim().replace(LINE_BREAKS, (_breaks: string, offset: number, whole: string) =>
    SENTENCE_END.test(whole.slice(0, offset)) ? ' ' : '; ')
  const refuse = (rule: TextRule, reason: string): never => { throw new TextRuleError(field, rule, max, reason) }
  if (!text) refuse('empty', 'it is empty.')
  const bytes = Buffer.byteLength(text)
  if (bytes > max) refuse('length', `it is ${bytes} UTF-8 bytes; shorten it by at least ${bytes - max}.`)
  const control = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.exec(text)
  if (control !== null) {
    // The match is one code point, so codePointAt(0) is always defined.
    const code = Number(control[0].codePointAt(0)).toString(16).toUpperCase().padStart(4, '0')
    refuse('control', `it has the invisible character U+${code} at character ${Array.from(text.slice(0, control.index)).length + 1}; remove it.`)
  }
  const shell = SHELL_SYNTAX.exec(text)
  if (shell !== null) {
    const token = shell[0].trim()
    refuse('shell-syntax', `${located(text, shell.index + shell[0].indexOf(token), token)} reads as shell syntax; ${shellAdvice(token)}.`)
  }
  const path = LOCAL_PATH.exec(text)
  if (path !== null) {
    const [index, token] = wordAt(text, path, /^[\s('"[=]/u)
    refuse('local-path', `${located(text, index, token)} reads as a local path; give the full https:// URL, or drop the leading "/", "~" or "./".`)
  }
  const command = EXECUTABLE.exec(text) ?? COMMAND_TAIL.exec(text)
  if (command !== null) {
    const [index, token] = wordAt(text, command, /^[\s;&]+/u)
    refuse('command', `${located(text, index, token)} reads as a command to run; rephrase so no command name starts the text `
      + 'or a clause after ";" or "&" (for example "uses Python").')
  }
  return text
}

function pathParts(path: string): string[] | undefined {
  if (path.length > MAX_PATH_LENGTH) return undefined
  const parts = path.split('/')
  if (parts.some((part, i) => (i !== 0 || part !== '.agents') && (
    !/^[A-Za-z0-9_]/.test(part) || /[^A-Za-z0-9_ .()-]/.test(part) || /[ .]$/.test(part)
  ))) return undefined
  return parts
}

function canWrite(parts: readonly string[]): boolean {
  return parts.length === 1 && (parts[0] === 'TODO.md' || parts[0] === 'answers.md')
    || parts.length > 1 && (parts[0] === 'logs' || parts[0] === 'cover_letters')
}

function canRead(parts: readonly string[]): boolean {
  return canWrite(parts) || parts.length === 1 && (parts[0] === 'SKILL.md' || parts[0]?.startsWith('jobtracker') === true)
    || parts.length === 2 && ((parts[0] === 'references' && parts[1]?.endsWith('.md') === true)
      || (parts[0] === 'private' && parts[1] === 'resume.txt'))
    || parts.length >= 4 && parts[0] === '.agents' && parts[1] === 'skills' && parts[2] === 'job-apply'
}

function sameFile(expected: Stats, actual: Stats): boolean {
  return expected.dev === actual.dev && expected.ino === actual.ino
}

function regularFile(stat: Stats | undefined): stat is Stats {
  return stat?.isFile() === true && stat.nlink === 1
}

function sameVersion(expected: Stats, actual: Stats | undefined): boolean {
  return regularFile(actual) && sameFile(expected, actual) && expected.size === actual.size
    && expected.mtimeMs === actual.mtimeMs && expected.ctimeMs === actual.ctimeMs
}

function validateWriteText(text: string): void {
  if (Buffer.byteLength(text) > MAX_WRITE_BYTES || NON_TEXT.test(text) || /\p{Cs}/u.test(text)) {
    throw new Error('Repository writes accept UTF-8 text up to 64 KiB, without binary control bytes.')
  }
}

function editText(edit: TargetedEdit, current: string): string {
  if (edit.kind === 'append') {
    const separator = current.length === 0 || current.endsWith('\n') ? '' : '\n'
    const terminator = edit.text.endsWith('\n') ? '' : '\n'
    return current + separator + edit.text + terminator
  }
  const start = current.indexOf(edit.oldText)
  if (start === -1) throw new Error('Replace requires exactly one literal match; found none.')
  if (current.indexOf(edit.oldText, start + 1) !== -1) throw new Error('Replace requires exactly one literal match; found more than one.')
  return current.slice(0, start) + edit.text + current.slice(start + edit.oldText.length)
}

/** A pull was undone because uncommitted edits changed the same lines as the pulled commits. */
class AutostashConflict extends Error {
  /** @param files Repository-relative paths that conflicted. */
  constructor(files: readonly string[]) {
    super(`Pull was undone: uncommitted edits in ${files.slice(0, 10).join(', ')} change the same lines as another runner's commits. `
      + 'The clone is as it was before the pull and the edits are kept: commit them, then pull again.')
  }
}

async function inspect(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

function nulRecords(output: string): string[] {
  if (output === '') return []
  if (!output.endsWith('\0')) throw new Error('Git returned an incomplete record.')
  return output.slice(0, -1).split('\0')
}

function readableParts(path: string): string[] {
  const parts = pathParts(path)
  if (!parts || !canRead(parts)) throw new Error('This repository path is not readable by the job tool.')
  return parts
}

async function readAtMost(handle: FileHandle): Promise<Buffer> {
  const buffer = Buffer.alloc(MAX_SCAN + 1)
  let end = 0
  while (end < buffer.length) {
    const { bytesRead } = await handle.read(buffer, end, buffer.length - end, end)
    if (bytesRead === 0) break
    end += bytesRead
  }
  return buffer.subarray(0, end)
}

/**
 * Name the directories beside a missing one, so a mistyped or guessed path can be corrected in one call.
 * @param directory Absolute directory that exists.
 * @param shown Its path relative to the clone, '' for the root.
 * @returns A sentence listing up to 20 subdirectories, or '' when there are none or they cannot be listed.
 */
async function siblings(directory: string, shown: string): Promise<string> {
  try {
    const names = (await readdir(directory, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name).sort()
    if (names.length === 0) return ''
    const listed = names.slice(0, 20).map(name => `${shown === '' ? '' : `${shown}/`}${name}/`).join(', ')
    return ` Directories there: ${listed}${names.length > 20 ? `, and ${String(names.length - 20)} more` : ''}.`
  } catch {
    return ''
  }
}

function sliceLines(buffer: Buffer, start: number, limit: number, maxResult = MAX_RESULT): string {
  const capped = buffer.length > MAX_SCAN
  const scanned = buffer.subarray(0, MAX_SCAN)
  let offset = 0
  for (let row = 1; row < start; row += 1) {
    const newline = scanned.indexOf(10, offset)
    if (newline === -1) {
      if (capped) throw new Error(`Requested line is beyond the ${MAX_SCAN}-byte read window.`)
      return ''
    }
    offset = newline + 1
  }
  if (offset === scanned.length && capped) throw new Error(`Requested line is beyond the ${MAX_SCAN}-byte read window.`)
  let end = offset
  let truncatedByScan = false
  for (let row = 0; row < limit && end < scanned.length; row += 1) {
    const newline = scanned.indexOf(10, end)
    end = newline === -1 ? scanned.length : newline + 1
    if (capped && end === scanned.length && (newline === -1 || row + 1 < limit)) truncatedByScan = true
  }
  const cut = end - offset > maxResult
  const truncated = cut || truncatedByScan
  const stop = truncated ? Math.min(end, offset + maxResult - NOTE_BYTES) : end
  // A cut read names the line to go on with: the job skill and answers.md outgrew one read, and their ends are the hard
  // rules and the newest answers (#174).
  let note = ''
  if (truncated) {
    let next = start
    for (let at = scanned.indexOf(10, offset); at !== -1 && at < stop; at = scanned.indexOf(10, at + 1)) next += 1
    note = cut && next > start ? `\n[Read truncated by the byte limit. The file goes on: job_repo read it with start ${String(next)}.]` : '\n[Read truncated by the byte limit.]'
  } else if (limit === MAX_LINES && end < scanned.length) {
    note = `[Read stopped after ${String(MAX_LINES)} lines. The file goes on: job_repo read it with start ${String(start + MAX_LINES)}.]`
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(
    scanned.subarray(offset, stop),
    { stream: truncated },
  )
  if (NON_TEXT.test(text)) throw new Error('Repository file contains non-text bytes.')
  return text + note
}

/**
 * Operates inside a canonical, deployment-controlled clone. Callers serialize operations;
 * other processes must not replace its root, path parents, or Git metadata during an operation.
 */
export class JobRepository {
  readonly #root: string
  readonly #run: CommandRunner

  constructor(root: string, run: CommandRunner) {
    if (!isAbsolute(root) || resolve(root) !== root) throw new Error('The job repository root must be an absolute normalized path.')
    this.#root = root
    this.#run = run
  }

  async #rootStat(): Promise<Stats> {
    const root = await lstat(this.#root)
    if (!root.isDirectory() || await realpath(this.#root) !== this.#root) {
      throw new Error('The job repository root must be a canonical directory, not a symlink.')
    }
    return root
  }

  async #parents(parts: readonly string[], expectedRoot: Stats, create = false): Promise<string> {
    if (!sameFile(expectedRoot, await this.#rootStat())) throw new Error('The job repository root changed during the operation.')
    let parent = this.#root
    for (const [depth, part] of parts.slice(0, -1).entries()) {
      parent = join(parent, part)
      if (create && await inspect(parent) === undefined) await mkdir(parent, { mode: 0o700 })
      const found = await inspect(parent)
      if (!found?.isDirectory() || await realpath(parent) !== parent) {
        const named = parts.slice(0, depth + 1).join('/')
        const why = found === undefined ? 'does not exist'
          : found.isSymbolicLink() || found.isDirectory() ? 'is reached through a link' : 'is not a directory'
        // The skill's text names `references/<name>.md`; a worker that copies that name meets this one place, and the refusal
        // says where the file is (34 reads a day).
        const hint = found === undefined && depth === 0 && part === 'references' ? await this.#skillReference(parts.slice(depth).join('/')) : ''
        throw new Error(`Repository path parents must be real directories within the clone: ${named}/ ${why}.`
          + (found === undefined ? await siblings(dirname(parent), parts.slice(0, depth).join('/')) : '') + hint)
      }
    }
    return parent
  }

  /**
   * The skill path a bare `references/<name>.md` stands for, when that file really is there.
   * @param path - the refused repository-relative path, slash-separated.
   * @returns A sentence naming the skill path, or '' when there is no such regular file.
   */
  async #skillReference(path: string): Promise<string> {
    const candidate = `.agents/skills/job-apply/${path}`
    return regularFile(await inspect(join(this.#root, candidate))) ? ` Did you mean ${candidate}?` : ''
  }

  async #verifyOpen(handle: FileHandle, path: string, parts: readonly string[], root: Stats): Promise<Stats> {
    await this.#parents(parts, root)
    const opened = await handle.stat()
    const current = await inspect(path)
    if (!regularFile(opened) || !regularFile(current) || !sameFile(opened, current) || await realpath(path) !== path) {
      throw new Error('Repository file must be a regular file with no links.')
    }
    return opened
  }

  /**
   * Reads one allowlisted regular UTF-8 file without following symlinks.
   * @param path Slash-separated path relative to the repository root.
   * @param start First line number (one-based).
   * @param limit Maximum lines to return, up to 400.
   * @returns File text in the requested window, bounded to 64 KiB; a read cut by either limit ends with the line to go on with.
   */
  async read(path: string, start = 1, limit = MAX_LINES): Promise<string> {
    const parts = readableParts(path)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(limit) || limit < 1) {
      throw new Error(`Start must be a whole line number and limit a whole number from 1 through ${String(MAX_LINES)}`
        + ` (got start ${String(start)}, limit ${String(limit)}); omit both to read the first ${String(MAX_LINES)} lines.`)
    }
    // Workers asked for start 0 or a limit above the cap 88 times in one round and retried each refusal; the nearest
    // window is what they meant.
    const first = Math.max(start, 1)
    const count = Math.min(limit, MAX_LINES)
    return sliceLines(await this.#readText(path, parts), first, count)
  }

  /**
   * Read a whole allowlisted file, past the line and byte limits of {@link read}: for a caller that has no way to ask for
   * the rest. A file over 128 KiB is cut and ends with the line to go on with, like a cut {@link read}.
   * @param path Repository-relative allowlisted path.
   * @returns The file's text.
   * @throws Error - when the path is not allowlisted or the file is not a regular UTF-8 file.
   */
  async readWhole(path: string): Promise<string> {
    const parts = readableParts(path)
    return sliceLines(await this.#readText(path, parts), 1, Number.POSITIVE_INFINITY, MAX_WHOLE)
  }

  /**
   * Finds the lines of one allowlisted file that contain a literal, case-insensitive query, so a long answers or
   * skill file can be consulted without reading it whole: the job lead re-read answers.md (22k characters) and the
   * skill (26k) after each compaction to look up one entry.
   * @param path Slash-separated path relative to the repository root.
   * @param query Nonempty literal text to look for.
   * @returns Up to 40 matching lines with their line numbers, each cut to 400 characters, and the match count.
   */
  async search(path: string, query: string): Promise<string> {
    const parts = readableParts(path)
    const needle = query.trim().toLowerCase()
    if (needle === '') throw new Error('Search needs a nonempty query.')
    const lines = (await this.#readText(path, parts)).subarray(0, MAX_SCAN).toString('utf8').split('\n')
    const hits = lines.flatMap((line, index) => line.toLowerCase().includes(needle) ? [{ number: index + 1, line }] : [])
    if (hits.length === 0) return `No line of ${path} contains "${query.trim()}" (${String(lines.length)} lines).`
    const shown = hits.slice(0, SEARCH_MATCHES).map(({ number, line }) =>
      `${String(number)}: ${line.length > SEARCH_LINE_CHARS ? `${line.slice(0, SEARCH_LINE_CHARS)}…` : line}`)
    const more = hits.length > SEARCH_MATCHES ? `\n(${String(hits.length - SEARCH_MATCHES)} more matches; narrow the query, or read from a line number with start and limit.)` : ''
    return `${String(hits.length)} matching line(s) in ${path}:\n${shown.join('\n')}${more}`
  }

  async #readText(path: string, parts: readonly string[]): Promise<Buffer> {
    const root = await this.#rootStat()
    await this.#parents(parts, root)
    const file = join(this.#root, path)
    if (!regularFile(await inspect(file))) throw new Error('Repository file must be a regular file with no links.')
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      await this.#verifyOpen(handle, file, parts, root)
      return await readAtMost(handle)
    } finally {
      await handle.close()
    }
  }

  /**
   * Replace one bounded UTF-8 text document atomically inside allowlisted repository directories.
   * @param path Relative destination path, never a symlink or hardlink.
   * @param text Complete file content, including any requested final newline.
   * @returns The written relative path.
   */
  async write(path: string, text: string): Promise<string> {
    return this.#edit(path, { kind: 'write', text })
  }

  /**
   * Append complete lines atomically, creating the file if needed and adding missing LF separators.
   * @param path Allowlisted relative text path.
   * @param text Nonempty text up to 64 KiB; preserves supplied line breaks.
   * @returns The written relative path. The original and resulting files are limited to 1 MiB.
   */
  async append(path: string, text: string): Promise<string> {
    return this.#edit(path, { kind: 'append', text })
  }

  /**
   * Replace exactly one literal occurrence in an existing file, or leave the file unchanged.
   * @param path Allowlisted relative text path.
   * @param oldText Nonempty literal text up to 64 KiB that must occur exactly once.
   * @param text Literal replacement up to 64 KiB; empty text removes the match.
   * @returns The written relative path. The original and resulting files are limited to 1 MiB.
   */
  async replace(path: string, oldText: string, text: string): Promise<string> {
    return this.#edit(path, { kind: 'replace', oldText, text })
  }

  async #readForEdit(file: string, parts: readonly string[], root: Stats, existing: Stats): Promise<string> {
    if (existing.size > MAX_SCAN) throw new Error(EDIT_FILE_LIMIT)
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = await this.#verifyOpen(handle, file, parts, root)
      if (!sameVersion(existing, opened)) throw new Error('Repository output changed while writing. Read it again before retrying.')
      const bytes = await readAtMost(handle)
      if (bytes.length > MAX_SCAN) throw new Error(EDIT_FILE_LIMIT)
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      } catch (error) {
        throw new Error('Targeted edits require valid UTF-8 text.', { cause: error })
      }
      if (NON_TEXT.test(text)) throw new Error('Targeted edits require UTF-8 text without binary control bytes.')
      return text
    } finally {
      await handle.close()
    }
  }

  async #edit(path: string, edit: DocumentEdit): Promise<string> {
    const parts = pathParts(path)
    if (!parts || !canWrite(parts)) throw new Error('This repository path is not writable by the job tool.')
    if (parts[0] === 'cover_letters' && !/\.md$/u.test(path)) throw new Error('Write a Markdown cover letter, then use the scoped converter for a document.')
    validateWriteText(edit.text)
    if (edit.kind === 'append' && edit.text === '') throw new Error('Append requires nonempty text.')
    if (edit.kind === 'replace') {
      if (edit.oldText === '') throw new Error('Replace requires nonempty oldText.')
      validateWriteText(edit.oldText)
    }
    const root = await this.#rootStat()
    const parent = await this.#parents(parts, root, edit.kind !== 'replace')
    const file = join(this.#root, path)
    const existing = await inspect(file)
    if (existing !== undefined && (!regularFile(existing) || await realpath(file) !== file)) {
      throw new Error('Repository output must be a regular file with no links.')
    }
    let text = edit.text
    if (edit.kind !== 'write') {
      if (edit.kind === 'replace' && existing === undefined) throw new Error('Replace requires an existing file.')
      text = editText(edit, existing === undefined ? '' : await this.#readForEdit(file, parts, root, existing))
      if (Buffer.byteLength(text) > MAX_SCAN) throw new Error(EDIT_FILE_LIMIT)
    }
    const tmp = await mkdtemp(join(parent, '.dsh-write-'))
    const data = join(tmp, 'text')
    let staged = false
    try {
      const handle = await open(data, 'wx', 0o600)
      staged = true
      try {
        await handle.writeFile(text, 'utf8')
        if (edit.kind !== 'write' && existing !== undefined) await handle.chmod(existing.mode & 0o777)
      } finally {
        await handle.close()
      }
      await this.#parents(parts, root)
      // Keep the final check and rename in one JS turn across preset mounts in this Host.
      const current = lstatSync(file, { throwIfNoEntry: false })
      if (existing === undefined ? current !== undefined : !sameVersion(existing, current)) {
        throw new Error('Repository output changed while writing. Read it again before retrying.')
      }
      renameSync(data, file)
      staged = false
    } finally {
      try { if (staged) await unlink(data) } finally { await rmdir(tmp) }
    }
    return path
  }

  /**
   * Appends one validated line to today's log in the server's local timezone.
   * @param text Plain log message.
   * @returns The repository-relative path of the log.
   */
  async log(text: string): Promise<string> {
    const line = validateText(text, 'Log message', MAX_LOG_BYTES)
    const root = await this.#rootStat()
    const now = new Date()
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const name = `${day}.log`
    const parts = ['logs', name]
    const logs = join(this.#root, 'logs')
    if (await inspect(logs) === undefined) await mkdir(logs, { mode: 0o700 })
    await this.#parents(parts, root)
    const path = join(logs, name)
    const existing = await inspect(path)
    if (existing && !regularFile(existing)) throw new Error('Daily log must be a regular file with no links.')
    const create = existing ? 0 : constants.O_CREAT | constants.O_EXCL
    const handle = await open(path, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK | create, 0o600)
    try {
      const stat = await this.#verifyOpen(handle, path, parts, root)
      if (stat.size > 0) {
        const last = Buffer.alloc(1)
        const { bytesRead } = await handle.read(last, 0, 1, stat.size - 1)
        if (bytesRead !== 1 || last[0] !== 10) throw new Error('The daily log does not end in a complete line.')
      }
      await handle.writeFile(`${line}\n`, 'utf-8')
    } finally {
      await handle.close()
    }
    return parts.join('/')
  }

  #git(args: readonly string[], signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    return this.#run('git', [...GIT_OPTIONS, `--git-dir=${join(this.#root, '.git')}`, `--work-tree=${this.#root}`, '-C', this.#root, ...args], signal)
  }

  async #checkClone(root: Stats, signal: AbortSignal): Promise<void> {
    const configParts = ['.git', 'config']
    const dotGit = await this.#parents(configParts, root)
    if (!regularFile(await inspect(join(dotGit, 'config'))) || await inspect(join(dotGit, 'commondir'))) {
      throw new Error('Git operations require an ordinary clone with its own regular local config.')
    }
    const list = ['config', '--null', '--name-only', '--list']
    const local = nulRecords(await this.#git([...list, '--local', '--no-includes'], signal))
    // Upstream tracking of other local branches (follow-up PR branches) runs nothing, so it is not a reason to refuse.
    if (local.some(key => !CLONE_KEYS.has(key) && !BRANCH_TRACKING.test(key))) throw new Error('The clone has unsupported local Git configuration.')
    const effective = nulRecords(await this.#git(list, signal))
    const executableConfig = [
      /^filter\./i, /^merge\..+\.driver$/i, /^url\..+\.(?:insteadof|pushinsteadof)$/i, /^remote\..+\.(?:vcs|receivepack|uploadpack)$/i,
    ]
    if (effective.some(key => executableConfig.some(pattern => pattern.test(key)))) {
      throw new Error('Git filters, custom merge drivers, remote helpers, and URL rewrites are not supported.')
    }
  }

  async #status(signal: AbortSignal): Promise<Array<{ path: string; state: string }>> {
    const output = await this.#git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=all'], signal)
    return nulRecords(output).flatMap((record) => {
      const state = record.slice(0, 2)
      const path = record.slice(3)
      if (!/^[ MADCTU?!]{2}$/.test(state) || record[2] !== ' ') throw new Error('Git returned an unexpected status record.')
      const parts = pathParts(path)
      return parts && canWrite(parts) ? [{ path, state }] : []
    })
  }

  async #commit(root: Stats, message: string, paths: readonly string[] | undefined, signal: AbortSignal): Promise<string> {
    const changes = await this.#status(signal)
    const stateOf = new Map(changes.map(({ path, state }) => [path, state]))
    const selected = [...new Set(paths ?? changes.map(({ path }) => path))]
    if (selected.length === 0 || selected.length > MAX_COMMIT_PATHS) {
      throw new Error(`A job commit needs 1 through ${MAX_COMMIT_PATHS} changed repository paths.`)
    }
    const commitPaths: string[] = []
    const untracked: string[] = []
    for (const path of selected) {
      const parts = pathParts(path)
      const state = stateOf.get(path)
      if (!parts || !canWrite(parts) || !state) throw new Error('Commit paths must be changed, allowlisted files in the clone.')
      await this.#parents(parts, root)
      const file = join(this.#root, path)
      if (!regularFile(await inspect(file)) || await realpath(file) !== file) {
        if (!paths) continue
        throw new Error('Commit paths must be existing regular files with no links.')
      }
      commitPaths.push(path)
      if (state === '??') untracked.push(path)
    }
    if (commitPaths.length === 0) throw new Error('No changed, allowlisted regular files to commit.')
    // Intent-to-add admits explicitly selected new files without staging their contents.
    if (untracked.length > 0) await this.#git(['add', '--intent-to-add', '--', ...untracked], signal)
    // --only builds the commit from these working-tree paths, never the rest of the index.
    return this.#git(['commit', '--only', '--no-verify', '--no-gpg-sign', '--cleanup=verbatim', `--message=${message}`, '--', ...commitPaths], signal)
  }

  /**
   * Undo a pull whose autostash did not apply. Git still exits 0 then: it leaves `<<<<<<<` markers in the files, keeps the
   * edits in a stash the job tools cannot reach, and the next commit would push the markers to every runner. The clone goes
   * back to where it was before the pull, uncommitted edits included.
   * @param head Commit the clone was on before the pull.
   * @throws AutostashConflict - naming the files, once the clone is restored; nothing is thrown when no file conflicts.
   */
  async #undoConflictedAutostash(head: string): Promise<void> {
    // Not the caller's signal: a cancelled turn between the reset and the pop would leave the edits in the stash.
    const { signal } = new AbortController()
    const conflicted = nulRecords(await this.#git(['diff', '--name-only', '-z', '--diff-filter=U'], signal))
    if (conflicted.length === 0) return
    await this.#git(['reset', '--hard', head], signal)
    await this.#git(['stash', 'pop'], signal)
    throw new AutostashConflict(conflicted)
  }

  /**
   * Runs a fixed job repository operation. Network operations require the exact pinned origin.
   * @param operation Git operation to perform.
   * @param message Commit message; omit for other operations.
   * @param paths Exact allowlisted paths for commits; omit to use eligible changed files.
   * @param signal Cancellation signal for child processes.
   * @returns Git output, or a status listing limited to job-tracking paths.
   */
  async git(operation: 'pull' | 'commit' | 'push' | 'status', message: string | undefined, paths: string[] | undefined, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    if (operation !== 'commit' && (message !== undefined || paths !== undefined)) throw new Error('Only commit accepts a message or paths.')
    if (operation === 'commit' && message === undefined) throw new Error('A commit message is required.')
    const cleanMessage = message === undefined ? undefined : validateText(message, 'Commit message', 300)
    if (paths && (paths.length === 0 || paths.length > MAX_COMMIT_PATHS || paths.some((path) => {
      const parts = pathParts(path)
      return !parts || !canWrite(parts)
    }))) throw new Error('Commit paths must contain 1 through 100 allowlisted relative file paths.')
    const root = await this.#rootStat()
    await this.#checkClone(root, signal)
    if (operation === 'status') {
      const changes = await this.#status(signal)
      return changes.map(({ path, state }) => `${state} ${path}`).join('\n') || 'No job-tracking changes.'
    }
    if (await this.#git(['symbolic-ref', '--quiet', 'HEAD'], signal) !== `${MAIN}\n`) {
      throw new Error('The job repository must be on the local main branch.')
    }
    if (operation === 'commit' && cleanMessage !== undefined) return this.#commit(root, cleanMessage, paths, signal)
    if (await this.#git(['remote', 'get-url', '--all', 'origin'], signal) !== `${ORIGIN}\n`
      || await this.#git(['remote', 'get-url', '--push', '--all', 'origin'], signal) !== `${ORIGIN}\n`) {
      throw new Error('Git origin does not match the one configured job repository over HTTPS.')
    }
    switch (operation) {
      case 'pull':
        // Other devices push to main while a run holds local commits, so a fast-forward-only pull would strand the
        // run's pushes. Rebase the local commits (autostash keeps parallel workers' uncommitted edits) and abort a
        // conflicting rebase so the clone never stays mid-rebase.
        try {
          const head = (await this.#git(['rev-parse', '--verify', 'HEAD'], signal)).trim()
          const pulled = await this.#git(['pull', '--rebase', '--autostash', '--no-tags', '--no-recurse-submodules', '--', ORIGIN, MAIN], signal)
          await this.#undoConflictedAutostash(head)
          return pulled
        } catch (error) {
          if (error instanceof AutostashConflict) throw error
          // Name the conflicting files: a bare exit code left the job lead retrying a pull that could never succeed.
          const conflicted = await this.#git(['diff', '--name-only', '-z', '--diff-filter=U'], signal).then(nulRecords, () => [])
          await this.#git(['rebase', '--abort'], signal).catch(() => undefined)
          if (conflicted.length === 0) throw error
          const files = conflicted.slice(0, 10).join(', ')
          throw new Error(`Pull stopped on a rebase conflict in ${files}; the rebase was aborted and local commits are kept. `
            + 'Another runner edited the same lines: re-read those files, commit any edits, and pull again; '
            + 'a repeat conflict is a repository gap to record, not a reason to stop committing.', { cause: error })
        }
      case 'push':
        return this.#git(['push', '--no-verify', '--no-follow-tags', '--recurse-submodules=no', '--', ORIGIN, `${MAIN}:${MAIN}`], signal)
      /* v8 ignore next -- commit returns above once its message check passes, so only pull and push reach this switch */
      default:
        throw new Error('Unsupported job repository operation.')
    }
  }

  /**
   * Commit the job-tracking changes, rebase onto origin main and push, as one tool call. The job lead's per-posting
   * bookkeeping took four model requests (append, commit, pull, push) on a context near 300k tokens; one call
   * replaces the last three. With nothing changed it only pulls and pushes, so earlier local commits still land.
   * @param message One-line commit message; required when job-tracking files changed or paths are given.
   * @param paths Exact allowlisted paths to commit; omit to commit every eligible changed file.
   * @param signal Cancellation signal for child processes.
   * @returns The commit, pull and push outputs, one section each.
   */
  async sync(message: string | undefined, paths: string[] | undefined, signal: AbortSignal): Promise<string> {
    const changed = paths !== undefined || (await this.git('status', undefined, undefined, signal)) !== 'No job-tracking changes.'
    if (changed && message === undefined) throw new Error('Sync needs a commit message when job-tracking files changed.')
    const sections: string[] = []
    sections.push(`commit: ${changed ? (await this.git('commit', message, paths, signal)).trim() || 'done' : 'nothing to commit'}`)
    sections.push(`pull: ${(await this.git('pull', undefined, undefined, signal)).trim() || 'up to date'}`)
    sections.push(`push: ${(await this.git('push', undefined, undefined, signal)).trim() || 'done'}`)
    return sections.join('\n')
  }
}
