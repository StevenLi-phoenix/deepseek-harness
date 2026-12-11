/**
 * Finds `OWNER-MESSAGE` envelopes in a text and classifies each one. The signed bytes are everything between the
 * BEGIN line and `\n-----END OWNER MESSAGE-----`: the header, a blank line, then the body. The signature proves a
 * key signed those bytes, so the `signer` header decides what the key holder claimed: `owner` is the owner's own
 * words, and `agent <identity>` is an agent's words under the Owner-Key Agent Terms, valid only with the declaration.
 * Envelopes signed before the format lost its `DSH` prefix (`DSH OWNER MESSAGE` armor, `DSH-OWNER-MESSAGE v1` first
 * line) are read the same way.
 */

import { createHash } from 'node:crypto'
import { SshSigError, parseSignature, verifySignature } from './sshsig.ts'
import { declarationEn, declarationZh } from './terms.ts'
import type { EnvelopeVerdict, InvalidReason } from './types.ts'

/** The armor lines around the signed bytes: the current form first, then the form signed before the rename. */
const ARMORS = [
  { begin: '-----BEGIN OWNER MESSAGE-----', bodyEnd: '\n-----END OWNER MESSAGE-----' },
  { begin: '-----BEGIN DSH OWNER MESSAGE-----', bodyEnd: '\n-----END DSH OWNER MESSAGE-----' },
] as const
const SIGNATURE_BEGIN = '-----BEGIN SSH SIGNATURE-----'
const SIGNATURE_END = '-----END SSH SIGNATURE-----'
/** The first signed line: the current form, then the form signed before the rename. */
const VERSION_LINES: ReadonlySet<string> = new Set(['OWNER-MESSAGE v1', 'DSH-OWNER-MESSAGE v1'])
const HEADER_LINE = /^([a-z0-9-]+): (\S(?:.*\S)?)$/u
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u
const AGENT_SIGNER = /^agent (\S(?:.*\S)?)$/u
const PARAGRAPH_BREAK = /\r?\n[ \t]*\r?\n/u

/** What the scanner checks a signature against. */
export interface VerifyOptions {
  /** SSH wire blobs (base64) of the keys that may sign. */
  readonly allowedBlobs: ReadonlySet<string>
  /** The SSHSIG namespaces a signature may carry. */
  readonly namespaces: ReadonlySet<string>
  /** Lowercase sha256 hex digests of withdrawn signatures; see {@link signatureDigests}. */
  readonly revoked: ReadonlySet<string>
}

/**
 * The digests a signature block is looked up by in the revocation list: the sha256 of its armored text trimmed, and of the
 * same text with each line trimmed and joined by `\n`. The second one is what the parser reads, so a withdrawn signature
 * re-sent with other line endings or padding is still found.
 * @param armored - the SSH signature block as it appeared in the text.
 * @returns the lowercase hex digests.
 */
export function signatureDigests(armored: string): string[] {
  const trimmed = armored.trim()
  const canonical = trimmed.split('\n').map(line => line.trim()).join('\n')
  return [...new Set([trimmed, canonical].map(text => createHash('sha256').update(text, 'utf8').digest('hex')))]
}

/** A rejected envelope's verdict. */
function invalid(offset: number, reason: InvalidReason, detail: string, read: Partial<EnvelopeVerdict> = {}): EnvelopeVerdict {
  return { ...read, class: 'invalid', reason, detail, body: '', offset }
}

/**
 * Read the header lines of signed bytes.
 * @param signed - the header, a blank line, and the body.
 * @returns the header fields and the body, or what is wrong with the header.
 */
function parseHeader(signed: string): { fields: ReadonlyMap<string, string>; body: string } | { problem: string } {
  const split = signed.indexOf('\n\n')
  if (split === -1) return { problem: 'no blank line between the header and the body' }
  const [version = '', ...lines] = signed.slice(0, split).split('\n')
  if (!VERSION_LINES.has(version)) return { problem: 'the first line is not OWNER-MESSAGE v1' }
  const fields = new Map<string, string>()
  for (const line of lines) {
    const match = HEADER_LINE.exec(line)
    if (match === null) return { problem: `unreadable header line ${JSON.stringify(line.slice(0, 40))}` }
    const [, key = '', value = ''] = match
    if (fields.has(key)) return { problem: `header ${key} appears twice` }
    fields.set(key, value)
  }
  return { fields, body: signed.slice(split + 2) }
}

/**
 * Whether a header value is a real UTC timestamp, such as `2026-12-08T04:00:03Z`.
 * @param value - the `time` header.
 * @returns whether it is written in that form and names an existing moment.
 */
function isTimestamp(value: string): boolean {
  const ms = Date.parse(value)
  return TIMESTAMP.test(value) && !Number.isNaN(ms) && `${new Date(ms).toISOString().slice(0, 19)}Z` === value
}

/**
 * Split an agent body into its declaration check and the content after it.
 * @param body - the signed body.
 * @param identity - the identity named in the `signer` header.
 * @returns the content after the declaration, or `undefined` when the first paragraph is not the declaration for that identity.
 */
function afterDeclaration(body: string, identity: string): string | undefined {
  const [first = ''] = body.split(PARAGRAPH_BREAK, 1)
  if (first !== declarationZh(identity) && first !== declarationEn(identity)) return undefined
  return body.slice(first.length).replace(PARAGRAPH_BREAK, '')
}

/**
 * Classify one envelope. A signature on the revocation list is `revoked` before anything else is read from it.
 * @param signed - the signed bytes, as text.
 * @param armored - the SSH signature block.
 * @param options - allowed keys, namespaces and revoked signatures.
 * @param offset - where the envelope begins in the scanned text.
 * @returns the verdict.
 */
function classify(signed: string, armored: string, options: VerifyOptions, offset: number): EnvelopeVerdict {
  if (signatureDigests(armored).some(digest => options.revoked.has(digest))) {
    return { class: 'revoked', detail: 'this signature is on the owner\'s revocation list', body: '', offset }
  }
  const message = Buffer.from(signed)
  try {
    const parsed = parseSignature(armored)
    if (!options.allowedBlobs.has(parsed.key.blob)) return invalid(offset, 'signer-not-allowed', 'the signing key is not in allowedSigners')
    verifySignature(parsed, message, options.namespaces)
  } catch (error: unknown) {
    if (!(error instanceof SshSigError)) throw error
    return invalid(offset, error.reason, error.message)
  }
  const header = parseHeader(signed)
  if ('problem' in header) return invalid(offset, 'header', header.problem)
  const { fields, body } = header
  const { signer, time, sha256, channel } = Object.fromEntries(fields) as Partial<Record<string, string>>
  const missing = Object.entries({ signer, time, sha256 }).flatMap(([key, value]) => (value === undefined ? [key] : []))
  if (signer === undefined || time === undefined || sha256 === undefined) return invalid(offset, 'header', `missing header ${missing.join(', ')}`)
  const read = { signer, ...channel === undefined ? {} : { channel } }
  if (sha256.toLowerCase() !== createHash('sha256').update(body).digest('hex')) return invalid(offset, 'sha256', 'the sha256 header does not match the body', read)
  if (!isTimestamp(time)) return invalid(offset, 'time', `time ${JSON.stringify(time.slice(0, 30))} is not a UTC timestamp like 2026-12-08T04:00:03Z`, read)
  if (signer === 'owner') return { class: 'owner', ...read, time, body, offset }
  const agent = AGENT_SIGNER.exec(signer)?.[1]
  if (agent === undefined) return invalid(offset, 'unknown-signer', `signer ${JSON.stringify(signer.slice(0, 40))} is neither owner nor agent <identity>`, { ...read, time })
  const content = afterDeclaration(body, agent)
  if (content === undefined) {
    return invalid(offset, 'agent-declaration', `an agent signature must open its body with the declaration of Owner-Key Agent Terms v1 naming ${JSON.stringify(agent.slice(0, 40))}`, { ...read, time })
  }
  return { class: 'agent-declared', ...read, agent, time, body: content, offset }
}

/**
 * The earliest BEGIN line of either armor form at or after a position.
 * @param text - the scanned text.
 * @param from - where to start looking.
 * @returns where the line starts and its armor, or `undefined` when no BEGIN line follows.
 */
function nextBegin(text: string, from: number): { start: number; armor: typeof ARMORS[number] } | undefined {
  let found: { start: number; armor: typeof ARMORS[number] } | undefined
  for (const armor of ARMORS) {
    const start = text.indexOf(armor.begin, from)
    if (start !== -1 && (found === undefined || start < found.start)) found = { start, armor }
  }
  return found
}

/**
 * Find every envelope in a text, in order, and classify it. An envelope that is cut short is reported as `invalid`
 * and scanning continues after it; an envelope nested in another's body is not read separately.
 * @param text - any text: a message, a quote, a page.
 * @param options - allowed keys, namespaces and revoked signatures.
 * @returns one verdict per `-----BEGIN OWNER MESSAGE-----` or `-----BEGIN DSH OWNER MESSAGE-----` line.
 */
export function scanEnvelopes(text: string, options: VerifyOptions): EnvelopeVerdict[] {
  const verdicts: EnvelopeVerdict[] = []
  let from = 0
  for (let found = nextBegin(text, from); found !== undefined; found = nextBegin(text, from)) {
    const { start, armor } = found
    const bodyStart = start + armor.begin.length
    const bodyEnd = text.indexOf(armor.bodyEnd, bodyStart)
    if (text[bodyStart] !== '\n' || bodyEnd === -1) {
      verdicts.push(invalid(start, 'malformed', text[bodyStart] === '\n' ? `no ${armor.bodyEnd.trim()} line` : 'text follows the BEGIN line'))
      from = bodyStart
      continue
    }
    const signatureStart = bodyEnd + armor.bodyEnd.length + 1
    const signatureEnd = text.indexOf(SIGNATURE_END, signatureStart)
    if (!text.startsWith(SIGNATURE_BEGIN, signatureStart) || signatureEnd === -1) {
      verdicts.push(invalid(start, 'malformed', 'no SSH SIGNATURE block follows the message'))
      from = bodyEnd + armor.bodyEnd.length
      continue
    }
    from = signatureEnd + SIGNATURE_END.length
    verdicts.push(classify(text.slice(bodyStart + 1, bodyEnd), text.slice(signatureStart, from), options, start))
  }
  return verdicts
}
