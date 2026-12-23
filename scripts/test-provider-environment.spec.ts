import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clearProviderEnvironment, TEST_PROVIDER_SETUP_FILE } from './test-provider-environment.ts'

const provider = {
  DEEPSEEK_API_KEY: 'k', DEEPSEEK_BASE_URL: 'https://provider.test', DEEPSEEK_SEARCH_BASE_URL: 'https://search.test',
  ANTHROPIC_AUTH_TOKEN: 't',
}

describe('clearProviderEnvironment', () => {
  it.each([undefined, 'replay', 'refresh'])('removes credentials and endpoints when DSH_SNAPSHOT is %s', (mode) => {
    const kept = { PATH: '/bin', ...mode === undefined ? {} : { DSH_SNAPSHOT: mode } }
    const env: NodeJS.ProcessEnv = { ...kept, ...provider }
    expect(clearProviderEnvironment(env)).toEqual(Object.keys(provider).sort())
    expect(env).toEqual(kept)
  })

  it('keeps the live provider for a recording', () => {
    const env: NodeJS.ProcessEnv = { DSH_SNAPSHOT: 'record', ...provider }
    expect(clearProviderEnvironment(env)).toEqual([])
    expect(env).toEqual({ DSH_SNAPSHOT: 'record', ...provider })
  })

  it('runs in the snapshot configuration', () => {
    expect(readFileSync(resolve(import.meta.dirname, '../vitest.snapshot.config.ts'), 'utf8')).toContain(TEST_PROVIDER_SETUP_FILE)
  })
})
