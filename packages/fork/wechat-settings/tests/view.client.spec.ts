import { CLOCK_PATTERN as SERVICE_CLOCK_PATTERN, PRESENCE_ROUTE as SERVICE_PRESENCE_ROUTE } from '@deepseek-ai/dsh-presence/view'
import { WECHAT_GUEST_ROUTE as SERVICE_WECHAT_GUEST_ROUTE } from '@deepseek-ai/dsh-wechat-guest/view'
import { LOGIN_OPEN as SERVICE_LOGIN_OPEN, VERIFY_CODE_PATTERN as SERVICE_VERIFY_CODE_PATTERN, WECHAT_ROUTE as SERVICE_WECHAT_ROUTE } from '@deepseek-ai/dsh-wechat/view'
import { describe, expect, it } from 'vitest'
import { CLOCK_PATTERN, LOGIN_OPEN, PRESENCE_ROUTE, VERIFY_CODE_PATTERN, WECHAT_GUEST_ROUTE, WECHAT_ROUTE } from '../src/view.ts'

describe('wechat-settings view constants', () => {
  it('equal the ones the services answer and validate with', () => {
    expect(WECHAT_ROUTE).toBe(SERVICE_WECHAT_ROUTE)
    expect(WECHAT_GUEST_ROUTE).toBe(SERVICE_WECHAT_GUEST_ROUTE)
    expect(PRESENCE_ROUTE).toBe(SERVICE_PRESENCE_ROUTE)
    expect(LOGIN_OPEN).toEqual(SERVICE_LOGIN_OPEN)
    expect(VERIFY_CODE_PATTERN.source).toBe(SERVICE_VERIFY_CODE_PATTERN.source)
    expect(VERIFY_CODE_PATTERN.flags).toBe(SERVICE_VERIFY_CODE_PATTERN.flags)
    expect(CLOCK_PATTERN.source).toBe(SERVICE_CLOCK_PATTERN.source)
    expect(CLOCK_PATTERN.flags).toBe(SERVICE_CLOCK_PATTERN.flags)
  })
})
