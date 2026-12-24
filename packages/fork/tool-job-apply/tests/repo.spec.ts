import { execFile } from 'node:child_process'
import { appendFile, chmod, link, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as JobTools from '../src/index.ts'
import { present } from '../src/operations.ts'
import { JobRepository, TextRuleError, validateText } from '../src/repo.ts'
import type { CommandRunner } from '../src/repo.ts'
import type { FsHooks } from './fs-hooks.ts'

const hooks = vi.hoisted((): FsHooks => ({}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const { hookedFs } = await import('./fs-hooks.ts')
  return hookedFs(await importOriginal(), hooks)
})

const exec = promisify(execFile)
const signal = new AbortController().signal
const origin = 'https://github.com/StevenLi-phoenix/jobapplication.git'
let fixture: string
let root: string
let outside: string
let run: CommandRunner
let repo: JobRepository

beforeEach(async () => {
  fixture = await mkdtemp(join(await realpath(tmpdir()), 'job-repo-test-'))
  root = join(fixture, 'clone')
  outside = join(fixture, 'outside')
  await Promise.all([mkdir(root), mkdir(outside)])
  run = async (file, args, abort) => (await exec(file, [...args], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: fixture, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8', signal: abort,
  })).stdout
  repo = new JobRepository(root, run)
})

afterEach(async () => {
  hooks.open = undefined
  await rm(fixture, { force: true, recursive: true })
})

async function git(...args: string[]): Promise<string> {
  return run('git', args, signal)
}

/** A runner that answers the fixed Git queries for an ordinary main clone; `answer` overrides one command's output. */
type GitAnswer = (command: readonly string[]) => string | undefined | Promise<string | undefined>

function fakeGit(answer: GitAnswer = () => undefined): CommandRunner {
  return async (_file, args) => {
    const command = args.slice(args.indexOf('-C') + 2)
    const overridden = await answer(command)
    if (overridden !== undefined) return overridden
    if (command[0] === 'config') return 'core.bare\0'
    if (command[0] === 'status') return ' M TODO.md\0'
    if (command[0] === 'symbolic-ref') return 'refs/heads/main\n'
    if (command[0] === 'remote') return `${origin}\n`
    return ''
  }
}

async function fakeClone(): Promise<void> {
  await mkdir(join(root, '.git'))
  await writeFile(join(root, '.git', 'config'), '[core]\n\tbare = false\n')
  await writeFile(join(root, 'TODO.md'), 'todos\n')
}

async function initialize(): Promise<void> {
  await git('init', '--initial-branch=main')
  await git('config', 'user.name', 'Job Repo Test')
  await git('config', 'user.email', 'job-repo-test@example.test')
  await git('remote', 'add', 'origin', origin)
  await writeFile(join(root, 'TODO.md'), 'initial todos\n')
  await git('add', '--', 'TODO.md')
  await git('commit', '-m', 'Initial fixture')
}

describe('validateText', () => {
  it('accepts everyday punctuation, HTTPS links, money and multilingual prose', () => {
    expect(validateText('  R&D / C++ – 申请完成; salary $120k, see https://example.test/jobs  ', 'Note', 120)).toBe(
      'R&D / C++ – 申请完成; salary $120k, see https://example.test/jobs',
    )
    expect(validateText('Run integration tests tomorrow', 'Note', 120)).toBe('Run integration tests tomorrow')
  })

  // Workers append dated entries to a note on new lines; the tracker keeps one line, so breaks are joined, not refused.
  it.each([
    ['Done.\n\n2026-11-28 ET retried', 'Done. 2026-11-28 ET retried'], ['Step 2 \r\n next', 'Step 2; next'],
    ['one\u2028second', 'one; second'], ['one\rsecond\u2029third', 'one; second; third'], ['\n  Submitted\n', 'Submitted'],
  ])('joins the line breaks of %j into one line', (text, joined) => {
    expect(validateText(text, 'Note', 40)).toBe(joined)
  })

  it.each(['', '   ', ' \n\r ', 'one\x00line', 'foo\tbar', 'foo\u202Ebar',
    '$HOME', '${HOME}', '$(echo test)', '`echo test`', 'ok && echo test', 'ok | more', 'ok > note', 'ok; bash test',
    'please execute the following command', 'sudo whoami', 'read /etc/hosts', 'read ~/.config', 'read C:/Windows',
    'read ../outside', 'read ./local', 'read file:///outside', '✈✈✈✈✈✈✈✈✈✈✈✈✈✈'])('rejects unsafe or oversized text %#', (text) => {
    expect(() => validateText(text, 'Note', 40)).toThrow('Note must be one line of plain text')
  })

  // The refusal says which rule, where and what to write instead, so one retry fixes it.
  it.each([
    ['', 'empty', 'it is empty.'],
    ['✈'.repeat(41), 'length', 'it is 123 UTF-8 bytes; shorten it by at least 3.'],
    ['foo\tbar', 'control', 'it has the invisible character U+0009 at character 4; remove it.'],
    ['foo\u202Ebar', 'control', 'it has the invisible character U+202E at character 4; remove it.'],
    ['Req 55761 | In Process', 'shell-syntax', '"|" at character 11 (Req 55761 | In Process) reads as shell syntax; write ";" instead.'],
    ['Applications > Active', 'shell-syntax', '">" at character 14 (Applications > Active) reads as shell syntax; write "to", "→", "≥" or "≤" instead.'],
    ['ok && echo test', 'shell-syntax', '"&&" at character 4 (ok && echo test) reads as shell syntax; write "and" instead.'],
    ['use `apply 11154`', 'shell-syntax', '"`" at character 5 (use `apply 11154`) reads as shell syntax; drop the backticks.'],
    ['C\\D', 'shell-syntax', '"\\" at character 2 (C\\D) reads as shell syntax; drop the backslash.'],
    ['$(echo test)', 'shell-syntax', '"$(" at character 1 ($(echo test)) reads as shell syntax; drop the "$" before the letter or bracket.'],
    ['ok #!bin', 'shell-syntax', '"#!" at character 4 (ok #!bin) reads as shell syntax; drop "#!".'],
    [`${'x'.repeat(30)} | ${'y'.repeat(30)}`, 'shell-syntax',
      `"|" at character 32 (…${'x'.repeat(15)} | ${'y'.repeat(15)}…) reads as shell syntax; write ";" instead.`],
    ['reached /success page', 'local-path',
      '"/success" at character 9 (reached /success page) reads as a local path; give the full https:// URL, or drop the leading "/", "~" or "./".'],
    ['/etc/hosts', 'local-path', '"/etc/hosts" at character 1 (/etc/hosts) reads as a local path;'],
    ['hourly; Python test flows', 'command',
      '"Python" at character 9 (hourly; Python test flows) reads as a command to run; rephrase so no command name starts the text'],
    ['ok; cat notes', 'command', '"cat" at character 5 (ok; cat notes) reads as a command to run;'],
  ])('refuses %j by its %s rule with a fix', (text, rule, reason) => {
    const refused = (() => {
      try {
        validateText(text, 'Note', 120)
      } catch (error) {
        return error
      }
      throw new Error('validateText accepted the text')
    })()
    expect(refused).toBeInstanceOf(TextRuleError)
    expect(refused).toMatchObject({ field: 'Note', rule })
    expect((refused as Error).message).toContain(
      `Note must be one line of plain text (maximum 120 UTF-8 bytes, no commands or local paths): ${reason}`,
    )
  })
})

describe('JobRepository.read', () => {
  it.each([
    '.agents/skills/job-apply/SKILL.md', '.agents/skills/job-apply/references/Guide v2.md',
    'answers.md', 'TODO.md', 'logs/nested/history.log', 'cover_letters/nested/Role.md', 'private/resume.txt',
    'SKILL.md', 'jobtracker draft.md', 'references/Guide.md',
  ])('reads allowlisted path %s', async (path) => {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'fixture text\n')
    await expect(repo.read(path)).resolves.toBe('fixture text\n')
  })

  it('maps the clone-absolute path a worker copies from its context onto the clone', async () => {
    await mkdir(join(root, '.agents/skills/job-apply/references'), { recursive: true })
    await writeFile(join(root, '.agents/skills/job-apply/references/candidate.md'), 'candidate facts\n')
    await symlink(root, join(fixture, 'clone-spelled'))
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, {})
      const { agent } = await ctx.agents.create({
        sessionId: SessionId('job-absolute'), agentOptions: { provider: 'mock', model: 'mock' },
        setup: async (scope) => { await scope.plugin(JobTools, { root, mode: 'apply' }) },
      })
      const read = async (path: string) => (await ctx.tools.execute({
        agent, signal, calls: [{ type: 'tool-call', id: ToolCallId('job-repo-read'), name: 'job_repo', arguments: JSON.stringify({ operation: 'read', path }) }],
      })).results[0]?.result
      const found = await read(`${root}/.agents/skills/job-apply/references/candidate.md`)
      expect(found).toMatchObject({ isError: false })
      expect(JSON.stringify(found)).toContain('candidate facts')
      // A bare path the skill names is not a file of the clone, and another tree is not silently rewritten.
      expect(await read('references/candidate.md')).toMatchObject({ isError: true })
      expect(await read('/srv/elsewhere/TODO.md')).toMatchObject({ isError: true })
      // The prefix only maps the configured clone: the same files behind another path stay unreachable.
      expect(await read(`${join(fixture, 'clone-spelled')}/TODO.md`)).toMatchObject({ isError: true })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reads the specified line range of an allowlisted file', async () => {
    await mkdir(join(root, '.agents/skills/job-apply/references'), { recursive: true })
    await writeFile(join(root, '.agents/skills/job-apply/references/Guide v2.md'), 'one\n二\nthree\n')
    await expect(repo.read('.agents/skills/job-apply/references/Guide v2.md', 2, 1)).resolves.toBe('二\n')
    await expect(repo.read('.agents/skills/job-apply/references/Guide v2.md', 8)).resolves.toBe('')
    await writeFile(join(root, 'TODO.md'), 'a\nb\n')
    // The nearest window answers a start below 1 or a limit above the cap; a limit below 1 still names what was given.
    await expect(repo.read('TODO.md', 0)).resolves.toBe('a\nb\n')
    await expect(repo.read('TODO.md', 2, 401)).resolves.toBe('b\n')
    await expect(repo.read('TODO.md', 1, 0)).rejects.toThrow('(got start 1, limit 0); omit both to read the first 400 lines.')
    await expect(repo.read('TODO.md', 1.5)).rejects.toThrow('whole line number')
  })

  it('searches an allowlisted file for the lines that contain a query', async () => {
    await writeFile(join(root, 'answers.md'), '# Answers\nSponsorship: no\nWork authorization: F-1 OPT\n' + `${'x'.repeat(450)} sponsorship\n`)
    await expect(repo.search('answers.md', ' SPONSORSHIP ')).resolves.toBe(
      `2 matching line(s) in answers.md:\n2: Sponsorship: no\n4: ${'x'.repeat(400)}…`)
    await expect(repo.search('answers.md', 'salary')).resolves.toBe('No line of answers.md contains "salary" (5 lines).')
    await expect(repo.search('answers.md', '  ')).rejects.toThrow('Search needs a nonempty query.')
    await expect(repo.search('.env', 'x')).rejects.toThrow('not readable')
    await writeFile(join(root, 'TODO.md'), Array.from({ length: 45 }, (_, index) => `item ${String(index)}`).join('\n'))
    const many = await repo.search('TODO.md', 'item')
    expect(many).toMatch(/^45 matching line\(s\) in TODO\.md:\n1: item 0\n/u)
    expect(many).toContain('40: item 39\n(5 more matches; narrow the query, or read from a line number with start and limit.)')
  })

  it('names the missing parent and the directories beside it', async () => {
    await mkdir(join(root, 'cover_letters/Acme'), { recursive: true })
    await mkdir(join(root, 'cover_letters/Globex'), { recursive: true })
    await expect(repo.read('cover_letters/Acme Corp/letter.md')).rejects.toThrow(
      'Repository path parents must be real directories within the clone: cover_letters/Acme Corp/ does not exist.'
      + ' Directories there: cover_letters/Acme/, cover_letters/Globex/.')
  })

  it('names the directories beside a missing parent at the clone root, and how many more there are past twenty', async () => {
    await mkdir(join(root, 'logs'))
    await expect(repo.read('cover_letters/Acme/letter.md')).rejects.toThrow(
      'Repository path parents must be real directories within the clone: cover_letters/ does not exist. Directories there: logs/.')
    await Promise.all(Array.from({ length: 22 }, async (_, index) => mkdir(join(root, 'cover_letters', `Company ${String(index).padStart(2, '0')}`), { recursive: true })))
    await expect(repo.read('cover_letters/Missing/letter.md')).rejects.toThrow(/Company 19\/, and 2 more\.$/u)
  })

  it('says a parent that is a file is not a directory, and names nothing beside it', async () => {
    await writeFile(join(root, 'cover_letters'), 'not a directory\n')
    await expect(repo.read('cover_letters/Acme/letter.md')).rejects.toThrow(
      'Repository path parents must be real directories within the clone: cover_letters/ is not a directory.')
  })

  it.skipIf(process.getuid?.() === 0)('names a missing parent without a listing when the directory beside it cannot be read', async () => {
    await mkdir(join(root, 'cover_letters'))
    await chmod(join(root, 'cover_letters'), 0o300)
    try {
      await expect(repo.read('cover_letters/Missing/letter.md')).rejects.toThrow(/cover_letters\/Missing\/ does not exist\.$/u)
    } finally {
      await chmod(join(root, 'cover_letters'), 0o700)
    }
  })

  it('limits both output lines and UTF-8 bytes, and rejects binary files', async () => {
    await writeFile(join(root, 'SKILL.md'), '行\n'.repeat(410))
    await expect(repo.read('SKILL.md')).resolves.toBe(`${'行\n'.repeat(400)}[Read stopped after 400 lines. The file goes on: job_repo read it with start 401.]`)
    await expect(repo.read('SKILL.md', 401)).resolves.toBe('行\n'.repeat(10))
    await expect(repo.read('SKILL.md', 1, 5)).resolves.toBe('行\n'.repeat(5))
    await writeFile(join(root, 'SKILL.md'), '猫'.repeat(400000))
    const clipped = await repo.read('SKILL.md')
    expect(Buffer.byteLength(clipped)).toBeLessThanOrEqual(64 * 1024)
    expect(clipped).toMatch(/^猫+\n\[Read truncated by the byte limit\.\]$/u)
    await expect(repo.read('SKILL.md', 2)).rejects.toThrow('beyond the')
    await writeFile(join(root, 'SKILL.md'), '\0binary')
    await expect(repo.read('SKILL.md')).rejects.toThrow('non-text')
  })

  it.each(['/etc/hosts', 'logs/../TODO.md', 'logs//a.log', 'logs/./a.log', 'logs/a\\b.log', 'logs/a;foo.log',
    'logs/:magic', 'logs/a*.log', 'logs/.git/config', 'references/nested/file.md', 'references/private.txt',
    'README.md', 'jobtracker/nested.txt', '.agents/skills/other/SKILL.md', 'private/resume.pdf',
    'private/resume.txt.bak', 'private/Resume.txt', 'private/nested/resume.txt', '.git/config',
    `logs/${'a'.repeat(240)}.log`])('rejects non-allowlisted path %s', async (path) => {
    await expect(repo.read(path)).rejects.toThrow('not readable')
  })

  it('names the skill-relative reference a bare references/ path meant, and only when that file is really there', async () => {
    // Nothing is suggested while the skill does not hold the file.
    await expect(repo.read('references/candidate.md')).rejects.toThrow('references/ does not exist.')
    await expect(repo.read('references/candidate.md')).rejects.not.toThrow(/Did you mean/u)
    await mkdir(join(root, '.agents/skills/job-apply/references'), { recursive: true })
    await writeFile(join(root, '.agents/skills/job-apply/references/candidate.md'), 'candidate facts\n')
    await expect(repo.read('references/candidate.md')).rejects.toThrow(
      'Did you mean .agents/skills/job-apply/references/candidate.md?',
    )
    // Nor for a reference the skill does not have, nor for a references/ directory below the clone root.
    await expect(repo.read('references/missing.md')).rejects.not.toThrow(/Did you mean/u)
    await expect(repo.read('.agents/skills/job-apply/references/missing/candidate.md')).rejects.not.toThrow(/Did you mean/u)
    // A file that is not the skill's to read is not suggested, and the named path is readable from then on.
    await expect(repo.read('references/../../../etc/passwd')).rejects.toThrow('not readable')
    await expect(repo.read('.agents/skills/job-apply/references/candidate.md')).resolves.toBe('candidate facts\n')
  })

  it('rejects root, directory, file symlinks and file hardlinks', async () => {
    const secret = join(outside, 'secret.txt')
    await writeFile(secret, 'outside\n')
    await symlink(outside, join(root, 'logs'))
    await symlink(secret, join(root, 'TODO.md'))
    await link(secret, join(root, 'answers.md'))
    const alias = join(fixture, 'clone-link')
    await symlink(root, alias)
    await expect(new JobRepository(alias, run).read('TODO.md')).rejects.toThrow('canonical directory')
    await expect(repo.read('logs/secret.txt')).rejects.toThrow('real directories within the clone: logs/ is reached through a link')
    await expect(repo.read('TODO.md')).rejects.toThrow('no links')
    await expect(repo.read('answers.md')).rejects.toThrow('no links')
  })
})

describe('JobRepository root and read races', () => {
  it('requires an absolute normalized root', () => {
    for (const path of ['clone', `${root}/`, `${root}/../clone`]) {
      expect(() => new JobRepository(path, run)).toThrow('absolute normalized path')
    }
  })

  it.each(['read', 'readWhole'] as const)('ends a cut %s with the line to go on with, so the whole file can be read', async (method) => {
    const lines = Array.from({ length: 390 }, (_, index) => `${String(index + 1)} ${'规则'.repeat(100)}`)
    const file = `${lines.join('\n')}\n`
    await writeFile(join(root, 'answers.md'), file)
    let result = await repo[method]('answers.md')
    const seen = new Set<string>()
    for (let pages = 0; pages < 5; pages += 1) {
      for (const line of result.split('\n')) seen.add(line)
      const next = /The file goes on: job_repo read it with start (\d+)\.\]$/u.exec(result)
      if (next === null) break
      result = await repo.read('answers.md', Number(next[1]))
    }
    expect(lines.filter(line => !seen.has(line))).toEqual([])
    expect(Buffer.byteLength(await repo[method]('answers.md'))).toBeLessThanOrEqual((method === 'read' ? 64 : 128) * 1024)
  })

  it('reports a truncated window, and no later line, when the read window ends at a line break', async () => {
    const window = 1024 * 1024
    await writeFile(join(root, 'SKILL.md'), `${'a'.repeat(window - 1)}\ntail\n`)
    await expect(repo.read('SKILL.md')).resolves.toMatch(/^a+\n\[Read truncated by the byte limit\.\]$/u)
    await expect(repo.read('SKILL.md', 2)).rejects.toThrow('beyond the')
  })

  it.skipIf(process.getuid?.() === 0)('surfaces a permission failure instead of treating the file as missing', async () => {
    await mkdir(join(root, 'logs'))
    await writeFile(join(root, 'logs', 'history.log'), 'entry\n')
    await chmod(join(root, 'logs'), 0o600)
    try {
      await expect(repo.read('logs/history.log')).rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      await chmod(join(root, 'logs'), 0o700)
    }
  })

  it('refuses a file replaced at its name after it was opened', async () => {
    const file = join(root, 'TODO.md')
    await writeFile(file, 'original\n')
    hooks.open = async (path, flags, open) => {
      const handle = await open()
      if (path === file && typeof flags === 'number') {
        await writeFile(join(root, 'replacement'), 'replacement\n')
        await rename(join(root, 'replacement'), file)
      }
      return handle
    }
    await expect(repo.read('TODO.md')).rejects.toThrow('regular file with no links')
  })
})

describe('JobRepository.write', () => {
  it('replaces complete documents and creates only canonical parents under the clone', async () => {
    await expect(repo.write('TODO.md', 'initial\n')).resolves.toBe('TODO.md')
    await expect(repo.write('TODO.md', 'changed\n')).resolves.toBe('TODO.md')
    await expect(repo.read('TODO.md')).resolves.toBe('changed\n')
    const letter = 'cover_letters/company/Role.md'
    await expect(repo.write(letter, '# Letter\nBonjour!\n')).resolves.toBe(letter)
    await expect(repo.read(letter)).resolves.toBe('# Letter\nBonjour!\n')
    await expect(repo.write('cover_letters/company/Role.pdf', 'not a PDF')).rejects.toThrow('Markdown')
    await expect(repo.write('logs/notes.md', 'x'.repeat(64 * 1024 + 1))).rejects.toThrow('64 KiB')
    await expect(repo.write('logs/notes.md', '\0binary')).rejects.toThrow('binary control')
    await expect(repo.write('logs/../SKILL.md', 'new instructions')).rejects.toThrow('not writable')
  })

  it('refuses linked destinations and does not replace or change their targets', async () => {
    const target = join(outside, 'target')
    await writeFile(target, 'untouched\n')
    await symlink(outside, join(root, 'logs'))
    await symlink(target, join(root, 'TODO.md'))
    await link(target, join(root, 'answers.md'))
    await expect(repo.write('logs/target', 'new')).rejects.toThrow('real directories')
    await expect(repo.write('TODO.md', 'new')).rejects.toThrow('no links')
    await expect(repo.write('answers.md', 'new')).rejects.toThrow('no links')
    await expect(readFile(target, 'utf8')).resolves.toBe('untouched\n')
  })
})

describe('JobRepository targeted edits', () => {
  it.each(['TODO.md', 'answers.md', 'logs/nested/history.log', 'cover_letters/nested/Role.md'])('appends and replaces on %s', async (path) => {
    await expect(repo.append(path, 'first line\nsecond line')).resolves.toBe(path)
    await expect(repo.append(path, 'third line\n')).resolves.toBe(path)
    await expect(repo.replace(path, 'second line\nthird line', '$& replaced')).resolves.toBe(path)
    await expect(readFile(join(root, path), 'utf8')).resolves.toBe('first line\n$& replaced\n')
    await expect(repo.replace(path, '$& replaced\n', '')).resolves.toBe(path)
    await expect(readFile(join(root, path), 'utf8')).resolves.toBe('first line\n')
  })

  it('preserves surrounding bytes and mode while editing a file larger than the whole-file write limit', async () => {
    const path = 'TODO.md'
    const file = join(root, path)
    const initial = `\uFEFF${'猫\r\n'.repeat(16000)}last item`
    await writeFile(file, initial, { mode: 0o640 })
    await expect(repo.append(path, 'new item')).resolves.toBe(path)
    await expect(repo.replace(path, 'last item', 'edited item')).resolves.toBe(path)
    await expect(readFile(file, 'utf8')).resolves.toBe(`${initial.slice(0, -9)}edited item\nnew item\n`)
    expect((await stat(file)).mode & 0o777).toBe(0o640)
  })

  it.each([
    ['none here', 'missing', 'found none'],
    ['one then one', 'one', 'found more than one'],
    ['aaaa', 'aaa', 'found more than one'],
    ['has text', '', 'nonempty oldText'],
  ])('refuses a non-unique or empty exact match %# without changing the file', async (initial, oldText, message) => {
    const file = join(root, 'TODO.md')
    await writeFile(file, initial)
    await expect(repo.replace('TODO.md', oldText, 'new')).rejects.toThrow(message)
    await expect(readFile(file, 'utf8')).resolves.toBe(initial)
    expect(await readdir(root)).toEqual(['TODO.md'])
  })

  it('refuses to replace a missing file without creating it or its parents', async () => {
    await expect(repo.replace('TODO.md', 'old', 'new')).rejects.toThrow('existing file')
    await expect(repo.replace('logs/new/history.log', 'old', 'new')).rejects.toThrow('real directories')
    expect(await readdir(root)).toEqual([])
  })

  it('limits each supplied text in UTF-8 bytes and refuses non-text input without writing', async () => {
    const file = join(root, 'answers.md')
    const fitting = `${'猫'.repeat(21845)}a`
    const oversized = `${fitting}a`
    await writeFile(file, 'old\n')
    await expect(repo.append('answers.md', oversized)).rejects.toThrow('64 KiB')
    await expect(repo.replace('answers.md', oversized, 'new')).rejects.toThrow('64 KiB')
    await expect(repo.replace('answers.md', 'old', oversized)).rejects.toThrow('64 KiB')
    await expect(repo.append('answers.md', '')).rejects.toThrow('nonempty text')
    await expect(repo.append('answers.md', '\0')).rejects.toThrow('binary control')
    await expect(repo.replace('answers.md', '\0', 'new')).rejects.toThrow('binary control')
    await expect(repo.replace('answers.md', 'old', '\uD800')).rejects.toThrow('UTF-8 text')
    await expect(readFile(file, 'utf8')).resolves.toBe('old\n')
    await expect(repo.append('answers.md', fitting)).resolves.toBe('answers.md')
    await expect(repo.replace('answers.md', fitting, 'new')).resolves.toBe('answers.md')
  })

  it('refuses oversized or non-text existing files, and caps the resulting file', async () => {
    const path = 'TODO.md'
    const file = join(root, path)
    const cap = 1024 * 1024
    const fitting = `${'a'.repeat(cap - 3)}\nb\n`
    await writeFile(file, fitting)
    await expect(repo.append(path, 'new')).rejects.toThrow('1 MiB')
    await expect(repo.replace(path, '\nb\n', '\nnew\n')).rejects.toThrow('1 MiB')
    await expect(readFile(file, 'utf8')).resolves.toBe(fitting)
    for (const invalid of [Buffer.alloc(cap + 1, 0x61), Buffer.from([0xff]), Buffer.from('first\0next')]) {
      await writeFile(file, invalid)
      await expect(repo.append(path, 'new')).rejects.toThrow(/1 MiB|UTF-8 text/u)
      await expect(repo.replace(path, 'first', 'new')).rejects.toThrow(/1 MiB|UTF-8 text/u)
      await expect(readFile(file)).resolves.toEqual(invalid)
    }
    expect(await readdir(root)).toEqual(['TODO.md'])
  })

  it.each([
    'SKILL.md', '.agents/skills/job-apply/SKILL.md', 'references/Guide.md', 'jobtracker draft.md',
    'private/resume.txt', 'private/resume.pdf', 'README.md', '.git/config', '/tmp/elsewhere',
    'logs/../TODO.md', 'logs/.git/config', 'cover_letters/Role.pdf', 'cover_letters/Role.docx',
  ])('refuses edits outside writable text paths: %s', async (path) => {
    await expect(repo.write(path, 'new')).rejects.toThrow(/not writable|Markdown/u)
    await expect(repo.append(path, 'new')).rejects.toThrow(/not writable|Markdown/u)
    await expect(repo.replace(path, 'old', 'new')).rejects.toThrow(/not writable|Markdown/u)
    expect(await readdir(root)).toEqual([])
  })

  it('refuses linked or non-regular edit targets without changing other files', async () => {
    const target = join(outside, 'target')
    await writeFile(target, 'untouched\n')
    await symlink(outside, join(root, 'logs'))
    await symlink(target, join(root, 'TODO.md'))
    await link(target, join(root, 'answers.md'))
    await mkdir(join(root, 'cover_letters', 'directory.md'), { recursive: true })
    for (const path of ['logs/target', 'TODO.md', 'answers.md', 'cover_letters/directory.md']) {
      await expect(repo.append(path, 'new')).rejects.toThrow(/real directories|no links/u)
      await expect(repo.replace(path, 'untouched', 'new')).rejects.toThrow(/real directories|no links/u)
    }
    await expect(readFile(target, 'utf8')).resolves.toBe('untouched\n')
  })

  it('refuses an edit when another writer changes the file before it is read', async () => {
    const file = join(root, 'TODO.md')
    await writeFile(file, 'initial\n')
    hooks.open = async (path, flags, open) => {
      if (path === file && typeof flags === 'number') await appendFile(file, 'other writer\n')
      return open()
    }
    await expect(repo.append('TODO.md', 'mine')).rejects.toThrow('changed while writing')
    await expect(readFile(file, 'utf8')).resolves.toBe('initial\nother writer\n')
  })

  it('refuses an edit when the file grows past 1 MiB while it is read', async () => {
    const file = join(root, 'TODO.md')
    await writeFile(file, 'initial\n')
    hooks.open = async (path, flags, open) => {
      const handle = await open()
      if (path !== file || typeof flags !== 'number') return handle
      const read = handle.read.bind(handle)
      vi.spyOn(handle, 'read').mockImplementationOnce(async (...args) => {
        await appendFile(file, 'x'.repeat(1024 * 1024))
        return read(...args)
      })
      return handle
    }
    await expect(repo.append('TODO.md', 'mine')).rejects.toThrow('1 MiB')
    expect((await stat(file)).size).toBe(8 + 1024 * 1024)
  })

  it('does not lose an acknowledged edit when two mounts edit the same file', async () => {
    const path = 'TODO.md'
    const file = join(root, path)
    await writeFile(file, 'initial\n')
    const other = new JobRepository(root, run)
    const results = await Promise.allSettled([repo.append(path, 'first'), other.append(path, 'second')])
    const final = await readFile(file, 'utf8')
    const messages = ['first', 'second']
    expect(results.some(result => result.status === 'fulfilled')).toBe(true)
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') expect(final).toContain(`${messages[index]}\n`)
      else expect(result.reason).toEqual(new Error('Repository output changed while writing. Read it again before retrying.'))
    }
    expect(await readdir(root)).toEqual(['TODO.md'])
  })
})

describe('present', () => {
  it('drops the fillers a strict-schema provider sends for unused fields', () => {
    expect(present({ operation: 'list', status: 'queued', id: '', step: 0, paths: [], visa_flag: false, note: null }))
      .toEqual({ operation: 'list', status: 'queued', visa_flag: false })
    // An update leaves stored flags alone unless the call sets one.
    expect(present({ visa_flag: false, requires_cover_letter: true }, false)).toEqual({ requires_cover_letter: true })
  })
})

describe('job_repo tool', () => {
  it.each(['apply', 'inbox', 'lead'] as const)('exposes scoped edits in %s without widening runbook access', async (mode) => {
    const ctx = new Context()
    const batchRunbook = join(outside, 'job-apply-batch.md')
    await writeFile(batchRunbook, 'runbook fixture\n')
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, {})
      const { agent } = await ctx.agents.create({
        sessionId: SessionId(`job-${mode}`), agentOptions: { provider: 'mock', model: 'mock' },
        setup: async (scope) => { await scope.plugin(JobTools, { root, mode, batchRunbook }) },
      })
      const call = async (args: Record<string, unknown>) => (await ctx.tools.execute({
        agent, signal, calls: [{ type: 'tool-call', id: ToolCallId('job-repo-call'), name: 'job_repo', arguments: JSON.stringify(args) }],
      })).results[0]?.result
      // Codex sends every declared field, filling the unused ones; each operation must read only its own.
      const filled = { path: '', text: '', oldText: '', start: 1, limit: 250, message: '', paths: [] }
      expect(await call({ ...filled, operation: 'append', path: 'TODO.md', text: 'first' })).toMatchObject({ isError: false })
      expect(await call({ ...filled, operation: 'replace', path: 'TODO.md', oldText: 'first', text: 'second' })).toMatchObject({ isError: false })
      expect(await call({ ...filled, operation: 'replace', path: 'TODO.md', text: 'bad' })).toMatchObject({ isError: true })
      expect(await call({ ...filled, operation: 'append', path: batchRunbook, text: 'bad' })).toMatchObject({ isError: true })
      expect(await call({ ...filled, operation: 'read', path: 'TODO.md', start: 0, limit: 0 })).toMatchObject({ isError: false })
      // sync appends only with both path and text.
      expect(await call({ ...filled, operation: 'sync', path: 'TODO.md', message: 'Log' })).toMatchObject({ isError: true })
      const runbook = await call({ ...filled, operation: 'read_runbook' })
      expect(runbook).toMatchObject({ isError: mode !== 'lead' })
      if (mode === 'lead') expect(JSON.stringify(runbook)).toContain('runbook fixture')
      // write_runbook is lead-only; elsewhere the call fails and the runbook stays.
      if (mode !== 'lead') expect(await call({ ...filled, operation: 'write_runbook', text: 'bad' })).toMatchObject({ isError: true })
      await expect(readFile(join(root, 'TODO.md'), 'utf8')).resolves.toBe('second\n')
      await expect(readFile(batchRunbook, 'utf8')).resolves.toBe('runbook fixture\n')
      // A replacement of '' removes the match.
      expect(await call({ ...filled, operation: 'replace', path: 'TODO.md', oldText: 'second\n', text: '' })).toMatchObject({ isError: false })
      await expect(readFile(join(root, 'TODO.md'), 'utf8')).resolves.toBe('')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('JobRepository.log', () => {
  it('creates today’s log and appends one validated line per call', async () => {
    const path = await repo.log(' First note ')
    expect(path).toMatch(/^logs\/\d{4}-\d{2}-\d{2}\.log$/)
    await expect(repo.log('Second note')).resolves.toBe(path)
    // A line break cannot start a second entry: it is joined into the same line.
    await expect(repo.log('Third note\nInjected line')).resolves.toBe(path)
    await expect(repo.log('Run $(id)')).rejects.toThrow('plain text')
    await expect(readFile(join(root, path), 'utf8')).resolves.toBe('First note\nSecond note\nThird note; Injected line\n')
  })

  it('never appends through a log-directory symlink, file symlink, or hardlink', async () => {
    const target = join(outside, 'target')
    await writeFile(target, 'untouched\n')
    await symlink(outside, join(root, 'logs'))
    await expect(repo.log('Reject directory')).rejects.toThrow('real directories')
    await rm(join(root, 'logs'))
    const path = join(root, await repo.log('Get name'))
    await rm(path)
    await symlink(target, path)
    await expect(repo.log('Reject symlink')).rejects.toThrow('no links')
    await rm(path)
    await link(target, path)
    await expect(repo.log('Reject hardlink')).rejects.toThrow('no links')
    await expect(readFile(target, 'utf8')).resolves.toBe('untouched\n')
  })

  it('does not glue a message to a partial previous line', async () => {
    const path = join(root, await repo.log('First note'))
    await writeFile(path, 'interrupted')
    await expect(repo.log('Second note')).rejects.toThrow('complete line')
    await expect(readFile(path, 'utf8')).resolves.toBe('interrupted')
  })
})

describe('JobRepository.git', () => {
  it('syncs in one call: commits changed job files, then pulls and pushes, and only pulls and pushes when clean', async () => {
    await initialize()
    const calls: string[] = []
    const intercepted = new JobRepository(root, (file, args, abort) => {
      const command = args.slice(args.indexOf('-C') + 2)
      if (command[0] === 'pull' || command[0] === 'push') {
        calls.push(command[0])
        return Promise.resolve('')
      }
      return run(file, args, abort)
    })
    await writeFile(join(root, 'TODO.md'), 'synced todos\n')
    expect(await intercepted.sync('Log Acme SWE', undefined, signal)).toMatch(/^commit: \[main [0-9a-f]+\] Log Acme SWE[\s\S]*\npull: up to date\npush: done$/u)
    expect(await git('log', '-1', '--format=%s')).toBe('Log Acme SWE\n')
    expect(calls).toEqual(['pull', 'push'])
    // Nothing changed: no commit, but earlier local commits still reach origin.
    expect(await intercepted.sync(undefined, undefined, signal)).toBe('commit: nothing to commit\npull: up to date\npush: done')
    expect(calls).toEqual(['pull', 'push', 'pull', 'push'])
    await writeFile(join(root, 'TODO.md'), 'unsynced\n')
    await expect(intercepted.sync(undefined, undefined, signal)).rejects.toThrow('commit message')
    expect(calls).toHaveLength(4)
  })

  it('commits only existing allowlisted files, ignores unrelated staged data and skips untracked links', async () => {
    await initialize()
    await writeFile(join(root, 'TODO.md'), 'updated todos\n')
    await writeFile(join(root, 'jobtracker draft.md'), 'never commit tracker scratch data\n')
    await repo.write('cover_letters/acme.md', 'new cover letter\n')
    await writeFile(join(root, 'private.txt'), 'unrelated staged data\n')
    await git('add', '--', 'private.txt')
    await mkdir(join(root, 'logs'))
    await symlink(join(outside, 'secret'), join(root, 'logs/link.log'))
    await link(join(root, 'private.txt'), join(root, 'logs/hardlink.log'))
    expect(await repo.git('status', undefined, undefined, signal)).not.toContain('private.txt')
    await repo.git('commit', 'Update cover letter and TODO', undefined, signal)
    expect(await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe('TODO.md\ncover_letters/acme.md\n')
    expect(await git('diff', '--cached', '--name-only')).toBe('private.txt\n')
    expect(await git('show', 'HEAD:cover_letters/acme.md')).toBe('new cover letter\n')
  })

  it('limits explicit selections, skips all hooks, and preserves other staged job files', async () => {
    await initialize()
    const hooks = join(fixture, 'hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'post-commit'), '#!/bin/sh\nprintf hook-ran > unexpected-hook.txt\n', { mode: 0o700 })
    await git('config', 'core.hooksPath', hooks)
    await writeFile(join(root, 'TODO.md'), 'updated todos\n')
    await writeFile(join(root, 'answers.md'), 'staged answers\n')
    await git('add', '--', 'answers.md')
    await repo.git('commit', '-- A literal message', ['TODO.md'], signal)
    expect(await git('log', '-1', '--format=%s')).toBe('-- A literal message\n')
    expect(await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe('TODO.md\n')
    expect(await git('diff', '--cached', '--name-only')).toBe('answers.md\n')
    await expect(readFile(join(root, 'unexpected-hook.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects injected message, non-allowlisted paths, traversal, shell syntax, and link selection', async () => {
    await initialize()
    await mkdir(join(root, 'logs'))
    await symlink(join(outside, 'secret'), join(root, 'logs/link.log'))
    await expect(repo.git('commit', 'Log; bash now', ['TODO.md'], signal)).rejects.toThrow('plain text')
    for (const path of ['README.md', 'jobtracker draft.md', 'logs/../TODO.md', 'logs/:!note.md', 'logs/a*.md', '-C']) {
      await expect(repo.git('commit', 'Log', [path], signal)).rejects.toThrow('allowlisted relative')
    }
    await expect(repo.git('commit', 'Log', ['logs/link.log'], signal)).rejects.toThrow('no links')
    await expect(repo.git('push', undefined, ['TODO.md'], signal)).rejects.toThrow('Only commit')
  })

  it('rejects unsafe local config, other branches and multiple fetch/push URLs', async () => {
    await initialize()
    await git('config', 'filter.custom.clean', 'false')
    await expect(repo.git('status', undefined, undefined, signal)).rejects.toThrow('unsupported local Git configuration')
    await git('config', '--unset', 'filter.custom.clean')
    // Tracking of another local branch, as a follow-up PR branch leaves it, is accepted.
    await git('config', 'branch.followup/2026-11-25-hpe.remote', 'origin')
    await git('config', 'branch.followup/2026-11-25-hpe.merge', 'refs/heads/followup/2026-11-25-hpe')
    await expect(repo.git('status', undefined, undefined, signal)).resolves.toBeTypeOf('string')
    await git('config', 'branch.followup/2026-11-25-hpe.pushRemote', 'origin')
    await expect(repo.git('status', undefined, undefined, signal)).rejects.toThrow('unsupported local Git configuration')
    await git('config', '--unset', 'branch.followup/2026-11-25-hpe.pushRemote')
    await git('switch', '-c', 'not-main')
    await expect(repo.git('push', undefined, undefined, signal)).rejects.toThrow('local main')
    await git('switch', 'main')
    await git('remote', 'set-url', '--add', 'origin', 'https://example.test/elsewhere.git')
    await expect(repo.git('pull', undefined, undefined, signal)).rejects.toThrow('does not match')
    await git('remote', 'set-url', '--delete', 'origin', 'example\\.test')
    await git('remote', 'set-url', '--push', 'origin', 'https://example.test/elsewhere.git')
    await expect(repo.git('push', undefined, undefined, signal)).rejects.toThrow('does not match')
  })

  it('pins both network operations to the exact HTTPS URL and main ref, without making a network call', async () => {
    await initialize()
    const calls: Array<readonly string[]> = []
    const intercepted = new JobRepository(root, (file, args, abort) => {
      const offset = args.indexOf('-C') + 2
      const command = args.slice(offset)
      if (command[0] === 'pull' || command[0] === 'push') {
        calls.push(command)
        expect(file).toBe('git')
        expect(args).toContain('core.hooksPath=/dev/null')
        expect(args).toContain('protocol.allow=never')
        return Promise.resolve('Pinned command recorded')
      }
      return run(file, args, abort)
    })
    await intercepted.git('pull', undefined, undefined, signal)
    await intercepted.git('push', undefined, undefined, signal)
    expect(calls).toEqual([
      ['pull', '--rebase', '--autostash', '--no-tags', '--no-recurse-submodules', '--', origin, 'refs/heads/main'],
      ['push', '--no-verify', '--no-follow-tags', '--recurse-submodules=no', '--', origin, 'refs/heads/main:refs/heads/main'],
    ])
  })

  it('aborts a failed rebase pull so the clone never stays mid-rebase, and still reports the failure', async () => {
    await initialize()
    const calls: Array<readonly string[]> = []
    const intercepted = new JobRepository(root, (file, args, abort) => {
      const command = args.slice(args.indexOf('-C') + 2)
      if (command[0] === 'pull' || command[0] === 'rebase') {
        calls.push(command)
        return command[0] === 'pull' ? Promise.reject(new Error('The fixed git command did not succeed (1)')) : Promise.resolve('')
      }
      return run(file, args, abort)
    })
    await expect(intercepted.git('pull', undefined, undefined, signal)).rejects.toThrow('did not succeed')
    expect(calls).toEqual([
      ['pull', '--rebase', '--autostash', '--no-tags', '--no-recurse-submodules', '--', origin, 'refs/heads/main'],
      ['rebase', '--abort'],
    ])
  })

  it('names the conflicting files when a rebase pull stops on a conflict', async () => {
    await initialize()
    const calls: Array<readonly string[]> = []
    const intercepted = new JobRepository(root, (file, args, abort) => {
      const command = args.slice(args.indexOf('-C') + 2)
      if (command[0] === 'pull') return Promise.reject(new Error('The fixed git command did not succeed (1)'))
      if (command[0] === 'diff') return Promise.resolve('TODO.md\0logs/run.md\0')
      if (command[0] === 'rebase') calls.push(command)
      return command[0] === 'rebase' ? Promise.resolve('') : run(file, args, abort)
    })
    const failure = intercepted.git('pull', undefined, undefined, signal)
    await expect(failure).rejects.toThrow('rebase conflict in TODO.md, logs/run.md; the rebase was aborted and local commits are kept')
    expect(calls).toEqual([['rebase', '--abort']])
  })

  it('still reports the pull failure when listing conflicts and aborting the rebase also fail', async () => {
    await initialize()
    const intercepted = new JobRepository(root, (file, args, abort) => {
      const command = args.slice(args.indexOf('-C') + 2)
      if (command[0] === 'pull') return Promise.reject(new Error('The fixed git command did not succeed (1)'))
      if (command[0] === 'rebase') return Promise.reject(new Error('No rebase in progress'))
      if (command[0] === 'diff') return Promise.reject(new Error('Not a conflicted index'))
      return run(file, args, abort)
    })
    await expect(intercepted.git('pull', undefined, undefined, signal)).rejects.toThrow('did not succeed (1)')
  })

  describe('when an uncommitted edit and a pulled commit change the same lines', () => {
    let remote: string
    let other: string
    /** The real `git pull`, with the pinned origin served from a local repository. */
    const local: CommandRunner = (file, args, abort) => {
      const served = new Map([[origin, remote], ['protocol.allow=never', 'protocol.allow=always']])
      return run(file, args.map(arg => served.get(arg) ?? arg), abort)
    }

    beforeEach(async () => {
      await initialize()
      await writeFile(join(root, 'answers.md'), 'initial answer\n')
      await git('add', '--', 'answers.md')
      await git('commit', '--quiet', '--message=Initial answer')
      remote = join(fixture, 'remote.git')
      other = join(fixture, 'other')
      await git('clone', '--quiet', '--bare', root, remote)
      await git('clone', '--quiet', remote, other)
      await git('-C', other, 'config', 'user.name', 'Other device')
      await git('-C', other, 'config', 'user.email', 'other@example.test')
      await writeFile(join(other, 'answers.md'), 'answer from the other device\n')
      await git('-C', other, 'commit', '--quiet', '--all', '--message=Answer on the other device')
      await git('-C', other, 'push', '--quiet', 'origin', 'main')
      await writeFile(join(root, 'answers.md'), 'answer from this run\n')
    })

    it.each([['no local commits', false], ['a local commit', true]])('undoes the pull and keeps the edit, with %s', async (_name, commits) => {
      if (commits) {
        await writeFile(join(root, 'TODO.md'), 'committed here\n')
        await git('commit', '--quiet', '--message=Local todo', '--', 'TODO.md')
      }
      const head = await git('rev-parse', 'HEAD')
      const pulling = new JobRepository(root, local).git('pull', undefined, undefined, signal)
      await expect(pulling).rejects.toThrow('uncommitted edits in answers.md')
      // Without the undo the file keeps `<<<<<<<` markers, which the next commit would push to every runner.
      expect(await readFile(join(root, 'answers.md'), 'utf8')).toBe('answer from this run\n')
      expect(await git('rev-parse', 'HEAD')).toBe(head)
      expect(await repo.git('status', undefined, undefined, signal)).toBe(' M answers.md')
      expect(await git('stash', 'list')).toBe('')
    })

    it('still pulls under an uncommitted edit of other lines', async () => {
      await writeFile(join(root, 'answers.md'), await git('show', 'HEAD:answers.md'))
      await writeFile(join(root, 'TODO.md'), 'edited here\n')
      await new JobRepository(root, local).git('pull', undefined, undefined, signal)
      expect(await readFile(join(root, 'answers.md'), 'utf8')).toBe('answer from the other device\n')
      expect(await readFile(join(root, 'TODO.md'), 'utf8')).toBe('edited here\n')
    })
  })

  it('requires a commit message and changed, allowlisted regular files', async () => {
    await initialize()
    await expect(repo.git('commit', undefined, ['TODO.md'], signal)).rejects.toThrow('commit message is required')
    await expect(repo.git('commit', 'Nothing changed', undefined, signal)).rejects.toThrow('1 through 100 changed repository paths')
    await expect(repo.git('commit', 'Unchanged file', ['answers.md'], signal)).rejects.toThrow('must be changed, allowlisted files')
    await mkdir(join(root, 'logs'))
    await symlink(join(outside, 'secret'), join(root, 'logs/link.log'))
    await expect(repo.git('commit', 'Only a link changed', undefined, signal)).rejects.toThrow('No changed, allowlisted regular files')
    expect(await git('rev-list', '--count', 'HEAD')).toBe('1\n')
  })

  it('refuses linked worktrees and URL rewrites from any Git configuration level', async () => {
    await initialize()
    await git('config', '--global', 'url.https://example.test/.insteadOf', 'gh:')
    await expect(repo.git('status', undefined, undefined, signal)).rejects.toThrow('URL rewrites are not supported')
    await git('config', '--global', '--unset', 'url.https://example.test/.insteadOf')
    await writeFile(join(root, '.git', 'commondir'), '../main/.git\n')
    await expect(repo.git('status', undefined, undefined, signal)).rejects.toThrow('ordinary clone')
  })

  it('syncs with a commit, a pull and a push, and says "done" for a quiet commit and an up-to-date pull', async () => {
    await fakeClone()
    const quiet = new JobRepository(root, fakeGit())
    await expect(quiet.sync('Log batch', undefined, signal)).resolves.toBe('commit: done\npull: up to date\npush: done')
  })

  it('syncs only the pull and push when nothing changed, and asks for a message when something did', async () => {
    await fakeClone()
    const unchanged = new JobRepository(root, fakeGit(command => command[0] === 'status' ? '' : command[0] === 'pull' ? 'Already up to date.\n' : undefined))
    await expect(unchanged.sync(undefined, undefined, signal)).resolves.toBe('commit: nothing to commit\npull: Already up to date.\npush: done')
    const changed = new JobRepository(root, fakeGit())
    await expect(changed.sync(undefined, undefined, signal)).rejects.toThrow('Sync needs a commit message when job-tracking files changed.')
  })

  it('refuses incomplete or unexpected Git records', async () => {
    await fakeClone()
    const unterminated = new JobRepository(root, fakeGit(command => command[0] === 'config' ? 'core.bare' : undefined))
    await expect(unterminated.git('status', undefined, undefined, signal)).rejects.toThrow('incomplete record')
    for (const record of ['XY TODO.md\0', ' M_TODO.md\0']) {
      const unexpected = new JobRepository(root, fakeGit(command => command[0] === 'status' ? record : undefined))
      await expect(unexpected.git('status', undefined, undefined, signal)).rejects.toThrow('unexpected status record')
    }
  })

  it('stops a commit when the clone root is replaced during the operation', async () => {
    await fakeClone()
    const commits: Array<readonly string[]> = []
    const swapping = new JobRepository(root, fakeGit(async (command) => {
      if (command[0] === 'commit') commits.push(command)
      if (command[0] !== 'status') return undefined
      await rename(root, join(fixture, 'replaced-clone'))
      await mkdir(root)
      return ' M TODO.md\0'
    }))
    await expect(swapping.git('commit', 'Update TODO', ['TODO.md'], signal)).rejects.toThrow('root changed during the operation')
    expect(commits).toEqual([])
  })
})
