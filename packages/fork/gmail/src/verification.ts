import { AddressProblem, parseMailbox } from './address.ts'
import type { GmailApi } from './api.ts'
import { GmailError } from './errors.ts'
import { bodyText, header, trimQuoted, type GmailMessage, type GmailPart } from './message.ts'

/** Which mail a verification lookup reads: every message that reached the recipient inside the receipt window. */
export interface VerificationLookup {
  /** Only mail addressed to this address (Gmail's `to:`); every message in the window when undefined. */
  readonly recipient?: string
  readonly after: number
  readonly before: number
  readonly signal: AbortSignal
}

/** One message that arrived in the window, with the code and the link read out of it; the caller judges which site sent it. */
export interface VerificationMail {
  /** The From address, or the header itself cut to 200 characters when it holds no single address. */
  readonly from: string
  /** The Subject header, cut to 200 characters. */
  readonly subject: string
  readonly receivedAt: number
  /** Whether Gmail filed it as spam. */
  readonly spam: boolean
  readonly code: string | null
  /** A verification, activation, sign-in or password reset link, after a Proofpoint wrapper is removed. */
  readonly link: string | null
}

/** The window's messages, newest first, and whether Gmail held more than one page of them. */
export interface VerificationMailbox {
  readonly mails: readonly VerificationMail[]
  readonly more: boolean
}

const CODE = /(?<![a-z0-9])[0-9]{4,8}(?![a-z0-9])/iu
const BARE_CODE = /^[0-9]{4,8}$/u
const URL_TEXT = /https?:\/\/[^\s\x00-\x08\x0e-\x1f<>\\"'()[\]]+/giu
const VERIFY = new RegExp([
  String.raw`\b(?:verif(?:y|ication)|activate(?: your)? account|magic link|(?:your|security|confirmation) code)\b`,
  String.raw`\b(?:authenticat(?:e|ion)|one[ -]time|otp|passcode|sign[ -]?in|log[ -]?in)\b`,
  String.raw`验证码|驗證碼|認証コード|인증\s*코드|c[oó]digo de verifi(?:caci[oó]n|cação)|code de v[ée]rification|bestätigungscode`,
].join('|'), 'iu')
// Recovery wording vouches for a link but never for a code: a reset email's office address is not one. Avature's reset email
// ("Password activation" for Koch) lists its one link under "instructions for resetting your password".
const RESET = /\b(?:reset(?:ting)?(?: (?:your|the))? password|password (?:reset|activation)|forgot(?: your)? password)\b/iu
const ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/iu
const SHOWN_CHARS = 200

/** Header text as one short line without control characters. */
function shown(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, SHOWN_CHARS)
}

function sender(message: GmailMessage): string {
  const from = header(message.payload, 'From')
  try {
    return parseMailbox(from).address.toLowerCase()
  } catch (error: unknown) {
    /* v8 ignore next -- parseMailbox throws only AddressProblem. */
    if (!(error instanceof AddressProblem)) throw error
    return shown(from)
  }
}

function receivedAt(message: GmailMessage, lookup: VerificationLookup): number | null {
  if (message.labelIds?.some(label => label === 'SENT' || label === 'DRAFT') === true) return null
  if (!/^[0-9]+$/u.test(message.internalDate ?? '')) return null
  const time = Number(message.internalDate)
  return Number.isSafeInteger(time) && time >= lookup.after && time <= lookup.before ? time : null
}

/** Exclude named, attached, or forwarded MIME subtrees, even when Gmail returns inline part data. */
function inlinePart(part: GmailPart | undefined): GmailPart | undefined {
  if (part === undefined || (part.filename ?? '') !== '' || part.body?.attachmentId !== undefined
    || /^attachment\b/iu.test(header(part, 'Content-Disposition').trim()) || /^message\//iu.test(part.mimeType ?? '')) return undefined
  return { ...part, parts: (part.parts ?? []).flatMap((child) => {
    const inline = inlinePart(child)
    return inline === undefined ? [] : [inline]
  }) }
}

// A code sits next to the wording that introduces it: up to 40 characters after it ("verification code: 1234",
// "本次验证码001234") or 24 before it ("Use 1234 to sign in"). A number elsewhere in a verification message, such as an
// office address or a footer year, is not one: WellSky's Workday account email (2026-11-28) lost its link to one.
const CODE_AFTER_WORDING = 40
const CODE_BEFORE_WORDING = 24
const CODES = new RegExp(CODE.source, 'giu')
const VERIFY_WORDS = new RegExp(VERIFY.source, 'giu')
// Some vendors' codes mix capital letters and digits. Such a token counts only where no digit code does, and only next to
// the wording, so a requisition id elsewhere in the message is not taken for one.
const MIXED_CODES = /(?<![\p{L}\p{N}])(?=[\p{Lu}\p{N}]*\p{N})(?=[\p{Lu}\p{N}]*\p{Lu})[\p{Lu}\p{N}]{6,8}(?![\p{L}\p{N}])/gu
// Under a verification-worded subject, the word "code" in the body introduces the code ("Enter the following code: …")
// though the body never says "verification": Waymo's Clinch Talent identity email gave no code (2026-11-28 15:23 ET).
const CODE_WORDS = /\bcodes?\b/giu
/** How far from the word "code" a token is read as its code. */
const CODE_REACH = 80
// The same Clinch Talent email's one token with a digit near "code" had the shape AAA99. Under a verification-worded
// subject, a 5–8 character token of letters, in either case, and digits within
// CODE_REACH of the word "code" is its code when it is the only one there, unless it reads as a quantity ("10min").
const WORD_CODES = new RegExp(String.raw`(?<![\p{L}\p{N}])(?=[\p{L}\p{N}]*\p{N})(?=[\p{L}\p{N}]*\p{L})`
  + String.raw`(?!\p{N}+\p{Ll}+(?![\p{L}\p{N}]))[\p{L}\p{N}]{5,8}(?![\p{L}\p{N}])`, 'gu')

/** The token of letters and digits the word "code" introduces in `body`, when exactly one sits within reach of the word. */
function wordedToken(body: string): string | undefined {
  const words = [...body.matchAll(CODE_WORDS)].map(word => word.index)
  const near = new Set([...body.matchAll(WORD_CODES)]
    .filter(token => words.some(at => Math.abs(at - token.index) <= CODE_REACH)).map(token => token[0]))
  return near.size === 1 ? [...near][0] : undefined
}

function codeNearWording(text: string, wording: RegExp = VERIFY_WORDS, codes: RegExp = CODES): string | undefined {
  const words = [...text.matchAll(wording)].map(word => ({ start: word.index, end: word.index + word[0].length }))
  for (const match of text.matchAll(codes)) {
    const start = match.index
    const end = start + match[0].length
    if (words.some(word => (start >= word.end && start - word.end <= CODE_AFTER_WORDING)
      || (word.start >= end && word.start - end <= CODE_BEFORE_WORDING))) return match[0]
  }
  return undefined
}

function codeFrom(subject: string, body: string): string | undefined {
  subject = subject.replace(URL_TEXT, ' ')
  body = body.replace(URL_TEXT, ' ')
  // A message can legitimately consist of just the code.
  const bare = [subject.trim(), body.trim()].find(text => BARE_CODE.test(text))
  const worded = VERIFY.test(subject)
  const near = (codes: RegExp) => codeNearWording(subject, VERIFY_WORDS, codes) ?? codeNearWording(body, VERIFY_WORDS, codes)
    ?? (worded ? codeNearWording(body, CODE_WORDS, codes) : undefined)
  return bare ?? near(CODES) ?? near(MIXED_CODES) ?? (worded ? wordedToken(body) : undefined)
}

const VERIFY_PATH = new RegExp(String.raw`(?:^|[/_-])(?:verif(?:y|ication)|activate|confirm|validate|magic[-_]?link|sso|sign[-_]?in`
  + String.raw`|reset(?:[-_]?password)?|password[-_]?reset|forgot[-_]?password)(?:[/.?_&-]|$)`, 'iu')

/** Run lengths of a Proofpoint v3 `**X` marker: A..Z, a..z, 0..9, -, _ stand for 2 through 65 replaced characters. */
const PROOFPOINT_RUNS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const PROOFPOINT_V3 = /^\/v3\/__(.+?)__;([A-Za-z0-9_-]*)!/su

/**
 * NYU's Proofpoint gateway rewrites every link in mail that reaches the job mailbox: Paradox.ai's verification link arrived
 * as https://urldefense.proofpoint.com/v2/url?u=… (2026-12-03), so the sender check saw only the gateway's host and the
 * worker got nothing. The original link is carried in the wrapper; it is decoded here and then judged like any other link.
 * @param url - a parsed link from the message body.
 * @returns the link the gateway wrapped, the link itself when it is not a Proofpoint wrapper, or null when a wrapper does
 * not decode.
 */
export function unwrapProofpoint(url: URL): URL | null {
  const host = url.hostname
  if (host !== 'urldefense.proofpoint.com' && host !== 'urldefense.com') return url
  if (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/v2/')) {
    const wrapped = url.searchParams.get('u')
    if (wrapped === null) return null
    try {
      return URL.parse(decodeURIComponent((url.pathname.startsWith('/v2/') ? wrapped.replaceAll('-', '%').replaceAll('_', '/') : wrapped)))
    } catch {
      return null
    }
  }
  const v3 = PROOFPOINT_V3.exec(url.href.slice(url.origin.length))
  if (v3 === null) return null
  const [, inner = '', encoded = ''] = v3
  const replaced = Buffer.from(encoded, 'base64url').toString('utf8').match(/[\s\S]/gu) ?? []
  const parts: string[] = []
  let at = 0
  let last = 0
  for (const marker of inner.matchAll(/\*(\*.)?/gu)) {
    const run = marker[1]
    const length = run === undefined ? 1 : PROOFPOINT_RUNS.indexOf(run.slice(1)) + 2
    if ((run !== undefined && length < 2) || at + length > replaced.length) return null
    parts.push(inner.slice(last, marker.index), replaced.slice(at, at + length).join(''))
    at += length
    last = marker.index + marker[0].length
  }
  parts.push(inner.slice(last))
  return URL.parse(parts.join(''))
}

function linkFrom(subject: string, body: string): string | undefined {
  const matches = [...body.matchAll(URL_TEXT)]
  for (const match of matches) {
    const raw = match[0].replace(/[.,;!]+$/u, '')
    const parsed = URL.parse(raw)
    const url = parsed === null ? null : unwrapProofpoint(parsed)
    if (url === null || url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') continue
    const before = body.slice(Math.max(0, match.index - 100), match.index)
    const worded = (text: string) => VERIFY.test(text) || RESET.test(text)
    if (VERIFY_PATH.test(url.pathname) || worded(before) || (matches.length === 1 && worded(subject))) return url.href
  }
  return undefined
}

/**
 * Read every message that reached the recipient in the window, newest first, with the code and the link in each, without
 * opening attachments. No sender is filtered out: an ATS often mails from a domain of its own, so the caller judges which
 * message belongs to the site it is on.
 * @param api - the account API.
 * @param lookup - the recipient and the receipt window.
 * @param limit - messages read at most; the newest ones are kept and `more` says that Gmail held more.
 * @param maxHtmlChars - bound on HTML decoding.
 * @param maxBodyChars - bound on text inspected for a code or a link.
 * @returns the window's messages, newest first, each with its code and link or null.
 */
export async function readVerificationMail(
  api: GmailApi, lookup: VerificationLookup, limit: number, maxHtmlChars: number, maxBodyChars: number,
): Promise<VerificationMailbox> {
  const { recipient } = lookup
  if (recipient !== undefined && !ADDRESS.test(recipient)) throw new GmailError('invalid', 'invalid verification recipient')
  // Gmail documents epoch seconds; querying from one second earlier keeps the inclusive local boundary. in:anywhere adds
  // spam and trash, where Gmail files some ATS mail.
  const to = recipient === undefined ? '' : `to:${recipient} `
  const page = await api.listMessages(`${to}after:${Math.floor(lookup.after / 1000) - 1} in:anywhere -in:sent -in:drafts`, limit, lookup.signal)
  const ids = [...new Set((page.messages ?? []).map(({ id }) => id))].slice(0, limit)
  const mails = await Promise.all(ids.map(async (id): Promise<VerificationMail[]> => {
    const full = await api.verificationMessage(id, lookup.signal)
    const time = receivedAt(full, lookup)
    if (time === null) return []
    const subject = header(full.payload, 'Subject')
    const body = trimQuoted(bodyText(inlinePart(full.payload), maxHtmlChars)).text.slice(0, maxBodyChars)
    return [{
      from: sender(full), subject: shown(subject), receivedAt: time, spam: full.labelIds?.includes('SPAM') === true,
      code: codeFrom(subject, body) ?? null, link: linkFrom(subject, body) ?? null,
    }]
  }))
  lookup.signal.throwIfAborted()
  return { mails: mails.flat().sort((a, b) => b.receivedAt - a.receivedAt), more: page.nextPageToken !== undefined }
}
