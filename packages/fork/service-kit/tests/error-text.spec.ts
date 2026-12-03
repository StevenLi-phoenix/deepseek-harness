/** The message of a caught value. */
import { describe, expect, it } from 'vitest'
import { errorText } from '../src/index.ts'

describe('errorText', () => {
  it('reads an Error by its message and anything else as its string', () => {
    expect(errorText(new TypeError('bad input'))).toBe('bad input')
    expect(errorText('plain text')).toBe('plain text')
    expect(errorText(42)).toBe('42')
    expect(errorText(undefined)).toBe('undefined')
  })
})
