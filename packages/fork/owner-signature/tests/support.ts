/** Fixture access shared by the owner-signature specs: envelopes and public keys made by `fixtures/generate.sh`. */

import { createHash, generateKeyPairSync, sign } from 'node:crypto'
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

/** One SSH wire string: a length and the bytes. */
function wire(value: string | Buffer): Buffer {
  const bytes = Buffer.from(value)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  return Buffer.concat([length, bytes])
}

/**
 * A new ed25519 key that signs owner envelopes, so a test needs no recorded one.
 * @returns the `ssh-ed25519` line and the signer of a body.
 */
export function testSigner(): { publicKey: string; sign(body: string): string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const blob = Buffer.concat([wire('ssh-ed25519'), wire(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))])
  return {
    publicKey: `ssh-ed25519 ${blob.toString('base64')}`,
    sign(body) {
      const message = `OWNER-MESSAGE v1\nsigner: owner\ntime: 2026-12-08T04:00:03Z\nchannel: test\nsha256: ${createHash('sha256').update(body).digest('hex')}\n\n${body}`
      const scope = Buffer.concat([wire(NAMESPACE), wire(''), wire('sha512')])
      const signature = sign(null, Buffer.concat([Buffer.from('SSHSIG'), scope, wire(createHash('sha512').update(message).digest())]), privateKey)
      const packet = Buffer.concat([Buffer.from('SSHSIG'), Buffer.from([0, 0, 0, 1]), wire(blob), scope, wire(Buffer.concat([wire('ssh-ed25519'), wire(signature)]))])
      const armor = packet.toString('base64').replace(/(.{70})(?=.)/gu, '$1\n')
      return `-----BEGIN OWNER MESSAGE-----\n${message}\n-----END OWNER MESSAGE-----\n-----BEGIN SSH SIGNATURE-----\n${armor}\n-----END SSH SIGNATURE-----\n`
    },
  }
}
