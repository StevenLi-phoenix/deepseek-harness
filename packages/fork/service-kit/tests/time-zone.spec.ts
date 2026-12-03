/** The load-time check of a time zone Config field. */
import { describe, expect, it } from 'vitest'
import { assertTimeZone } from '../src/index.ts'

describe('assertTimeZone', () => {
  it('accepts an IANA zone and refuses an unknown one by field and zone', () => {
    expect(() => { assertTimeZone('wechat: chat.timeZone', 'Asia/Shanghai') }).not.toThrow()
    let refused: unknown
    try {
      assertTimeZone('wechat: chat.timeZone', 'Mars/Olympus')
    } catch (error: unknown) {
      refused = error
    }
    expect(refused).toBeInstanceOf(Error)
    expect((refused as Error).message).toBe('wechat: chat.timeZone "Mars/Olympus" is not a valid IANA time zone')
    expect((refused as Error).cause).toBeInstanceOf(RangeError)
  })
})
