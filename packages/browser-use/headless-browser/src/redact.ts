/**
 * Credential redaction for what the console and network tools print about a
 * page: Claude in Chrome's rules, so a session token, a signed URL, or an OAuth
 * code a page puts in a URL or a log line reaches the model as `REDACTED`.
 * A URL loses its user and password, every query, fragment, or matrix value
 * whose name reads as a credential (`token`, `sig`, `session_id`, `apiKey`) or
 * whose value looks like one (a long mixed-case or mixed-digit run), and every
 * path segment that looks like one. A URL in free text gets the same rules,
 * and so does a `name=value` pair outside any URL.
 *
 * @module @deepseek-ai/dsh-headless-browser/redact
 */

/** What stands in for a redacted value. */
export const REDACTED = 'REDACTED'

/** Longest input read; the rest is cut and marked. */
const MAX_INPUT_LENGTH = 16_384

/** Longest URL printed. */
const MAX_URL_OUTPUT = 2_048

/** What marks a cut. */
const TRUNCATION_MARKER = '…[truncated]'

/** Last words of a name that mark it as a credential (`auth_code`, `x-sig`). */
const SENSITIVE_LAST_WORDS = new Set([
  'code', 'auth', 'key', 'sig', 'hash', 'hmac', 'mac', 'salt', 'otp', 'pin', 'pass', 'pwd', 'pw', 'totp', 'sid', 'assertion',
  'nonce', 'magic', 'jwt', 'bearer', 'ssn', 'cvv', 'cvc', 'cc',
])

/** Words before `code` that make it an ordinary identifier (`product_code`, `country_code`). */
const BENIGN_CODE_QUALIFIERS = new Set([
  'product', 'item', 'sku', 'part', 'model', 'article', 'catalog', 'category', 'course', 'event', 'plan', 'type', 'job',
  'country', 'region', 'state', 'province', 'city', 'area', 'post', 'postal', 'zip', 'dial', 'airport', 'iata', 'lang',
  'language', 'locale', 'currency', 'status', 'error', 'reason', 'result', 'response', 'return', 'exit', 'http', 'decline',
  'failure', 'char', 'key', 'color', 'colour', 'size',
])

/** Parts of a name, its words joined, that mark it as a credential anywhere. */
const SENSITIVE_PARTS = [
  'token', 'secret', 'passw', 'passcode', 'passphrase', 'credential', 'apikey', 'authcode', 'authkey', 'authoriz', 'oauth',
  'otpcode', 'saml', 'signature', 'session', 'sessid', 'cookie', 'csrf', 'xsrf', 'verif', 'xamz', 'xgoog', 'keypairid',
  'privatekey', 'accesskey', 'oobcode', 'creditcard', 'cardnum', 'ccnumber', 'socialsecurity',
]

/**
 * Decode a URL component, as a form decodes it; text that does not decode stays as it is.
 * @param text - an encoded name or value.
 * @returns the decoded text.
 */
function decode(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '))
  } catch {
    // A stray % is not an escape; the text is read as written.
    return text
  }
}

/**
 * Whether a parameter name reads as a credential.
 * @param name - the decoded name.
 * @returns true for a name whose last word or joined words mark a credential.
 */
function isSensitiveName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/gu, '$1_$2').toLowerCase().split(/[^a-z0-9]+/u).filter(word => word !== '')
  const last = words.at(-1) ?? ''
  const singular = last.endsWith('s') && SENSITIVE_LAST_WORDS.has(last.slice(0, -1)) ? last.slice(0, -1) : last
  const benign = singular === 'code' && BENIGN_CODE_QUALIFIERS.has(words.at(-2) ?? '')
  const joined = words.join('')
  return SENSITIVE_LAST_WORDS.has(singular) && !benign || SENSITIVE_PARTS.some(part => joined.includes(part))
}

/**
 * Whether a parameter name, or the last bracketed key of one (`user[token]`), reads as a credential.
 * @param name - the name as written.
 * @returns true when it does.
 */
function isSensitiveParamName(name: string): boolean {
  const decoded = decode(name)
  if (isSensitiveName(decoded)) return true
  const open = decoded.endsWith(']') ? decoded.lastIndexOf('[') : -1
  return open > 0 && isSensitiveName(decoded.slice(open + 1, -1))
}

/**
 * Whether a value looks like a credential: a long word that shifts between cases and digits often, or a long
 * value with a run of 16 letters and digits of two kinds.
 * @param value - the value as written.
 * @returns true when it does.
 */
function looksLikeSecret(value: string): boolean {
  const decoded = decode(value)
  if (decoded.split(/[^\w-]+/u).some(looksLikeMixedCaseToken)) return true
  if (decoded.length < 24) return false
  const runs = decoded.match(/[A-Za-z0-9]{16,}/gu) ?? []
  return runs.some(run => Number(/[A-Z]/u.test(run)) + Number(/[a-z]/u.test(run)) + Number(/[0-9]/u.test(run)) >= 2)
}

/**
 * Whether one word is a generated token: 16 or more word characters in both cases, shifting between lower and
 * upper case or letters and digits at least every fifth character.
 * @param word - one word of a value.
 * @returns true when it is.
 */
function looksLikeMixedCaseToken(word: string): boolean {
  const decoded = decode(word)
  if (!/^[\w-]{16,}$/u.test(decoded) || !/[A-Z]/u.test(decoded) || !/[a-z]/u.test(decoded)) return false
  const shifts = decoded.match(/[a-z](?=[A-Z])|[A-Za-z](?=[0-9])|[0-9](?=[A-Za-z])/gu)?.length ?? 0
  return shifts >= 3 && 5 * shifts >= decoded.length
}

/**
 * Whether a value carries a credential of its own: a URL with a user in it, a nested `name=value` that is one, or a
 * fragment path segment that looks like one.
 * @param value - the value as written.
 * @returns true when it does.
 */
function carriesCredential(value: string): boolean {
  const decoded = decode(value)
  if (/\/\/[^/?#]*@/u.test(decoded)) return true
  const nested = decoded.split(/[?&#;]/u).some((part) => {
    const equals = part.indexOf('=')
    return equals > 0 && part.length - equals > 3 && (isSensitiveName(part.slice(0, equals)) || looksLikeSecret(part.slice(equals + 1)))
  })
  if (nested) return true
  const hash = decoded.indexOf('#')
  return hash !== -1 && decoded.slice(hash + 1).split(/[?&#;]/u).some(part => !part.includes('=') && part.split('/').some(looksLikeSecret))
}

/**
 * Redact one `name=value` pair when it holds a credential.
 * @param name - the name as written.
 * @param value - the value as written.
 * @returns `name=REDACTED`, or nothing for a pair that holds none (a value of two characters or fewer never does).
 */
function redactPair(name: string, value: string): string | undefined {
  if (decode(value).length <= 2) return undefined
  return isSensitiveParamName(name) || looksLikeSecret(value) || carriesCredential(value) ? `${name}=${REDACTED}` : undefined
}

/**
 * Redact the credentials in a query: a pair that holds one, and a bare word that looks like one.
 * @param query - the query without its leading `?` or `#`.
 * @returns the query with each such value replaced.
 */
function redactQuery(query: string): string {
  return query.split(/([&;])/u).map((part) => {
    if (part === '&' || part === ';') return part
    const equals = part.indexOf('=')
    if (equals === -1 || /^=*$/u.test(part.slice(equals + 1))) return looksLikeSecret(part.replace(/=+$/u, '')) ? REDACTED : part
    return redactPair(part.slice(0, equals), part.slice(equals + 1)) ?? part
  }).join('')
}

/**
 * Redact the credentials in a path's matrix parameters (`/a;jsessionid=…/b`).
 * @param path - a URL path.
 * @returns the path with each such value replaced.
 */
function redactMatrixParams(path: string): string {
  return path.replace(/;([^;/=]*)=([^;/]*)/gu, (whole, name: string, value: string) => {
    const pair = redactPair(name, value)
    return pair === undefined ? whole : `;${pair}`
  })
}

/**
 * Redact the path segments that look like a credential.
 * @param path - a path, as a fragment carries one.
 * @returns the path with each such segment replaced.
 */
function redactPathSegments(path: string): string {
  return path.split('/').map(segment => looksLikeSecret(segment) ? REDACTED : segment).join('/')
}

/**
 * Redact a fragment: as a query when it starts with a pair, else as a path with an optional query after `?`.
 * @param hash - the fragment with its `#`.
 * @returns the redacted fragment, or nothing for an empty one.
 */
function redactHash(hash: string): string {
  if (hash.length <= 1) return ''
  const body = hash.slice(1)
  const question = body.indexOf('?')
  const equals = body.indexOf('=')
  if (equals !== -1 && (question === -1 || equals < question)) return `#${redactQuery(body)}`
  if (question === -1) return `#${redactPathSegments(body)}`
  return `#${redactPathSegments(body.slice(0, question))}?${redactQuery(body.slice(question + 1))}`
}

/**
 * Escape the characters that would end a URL in printed text, and cut a URL past {@link MAX_URL_OUTPUT} characters.
 * @param url - the redacted URL.
 * @returns the URL as it is printed.
 */
function printable(url: string): string {
  // NEL (U+0085) ends a line in some readers but is no \s, so it is escaped on its own.
  const safe = url.replace(/[\s"'<>\\`]/gu, character => character === "'" ? '%27' : encodeURIComponent(character)).replaceAll('\u0085', '%C2%85')
  return safe.length > MAX_URL_OUTPUT ? safe.slice(0, MAX_URL_OUTPUT - TRUNCATION_MARKER.length) + TRUNCATION_MARKER : safe
}

/**
 * A URL as a tool may print it: no user or password, and every credential in its query, fragment, matrix
 * parameters, or path replaced with {@link REDACTED}. A URL of another kind keeps only its scheme and host, and
 * text that is no URL keeps only what comes before its query.
 * @param url - the URL as the page used it.
 * @returns the printable URL.
 */
export function redactUrl(url: string): string {
  const text = url.length > MAX_INPUT_LENGTH ? url.slice(0, MAX_INPUT_LENGTH).replace(/[?&#;][^?&#;]*$/u, '') : url
  const parsed = URL.parse(text)
  if (parsed === null) {
    const query = text.search(/[?#]/u)
    return printable(query === -1 ? text : text.slice(0, query))
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    const search = parsed.search.length <= 1 ? '' : `?${redactQuery(parsed.search.slice(1))}`
    return printable(`${parsed.protocol}//${parsed.host}${redactMatrixParams(parsed.pathname)}${search}${redactHash(parsed.hash)}`)
  }
  if (/^about:(?:blank|srcdoc)$/iu.test(text)) return text.toLowerCase()
  if (parsed.protocol === 'blob:') return parsed.origin === 'null' ? 'blob:' : `blob:${parsed.origin}`
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) return printable(`${parsed.protocol}//${parsed.host}${redactMatrixParams(parsed.pathname)}`)
  return parsed.protocol
}

/** A URL inside free text, scheme first. */
const URL_IN_TEXT = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s"<>\\]+/giu

/** A `name=value` pair in free text, its value bare or in double quotes. */
const PAIR_IN_TEXT = /(?<![\w.[\]-])([A-Za-z_][\w.[\]-]*)=(?:"([^"]*)"|([^\s&;,"'<>(){}\\]*))/gu

/** Each closing bracket a URL may end in, and the bracket that opens it. */
const BRACKETS: readonly (readonly [string, string])[] = [[')', '('], [']', '['], ['}', '{']]

/**
 * Where a URL in text ends: trailing punctuation, and closing brackets the URL never opened, belong to the text.
 * @param url - the matched URL.
 * @returns its length without them.
 */
function urlEnd(url: string): number {
  const unmatched = new Map(BRACKETS.map(([close, open]) => [close, url.split(close).length - url.split(open).length]))
  let end = url.length
  for (;;) {
    const character = url.charAt(end - 1)
    const extra = unmatched.get(character) ?? 0
    if (extra > 0) unmatched.set(character, extra - 1)
    else if (!/[.,;:!?'`]/u.test(character)) return end
    end -= 1
  }
}

/**
 * Redact the `name=value` pairs that hold a credential in text outside any URL.
 * @param text - free text.
 * @returns the text with each such value replaced, quotes kept.
 */
function redactPairs(text: string): string {
  // Exactly one of the two value groups matches, so a pair without quotes always has a bare value, if an empty one.
  return text.replace(PAIR_IN_TEXT, (whole: string, name: string, quoted: string | undefined, bare: string) => {
    const value = quoted ?? bare
    if (redactPair(name, value) === undefined) return whole
    return quoted === undefined ? `${name}=${REDACTED}` : `${name}="${REDACTED}"`
  })
}

/**
 * Free text, such as a console message, with every URL in it redacted by {@link redactUrl} and every credential
 * pair outside a URL replaced. Text past {@link MAX_INPUT_LENGTH} characters is cut and marked.
 * @param text - the text as the page wrote it.
 * @returns the printable text.
 */
export function redactText(text: string): string {
  const over = text.length > MAX_INPUT_LENGTH
  const read = over ? text.slice(0, MAX_INPUT_LENGTH) : text
  let out = ''
  let from = 0
  for (const match of read.matchAll(URL_IN_TEXT)) {
    const url = match[0]
    const end = urlEnd(url)
    // A stack frame names a script line as url:line:column; the numbers stay out of the URL's last value.
    const position = /:\d+:\d+$/u.exec(url.slice(0, end))?.[0] ?? ''
    out += redactPairs(read.slice(from, match.index)) + redactUrl(url.slice(0, end - position.length)) + url.slice(end - position.length)
    from = match.index + url.length
  }
  return out + redactPairs(read.slice(from)) + (over ? TRUNCATION_MARKER : '')
}
