/**
 * The measurement the Settings page shows next to the samples: per day, how many answers held one of the persona's
 * forbidden stock lines (integrity-watch's `tics.json`, read only) and how long the main agent's answers were
 * (`answers.json`, kept here: counts and character sums only, never text).
 */

import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorText } from '@deepseek-ai/dsh-service-kit'
import type { TrendDay } from './view.ts'

/** Days kept in `answers.json` and shown on the page. */
export const TREND_DAYS = 14
const KEPT_DAYS = 60

/** One day of answer lengths. */
interface AnswerDay {
  answers: number
  chars: number
}

async function readJson(path: string): Promise<unknown> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return parsed
  } catch {
    return undefined
  }
}

/**
 * Read the stored answer history.
 * @param path - `answers.json`.
 * @returns the parsed file, or undefined when it does not exist yet.
 * @throws when the file exists but cannot be read or parsed, so a write never replaces history it could not read.
 */
async function readStored(path: string): Promise<unknown> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return parsed
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

const days = (value: unknown): Record<string, Record<string, unknown>> => {
  const inner = typeof value === 'object' && value !== null ? (value as { days?: unknown }).days : undefined
  return typeof inner === 'object' && inner !== null ? inner as Record<string, Record<string, unknown>> : {}
}
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)

/**
 * Answer lengths per day, written by the collect-mode plugin as the main agent's turns end. A file that exists but
 * cannot be read or parsed is never replaced: the answer is not counted and the failure is reported once until a write
 * succeeds, so a damaged file keeps up to 60 days of history for the owner to repair.
 */
export class AnswerLog {
  private chain: Promise<void> = Promise.resolve()
  private reported = false

  /**
   * @param file - absolute path of `answers.json`.
   * @param warn - receives the text of a failed count; the failure never reaches the caller.
   */
  constructor(readonly file: string, private readonly warn: (message: string) => void) {}

  /**
   * Count one answer.
   * @param day - `YYYY-MM-DD` (UTC, as integrity-watch counts).
   * @param chars - its length in characters.
   * @returns settlement after the file is written, or after the failure was reported.
   */
  record(day: string, chars: number): Promise<void> {
    this.chain = this.chain.then(async () => {
      const stored = days(await readStored(this.file))
      const entry: AnswerDay = { answers: count(stored[day]?.['answers']) + 1, chars: count(stored[day]?.['chars']) + chars }
      const next: Record<string, AnswerDay> = {}
      for (const key of Object.keys(stored).toSorted().slice(-KEPT_DAYS)) next[key] = { answers: count(stored[key]?.['answers']), chars: count(stored[key]?.['chars']) }
      next[day] = entry
      await writeFileAtomic(this.file, `${JSON.stringify({ days: next })}\n`, { mode: 0o600, dirMode: 0o700 })
      this.reported = false
    }).catch((error: unknown) => {
      if (this.reported) return
      this.reported = true
      this.warn(`an answer of ${day} was not counted in ${this.file}: ${errorText(error)}`)
    })
    return this.chain
  }
}

/**
 * The last {@link TREND_DAYS} days that have any data, oldest first.
 * @param ticsFile - integrity-watch's `tics.json`.
 * @param answersFile - this package's `answers.json`.
 * @returns the days.
 */
export async function readTrend(ticsFile: string, answersFile: string): Promise<TrendDay[]> {
  const tics = days(await readJson(ticsFile))
  const answers = days(await readJson(answersFile))
  const keys = [...new Set([...Object.keys(tics), ...Object.keys(answers)])]
    .filter(key => /^\d{4}-\d{2}-\d{2}$/u.test(key))
    .toSorted()
    .slice(-TREND_DAYS)
  return keys.map((day) => {
    const mainAnswers = count(answers[day]?.['answers'])
    return {
      day,
      answers: count(tics[day]?.['answers']),
      withTics: count(tics[day]?.['answersWithHits']),
      mainAnswers,
      meanChars: mainAnswers === 0 ? null : Math.round(count(answers[day]?.['chars']) / mainAnswers),
    }
  })
}

/**
 * The direction of the stock-line share: the last three days with answers (fewer with little data) against the days before, within a week.
 * @param days - the trend, oldest first.
 * @returns `up` or `down` when the shares differ by more than five points, `flat` otherwise, null with too little data.
 */
export function ticTrend(days: readonly TrendDay[]): 'up' | 'flat' | 'down' | null {
  const shares = days.filter(day => day.answers > 0).slice(-7).map(day => day.withTics / day.answers)
  if (shares.length < 2) return null
  const split = Math.min(3, Math.floor(shares.length / 2))
  const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length
  const delta = mean(shares.slice(-split)) - mean(shares.slice(0, shares.length - split))
  return delta > 0.05 ? 'up' : delta < -0.05 ? 'down' : 'flat'
}
