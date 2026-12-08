/** Types of the verdicts the envelope scanner returns. */

/** What a signed envelope turned out to be. */
export type EnvelopeClass = 'owner' | 'agent-declared' | 'invalid'

/** Why an envelope is `invalid`; the first check that failed. */
export type InvalidReason =
  /** The envelope is cut short, has no signature block, or its signature armor is not base64. */
  | 'malformed'
  /** The signature blob is not an OpenSSH SSHSIG of a supported key, hash, and size. */
  | 'bad-signature-format'
  /** The signature was made for another namespace than the configured one. */
  | 'namespace'
  /** The signing key is not in `allowedSigners`. */
  | 'signer-not-allowed'
  /** The signature does not verify over the signed bytes. */
  | 'bad-signature'
  /** A header line is missing, repeated, or unreadable. */
  | 'header'
  /** The `sha256` header does not match the body. */
  | 'sha256'
  /** The `time` header is not a UTC timestamp. */
  | 'time'
  /** The `signer` header is neither `owner` nor `agent <identity>`. */
  | 'unknown-signer'
  /** An agent signature whose body does not open with the declaration for the named identity. */
  | 'agent-declaration'

/** One envelope found in a text, with its verdict. */
export interface EnvelopeVerdict {
  /** What the envelope is. */
  readonly class: EnvelopeClass
  /** The first failed check, for `invalid`. */
  readonly reason?: InvalidReason
  /** What failed, for `invalid`. */
  readonly detail?: string
  /** The `signer` header (`owner` or `agent <identity>`), when it was read. */
  readonly signer?: string
  /** The agent's identity, for `agent-declared`. */
  readonly agent?: string
  /** The `time` header, once it is a valid timestamp. */
  readonly time?: string
  /** The `channel` header, when present. */
  readonly channel?: string
  /** The body of an `owner` envelope, or an `agent-declared` envelope's content after its declaration; empty for `invalid`. */
  readonly body: string
  /** The offset in the scanned text where the envelope begins. */
  readonly offset: number
}
