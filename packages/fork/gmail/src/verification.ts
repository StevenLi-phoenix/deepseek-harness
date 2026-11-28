import { AddressProblem, parseMailbox } from './address.ts'
import type { GmailApi } from './api.ts'
import { GmailError } from './errors.ts'
import { bodyText, header, trimQuoted, type GmailMessage, type GmailPart } from './message.ts'

/** A browser-authorized sender domain and the bounded receipt window. */
export interface VerificationLookup {
  readonly domain: string
  /** One exact sender address within `domain`, for a tenant pinned to a shared mail domain (gsrecruiting@oracle.com). */
  readonly address?: string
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
  readonly after: number
  readonly before: number
  readonly signal: AbortSignal
}

/** The only fields read out of matching verification messages. */
export type VerificationProof = ({ readonly code: string; readonly link: null } | { readonly code: null; readonly link: string }) & {
  readonly domain: string
  readonly receivedAt: number
  readonly ambiguous: boolean
}

const CODE = /(?<![a-z0-9])[0-9]{4,8}(?![a-z0-9])/iu
const BARE_CODE = /^[0-9]{4,8}$/u
const URL_TEXT = /https?:\/\/[^\s\x00-\x08\x0e-\x1f<>\\"'()[\]]+/giu
const VERIFY = new RegExp([
  String.raw`\b(?:verif(?:y|ication)|activate(?: your)? account|magic link|(?:your|security|confirmation) code)\b`,
  String.raw`\b(?:authenticat(?:e|ion)|one[ -]time|otp|passcode|sign[ -]?in|log[ -]?in)\b`,
  String.raw`验证码|驗證碼|認証コード|인증\s*코드|c[oó]digo de verifi(?:caci[oó]n|cação)|code de v[ée]rification|bestätigungscode`,
].join('|'), 'iu')
// Recovery wording vouches for a link but never for a code: a reset email's office address is not one.
const RESET = /\b(?:reset(?: your)? password|password reset|forgot(?: your)? password)\b/iu
const ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+$/u
const MINUTE_MS = 60_000

type Headers = NonNullable<GmailPart['headers']>

function senderAddress(headers: Headers): string | null {
  const senders = headers.filter(entry => entry.name.toLowerCase() === 'from')
  if (senders.length !== 1 || senders[0] === undefined) return null
  try {
    const mailbox = parseMailbox(senders[0].value)
    if (mailbox.name.includes('@')) return null // A display-name address is not a second sender.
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

function codeNearWording(text: string): string | undefined {
  const words = [...text.matchAll(VERIFY_WORDS)].map(word => ({ start: word.index, end: word.index + word[0].length }))
  for (const match of text.matchAll(CODES)) {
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
  return bare ?? codeNearWording(subject) ?? codeNearWording(body)
}

const VERIFY_PATH = new RegExp(String.raw`(?:^|[/_-])(?:verif(?:y|ication)|activate|confirm|validate|magic[-_]?link|sso|sign[-_]?in`
  + String.raw`|reset(?:[-_]?password)?|password[-_]?reset|forgot[-_]?password)(?:[/.?_&-]|$)`, 'iu')

function linkFrom(subject: string, body: string, lookup: VerificationLookup): string | undefined {
  const matches = [...body.matchAll(URL_TEXT)]
  for (const match of matches) {
    const raw = match[0].replace(/[.,;!]+$/u, '')
    const url = URL.parse(raw)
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
 * with ambiguity when a link on another host competes.
 */
export async function readVerificationCode(
  api: GmailApi, lookup: VerificationLookup, limit: number, maxHtmlChars: number, maxBodyChars: number,
): Promise<VerificationProof | null> {
  if (!/^[a-z0-9.-]+$/u.test(lookup.domain)) throw new GmailError('invalid', 'invalid verification domain')
  const { address } = lookup
  if (address !== undefined && (!ADDRESS.test(address) || lookup.domainOf(address.slice(address.lastIndexOf('@') + 1)) !== lookup.domain)) {
    throw new GmailError('invalid', 'invalid verification address')
  }
  // Gmail documents epoch seconds; querying from one second earlier preserves the inclusive local boundary.
  // Gmail's search leaves spam out unless asked; receivedAt then admits only spam that Gmail authenticated.
  const search = (after: number) => api.listMessages(
    `from:${address ?? lookup.domain} after:${Math.floor(after / 1000) - 1} in:anywhere -in:sent -in:drafts -in:trash`, limit, lookup.signal,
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
  let newestCode: VerificationProof | null = null
  const links: { readonly link: string; readonly host: string; readonly time: number }[] = []
  for (const { id, time, subject } of candidates) {
    lookup.signal.throwIfAborted()
    let code = codeFrom(subject, '')
    let link: string | undefined
    if (code === undefined) {
      const full = await api.verificationMessage(id, 'full', lookup.signal)
      if (receivedAt(full, scope) !== time) continue
      const body = trimQuoted(bodyText(inlinePart(full.payload), maxHtmlChars)).text.slice(0, maxBodyChars)
      const fullSubject = header(full.payload, 'Subject')
      code = codeFrom(fullSubject, body)
      if (code === undefined && newestCode === null) link = linkFrom(fullSubject, body, lookup)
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
