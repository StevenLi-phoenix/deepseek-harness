import { AddressProblem, parseMailbox } from './address.ts'
import type { GmailApi } from './api.ts'
import { GmailError } from './errors.ts'
import { bodyText, header, trimQuoted, type GmailMessage, type GmailPart } from './message.ts'

/** A browser-authorized sender domain and the bounded receipt window. */
export interface VerificationLookup {
  readonly domain: string
  /** One exact sender address within `domain`, for a tenant pinned to a shared mail domain (gsrecruiting@oracle.com). */
  readonly address?: string
  /**
   * One exact sender host within `domain`, for a careers site whose vendor mails each candidate from an address of its own on
   * the tenant's mail host: Waymo's Clinch Talent site mails from user-<id>@waymo.mail.clinchtalent.com.
   */
  readonly senderHost?: string
  /**
   * The local part every sender address within `domain` starts with, whole or followed by a dot, for a tenant that mails from
   * addresses of its own on a shared mail domain: NOV's Oracle Cloud HCM tenant egay mails its identity code from
   * egay.fa.sender@workflow.email.us-ashburn-1.ocs.oraclecloud.com, and Legrand's tenant etgw from
   * etgw.fa.sender.cnstag.1818504615@workflow.mail.us2.cloud.oracle.com.
   */
  readonly localPrefix?: string
  readonly domainOf: (host: string) => string | null
  readonly allowsLinkHost: (host: string) => boolean
  /** Host of the caller's live page: a link on it outranks links on other hosts, since Workday mails every tenant from myworkday.com. */
  readonly liveHost?: string
  /**
   * Told of each in-window message from the sender that Gmail filed as spam: whether Gmail's own verdict authenticated the
   * sender's domain, and that verdict as `method=result@domain` words.
   */
  readonly onSpam?: (authenticated: boolean, verdict: string) => void
  /**
   * Forwarders the account's address relays through, by envelope domain, each with the authserv-id of its own verdict. That
   * verdict counts for a spam-filed message when Gmail's SPF passes the forwarder's envelope, so a gateway that altered the
   * message after the forwarder, and broke its DKIM signatures, does not hide that the forwarder authenticated it.
   */
  readonly forwarders?: ReadonlyMap<string, string>
  /** Told the lookback left, in minutes rounded up, each time a sender domain with too many candidates has its window halved. */
  readonly onNarrow?: (minutes: number) => void
  /**
   * The employer whose application asked for the proof. Messages whose subject or body names it are weighed first, so another
   * employer's code from the same ATS does not compete with it: every Greenhouse employer mails from greenhouse-mail.io, and
   * Nuro's security code five minutes earlier made AppLovin's answer ambiguous (2026-11-28). With none naming it, or none of
   * those holding a proof, every candidate is weighed as before.
   */
  readonly employer?: string
  /** Told how many of the in-window candidates name `employer`, once per lookup that has one. */
  readonly onEmployer?: (named: number, candidates: number) => void
  /**
   * Told, for each verification-worded message that gave neither a code nor a link, where a code could have been: counts and
   * character shapes (A for a letter, 9 for a digit) of the tokens near the word "code", never the text or a token itself.
   */
  readonly onNoCode?: (shape: string) => void
  readonly after: number
  readonly before: number
  readonly signal: AbortSignal
}

/** The only fields read out of matching verification messages. */
export type VerificationProof = ({ readonly code: string; readonly link: null } | { readonly code: null; readonly link: string }) & {
  readonly domain: string
  readonly receivedAt: number
  readonly ambiguous: boolean
  /** Set when the lookup named an employer: whether the messages that name it gave this proof. */
  readonly named?: boolean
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
// ("Password activation", 2026-12-05 and 12-07 for Koch) says "reset the password" and lists its one link under "instructions
// for resetting your password", which the reader passed over, so Koch's account stayed locked.
const RESET = /\b(?:reset(?:ting)?(?: (?:your|the))? password|password (?:reset|activation)|forgot(?: your)? password)\b/iu
const ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+$/u
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u
const MINUTE_MS = 60_000
// A legal-form suffix the worker copies from the page ("Applied Intuition, Inc.") that the mail may leave out.
const LEGAL_SUFFIX = /(?:^| )(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|lp|llp)$/u

/** Lowercased letters and digits of a text as space-separated words, padded so a whole-word test is one `includes`. */
function nameWords(text: string): string {
  return ` ${text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
}

/**
 * @param employer - the employer's name as the worker gave it.
 * @returns its words without a trailing legal-form suffix, padded for a whole-word test, or null when no word is left.
 */
function employerWords(employer: string | undefined): string | null {
  if (employer === undefined) return null
  let words = nameWords(employer).trim()
  while (LEGAL_SUFFIX.test(words)) words = words.replace(LEGAL_SUFFIX, '')
  return words === '' ? null : ` ${words} `
}

type Headers = NonNullable<GmailPart['headers']>

function senderAddress(headers: Headers): string | null {
  const senders = headers.filter(entry => entry.name.toLowerCase() === 'from')
  if (senders.length !== 1 || senders[0] === undefined) return null
  try {
    const mailbox = parseMailbox(senders[0].value)
    // A display-name address is not a second sender, unless it repeats the address: TransUnion's Workday mails as
    // "Workday@transunionapps.com <Workday@transunionapps.com>" (2026-11-30), and its activation mail was never a candidate.
    if (mailbox.name.includes('@') && mailbox.name.toLowerCase() !== mailbox.address.toLowerCase()) return null
    return mailbox.address.toLowerCase()
  } catch (error: unknown) {
    /* v8 ignore else -- parseMailbox throws only AddressProblem. */
    if (error instanceof AddressProblem) return null
    /* v8 ignore next -- parseMailbox throws only AddressProblem. */
    throw error
  }
}

interface AuthenticationResult { readonly method: string; readonly result: string; readonly domain: string | null }
interface Verdict { readonly arc: boolean; readonly server: string; readonly results: readonly AuthenticationResult[] }

function clauseResult(clause: string): AuthenticationResult[] {
  const outcome = /^\s*([a-z0-9-]+)=([a-z]+)\b/u.exec(clause)
  if (outcome === null) return []
  const domain = /\b(?:header\.(?:from=|d=|i=[^@\s]*@)|smtp\.mailfrom=(?:[^@\s]*@)?)([a-z0-9.-]+)/u.exec(clause)
  return [{ method: String(outcome[1]), result: String(outcome[2]), domain: domain === null ? null : String(domain[1]) }]
}

/**
 * Every Authentication-Results and ARC-Authentication-Results stamp, topmost first. Each receiving server stamps its
 * verdict above the headers it received, so a server's own stamp is the topmost one under its authserv-id, and a lower
 * one claiming that id came from upstream.
 * @param headers - the message headers.
 * @returns each stamp's authserv-id and each method's result with the domain it names.
 */
function verdicts(headers: Headers): readonly Verdict[] {
  return headers.flatMap((entry) => {
    const name = entry.name.toLowerCase()
    if (name !== 'authentication-results' && name !== 'arc-authentication-results') return []
    // Comments such as ARC's "(i=1 dkim=pass …)" restate earlier hops' checks; an ARC stamp starts with its instance.
    const [server, ...clauses] = entry.value.replace(/\([^()]*\)/gu, ' ').toLowerCase().replace(/^\s*i=[0-9]+\s*;/u, '').split(';')
    return [{ arc: name !== 'authentication-results', server: String(server).trim(), results: clauses.flatMap(clauseResult) }]
  })
}

function vouches(verdict: Verdict | undefined, host: string, lookup: VerificationLookup): boolean {
  return verdict?.results.some(({ method, result, domain }) => result === 'pass' && domain !== null
    && (method === 'dmarc' ? domain === host : method === 'dkim' && lookup.domainOf(domain) === lookup.domain)) === true
}

const words = (verdict: Verdict): string => verdict.results
  .map(({ method, result, domain }) => `${method}=${result}${domain === null ? '' : `@${domain}`}`).join(' ')

/**
 * @param headers - the headers of a message Gmail filed as spam.
 * @param sender - its lowercased From address.
 * @param lookup - the scoped sender domain and the account's forwarders.
 * @param report - whether to tell `lookup.onSpam`, once per message.
 * @returns whether Gmail's verdict, or the verdict of a forwarder Gmail's SPF shows relayed the message, passed DKIM for
 * the sender's registrable domain or DMARC for the sender's own host.
 */
function authenticated(headers: Headers, sender: string, lookup: VerificationLookup, report: boolean): boolean {
  const stamps = verdicts(headers)
  const topmost = stamps.find(stamp => !stamp.arc)
  const gmail = topmost?.server === 'mx.google.com' ? topmost : undefined
  const relay = gmail?.results.find(({ method, result }) => method === 'spf' && result === 'pass')?.domain
  const authserv = relay === undefined || relay === null ? undefined
    : [...lookup.forwarders ?? []].find(([domain]) => relay === domain || relay.endsWith(`.${domain}`))?.[1]
  const forwarded = authserv === undefined ? undefined : stamps.find(stamp => stamp.server === authserv)
  const host = sender.slice(sender.lastIndexOf('@') + 1)
  const passed = vouches(gmail, host, lookup) || vouches(forwarded, host, lookup)
  if (report) {
    const own = gmail === undefined ? 'no Gmail verdict' : words(gmail)
    lookup.onSpam?.(passed, authserv === undefined ? own : `${own}; ${authserv}: ${forwarded === undefined ? 'no verdict' : words(forwarded)}`)
  }
  return passed
}

function receivedAt(message: GmailMessage, lookup: VerificationLookup, report = false): number | null {
  if (message.labelIds?.some(label => label === 'SENT' || label === 'DRAFT' || label === 'TRASH') === true) return null
  if (!/^[0-9]+$/u.test(message.internalDate ?? '')) return null
  const time = Number(message.internalDate)
  if (!Number.isSafeInteger(time) || time < lookup.after || time > lookup.before) return null
  const headers = message.payload?.headers ?? []
  const sender = senderAddress(headers)
  if (sender === null || (lookup.address !== undefined && sender !== lookup.address)) return null
  if (lookup.senderHost !== undefined && sender.slice(sender.lastIndexOf('@') + 1) !== lookup.senderHost) return null
  if (lookup.localPrefix !== undefined) {
    const local = sender.slice(0, sender.lastIndexOf('@'))
    if (local !== lookup.localPrefix && !local.startsWith(`${lookup.localPrefix}.`)) return null
  }
  if (lookup.domainOf(sender.slice(sender.lastIndexOf('@') + 1)) !== lookup.domain) return null
  // Gmail files some ATS mail as spam (Draper's Workday account email, 2026-11-28), and a forged From lands there too.
  return message.labelIds?.includes('SPAM') !== true || authenticated(headers, sender, lookup, report) ? time : null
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
const TOKENS = /(?<![\p{L}\p{N}])[\p{L}\p{N}]{4,12}(?![\p{L}\p{N}])/gu
/** How far from the word "code" a token is described when a worded message gave no code, or is read as its code. */
const SHAPE_REACH = 80
const MAX_SHAPES = 3
// The same Clinch Talent email still gave no code after the Waymo sender fix (17:06 ET): its one token with a digit near "code" had the
// shape AAA99. Under a verification-worded subject, a 5–8 character token of letters, in either case, and digits within
// SHAPE_REACH of the word "code" is its code when it is the only one there, unless it reads as a quantity ("10min").
const WORD_CODES = new RegExp(String.raw`(?<![\p{L}\p{N}])(?=[\p{L}\p{N}]*\p{N})(?=[\p{L}\p{N}]*\p{L})`
  + String.raw`(?!\p{N}+\p{Ll}+(?![\p{L}\p{N}]))[\p{L}\p{N}]{5,8}(?![\p{L}\p{N}])`, 'gu')

/** The token of letters and digits the word "code" introduces in `body`, when exactly one sits within reach of the word. */
function wordedToken(body: string): string | undefined {
  const words = [...body.matchAll(CODE_WORDS)].map(word => word.index)
  const near = new Set([...body.matchAll(WORD_CODES)]
    .filter(token => words.some(at => Math.abs(at - token.index) <= SHAPE_REACH)).map(token => token[0]))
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

/**
 * @param subject - a message subject.
 * @param body - its inline body text.
 * @returns what a log may say about a verification-worded message that gave no code: counts, and the character shapes of
 * the tokens holding a digit near the word "code" (A for a capital letter, a for a small one, 9 for a digit) and their signed
 * offsets from it, never the text or a token itself.
 */
/** A capital letter or an uncased one reads A, a small letter a, and a digit 9. */
const shape = (char: string) => /\p{N}/u.test(char) ? '9' : /\p{Ll}/u.test(char) ? 'a' : 'A'

function noCodeShape(subject: string, body: string): string {
  const text = body.replace(URL_TEXT, ' ')
  const codeWords = [...text.matchAll(CODE_WORDS)].map(word => word.index)
  // Signed characters from the nearest "code", so a reach that falls short shows how far the token was.
  const offset = (at: number) => codeWords.map(word => at - word).reduce((best, next) => Math.abs(next) < Math.abs(best) ? next : best)
  const shapes = [...text.matchAll(TOKENS)]
    .filter(token => /\p{N}/u.test(token[0]) && codeWords.some(at => Math.abs(at - token.index) <= SHAPE_REACH))
    .slice(0, MAX_SHAPES)
    .map(token => `${token[0].replace(/[\p{L}\p{N}]/gu, shape)} (${offset(token.index) < 0 ? '' : '+'}${offset(token.index)})`)
  return `subject ${VERIFY.test(subject) ? 'worded' : 'not worded'}, ${[...text.matchAll(VERIFY_WORDS)].length} wording, `
    + `${codeWords.length} "code", ${[...text.matchAll(CODES)].length} digit runs, ${text.length} characters, `
    + `tokens with a digit near "code": ${shapes.length === 0 ? 'none' : shapes.join(' ')}`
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

function linkFrom(subject: string, body: string, lookup: VerificationLookup): string | undefined {
  const matches = [...body.matchAll(URL_TEXT)]
  for (const match of matches) {
    const raw = match[0].replace(/[.,;!]+$/u, '')
    const parsed = URL.parse(raw)
    const url = parsed === null ? null : unwrapProofpoint(parsed)
    if (url === null || url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '' || !lookup.allowsLinkHost(url.hostname)) continue
    const before = body.slice(Math.max(0, match.index - 100), match.index)
    const worded = (text: string) => VERIFY.test(text) || RESET.test(text)
    if (VERIFY_PATH.test(url.pathname) || worded(before) || (matches.length === 1 && worded(subject))) return url.href
  }
  return undefined
}

/**
 * Look for a recent verification code, falling back to a verification or password reset link, without opening attachments.
 * @param api - the account API.
 * @param lookup - the scoped sender and date bounds.
 * @param limit - maximum matching metadata reads; a sender domain with more in the window has the window halved until they
 * fit, and fails once a window of one minute still holds more, since an incomplete result must not report a code.
 * @param maxHtmlChars - bound on HTML decoding.
 * @param maxBodyChars - bound on text inspected for a code.
 * @returns the newest code, with ambiguity when another code differs; or else the newest link, preferring the live host,
 * with ambiguity when a link on another host competes. With `lookup.employer`, the messages that name it answer first.
 */
export async function readVerificationCode(
  api: GmailApi, lookup: VerificationLookup, limit: number, maxHtmlChars: number, maxBodyChars: number,
): Promise<VerificationProof | null> {
  if (!/^[a-z0-9.-]+$/u.test(lookup.domain)) throw new GmailError('invalid', 'invalid verification domain')
  const { address } = lookup
  if (address !== undefined && (!ADDRESS.test(address) || lookup.domainOf(address.slice(address.lastIndexOf('@') + 1)) !== lookup.domain)) {
    throw new GmailError('invalid', 'invalid verification address')
  }
  const { senderHost } = lookup
  if (senderHost !== undefined && (address !== undefined || !HOST.test(senderHost) || lookup.domainOf(senderHost) !== lookup.domain)) {
    throw new GmailError('invalid', 'invalid verification sender host')
  }
  if (lookup.localPrefix !== undefined && !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u.test(lookup.localPrefix)) {
    throw new GmailError('invalid', 'invalid verification sender prefix')
  }
  // Gmail documents epoch seconds; querying from one second earlier preserves the inclusive local boundary.
  // Gmail's search leaves spam out unless asked; receivedAt then admits only spam that Gmail authenticated.
  const search = (after: number) => api.listMessages(
    `from:${address ?? senderHost ?? lookup.domain} after:${Math.floor(after / 1000) - 1} in:anywhere -in:sent -in:drafts -in:trash`, limit, lookup.signal,
  )
  let scope = lookup
  let page = await search(scope.after)
  while (page.nextPageToken !== undefined || (page.messages?.length ?? 0) > limit) {
    if (scope.before - scope.after <= MINUTE_MS) throw new GmailError('limit', 'too many verification candidates')
    // A newer send supersedes an older one, so a crowded domain keeps the newer half of its window rather than failing: every
    // Workday tenant mails from myworkday.com, and a day of receipts crowded Draper's lookup (2026-11-28).
    scope = { ...scope, after: scope.before - Math.floor((scope.before - scope.after) / 2) }
    lookup.onNarrow?.(Math.ceil((scope.before - scope.after) / MINUTE_MS))
    page = await search(scope.after)
  }
  const ids = [...new Set((page.messages ?? []).map(({ id }) => id))]
  const metadata = await Promise.all(ids.map(async (id) => {
    const message = await api.verificationMessage(id, 'metadata', lookup.signal)
    const time = receivedAt(message, scope, true)
    return time === null ? [] : [{ id, time, subject: header(message.payload, 'Subject') }]
  }))
  const candidates = metadata.flat().sort((a, b) => b.time - a.time || a.id.localeCompare(b.id))
  // A full message is read at most once, though the employer test and the proof may both need it.
  const contents = new Map<string, Promise<{ readonly subject: string; readonly body: string } | null>>()
  const content = (id: string, time: number) => {
    let read = contents.get(id)
    if (read === undefined) {
      read = api.verificationMessage(id, 'full', lookup.signal).then(full => receivedAt(full, scope) === time
        ? { subject: header(full.payload, 'Subject'), body: trimQuoted(bodyText(inlinePart(full.payload), maxHtmlChars)).text.slice(0, maxBodyChars) }
        : null)
      contents.set(id, read)
    }
    return read
  }
  const employer = employerWords(lookup.employer)
  if (employer !== null) {
    const named: typeof candidates = []
    for (const candidate of candidates) {
      lookup.signal.throwIfAborted()
      if (nameWords(candidate.subject).includes(employer)) {
        named.push(candidate)
        continue
      }
      const full = await content(candidate.id, candidate.time)
      if (full !== null && (nameWords(full.subject).includes(employer) || nameWords(full.body).includes(employer))) named.push(candidate)
    }
    lookup.onEmployer?.(named.length, candidates.length)
    const proof = named.length === 0 ? null : await chooseProof(named, content, lookup)
    if (proof !== null) return { ...proof, named: true }
  }
  const proof = await chooseProof(candidates, content, lookup)
  return employer === null || proof === null ? proof : { ...proof, named: false }
}

/**
 * @param candidates - in-window messages from the sender, newest first.
 * @param content - reads a message's subject and inline body once, or null when its checked receipt changed.
 * @param lookup - the scoped sender, link hosts and live host.
 * @returns the newest code, with ambiguity when another code differs; or else the newest link, preferring the live host,
 * with ambiguity when a link on another host competes.
 */
async function chooseProof(
  candidates: readonly { readonly id: string; readonly time: number; readonly subject: string }[],
  content: (id: string, time: number) => Promise<{ readonly subject: string; readonly body: string } | null>,
  lookup: VerificationLookup,
): Promise<VerificationProof | null> {
  let newestCode: VerificationProof | null = null
  const links: { readonly link: string; readonly host: string; readonly time: number }[] = []
  for (const { id, time, subject } of candidates) {
    lookup.signal.throwIfAborted()
    let code = codeFrom(subject, '')
    let link: string | undefined
    if (code === undefined) {
      const full = await content(id, time)
      if (full === null) continue
      code = codeFrom(full.subject, full.body)
      if (code === undefined && newestCode === null) link = linkFrom(full.subject, full.body, lookup)
      if (code === undefined && link === undefined && (VERIFY.test(full.subject) || VERIFY.test(full.body))) {
        lookup.onNoCode?.(noCodeShape(full.subject, full.body))
      }
    }
    if (code !== undefined) {
      if (newestCode === null) newestCode = { code, link: null, domain: lookup.domain, receivedAt: time, ambiguous: false }
      else if (newestCode.code !== code) return { ...newestCode, ambiguous: true }
    } else if (link !== undefined) {
      links.push({ link, host: new URL(link).hostname, time })
    }
  }
  if (newestCode !== null) return newestCode
  const onLiveHost = links.filter(entry => entry.host === lookup.liveHost)
  const pool = onLiveHost.length > 0 ? onLiveHost : links
  const newest = pool[0]
  if (newest === undefined) return null
  // A different link on the same host is an earlier send of the same verification, which a resend supersedes
  // (WellSky's Workday account email, 2026-11-28); a link on another host competes with it.
  const ambiguous = pool.some(entry => entry.host !== newest.host)
  return { code: null, link: newest.link, domain: lookup.domain, receivedAt: newest.time, ambiguous }
}
