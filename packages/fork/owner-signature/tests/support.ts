/** Fixture access shared by the owner-signature specs: envelopes and public keys made by `fixtures/generate.sh`. */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parsePublicKey } from '../src/sshsig.ts'

const directory = fileURLToPath(new URL('./fixtures/', import.meta.url))

/**
 * Read one fixture file.
 * @param name - the file name under `tests/fixtures`.
 * @returns its text.
 */
export function fixture(name: string): string {
  return readFileSync(`${directory}${name}`, 'utf8')
}

/** The test "owner" key, as an `ssh-ed25519` line. */
export const OWNER_KEY = fixture('owner.pub').trim()
/** A second key that is not allowed. */
export const OTHER_KEY = fixture('other.pub').trim()
/** The namespace current envelopes are signed under. */
export const NAMESPACE = 'owner-message'
/** The namespace envelopes were signed under before the rename; `legacy.txt` carries it. */
export const LEGACY_NAMESPACE = 'dsh-owner@lishuyu.app'
/** Scanner options trusting only the test owner key under both default namespaces, with nothing revoked. */
export const OPTIONS = {
  allowedBlobs: new Set([parsePublicKey(OWNER_KEY).blob]),
  namespaces: new Set([NAMESPACE, LEGACY_NAMESPACE]),
  revoked: new Set<string>(),
}
