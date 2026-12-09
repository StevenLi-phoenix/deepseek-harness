/**
 * The cdpStealth switch: on sets the patch's variable when the installed playwright-core carries the patch and refuses
 * the launch when it does not; off removes the variable.
 */

import { describe, expect, it } from 'vitest'
import { CDP_STEALTH_ENV, CDP_STEALTH_MARKER, CDP_STEALTH_MODE, setCdpStealth } from '../src/cdp-stealth.ts'

describe('setCdpStealth', () => {
  it('sets the mode when the bundle is patched', async () => {
    const env: Record<string, string | undefined> = {}
    await setCdpStealth(true, { env, readBundle: async () => `// ${CDP_STEALTH_MARKER} {}` })
    expect(env[CDP_STEALTH_ENV]).toBe(CDP_STEALTH_MODE)
  })

  it('refuses an unpatched bundle and leaves the environment alone', async () => {
    const env: Record<string, string | undefined> = {}
    await expect(setCdpStealth(true, { env, readBundle: async () => 'stock playwright' })).rejects.toThrow('not the patched build')
    expect(env[CDP_STEALTH_ENV]).toBeUndefined()
  })

  it('removes the variable when off, without reading the bundle', async () => {
    const env: Record<string, string | undefined> = { [CDP_STEALTH_ENV]: CDP_STEALTH_MODE }
    await setCdpStealth(false, { env, readBundle: async () => { throw new Error('read') } })
    expect(env).toEqual({})
  })

  it('reads the installed playwright-core bundle by default, and the repo installs the patched one', async () => {
    const saved = process.env[CDP_STEALTH_ENV]
    try {
      await setCdpStealth(true)
      expect(process.env[CDP_STEALTH_ENV]).toBe(CDP_STEALTH_MODE)
      await setCdpStealth(true)
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, CDP_STEALTH_ENV)
      else process.env[CDP_STEALTH_ENV] = saved
    }
  })
})
