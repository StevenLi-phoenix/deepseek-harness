/**
 * Date arguments of the write tools. The courses service accepts only an ISO 8601 time with an offset (or `null` to
 * clear a field), so every date a model sends is turned into that form here or refused with what to send instead;
 * a malformed date never reaches the service as an HTTP 400.
 */

import { text, ToolProblem } from './tool-args.ts'

const CLEAR = new Set(['none', 'null'])
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(z|[+-]\d{2}:?\d{2})?$/iu
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u
const EXAMPLE = '2026-11-28T23:59:00-05:00'

/** Offset of `timeZone` from UTC at `instant`, in minutes. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant))
  const values = new Map(parts.map(part => [part.type, part.value]))
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(values.get(type))
  const wall = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'))
  return Math.round((wall - instant) / 60_000)
}

/** The offset a wall-clock time in `timeZone` has; `wall` is that time read as UTC. */
function wallOffset(wall: number, timeZone: string): number {
  const first = zoneOffset(wall, timeZone)
  return zoneOffset(wall - first * 60_000, timeZone)
}

function two(value: number): string {
  return String(value).padStart(2, '0')
}

function offsetText(minutes: number): string {
  const size = Math.abs(minutes)
  return `${minutes < 0 ? '-' : '+'}${two(Math.floor(size / 60))}:${two(size % 60)}`
}

/** Minutes east of UTC that an offset like `-05:00`, `+0530` or `Z` names, or undefined when it is out of range. */
function parsedOffset(given: string): number | undefined {
  if (given.toLowerCase() === 'z') return 0
  const digits = given.slice(1).replace(':', '')
  const hours = Number(digits.slice(0, 2))
  const minutes = Number(digits.slice(2))
  if (hours > 14 || minutes > 59) return undefined
  return (given.startsWith('-') ? -1 : 1) * (hours * 60 + minutes)
}

/**
 * One date argument as the request field it becomes.
 * @param value - the model's argument.
 * @param key - the request field.
 * @param timeZone - IANA zone a time without an offset is read in.
 * @param clearable - whether "none" (or "null") clears the field.
 * @returns nothing for an empty argument, `{ [key]: null }` for "none" when clearable, else
 *   `{ [key]: "YYYY-MM-DDTHH:MM:SS±HH:MM" }`.
 * @throws {ToolProblem} for a value that is not a time of day with a valid date, saying what to send.
 */
export function dateArgument(value: unknown, key: string, timeZone: string, clearable: boolean): Record<string, string | null> {
  const given = text(value).trim()
  if (given === '') return {}
  const orNone = clearable ? ', or "none" when the page shows none' : ''
  if (CLEAR.has(given.toLowerCase())) {
    if (clearable) return { [key]: null }
    throw new ToolProblem(`${key} cannot be cleared: leave it out, or give a time like ${EXAMPLE}`)
  }
  const match = DATE_TIME.exec(given)
  if (match === null) {
    if (DATE_ONLY.test(given)) {
      throw new ToolProblem(`${key} "${given}" has no time of day: give the time the page shows, like ${EXAMPLE}${orNone}`)
    }
    throw new ToolProblem(`${key} "${given}" is not a date and time: give ISO 8601 with an offset, like ${EXAMPLE}${orNone}`)
  }
  // An unmatched seconds group is undefined, which reads as 0.
  const numbers = match.slice(1, 7).map(part => Number(part) || 0)
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = numbers
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  const check = new Date(wall)
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) {
    throw new ToolProblem(`${key} "${given}" is not a valid date and time: give ISO 8601 with an offset, like ${EXAMPLE}`)
  }
  const zone = match[7]
  const offset = zone === undefined ? wallOffset(wall, timeZone) : parsedOffset(zone)
  if (offset === undefined) throw new ToolProblem(`${key} "${given}" has an offset out of range: give one like -05:00`)
  const date = `${String(year).padStart(4, '0')}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}:${two(second)}`
  return { [key]: `${date}${offsetText(offset)}` }
}
