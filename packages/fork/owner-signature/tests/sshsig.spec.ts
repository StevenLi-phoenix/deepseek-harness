/** SSHSIG parsing and ed25519 verification, against signatures made by `ssh-keygen` and hand-built malformed blobs. */

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SshSigError, parsePublicKey, parseSignature, verifySignature } from '../src/sshsig.ts'
import { LEGACY_NAMESPACE, NAMESPACE, OWNER_KEY, fixture } from './support.ts'

const str = (value: Buffer | string): Buffer => {
  const data = typeof value === 'string' ? Buffer.from(value) : value
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  return Buffer.concat([length, data])
}
const u32 = (value: number): Buffer => {
  const out = Buffer.alloc(4)
  out.writeUInt32BE(value)
  return out
}

interface BlobParts {
  magic?: string
  version?: number
  keyType?: string
  key?: Buffer
  keyTrailing?: Buffer
  namespace?: string
  hash?: string
  sigType?: string
  sig?: Buffer
  sigTrailing?: Buffer
  trailing?: Buffer
}

/** An armored SSHSIG built from parts, each defaulting to a well-formed value. */
function armor(parts: BlobParts = {}): string {
  const key = Buffer.concat([str(parts.keyType ?? 'ssh-ed25519'), str(parts.key ?? Buffer.alloc(32, 7)), parts.keyTrailing ?? Buffer.alloc(0)])
  const signature = Buffer.concat([str(parts.sigType ?? 'ssh-ed25519'), str(parts.sig ?? Buffer.alloc(64, 9)), parts.sigTrailing ?? Buffer.alloc(0)])
  const blob = Buffer.concat([
    Buffer.from(parts.magic ?? 'SSHSIG'), u32(parts.version ?? 1), str(key), str(parts.namespace ?? NAMESPACE), str(''), str(parts.hash ?? 'sha512'), str(signature),
    parts.trailing ?? Buffer.alloc(0),
  ])
  return `-----BEGIN SSH SIGNATURE-----\n${blob.toString('base64').replace(/(.{70})/gu, '$1\n')}\n-----END SSH SIGNATURE-----`
}

function failure(run: () => unknown): SshSigError {
  try {
    run()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(SshSigError)
    return error as SshSigError
  }
  throw new Error('expected a failure')
}

const signatureOf = (name: string): string => fixture(name).slice(fixture(name).indexOf('-----BEGIN SSH SIGNATURE-----')).trim()
const signedOf = (name: string): Buffer => {
  const text = fixture(name)
  return Buffer.from(text.slice(text.indexOf('\n') + 1, text.search(/\n-----END (?:DSH )?OWNER MESSAGE-----/u)))
}

describe('parsePublicKey', () => {
  it('reads an ssh-ed25519 line, with or without a comment', () => {
    const key = parsePublicKey(`${OWNER_KEY} someone@host`)
    expect(key.raw).toHaveLength(32)
    expect(key.blob).toBe(OWNER_KEY.split(' ')[1])
  })

  it('refuses other key types, a missing key, non-base64, and a blob that is not an ed25519 key', () => {
    expect(() => parsePublicKey('ssh-rsa AAAA')).toThrow(/not an ssh-ed25519 public key line/u)
    expect(() => parsePublicKey('ssh-ed25519')).toThrow(/not an ssh-ed25519 public key line/u)
    expect(() => parsePublicKey('')).toThrow(/not an ssh-ed25519 public key line/u)
    expect(() => parsePublicKey('ssh-ed25519 not*base64')).toThrow(/not an ssh-ed25519 public key line/u)
    expect(() => parsePublicKey('ssh-ed25519 AAAAAAAA')).toThrow(/not an ssh-ed25519 public key line/u)
  })
})

describe('parseSignature', () => {
  it('reads what ssh-keygen wrote: key, namespace, hash, 64 signature bytes', () => {
    const parsed = parseSignature(signatureOf('owner.txt'))
    expect(parsed).toMatchObject({ namespace: NAMESPACE, hash: 'sha512' })
    expect(parsed.key.blob).toBe(OWNER_KEY.split(' ')[1])
    expect(parsed.signature).toHaveLength(64)
    expect(parseSignature(signatureOf('owner-sha256.txt')).hash).toBe('sha256')
  })

  it('reads a hand-built well-formed blob', () => {
    expect(parseSignature(armor())).toMatchObject({ namespace: NAMESPACE, hash: 'sha512' })
  })

  it.each([
    ['no armor lines', 'just text', 'malformed'],
    ['a missing end line', '-----BEGIN SSH SIGNATURE-----\nAAAA\nAAAA', 'malformed'],
    ['an empty body', '-----BEGIN SSH SIGNATURE-----\n\n-----END SSH SIGNATURE-----', 'malformed'],
    ['non-base64 armor', '-----BEGIN SSH SIGNATURE-----\nnot*base64!\n-----END SSH SIGNATURE-----', 'malformed'],
    ['a wrong magic', armor({ magic: 'SSHSIX' }), 'bad-signature-format'],
    ['version 2', armor({ version: 2 }), 'bad-signature-format'],
    ['an rsa key', armor({ keyType: 'ssh-rsa' }), 'bad-signature-format'],
    ['a 31-byte key', armor({ key: Buffer.alloc(31) }), 'bad-signature-format'],
    ['bytes after the key', armor({ keyTrailing: Buffer.from('x') }), 'bad-signature-format'],
    ['an unsupported hash', armor({ hash: 'sha1' }), 'bad-signature-format'],
    ['another signature type', armor({ sigType: 'ssh-rsa' }), 'bad-signature-format'],
    ['a 63-byte signature', armor({ sig: Buffer.alloc(63) }), 'bad-signature-format'],
    ['bytes after the signature', armor({ sigTrailing: Buffer.from('x') }), 'bad-signature-format'],
    ['bytes after the blob', armor({ trailing: Buffer.from('x') }), 'bad-signature-format'],
    ['a truncated blob', '-----BEGIN SSH SIGNATURE-----\nU1NIU0lHAAAAAQ==\n-----END SSH SIGNATURE-----', 'bad-signature-format'],
  ])('refuses %s', (_label, text, reason) => {
    expect(failure(() => parseSignature(text)).reason).toBe(reason)
  })
})

describe('verifySignature', () => {
  it('accepts the signed bytes under the namespace, for sha512 and sha256 alike', () => {
    expect(() => { verifySignature(parseSignature(signatureOf('owner.txt')), signedOf('owner.txt'), new Set([NAMESPACE])) }).not.toThrow()
    expect(() => { verifySignature(parseSignature(signatureOf('owner-sha256.txt')), signedOf('owner-sha256.txt'), new Set([NAMESPACE])) }).not.toThrow()
  })

  it('accepts any namespace in the set and signs over the one the signature carries', () => {
    const both = new Set([NAMESPACE, LEGACY_NAMESPACE])
    expect(() => { verifySignature(parseSignature(signatureOf('legacy.txt')), signedOf('legacy.txt'), both) }).not.toThrow()
    expect(() => { verifySignature(parseSignature(signatureOf('owner.txt')), signedOf('owner.txt'), both) }).not.toThrow()
    expect(failure(() => { verifySignature(parseSignature(signatureOf('legacy.txt')), signedOf('legacy.txt'), new Set([NAMESPACE])) })).toMatchObject({ reason: 'namespace' })
  })

  it('refuses another namespace, a changed byte, and a signature of another message', () => {
    const parsed = parseSignature(signatureOf('owner.txt'))
    expect(failure(() => { verifySignature(parsed, signedOf('owner.txt'), new Set(['other@example.test'])) })).toMatchObject({ reason: 'namespace' })
    expect(failure(() => { verifySignature(parsed, Buffer.concat([signedOf('owner.txt'), Buffer.from('!')]), new Set([NAMESPACE])) })).toMatchObject({ reason: 'bad-signature' })
    expect(failure(() => { verifySignature(parsed, signedOf('agent-zh.txt'), new Set([NAMESPACE])) })).toMatchObject({ reason: 'bad-signature' })
  })
})

describe('agreement with ssh-keygen', () => {
  const available = spawnSync('ssh-keygen', ['-Y', 'check-novalidate', '-h']).error === undefined

  it.skipIf(!available).each([
    ['owner.txt', NAMESPACE], ['owner-sha256.txt', NAMESPACE], ['agent-zh.txt', NAMESPACE], ['legacy.txt', LEGACY_NAMESPACE],
  ])('ssh-keygen also verifies %s under %s, so the two implementations read one format', (name, namespace) => {
    const work = mkdtempSync(join(tmpdir(), 'owner-sig-'))
    try {
      writeFileSync(join(work, 'allowed'), `owner namespaces="${namespace}" ${OWNER_KEY}\n`)
      writeFileSync(join(work, 'sig'), `${signatureOf(name)}\n`)
      const output = execFileSync('ssh-keygen', ['-Y', 'verify', '-f', join(work, 'allowed'), '-I', 'owner', '-n', namespace, '-s', join(work, 'sig')], { input: signedOf(name), encoding: 'utf8' })
      expect(output).toContain(`Good "${namespace}" signature`)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
