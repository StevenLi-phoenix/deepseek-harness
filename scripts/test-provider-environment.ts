/**
 * Remove model-provider credentials and endpoints from every keyless snapshot process.
 *
 * Replay and refresh serve recorded responses, so nothing they start may see the provider a developer or a runner
 * configured: a scenario that loses its replay adapter would send its request there with the real key. Recording is
 * the one mode that needs the live provider and keeps the environment. Scenario values, such as the replay
 * placeholder key, are set later by each suite.
 * @module
 */

import { PROVIDER_DATA } from '../packages/llm/llm-pi-ai/src/provider-data.generated.ts'

/** This module's path as a `setupFiles` entry. */
export const TEST_PROVIDER_SETUP_FILE = './scripts/test-provider-environment.ts'

/** Every credential and endpoint name of the generated provider catalog, so a provider added there is covered here. */
const CATALOG_NAMES: ReadonlySet<string> = new Set(
  Object.values(PROVIDER_DATA).flatMap(data => [data?.env, data?.baseURLEnv]).flatMap(names => names ?? []),
)

/** Suffixes of the names outside that catalog, such as search providers and custom routes. */
const PROVIDER_NAME = /(?:_API_KEY|_AUTH_TOKEN|_BASE_URL)$/iu

/**
 * Delete every provider credential and endpoint name from one environment, unless it records.
 * @param env - the environment to clear.
 * @returns the names removed, sorted.
 */
export function clearProviderEnvironment(env: NodeJS.ProcessEnv): string[] {
  if (env.DSH_SNAPSHOT === 'record') return []
  const names = Object.keys(env).filter(name => CATALOG_NAMES.has(name.toUpperCase()) || PROVIDER_NAME.test(name)).sort()
  for (const name of names) Reflect.deleteProperty(env, name)
  return names
}

clearProviderEnvironment(process.env)
