/**
 * Which option of a native select a typed text names: the label a person
 * reads, then the submitted value, then one option the text uniquely starts or
 * appears in; never a disabled option, and nothing when the text is ambiguous.
 */

import { describe, expect, it } from 'vitest'
import { MAX_LISTED_OPTIONS, matchOption, matchSuggestion, optionMiss, readSelectOptions, type SelectOption, type Suggestion } from '../src/select.ts'

const COUNTRIES: readonly SelectOption[] = [
  { label: 'Select…', value: '', disabled: true },
  { label: 'United States', value: 'US', disabled: false },
  { label: 'United Kingdom', value: 'GB', disabled: false },
  { label: 'Canada', value: 'CA', disabled: false },
  { label: 'Mexico (closed)', value: 'MX', disabled: true },
]

describe('choosing a select option', () => {
  it('matches the label with case and whitespace folded, then the value', () => {
    expect(matchOption(COUNTRIES, '  united   states ')).toBe(1)
    expect(matchOption(COUNTRIES, 'ca')).toBe(3)
    expect(matchOption(COUNTRIES, 'GB')).toBe(2)
  })

  it('takes a unique prefix or substring and refuses an ambiguous one', () => {
    expect(matchOption(COUNTRIES, 'Can')).toBe(3)
    expect(matchOption(COUNTRIES, 'Kingdom')).toBe(2)
    expect(matchOption(COUNTRIES, 'United')).toBeUndefined()
  })

  it('never chooses a disabled option or a blank text', () => {
    expect(matchOption(COUNTRIES, 'Mexico (closed)')).toBeUndefined()
    expect(matchOption(COUNTRIES, 'Select…')).toBeUndefined()
    expect(matchOption(COUNTRIES, '   ')).toBeUndefined()
  })

  it('validates options that crossed the page boundary', () => {
    expect(readSelectOptions([{ label: 'A', value: 'a', disabled: false }])).toEqual([{ label: 'A', value: 'a', disabled: false }])
    expect(() => readSelectOptions({})).toThrow(/no list/u)
    expect(() => readSelectOptions([{ label: 1, value: 'a', disabled: false }])).toThrow(/not an option/u)
    expect(() => readSelectOptions(['United States'])).toThrow(/not an option/u)
    expect(() => readSelectOptions([null])).toThrow(/not an option/u)
  })
})

describe('an option the text does not name', () => {
  it('lists the options in Claude in Chrome\'s words, with a value only where it differs from the label', () => {
    expect(optionMiss('#country', COUNTRIES, 'Brazil')).toBe('Option "Brazil" not found in #country. Available options: '
      + '"United States" (value: "US"), "United Kingdom" (value: "GB"), "Canada" (value: "CA"). Type one of them.')
    const plain = [{ label: 'Select…', value: '', disabled: false }, { label: 'Yes', value: 'yes', disabled: false }, { label: 'No', value: ' NO ', disabled: false }]
    expect(optionMiss('ref_4', plain, 'Maybe')).toBe('Option "Maybe" not found in ref_4. Available options: "Yes", "No". Type one of them.')
  })

  it('lists only the options an ambiguous text appears in', () => {
    expect(optionMiss('#country', COUNTRIES, 'united')).toBe('Option "united" not found in #country. Options it appears in: '
      + '"United States" (value: "US"), "United Kingdom" (value: "GB"). Type one of them.')
    expect(optionMiss('#country', COUNTRIES, '  ')).toContain('Available options: "United States"')
  })

  it('bounds the list and each entry, and strips what a person cannot see', () => {
    const many = Array.from({ length: MAX_LISTED_OPTIONS + 5 }, (_, index) => ({ label: `Option ${String(index)}`, value: `option ${String(index)}`, disabled: false }))
    const message = optionMiss('#many', many, 'Nothing')
    expect(message).toContain('"Option 19", and 5 more. Type one of them.')
    expect(message).not.toContain('Option 20"')
    const long = [{ label: `${'Very long label '.repeat(8)}\u200bend`, value: 'x\u200b', disabled: false }]
    expect(optionMiss('#long', long, 'short')).toBe(`Option "short" not found in #long. Available options: "${'Very long label '.repeat(4).slice(0, 59)}…" (value: "x"). Type one of them.`)
  })

  it('says when no option can be chosen', () => {
    expect(optionMiss('#closed', [{ label: 'Closed', value: '', disabled: true }], 'Open')).toBe('Option "Open" not found in #closed: it has no option that can be chosen.')
  })
})

describe('choosing the suggestion that names a typed title', () => {
  const custom = (label: string): Suggestion => ({ label, custom: true })
  const own = (label: string): Suggestion => ({ label, custom: false })

  it('takes the entry that offers the typed text when the site lists no title of that name', () => {
    expect(matchSuggestion([custom('Software Engineer Intern'), own('Software Engineering Supervisor')], '  software engineer   INTERN ')).toBe(0)
  })

  it('prefers the site\'s own entry over the one that offers the typed text', () => {
    expect(matchSuggestion([custom('Software Engineer'), own('Software Engineer')], 'Software Engineer')).toBe(1)
  })

  it('refuses a title several of the site\'s entries read as, or that no entry reads as', () => {
    expect(matchSuggestion([custom('Engineer'), own('Engineer'), own('engineer')], 'Engineer')).toBeUndefined()
    expect(matchSuggestion([own('Software Engineer')], 'Engineer')).toBeUndefined()
    expect(matchSuggestion([], 'Engineer')).toBeUndefined()
  })
})
