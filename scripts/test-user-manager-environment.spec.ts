import { describe, expect, it } from 'vitest'
import {
  HIDE_USER_MANAGER_ENV, hidesUserManager, NATIVE_CONTAINMENT_TESTS, TEST_USER_MANAGER_SETUP_FILE,
} from './test-user-manager-environment.ts'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const FORGE_SPEC = '/work/repo/packages/experimental/client-ui-forge/tests/controller.host.spec.ts'
const CONTAINMENT_SPEC = `/work/repo/${NATIVE_CONTAINMENT_TESTS}native-containment.spec.ts`
const lane = { [HIDE_USER_MANAGER_ENV]: '1' }

describe('hidesUserManager', () => {
  it('hides the manager from a test file outside the subprocess provider on Linux in a lane that asks', () => {
    expect(hidesUserManager(lane, 'linux', FORGE_SPEC)).toBe(true)
  })

  it('keeps the manager for the native containment tests, also under a Windows path spelling', () => {
    expect(hidesUserManager(lane, 'linux', CONTAINMENT_SPEC)).toBe(false)
    expect(hidesUserManager(lane, 'linux', CONTAINMENT_SPEC.replaceAll('/', '\\'))).toBe(false)
  })

  it('keeps the manager unless the lane asks, and on every other platform', () => {
    expect(hidesUserManager({}, 'linux', FORGE_SPEC)).toBe(false)
    expect(hidesUserManager({ [HIDE_USER_MANAGER_ENV]: '0' }, 'linux', FORGE_SPEC)).toBe(false)
    expect(hidesUserManager(lane, 'darwin', FORGE_SPEC)).toBe(false)
    expect(hidesUserManager(lane, 'win32', FORGE_SPEC)).toBe(false)
  })

  it('hides the manager when the test file is unknown', () => {
    expect(hidesUserManager(lane, 'linux', undefined)).toBe(true)
  })
})

describe('the setup wiring', () => {
  it('runs in every setupFiles slot of the coverage configuration', () => {
    const slots = readFileSync(resolve(import.meta.dirname, '../vitest.config.ts'), 'utf8').match(/setupFiles: \[[^\]]*\]/g) ?? []
    expect(slots.length).toBeGreaterThan(0)
    for (const slot of slots) expect(slot).toContain(TEST_USER_MANAGER_SETUP_FILE)
  })
})
