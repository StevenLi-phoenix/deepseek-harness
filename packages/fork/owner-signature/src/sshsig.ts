/**
 * OpenSSH SSHSIG (PROTOCOL.sshsig) verification for ed25519 keys, on `node:crypto` alone: the container needs no
 * `ssh-keygen`. The signed data is `"SSHSIG" || string(namespace) || string(reserved) || string(hash_algorithm) ||
 * string(H(message))`, and the blob carries the public key, so the caller decides which keys it trusts.
 */

import { createHash, createPublicKey, verify } from 'node:crypto'

const MAGIC = Buffer.from('SSHSIG')
const KEY_TYPE = 'ssh-ed25519'
const HASHES: Readonly<Record<string, string>> = { sha256: 'sha256', sha512: 'sha512' }
/** DER prefix of an ed25519 SubjectPublicKeyInfo; the 32 key bytes follow. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const BEGIN = '-----BEGIN SSH SIGNATURE-----'
const END = '-----END SSH SIGNATURE-----'

/** A signature or key that cannot be read; `reason` says which check of the caller's vocabulary it belongs to. */
export class SshSigError extends Error {
  /** The caller's name for the failed check. */
  readonly reason: 'malformed' | 'bad-signature-format' | 'namespace' | 'bad-signature'

  /**
   * @param reason - the failed check.
   * @param message - what is wrong.
   */
  constructor(reason: SshSigError['reason'], message: string) {
    super(message)
    this.reason = reason
  }
}

/** An ed25519 public key. */
export interface Ed25519Key {
  /** The SSH wire blob of the key, base64: the second field of an `authorized_keys` line, which `allowedSigners` is compared by. */
  readonly blob: string
  /** The 32 raw key bytes. */
  readonly raw: Buffer
}

/** A parsed SSHSIG. */
export interface ParsedSignature {
  /** The signing key. */
  readonly key: Ed25519Key
  /** The namespace the signature was made for. */
  readonly namespace: string
  /** Node's name of the hash the message is digested with. */
  readonly hash: string
  /** The 64 signature bytes. */
  readonly signature: Buffer
}

/** Reader of SSH wire-format fields. */
class Reader {
  readonly #buffer: Buffer
  #offset = 0

  constructor(buffer: Buffer) {
    this.#buffer = buffer
  }

  take(length: number): Buffer {
    if (this.#offset + length > this.#buffer.length) throw new SshSigError('bad-signature-format', 'the signature blob is truncated')
    const slice = this.#buffer.subarray(this.#offset, this.#offset + length)
    this.#offset += length
    return slice
  }

  u32(): number {
    return this.take(4).readUInt32BE(0)
  }

  string(): Buffer {
    return this.take(this.u32())
  }

  get done(): boolean {
    return this.#offset === this.#buffer.length
  }
}

/** One SSH `string`: a big-endian length, then the bytes. */
function wireString(bytes: Buffer | string): Buffer {
  const data = typeof bytes === 'string' ? Buffer.from(bytes) : bytes
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  return Buffer.concat([length, data])
}

/**
 * Read an ed25519 public key from its SSH wire blob.
 * @param blob - the wire bytes: `string("ssh-ed25519") || string(key)`.
 * @returns the key.
 * @throws {SshSigError} when the blob is not a 32-byte ed25519 key.
 */
function keyFromBlob(blob: Buffer): Ed25519Key {
  const reader = new Reader(blob)
  const type = reader.string().toString()
  const raw = Buffer.from(reader.string())
  if (type !== KEY_TYPE || raw.length !== 32 || !reader.done) throw new SshSigError('bad-signature-format', 'the key is not an ssh-ed25519 public key')
  return { blob: blob.toString('base64'), raw }
}

/**
 * Read one `authorized_keys`-style public key line, `ssh-ed25519 <base64> [comment]`.
 * @param line - the key string.
 * @returns the key.
 * @throws {Error} when the line is not an ed25519 key.
 */
export function parsePublicKey(line: string): Ed25519Key {
  const [type, base64] = line.trim().split(/\s+/u)
  if (type !== KEY_TYPE || base64 === undefined || !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64)) throw new Error(`not an ${KEY_TYPE} public key line: ${line.slice(0, 40)}`)
  try {
    return keyFromBlob(Buffer.from(base64, 'base64'))
  } catch (error: unknown) {
    throw new Error(`not an ${KEY_TYPE} public key line: ${line.slice(0, 40)}`, { cause: error })
  }
}

/**
 * Parse an armored SSH signature.
 * @param armored - `-----BEGIN SSH SIGNATURE-----` through `-----END SSH SIGNATURE-----`.
 * @returns the key, namespace, hash and signature bytes it carries.
 * @throws {SshSigError} when the armor or the blob is not a supported SSHSIG.
 */
export function parseSignature(armored: string): ParsedSignature {
  const lines = armored.trim().split('\n').map(line => line.trim())
  if (lines.length < 3 || lines[0] !== BEGIN || lines.at(-1) !== END) throw new SshSigError('malformed', 'the signature block is not armored as an SSH SIGNATURE')
  const base64 = lines.slice(1, -1).join('')
  if (base64 === '' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64)) throw new SshSigError('malformed', 'the signature armor is not base64')
  const reader = new Reader(Buffer.from(base64, 'base64'))
  if (!reader.take(MAGIC.length).equals(MAGIC)) throw new SshSigError('bad-signature-format', 'the blob does not start with SSHSIG')
  if (reader.u32() !== 1) throw new SshSigError('bad-signature-format', 'only SSHSIG version 1 is read')
  const key = keyFromBlob(reader.string())
  const namespace = reader.string().toString()
  reader.string()
  const hashName = reader.string().toString()
  const hash = HASHES[hashName]
  if (hash === undefined) throw new SshSigError('bad-signature-format', `the hash algorithm ${hashName.slice(0, 20)} is not sha256 or sha512`)
  const inner = new Reader(reader.string())
  const signatureType = inner.string().toString()
  const signature = Buffer.from(inner.string())
  if (signatureType !== KEY_TYPE || signature.length !== 64 || !inner.done || !reader.done) throw new SshSigError('bad-signature-format', 'the signature is not an ssh-ed25519 signature of 64 bytes')
  return { key, namespace, hash, signature }
}

/**
 * Check a parsed signature over a message.
 * @param parsed - the signature from {@link parseSignature}.
 * @param message - the signed bytes.
 * @param namespaces - the namespaces the verifier accepts; the signature must carry one of them.
 * @throws {SshSigError} when the signature's namespace is not accepted or the ed25519 signature does not verify.
 */
export function verifySignature(parsed: ParsedSignature, message: Buffer, namespaces: ReadonlySet<string>): void {
  if (!namespaces.has(parsed.namespace)) {
    throw new SshSigError('namespace', `the signature is for namespace ${JSON.stringify(parsed.namespace.slice(0, 60))}, not one of ${JSON.stringify([...namespaces])}`)
  }
  const digest = createHash(parsed.hash).update(message).digest()
  const data = Buffer.concat([MAGIC, wireString(parsed.namespace), wireString(''), wireString(parsed.hash), wireString(digest)])
  const publicKey = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, parsed.key.raw]), format: 'der', type: 'spki' })
  if (!verify(null, data, publicKey, parsed.signature)) throw new SshSigError('bad-signature', 'the ed25519 signature does not match the signed bytes')
}
