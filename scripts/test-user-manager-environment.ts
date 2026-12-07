/**
 * Hide the Linux user-systemd manager from every test file that is not about native containment.
 *
 * `LocalSubprocessRuntime` launches each Linux command in a transient `systemd-run --user --scope` when
 * `$XDG_RUNTIME_DIR` leads to a user manager, and settles each scope before the command's result returns. A GitHub-hosted
 * runner has such a manager, and a test that mounts a runtime and runs one `git` command paid about five seconds for it:
 * the forge panel's `controller.host.spec.ts` took 317 seconds on a runner and 11 seconds with the variable unset,
 * with the same 155 cases passing, and every shard of Fork CI spent most of its time waiting for scopes.
 *
 * With the variable gone the runtime selects its fallback containment, as on macOS, where every developer runs these
 * suites. The files that exercise native containment itself (`packages/subprocess/subprocess-local/tests/`) keep the
 * manager, so real scopes stay tested on Linux. Only a lane that sets `DSH_TEST_HIDE_USER_MANAGER=1` hides it; a
 * developer's own Linux session keeps its manager.
 * @module
 */

import { expect } from 'vitest'

/** Environment variable that makes the setup hide the user manager. */
export const HIDE_USER_MANAGER_ENV = 'DSH_TEST_HIDE_USER_MANAGER'

/** Repository-relative directory whose test files keep the user manager. */
export const NATIVE_CONTAINMENT_TESTS = 'packages/subprocess/subprocess-local/tests/'

/** This module's path as a `setupFiles` entry. */
export const TEST_USER_MANAGER_SETUP_FILE = './scripts/test-user-manager-environment.ts'

/**
 * Whether one test file runs without the user manager.
 *
 * @param env - the process environment.
 * @param platform - the operating system.
 * @param testPath - absolute or repository-relative path of the test file, undefined outside a test file.
 * @returns true when the setup deletes `XDG_RUNTIME_DIR` for that file.
 */
export function hidesUserManager(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, testPath: string | undefined): boolean {
  if (platform !== 'linux' || env[HIDE_USER_MANAGER_ENV] !== '1') return false
  return testPath === undefined || !testPath.replaceAll('\\', '/').includes(NATIVE_CONTAINMENT_TESTS)
}

if (hidesUserManager(process.env, process.platform, expect.getState().testPath)) {
  Reflect.deleteProperty(process.env, 'XDG_RUNTIME_DIR')
}
