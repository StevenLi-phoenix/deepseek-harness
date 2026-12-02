/**
 * Credential redaction, as Claude in Chrome applies it to the URLs and log
 * lines its console and network tools print: what is replaced, what an
 * ordinary identifier keeps, and how other kinds of address print.
 */

import { describe, expect, it } from 'vitest'
import { REDACTED, redactText, redactUrl } from '../src/redact.ts'

const TOKEN = 'aB3dE5fG7hJ9kL1mN3pQ'

describe('redacting a URL', () => {
  it('drops the user and password, and replaces query values whose names read as credentials', () => {
    expect(redactUrl('https://ada:hunter2@api.example.com/v1/items?token=abc123&page=2&apiKey=xyz789&user%5Bpassword%5D=pw1234'))
      .toBe(`https://api.example.com/v1/items?token=${REDACTED}&page=2&apiKey=${REDACTED}&user%5Bpassword%5D=${REDACTED}`)
    expect(redactUrl('https://example.com/cb?auth_codes=zzzz&x-sig=abcd&session_id=s1s1&ok=1')).toBe(
      `https://example.com/cb?auth_codes=${REDACTED}&x-sig=${REDACTED}&session_id=${REDACTED}&ok=1`,
    )
  })

  it('keeps ordinary codes, short values, and other plurals, and reads a plural credential word as one', () => {
    expect(redactUrl('https://shop.example.com/p?product_code=AB12&country_code=US&code=42&sizes=abcdef&keys=abcdef'))
      .toBe(`https://shop.example.com/p?product_code=AB12&country_code=US&code=42&sizes=abcdef&keys=${REDACTED}`)
    expect(redactUrl('https://example.com/?code=abcdef&__=abcdef&[token]=abcd')).toBe(`https://example.com/?code=${REDACTED}&__=abcdef&[token]=${REDACTED}`)
    // A bracketed key is read on its own too, so a code inside a product's fields is still a code.
    expect(redactUrl('https://example.com/?product[code]=abcdef&items[0]=abcdef&[x]=abcdef'))
      .toBe(`https://example.com/?product[code]=${REDACTED}&items[0]=abcdef&[x]=abcdef`)
  })

  it('replaces values and path segments that look like generated tokens, whatever they are called', () => {
    expect(redactUrl(`https://example.com/reset/${TOKEN}/done?ref=${TOKEN}&q=hello`)).toBe(`https://example.com/reset/${TOKEN}/done?ref=${REDACTED}&q=hello`)
    expect(redactUrl(`https://example.com/?${TOKEN}&flag`)).toBe(`https://example.com/?${REDACTED}&flag`)
    expect(redactUrl('https://example.com/?blob=abcdefghij0123456789wxyz&plain=abcdefghijklmnopqrstuvwxyz&dashed=aaa-bbb-ccc-ddd-eee-fff-ggg'))
      .toBe(`https://example.com/?blob=${REDACTED}&plain=abcdefghijklmnopqrstuvwxyz&dashed=aaa-bbb-ccc-ddd-eee-fff-ggg`)
    expect(redactUrl('https://example.com/?word=ABCDEFGHabcdefgh')).toBe('https://example.com/?word=ABCDEFGHabcdefgh')
  })

  it('replaces a value that carries a credential of its own: a URL with a user, a nested pair, or a fragment token', () => {
    expect(redactUrl('https://example.com/?next=https%3A%2F%2Fu%3Ap%40evil.example%2F')).toBe(`https://example.com/?next=${REDACTED}`)
    expect(redactUrl('https://example.com/?next=%2Fhome%3Ftoken%3Dabcd')).toBe(`https://example.com/?next=${REDACTED}`)
    expect(redactUrl(`https://example.com/?next=%2Fapp%23${TOKEN}`)).toBe(`https://example.com/?next=${REDACTED}`)
    expect(redactUrl('https://example.com/?next=%2Fapp%23section%3Dtop&back=%2Fhome%23intro')).toBe('https://example.com/?next=%2Fapp%23section%3Dtop&back=%2Fhome%23intro')
  })

  it('redacts a fragment as a query, a path, or both, and matrix parameters in a path', () => {
    expect(redactUrl('https://example.com/cb#access_token=abcd&state=xy')).toBe(`https://example.com/cb#access_token=${REDACTED}&state=xy`)
    expect(redactUrl(`https://example.com/app#/verify/${TOKEN}`)).toBe(`https://example.com/app#/verify/${REDACTED}`)
    expect(redactUrl(`https://example.com/app#/r/${TOKEN}?sig=abcdef`)).toBe(`https://example.com/app#/r/${REDACTED}?sig=${REDACTED}`)
    expect(redactUrl('https://example.com/a;jsessionid=ABC123;lang=en/b')).toBe(`https://example.com/a;jsessionid=${REDACTED};lang=en/b`)
    expect(redactUrl('https://example.com/a?#')).toBe('https://example.com/a')
    expect(redactUrl('https://example.com/?off=50%zz')).toBe('https://example.com/?off=50%zz')
  })

  it('prints other kinds of address by their scheme and host, and text that is no URL without its query', () => {
    expect(redactUrl('about:BLANK')).toBe('about:blank')
    expect(redactUrl('blob:https://example.com/0b1c')).toBe('blob:https://example.com')
    expect(redactUrl('blob:null/0b1c')).toBe('blob:')
    expect(redactUrl('wss://u:p@live.example.com/socket;token=abcdef?x=1')).toBe(`wss://live.example.com/socket;token=${REDACTED}`)
    expect(redactUrl('data:text/plain,secret')).toBe('data:')
    expect(redactUrl('/relative/path?token=abc')).toBe('/relative/path')
    expect(redactUrl('not a url')).toBe('not%20a%20url')
    expect(redactUrl("https://example.com/it's")).toBe('https://example.com/it%27s')
  })

  it('cuts an overlong URL at its last whole parameter and marks a printed URL past 2048 characters', () => {
    const long = `https://example.com/?a=${'x'.repeat(16_400)}&token=abcd`
    expect(redactUrl(long)).toBe('https://example.com/')
    const wide = redactUrl(`https://example.com/${'p'.repeat(3_000)}`)
    expect(wide).toHaveLength(2_048)
    expect(wide.endsWith('…[truncated]')).toBe(true)
  })
})

describe('redacting free text', () => {
  it('redacts each URL in a log line, leaving its trailing punctuation and unopened brackets in the text', () => {
    expect(redactText('GET https://api.example.com/x?token=abcd failed.')).toBe(`GET https://api.example.com/x?token=${REDACTED} failed.`)
    expect(redactText('(see https://example.com/a_(b)?sig=abcdef), then retry'))
      .toBe(`(see https://example.com/a_(b)?sig=${REDACTED}), then retry`)
    expect(redactText('at load (https://cdn.example.com/app.js:10:5)')).toBe('at load (https://cdn.example.com/app.js:10:5)')
    expect(redactText('at f (https://cdn.example.com/app.js?sig=abcdef:3:7)')).toBe(`at f (https://cdn.example.com/app.js?sig=${REDACTED}:3:7)`)
  })

  it('redacts credential pairs outside a URL, bare or quoted, and keeps ordinary ones', () => {
    expect(redactText('login ok session_id=abc123 user=ada attempts=3')).toBe(`login ok session_id=${REDACTED} user=ada attempts=3`)
    expect(redactText('config apiKey="sk-live-1234" mode="dark"')).toBe(`config apiKey="${REDACTED}" mode="dark"`)
    expect(redactText('empty token= here')).toBe('empty token= here')
  })

  it('cuts text past 16384 characters and marks the cut', () => {
    const text = redactText('a'.repeat(20_000))
    expect(text).toHaveLength(16_384 + '…[truncated]'.length)
    expect(text.endsWith('…[truncated]')).toBe(true)
  })
})
