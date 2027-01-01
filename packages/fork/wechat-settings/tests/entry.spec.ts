import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import * as host from '../src/index.ts'

describe('wechat-settings Host entry', () => {
  it('needs no service on the Host and loads', async () => {
    expect(host.apply).toHaveLength(0)
    expect('inject' in host).toBe(false)
    const ctx = new Context()
    // Awaiting a plugin's fiber resolves to its class instance (undefined for an object plugin), so settle the fiber
    // and check the context is still live instead.
    const fiber = ctx.use(host)
    await fiber
    expect(fiber.isReady).toBe(true)
    await ctx.fiber.dispose()
  })
})
