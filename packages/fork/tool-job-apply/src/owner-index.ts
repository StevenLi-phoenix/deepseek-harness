/**
 * The owner's to-do index: one pinned issue that lists, in deadline order, what only the owner can do. `job_issue` adds a
 * line when it opens an owner or question issue and ticks it when that issue closes, so the index stays current without a
 * worker remembering to edit it. Concurrent writers are reconciled by reading the issue's `updated_at` again just before
 * a write and checking the written body afterwards; a conflict reads the issue again and retries.
 */
import { z } from 'zod'
import type { CommandRunner } from './repo.ts'

/** What an index line says about one issue, taken from the issue's fixed opening. */
export interface IndexEntry {
  readonly number: number
  /** What the owner must do. */
  readonly task: string
  /** `YYYY-MM-DD[ HH:MM] ET`, or undefined when no deadline is stated. */
  readonly deadline: string | undefined
  readonly minutes: number | undefined
  readonly entryUrl: string | undefined
  readonly sourceMailUrl: string | undefined
}

const SNAPSHOT = z.object({ body: z.string().nullable(), updated_at: z.string() })
const ATTEMPTS = 5
const OUTCOME_CHARS = 80

/**
 * The line for one issue, in the index's own format.
 * @param entry - the issue's opening fields.
 * @returns the Markdown task line.
 */
export function indexLine(entry: IndexEntry): string {
  const parts = [
    `- [ ] **${entry.deadline ?? '无截止'}**`, entry.task.replaceAll('\n', ' '),
    entry.minutes === undefined ? '时长未知' : `约 ${String(entry.minutes)} 分钟`,
    ...entry.entryUrl === undefined ? [] : [`[入口](${entry.entryUrl})`],
    ...entry.sourceMailUrl === undefined ? [] : [`[原邮件](${entry.sourceMailUrl})`],
    `#${String(entry.number)}`,
  ]
  return parts.join(' · ')
}

/** Whether a line belongs to issue `number`: it names `#number` and no longer number. */
function names(line: string, number: number): boolean {
  return new RegExp(`#${String(number)}(?!\\d)`, 'u').test(line)
}

/**
 * The moment the bold deadline at the start of an index line names, for ordering: `2026-12-20 23:59` or `12/8（周二）12:20`.
 * @param line - an index line.
 * @param now - the current time, which places a month/day without a year in the coming twelve months.
 * @returns epoch milliseconds, or undefined when the line names no date.
 */
export function lineDue(line: string, now: number): number | undefined {
  const bold = /^- \[[ xX]\] \*\*([^*]+)\*\*/u.exec(line)?.[1]
  if (bold === undefined) return undefined
  const time = /(\d{1,2}):(\d{2})/u.exec(bold)
  const [hours, minutes] = time === null ? [23, 59] : [Number(time[1]), Number(time[2])]
  const iso = /(\d{4})-(\d{2})-(\d{2})/u.exec(bold)
  if (iso !== null) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), hours, minutes)
  const short = /(\d{1,2})\/(\d{1,2})/u.exec(bold)
  if (short === null) return undefined
  const year = new Date(now).getUTCFullYear()
  const at = Date.UTC(year, Number(short[1]) - 1, Number(short[2]), hours, minutes)
  // A month/day half a year in the past is next year's.
  return at < now - 182 * 86_400_000 ? Date.UTC(year + 1, Number(short[1]) - 1, Number(short[2]), hours, minutes) : at
}

/**
 * The body with `line` added: a dated line into the deadline section before the first later deadline, an undated one at
 * the end of the no-deadline section, either at the end of the body when its section is missing.
 * @param body - the index body.
 * @param line - the new line.
 * @param now - the current time.
 * @returns the new body.
 */
export function insertLine(body: string, line: string, now: number): string {
  const lines = body.split('\n')
  const due = lineDue(line, now)
  const heading = lines.findIndex(text => text.startsWith('## ') && (due === undefined ? /无截止/u.test(text) : /有截止/u.test(text)))
  if (heading === -1) return `${body.replace(/\n*$/u, '')}\n${line}\n`
  let end = lines.findIndex((text, at) => at > heading && text.startsWith('## '))
  if (end === -1) end = lines.length
  let at = end
  if (due !== undefined) {
    const later = lines.findIndex((text, index) => index > heading && index < end && text.startsWith('- [') && (lineDue(text, now) ?? Number.POSITIVE_INFINITY) > due)
    if (later !== -1) at = later
  }
  // Keep a blank line before the next heading: insert after the section's last item.
  while (at > heading + 1 && lines[at - 1]?.trim() === '') at -= 1
  lines.splice(at, 0, line)
  return lines.join('\n')
}

/**
 * The body with issue `number`'s open line ticked and its outcome appended; unchanged when the index has no open line for it.
 * @param body - the index body.
 * @param number - the settled issue.
 * @param outcome - what happened, cut to a short note.
 * @returns the new body.
 */
export function tickLine(body: string, number: number, outcome: string): string {
  const note = outcome.replace(/\s+/gu, ' ').trim()
  const short = note.length > OUTCOME_CHARS ? `${note.slice(0, OUTCOME_CHARS - 1)}…` : note
  return body.split('\n').map(line => line.startsWith('- [ ] ') && names(line, number)
    ? `- [x] ${line.slice(6)} · 结局：${short}` : line).join('\n')
}

/** The pinned to-do index of one repository, found through `locate` on each use. */
export class OwnerIndex {
  /**
   * @param run - the fixed `gh` runner.
   * @param repo - `owner/name` of the repository.
   * @param locate - the index issue's number (a configured value, or the rule in answers.md), or undefined when none is set.
   * @param now - the clock, for ordering month/day deadlines.
   */
  constructor(
    private readonly run: CommandRunner, private readonly repo: string,
    private readonly locate: () => Promise<number | undefined>, private readonly now: () => number = Date.now,
  ) {}

  /**
   * Add the line for a newly opened owner or question issue, unless the index already names it.
   * @param entry - the issue's opening fields.
   * @param signal - cancellation of the GitHub commands.
   * @returns a sentence for the tool answer.
   */
  async add(entry: IndexEntry, signal: AbortSignal): Promise<string> {
    return this.#update(signal, body => body.split('\n').some(line => names(line, entry.number))
      ? body : insertLine(body, indexLine(entry), this.now()),
    body => body.split('\n').some(line => names(line, entry.number)), `#${String(entry.number)} was added to the owner\u2019s to-do index`)
  }

  /**
   * Tick the line of a closed owner or question issue and note its outcome.
   * @param number - the closed issue.
   * @param outcome - what happened.
   * @param signal - cancellation of the GitHub commands.
   * @returns a sentence for the tool answer.
   */
  async settle(number: number, outcome: string, signal: AbortSignal): Promise<string> {
    return this.#update(signal, body => tickLine(body, number, outcome),
      body => !body.split('\n').some(line => line.startsWith('- [ ] ') && names(line, number)), `#${String(number)} was ticked in the owner\u2019s to-do index`)
  }

  /**
   * Read, change and write the index body, retrying when another writer changed it in between.
   * @param signal - cancellation of the GitHub commands.
   * @param change - the new body from the current one.
   * @param holds - whether a body read after the write still shows the change.
   * @param done - the sentence for a change that landed.
   * @returns a sentence for the tool answer; failures are described, never thrown, since the issue itself already landed.
   */
  async #update(signal: AbortSignal, change: (body: string) => string, holds: (body: string) => boolean, done: string): Promise<string> {
    let number: number | undefined
    try {
      number = await this.locate()
    } catch (_error: unknown) {
      // An unreadable answers.md is the same as an index that is not set: the issue landed, the index is skipped.
      number = undefined
    }
    if (number === undefined) {
      return 'The owner’s to-do index is not set (no indexIssue in the config and no "Owner to-do index: issue #N" line in answers.md), so it was not updated.'
    }
    const path = `repos/${this.repo}/issues/${String(number)}`
    try {
      for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        const before = await this.#read(path, signal)
        const body = before.body ?? ''
        const next = change(body)
        if (next === body) return `${done} (it already was).`
        // Another writer between this read and the write would have moved updated_at: read again and redo the change.
        if ((await this.#read(path, signal)).updated_at !== before.updated_at) continue
        await this.run('gh', ['api', '-X', 'PATCH', path, '-f', `body=${next}`], signal)
        if (holds((await this.#read(path, signal)).body ?? '')) return `${done} (#${String(number)}).`
      }
      return `The owner’s to-do index #${String(number)} kept changing under ${String(ATTEMPTS)} attempts, so it was not updated; the issue itself is fine.`
    } catch (_error: unknown) {
      // The issue was created or closed; a failed index write must not undo or hide that.
      return `The owner’s to-do index #${String(number)} could not be updated (GitHub did not answer); the issue itself is fine.`
    }
  }

  async #read(path: string, signal: AbortSignal): Promise<z.infer<typeof SNAPSHOT>> {
    return SNAPSHOT.parse(JSON.parse(await this.run('gh', ['api', path, '--jq', '{body: .body, updated_at: .updated_at}'], signal)))
  }
}
