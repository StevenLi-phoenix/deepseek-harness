import { describe, expect, it } from 'vitest'
import { dateArgument } from '../src/dates.ts'

const NY = 'America/New_York'

describe('date arguments of the write tools', () => {
  it('leaves out an empty value and clears with "none" or "null" where the field can be cleared', () => {
    for (const value of [undefined, '', '   ', 7]) expect(dateArgument(value, 'due_at', NY, true)).toEqual({})
    for (const value of ['none', 'None', ' NULL ']) expect(dateArgument(value, 'late_at', NY, true)).toEqual({ late_at: null })
    expect(() => dateArgument('none', 'planned_at', NY, false))
      .toThrow('planned_at cannot be cleared: leave it out, or give a time like 2026-11-28T23:59:00-05:00')
  })

  it('keeps a time with an offset, adding seconds and the offset colon the service needs', () => {
    expect(dateArgument('2026-11-28T23:59:00-05:00', 'due_at', NY, true)).toEqual({ due_at: '2026-11-28T23:59:00-05:00' })
    expect(dateArgument('2026-11-28T23:59-05:00', 'due_at', NY, true)).toEqual({ due_at: '2026-11-28T23:59:00-05:00' })
    expect(dateArgument('2026-11-28 23:59:30.250 -0500', 'due_at', NY, true)).toEqual({ due_at: '2026-11-28T23:59:30-05:00' })
    expect(dateArgument('2026-11-29T04:59:00Z', 'due_at', NY, true)).toEqual({ due_at: '2026-11-29T04:59:00+00:00' })
    expect(dateArgument('2026-11-28T23:59:00+05:30', 'due_at', NY, true)).toEqual({ due_at: '2026-11-28T23:59:00+05:30' })
  })

  it('reads a time without an offset in the courses time zone, on either side of daylight saving time', () => {
    expect(dateArgument('2026-11-28T23:59', 'due_at', NY, true)).toEqual({ due_at: '2026-11-28T23:59:00-05:00' })
    expect(dateArgument('2026-09-10T22:00:00', 'due_at', NY, true)).toEqual({ due_at: '2026-09-10T22:00:00-04:00' })
    expect(dateArgument('2026-11-01T00:30:00', 'opens_at', NY, true)).toEqual({ opens_at: '2026-11-01T00:30:00-04:00' })
    expect(dateArgument('2026-12-01T09:00', 'planned_at', 'Asia/Shanghai', false)).toEqual({ planned_at: '2026-12-01T09:00:00+08:00' })
  })

  it('refuses a date without a time, a value that is not a date, an impossible date, and an offset out of range, saying what to send', () => {
    expect(() => dateArgument('2026-11-28', 'due_at', NY, true))
      .toThrow('due_at "2026-11-28" has no time of day: give the time the page shows, like 2026-11-28T23:59:00-05:00, or "none" when the page shows none')
    expect(() => dateArgument('2026-11-28', 'planned_at', NY, false))
      .toThrow('planned_at "2026-11-28" has no time of day: give the time the page shows, like 2026-11-28T23:59:00-05:00')
    expect(() => dateArgument('Nov 28, 11:59 PM', 'late_at', NY, true))
      .toThrow('late_at "Nov 28, 11:59 PM" is not a date and time: give ISO 8601 with an offset, like 2026-11-28T23:59:00-05:00, or "none" when the page shows none')
    for (const value of ['2026-02-30T10:00:00-05:00', '2026-11-28T24:00:00-05:00', '2026-11-28T23:60:00-05:00', '2026-11-28T23:59:61-05:00']) {
      expect(() => dateArgument(value, 'closes_at', NY, true)).toThrow(`closes_at "${value}" is not a valid date and time`)
    }
    expect(() => dateArgument('2026-11-28T23:59:00+15:00', 'due_at', NY, true)).toThrow('has an offset out of range: give one like -05:00')
    expect(() => dateArgument('2026-11-28T23:59:00-05:75', 'due_at', NY, true)).toThrow('has an offset out of range')
  })
})
