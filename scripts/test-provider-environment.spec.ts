import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROVIDER_DATA } from '../packages/llm/llm-pi-ai/src/provider-data.generated.ts'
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

  it('removes every name the provider catalog declares and keeps toolchain names', () => {
    const declared = Object.values(PROVIDER_DATA).flatMap(data => [data?.env, data?.baseURLEnv]).flatMap(names => names ?? [])
    expect(declared).toEqual(expect.arrayContaining([
      'ANTHROPIC_OAUTH_TOKEN', 'COPILOT_GITHUB_TOKEN', 'HF_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'GOOGLE_APPLICATION_CREDENTIALS',
    ]))
    const kept = { PATH: '/bin', HOME: '/home', NODE_OPTIONS: '', CI: 'true', GITHUB_TOKEN: 'placeholder', npm_config_registry: 'r' }
    const env: NodeJS.ProcessEnv = { ...kept, ...Object.fromEntries(declared.map(name => [name, 'placeholder'])) }
    clearProviderEnvironment(env)
    expect(Object.keys(env).sort()).toEqual(Object.keys(kept).sort())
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
