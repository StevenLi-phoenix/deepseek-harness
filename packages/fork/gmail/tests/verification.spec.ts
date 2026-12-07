import { describe, expect, it } from 'vitest'
import { GmailApi } from '../src/api.ts'
import type { GmailMessage, GmailPart } from '../src/message.ts'
import { readVerificationCode, unwrapProofpoint, type VerificationLookup } from '../src/verification.ts'

const NOW = 1_700_000_000_000
const LOOKUP: VerificationLookup = {
  domain: 'example.co.uk',
  domainOf: host => host.toLowerCase().endsWith('.example.co.uk') || host.toLowerCase() === 'example.co.uk' ? 'example.co.uk' : null,
  allowsLinkHost: host => ['mail.example.co.uk', 'example.co.uk', 'pinned-mailer.example'].includes(host),
  after: NOW - 30 * 60_000, before: NOW,
  signal: new AbortController().signal,
}

const simplePart = (body: string, mimeType = 'text/plain'): GmailPart => ({ mimeType, body: { data: Buffer.from(body).toString('base64url') } })

/** An Authentication-Results value, or a header name and value for another stamp. */
type Stamp = string | readonly [string, string]

function message(
  id: string, subject: string,
  options: { beforeMs?: number; sender?: string; date?: string; labels?: string[]; body?: GmailPart; auth?: readonly Stamp[] } = {},
): GmailMessage {
  // Receiving servers stamp their Authentication-Results above the sender's headers, Gmail's on top.
  const stamps = (options.auth ?? []).map(stamp => typeof stamp === 'string' ? { name: 'Authentication-Results', value: stamp } : { name: stamp[0], value: stamp[1] })
  const headers = [...stamps, { name: 'From', value: options.sender ?? 'Careers <verify@Mail.Example.Co.Uk>' }, { name: 'Subject', value: subject }]
  return { id, threadId: 't1', internalDate: options.date ?? String(NOW - (options.beforeMs ?? 1000)), labelIds: options.labels ?? ['INBOX'], payload: { ...options.body, headers } }
}

/** Messages a list call returns: with `paged`, those Gmail's `after:` keeps, newest first, `maxResults` to a page. */
function listed(messages: GmailMessage[], url: URL, paged: boolean): { readonly ids: GmailMessage[]; readonly more: boolean } {
  if (!paged) return { ids: messages, more: false }
  const after = Number(/after:([0-9]+)/u.exec(url.searchParams.get('q') ?? '')?.[1]) * 1000
  const kept = messages.filter(row => Number(row.internalDate) >= after).sort((a, b) => Number(b.internalDate) - Number(a.internalDate))
  const max = Number(url.searchParams.get('maxResults'))
  return { ids: kept.slice(0, max), more: kept.length > max }
}

function fixture(messages: GmailMessage[], options: { nextPageToken?: string; full?: GmailMessage[]; paged?: boolean } = {}) {
  const calls: URL[] = []
  const api = new GmailApi({
    timeoutMs: 1000, accessToken: async () => 'fake-token', retryDelaysMs: [],
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      calls.push(url)
      if (url.pathname.endsWith('/messages')) {
        const { ids, more } = listed(messages, url, options.paged === true)
        // Gmail leaves out `messages` when nothing matches.
        return Response.json({ ...ids.length === 0 ? {} : { messages: ids.map(({ id }) => ({ id })) }, nextPageToken: more ? 'more' : options.nextPageToken })
      }
      const id = url.pathname.split('/').at(-1)
      const format = url.searchParams.get('format')
      const mail = (format === 'full' ? (options.full ?? messages) : messages).find(row => row.id === id)
      if (mail === undefined) return new Response(null, { status: 404 })
      return Response.json(format === 'metadata' ? { ...mail, payload: { headers: mail.payload?.headers } } : mail)
    },
  })
  const run = (lookup: VerificationLookup = LOOKUP, limit = 20) => readVerificationCode(api, lookup, limit, 10_000, 1_000)
  return { calls, run }
}

const result = (code: string, receivedAt = NOW - 1000, ambiguous = false) => ({ code, link: null, domain: 'example.co.uk', receivedAt, ambiguous })

describe('Gmail verification proofs', () => {
  it('queries message ids using canonical domain and epoch seconds, then chooses newest by checked internalDate', async () => {
    const h = fixture([
      message('old', 'Your verification code: 2222', { beforeMs: 2000 }),
      message('new', 'Verify: 004321 or 99887766', { body: simplePart('Body verification code is 8999') }),
      message('same', 'One-time code is 004321', { beforeMs: 1500 }),
    ])
    expect(await h.run()).toEqual(result('004321', NOW - 1000, true))
    expect(h.calls[0]?.searchParams.get('q')).toBe('from:example.co.uk after:1699998199 in:anywhere -in:sent -in:drafts -in:trash')
    expect(h.calls[0]?.searchParams.get('maxResults')).toBe('20')
    expect(h.calls.slice(1).every(url => url.searchParams.get('format') === 'metadata')).toBe(true)
    expect(h.calls[1]?.searchParams.getAll('metadataHeaders')).toEqual(['From', 'Subject', 'Authentication-Results', 'ARC-Authentication-Results'])
    expect(h.calls.some(url => url.pathname.includes('/threads') || url.pathname.includes('/attachments'))).toBe(false)
  })

  it('rejects other sender domains, misleading display names, sent messages, and all stale or invalid receipt dates before the body', async () => {
    const h = fixture([
      message('suffix', 'Verification: 9876', { sender: 'verify@example.co.uk.attacker.com' }),
      message('display', 'Verification: 9876', { sender: 'verify@example.co.uk <a@attacker.com>' }),
      message('multiple', 'Verification: 9876', { sender: 'a@attacker.com, <verify@example.co.uk>' }),
      message('sent', 'Verification: 9876', { labels: ['SENT'] }),
      message('spam', 'Verification: 9876', { labels: ['SPAM'] }),
      message('trash', 'Verification: 9876', { labels: ['TRASH'], auth: ['mx.google.com; dkim=pass header.i=@mail.example.co.uk'] }),
      message('stale', 'Verification: 9876', { date: String(LOOKUP.after - 1) }),
      message('future', 'Verification: 9876', { date: String(LOOKUP.before + 1) }),
      message('missing', 'Verification: 9876', { date: '' }),
    ])
    expect(await h.run()).toBeNull()
    expect(h.calls).toHaveLength(10)
    expect(h.calls.slice(1).every(url => url.searchParams.get('format') === 'metadata')).toBe(true)
  })

  it('takes a sender whose display name repeats its own address, as TransUnion\'s Workday mail does', async () => {
    const h = fixture([message('repeat', 'Verification: 9876', { sender: 'Verify@Mail.Example.co.uk <verify@mail.example.co.uk>' })])
    expect(await h.run()).toMatchObject({ code: '9876' })
  })

  it.each([
    ['Your verification is ready', 'ID 123456789 and A3456; verification code: 00001111', '00001111'],
    ['Login', '  0123  ', '0123'],
    ['7890', 'The other number was 9876', '7890'],
    ['验证码', '本次验证码001234', '001234'],
    ['Application submitted', 'Your reference number is 23456789.', null],
    ['Application submitted', 'Your unrelated mixed id is a1234b.', null],
  ])('handles subject %s and body %s', async (subject, body, code) => {
    const h = fixture([message('a', subject, { body: simplePart(body) })])
    expect(await h.run()).toEqual(code === null ? null : result(code))
  })

  it('ignores a repeated code and untrusted content hidden in attachments', async () => {
    const h = fixture([
      message('good1', 'Sign-in code: 31415'),
      message('good2', 'Verification: 31415', { beforeMs: 2500 }),
      message('bad', 'Account verification', { beforeMs: 100, body: { mimeType: 'multipart/mixed', parts: [
        { ...simplePart('Verification code was 1111'), filename: 'secret.txt' },
        { mimeType: 'message/rfc822', parts: [simplePart('Verification code was 2222')] },
        { ...simplePart('Verification code was 3333'), headers: [{ name: 'Content-Disposition', value: 'attachment' }] },
      ] } }),
    ])
    expect(await h.run()).toEqual(result('31415'))
  })

  it('does not trust sender or freshness if the full response differs from metadata', async () => {
    const h = fixture([message('a', 'Verification')], { full: [message('a', 'Verification', { sender: 'verify@outside.example', body: simplePart('Verification code was 1234') })] })
    expect(await h.run()).toBeNull()
    expect(h.calls.at(-1)?.searchParams.get('format')).toBe('full')
  })

  it('fails closed when even a minute of the window is crowded or the domain would inject search syntax', async () => {
    const h = fixture([message('a', 'Verification code 1234')], { nextPageToken: 'next' })
    const narrowed: number[] = []
    await expect(h.run({ ...LOOKUP, onNarrow: minutes => narrowed.push(minutes) })).rejects.toMatchObject({ failure: 'limit' })
    expect(narrowed).toEqual([15, 8, 4, 2, 1])
    expect(h.calls).toHaveLength(6)
    expect(h.calls.every(url => url.pathname.endsWith('/messages'))).toBe(true)
    await expect(h.run({ ...LOOKUP, domain: 'example.co.uk -from:' })).rejects.toMatchObject({ failure: 'invalid' })
    expect(h.calls).toHaveLength(6)
  })

  it('halves the window of a crowded sender domain until its mail fits, as myworkday.com carries every Workday tenant\'s receipts', async () => {
    const receipts = Array.from({ length: 24 }, (_, index) => message(`receipt${index}`, 'Thank you for applying', {
      beforeMs: (index + 1) * 60_000 + 30_000, body: simplePart('We received your application.'),
    }))
    const h = fixture([...receipts, message('new', 'Verification code: 4321'), message('old', 'Verification code: 8765', { beforeMs: 20 * 60_000 })], { paged: true })
    const narrowed: number[] = []
    // The older code fell outside the kept half, so it no longer competes with the newer one.
    expect(await h.run({ ...LOOKUP, onNarrow: minutes => narrowed.push(minutes) })).toEqual(result('4321'))
    expect(narrowed).toEqual([15])
    const lists = h.calls.filter(url => url.pathname.endsWith('/messages'))
    expect(lists.map(url => url.searchParams.get('q'))).toEqual([
      'from:example.co.uk after:1699998199 in:anywhere -in:sent -in:drafts -in:trash',
      'from:example.co.uk after:1699999099 in:anywhere -in:sent -in:drafts -in:trash',
    ])
    expect(h.calls.filter(url => url.searchParams.get('format') === 'metadata')).toHaveLength(15)
  })

  it('preserves only an approved verification link from HTML and does not mistake its numeric token for a code', async () => {
    const h = fixture([message('link', 'Verify your account', { body: simplePart(
      '<p><a href="https://evil.example/verify?a=112233">Verify</a></p><p><a href="https://pinned-mailer.example/verify?token=001234&amp;other=x">Verify account</a></p>', 'text/html',
    ) })])
    expect(await h.run()).toEqual({ code: null, link: 'https://pinned-mailer.example/verify?token=001234&other=x', domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
  })

  it('reads the verification link a Proofpoint gateway wrapped, as NYU wrapped Paradox.ai\'s (2026-12-03)', async () => {
    const v2 = 'https://urldefense.proofpoint.com/v2/url?u=https-3A__mail.example.co.uk_verify-3Ftoken-3Dabc&d=DwMF&c=slrr&r=x&m=y&s=z&e='
    const h = fixture([message('link', 'Verify your account', { body: simplePart(`Verify: ${v2}`) })])
    expect(await h.run()).toEqual({ code: null, link: 'https://mail.example.co.uk/verify?token=abc', domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
    const v3 = `https://urldefense.com/v3/__https://mail.example.co.uk/verify*token*abc__;${Buffer.from('?=').toString('base64url')}!!Abc!Def$`
    const h3 = fixture([message('link', 'Verify your account', { body: simplePart(`Verify: ${v3}`) })])
    expect(await h3.run()).toEqual({ code: null, link: 'https://mail.example.co.uk/verify?token=abc', domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
  })

  it('judges the wrapped link, never the gateway, and refuses a wrapper that does not decode', async () => {
    const evil = 'https://urldefense.proofpoint.com/v2/url?u=https-3A__evil.example_verify-3Ftoken-3Dabc&d=x'
    expect(await fixture([message('link', 'Verify your account', { body: simplePart(`Verify: ${evil}`) })]).run()).toBeNull()
    expect(unwrapProofpoint(new URL('https://urldefense.proofpoint.com/v2/url?d=x'))).toBeNull()
    expect(unwrapProofpoint(new URL('https://urldefense.com/v3/__https://a.example/x*y__;!!A$'))).toBeNull()
    expect(unwrapProofpoint(new URL(`https://urldefense.com/v3/__https://a.example/**Bx__;${Buffer.from('abc').toString('base64url')}!!A$`))?.href).toBe('https://a.example/abcx')
    expect(unwrapProofpoint(new URL('https://urldefense.proofpoint.com/v1/url?u=https%3A%2F%2Fa.example%2Fverify'))?.href).toBe('https://a.example/verify')
    expect(unwrapProofpoint(new URL('https://urldefense.proofpoint.com/v2/url?u=https-3A__a.example_x-ZZ'))).toBeNull()
    expect(unwrapProofpoint(new URL('https://urldefense.com/v4/__https://a.example/x__;!!A$'))).toBeNull()
    expect(unwrapProofpoint(new URL('https://urldefense.com/v3/__https://a.example/**!x__;YWJj!!A$'))).toBeNull()
    expect(await fixture([message('link', 'Verify your account', { body: simplePart('Verify: https://% now') })]).run()).toBeNull()
    const plain = new URL('https://mail.example.co.uk/verify')
    expect(unwrapProofpoint(plain)).toBe(plain)
  })

  it.each([
    'http://mail.example.co.uk/verify?token=foo',
    'https://mail.example.co.uk.evil.example/verify?token=foo',
    'https://mail.example.co.uk@evil.example/verify?token=foo',
    'https://evil.example@mail.example.co.uk/verify?token=foo',
    'https://mail.example.co.uk:1234/verify?token=foo',
    'https://evil.example/verify?token=foo&host=mail.example.co.uk',
  ])('rejects an unsafe link: %s', async (link) => {
    const h = fixture([message('link', 'Verify your account', { body: simplePart(`Verify: ${link}`) })])
    expect(await h.run()).toBeNull()
  })

  it('takes the verification link over a number far from any verification wording, as in a Workday account email', async () => {
    // WellSky's Workday account email (2026-11-28) carried a stray number, and the tool answered it instead of the link.
    const link = 'https://mail.example.co.uk/verify?token=abc'
    const h = fixture([message('workday', 'Verify your account', { body: simplePart([
      'Hi, please verify your account to finish creating it.', link, '',
      'If you did not create this account, ignore this email.',
      'Office: 11300 Switzer Road, Overland Park, KS 66210', '© 2026 Workday, Inc. All rights reserved.',
    ].join('\n')) })])
    expect(await h.run()).toEqual({ code: null, link, domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
  })

  it('reads a code just before its verification wording', async () => {
    const h = fixture([message('before', 'Welcome', { body: simplePart('Use 482913 to sign in. Our office is at 11300 Switzer Road.') })])
    expect(await h.run()).toEqual(result('482913'))
  })

  it('returns a code instead of a newer link, and otherwise marks competing verification links ambiguous', async () => {
    const links = [
      message('new', 'Verify account', { body: simplePart('https://mail.example.co.uk/verify?a=new') }),
      message('other', 'Verify account', { beforeMs: 1500, body: simplePart('https://pinned-mailer.example/verify?a=other') }),
    ]
    expect(await fixture(links).run()).toEqual({ code: null, link: 'https://mail.example.co.uk/verify?a=new', domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: true })
    expect(await fixture([...links, message('code', 'Verify account with 4321', { beforeMs: 3000 })]).run()).toEqual(result('4321', NOW - 3000))
  })

  it('takes a resend\'s link over the earlier link on the same host, as WellSky\'s Workday account email resent one', async () => {
    const h = fixture([
      message('resent', 'Verify account', { body: simplePart('https://mail.example.co.uk/verify?a=resent') }),
      message('first', 'Verify account', { beforeMs: 2000, body: simplePart('https://mail.example.co.uk/verify?a=first') }),
    ])
    expect(await h.run()).toEqual({ code: null, link: 'https://mail.example.co.uk/verify?a=resent', domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
  })

  it('takes the link on the caller\'s live host over a newer one for another tenant of the same sender', async () => {
    // Workday mails every tenant's account verification from myworkday.com.
    const h = fixture([
      message('tenant', 'Verify account', { body: simplePart('https://pinned-mailer.example/verify?a=other-tenant') }),
      message('live', 'Verify account', { beforeMs: 2000, body: simplePart('https://mail.example.co.uk/verify?a=resent') }),
      message('live-first', 'Verify account', { beforeMs: 3000, body: simplePart('https://mail.example.co.uk/verify?a=first') }),
    ])
    expect(await h.run({ ...LOOKUP, liveHost: 'mail.example.co.uk' })).toEqual({ code: null, link: 'https://mail.example.co.uk/verify?a=resent', domain: 'example.co.uk', receivedAt: NOW - 2000, ambiguous: false })
    expect(await h.run({ ...LOOKUP, liveHost: 'careers.example.co.uk' })).toEqual({ code: null, link: 'https://pinned-mailer.example/verify?a=other-tenant', domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: true })
  })

  it.each([
    ['its path', 'Password Reset', 'Hello, we received your request. https://mail.example.co.uk/en-US/Site/passwordreset/abc123'],
    ['wording just before it', 'Your account', 'Click the link below to reset your password: https://mail.example.co.uk/welcome?t=7'],
    ['a reset subject when it is the only link', 'Reset Password', 'Open https://mail.example.co.uk/welcome?t=8'],
    // Avature's reset email for Koch (2026-12-05): its one link sits in a reference list after this wording.
    ['wording that says resetting', 'Your account', 'we will give instructions for resetting your password.\n\nReferences\n\n\tVisible links\n\t1. https://mail.example.co.uk/en_US/careers/Login/password/t9'],
    ['Avature\'s "Password activation" subject when it is the only link', 'Password activation', 'Dear candidate, follow the link: https://mail.example.co.uk/en_US/careers/Login/password/t10'],
  ])('takes a password reset link by %s, as Priceline\'s Workday recovery email sends one', async (_case, subject, body) => {
    // 2026-11-28 06:45: the worker reset the password of an existing Workday account and the reader took no link.
    const h = fixture([message('reset', subject, { body: simplePart(`${body}\nOffice: 800 Connecticut Avenue, Norwalk, CT 06854`) })])
    expect(await h.run()).toEqual({ code: null, link: body.slice(body.indexOf('https://')), domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
  })

  it('reads only the pinned sender address when one is given, as Goldman Sachs mails from gsrecruiting@oracle.com', async () => {
    const h = fixture([
      message('account', 'Your sign-in code is 1111', { sender: 'Accounts <account@mail.example.co.uk>' }),
      message('pinned', 'Your verification code is 2222', { beforeMs: 2000, sender: 'Recruiting <Recruiting@Mail.Example.co.uk>' }),
    ])
    expect(await h.run({ ...LOOKUP, address: 'recruiting@mail.example.co.uk' })).toEqual(result('2222', NOW - 2000))
    expect(h.calls[0]?.searchParams.get('q')).toBe('from:recruiting@mail.example.co.uk after:1699998199 in:anywhere -in:sent -in:drafts -in:trash')
    await expect(h.run({ ...LOOKUP, address: 'recruiting@other.example' })).rejects.toThrow('invalid verification address')
    await expect(h.run({ ...LOOKUP, address: 'a@mail.example.co.uk OR from:x.com' })).rejects.toThrow('invalid verification address')
  })

  it('reads only the pinned sender host when one is given, as Waymo\'s Clinch Talent site mails from waymo.mail.clinchtalent.com', async () => {
    const h = fixture([
      message('other', 'Your verification code is 1111', { sender: 'Careers <user-1@other.example.co.uk>' }),
      message('pinned', 'Your verification code is 2222', { beforeMs: 2000, sender: 'Careers <user-2@Mail.Example.co.uk>' }),
    ])
    expect(await h.run({ ...LOOKUP, senderHost: 'mail.example.co.uk' })).toEqual(result('2222', NOW - 2000))
    expect(h.calls[0]?.searchParams.get('q')).toBe('from:mail.example.co.uk after:1699998199 in:anywhere -in:sent -in:drafts -in:trash')
    await expect(h.run({ ...LOOKUP, senderHost: 'mail.other.example' })).rejects.toThrow('invalid verification sender host')
    await expect(h.run({ ...LOOKUP, senderHost: 'mail.example.co.uk OR from:x.com' })).rejects.toThrow('invalid verification sender host')
    await expect(h.run({ ...LOOKUP, senderHost: 'mail.example.co.uk', address: 'a@mail.example.co.uk' })).rejects.toThrow('invalid verification sender host')
  })

  it('reads only senders whose local part starts with the tenant prefix, as Oracle Cloud HCM mails from egay.fa.sender@', async () => {
    const h = fixture([
      message('other', 'Your one-time pass code : 111111', { sender: 'Careers <hdpc.fa.sender@workflow.mail.example.co.uk>' }),
      message('near', 'Your one-time pass code : 333333', { beforeMs: 1000, sender: 'Careers <egay.fa.senderx@workflow.mail.example.co.uk>' }),
      message('tenant', 'Your one-time pass code : 222222', { beforeMs: 2000, sender: 'NOV <egay.fa.sender.cnstag.1@Workflow.Mail.Example.co.uk>' }),
    ])
    expect(await h.run({ ...LOOKUP, localPrefix: 'egay.fa.sender' })).toEqual(result('222222', NOW - 2000))
    expect(h.calls[0]?.searchParams.get('q')).toBe('from:example.co.uk after:1699998199 in:anywhere -in:sent -in:drafts -in:trash')
    await expect(h.run({ ...LOOKUP, localPrefix: 'egay OR from:x.com' })).rejects.toThrow('invalid verification sender prefix')
  })

  // Draper's Workday account email (2026-11-28 08:43) went to spam and the reader, which skipped spam, answered found=false.
  const GMAIL_PASS = [
    'mx.google.com;\r\n       dkim=pass header.i=@Mail.Example.co.uk header.s=s1 header.b=AbC1;',
    '\r\n       arc=pass (i=2 spf=pass spfdomain=lishuyu.app dkim=pass dkdomain=example.co.uk dmarc=pass fromdomain=mail.example.co.uk);',
    '\r\n       spf=pass (google.com: domain of bounce@lishuyu.app designates 192.0.2.1 as permitted sender) smtp.mailfrom=bounce@lishuyu.app;',
    '\r\n       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=mail.example.co.uk',
  ].join('')
  it.each([
    ['Gmail\'s full verdict', [GMAIL_PASS], 'dkim=pass@mail.example.co.uk arc=pass spf=pass@lishuyu.app dmarc=pass@mail.example.co.uk'],
    ['a DKIM signature by the sender\'s registrable domain', ['mx.google.com; dkim=pass header.d=example.co.uk; dmarc=fail header.from=mail.example.co.uk'],
      'dkim=pass@example.co.uk dmarc=fail@mail.example.co.uk'],
    ['DMARC alone', ['mx.google.com; dkim=neutral (body hash did not verify) header.i=@mail.example.co.uk; dmarc=pass header.from=mail.example.co.uk'],
      'dkim=neutral@mail.example.co.uk dmarc=pass@mail.example.co.uk'],
  ])('reads a message Gmail filed as spam when %s authenticates the sender domain, as Draper\'s Workday email went', async (_case, auth, verdict) => {
    const notes: [boolean, string][] = []
    const h = fixture([message('spam', 'Your verification code is 7314', { labels: ['SPAM', 'UNREAD'], auth })])
    expect(await h.run({ ...LOOKUP, onSpam: (authenticated, summary) => notes.push([authenticated, summary]) })).toEqual(result('7314'))
    expect(notes).toEqual([[true, verdict]])
  })

  it('reads the link of an authenticated spam-filed account email and weighs its verdict once', async () => {
    const notes: boolean[] = []
    const link = 'https://mail.example.co.uk/Draper_Careers/activate/abc'
    const h = fixture([message('spam', 'Verify your candidate account', { labels: ['SPAM'], auth: [GMAIL_PASS], body: simplePart(
      `Click this link to confirm your email address and complete setup for your candidate account ${link}`,
    ) })])
    expect(await h.run({ ...LOOKUP, onSpam: authenticated => notes.push(authenticated) })).toEqual({ code: null, link, domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
    expect(h.calls.at(-1)?.searchParams.get('format')).toBe('full')
    expect(notes).toEqual([true])
  })

  it.each([
    ['no verdict', [], 'no Gmail verdict'],
    ['a verdict from another server', ['spf.attacker.example; dkim=pass header.i=@mail.example.co.uk'], 'no Gmail verdict'],
    ['a forged pass below Gmail\'s failing verdict', ['mx.google.com; dkim=fail header.i=@mail.example.co.uk; dmarc=fail header.from=mail.example.co.uk',
      'mx.google.com; dkim=pass header.i=@mail.example.co.uk'], 'dkim=fail@mail.example.co.uk dmarc=fail@mail.example.co.uk'],
    ['a pass for another domain', ['mx.google.com; dkim=pass header.i=@attacker.example; dmarc=pass header.from=attacker.example'],
      'dkim=pass@attacker.example dmarc=pass@attacker.example'],
    ['DMARC for another host of the domain', ['mx.google.com; dmarc=pass header.from=careers.example.co.uk'], 'dmarc=pass@careers.example.co.uk'],
    ['a pass only in a comment', ['mx.google.com; arc=fail (i=1 dkim=pass header.d=example.co.uk); spf=softfail; garbage'], 'arc=fail spf=softfail'],
  ])('skips a message Gmail filed as spam with %s', async (_case, auth, verdict) => {
    const notes: [boolean, string][] = []
    const h = fixture([message('spam', 'Your verification code is 7314', { labels: ['SPAM'], auth })])
    expect(await h.run({ ...LOOKUP, onSpam: (authenticated, summary) => notes.push([authenticated, summary]) })).toBeNull()
    expect(notes).toEqual([[false, verdict]])
    expect(await h.run()).toBeNull()
  })

  // Draper's Workday account email (2026-11-28 09:43): NYU's gateway altered it after Cloudflare Email Routing forwarded
  // cv@lishuyu.app, so Gmail saw every DKIM signature neutral; Cloudflare's own stamp had authenticated it.
  const FORWARDERS = new Map([['lishuyu.app', 'mx.cloudflare.net']])
  const gmailNeutral = (mailfrom: string) => ['mx.google.com;\r\n       dkim=neutral (body hash did not verify) header.i=@lishuyu.app header.s=cf2024-1;'
    + '\r\n       dkim=neutral (body hash did not verify) header.i=@mail.example.co.uk header.s=s1;\r\n       arc=fail (body hash mismatch);'
    + `\r\n       spf=pass (google.com: domain of ${mailfrom} designates 104.30.8.20 as permitted sender) smtp.mailfrom=${mailfrom}`]
  const PROOFPOINT = 'ppops.net;\r\n\tspf=pass smtp.mailfrom=cfbounces+ndrdrop@lishuyu.app;\r\n\tdkim=pass header.d=example.co.uk header.s=s1'
  const cloudflare = (dmarc: string) => ['ARC-Authentication-Results', `i=1; mx.cloudflare.net;\r\n\tdkim=${dmarc} header.d=example.co.uk header.s=s1;`
    + `\r\n\tdmarc=${dmarc} header.from=mail.example.co.uk policy.dmarc=reject;\r\n\tspf=none (mx.cloudflare.net: no SPF records found) smtp.helo=a1.example;`
    + '\r\n\tspf=pass (mx.cloudflare.net: domain of x@bounce.example.co.uk designates 192.0.2.7 as permitted sender) smtp.mailfrom=x@bounce.example.co.uk'] as const
  const NEUTRAL_WORDS = 'dkim=neutral@lishuyu.app dkim=neutral@mail.example.co.uk arc=fail'
  it.each([
    ['the owner\'s routing envelope', 'cfbounces+ndrdrop@lishuyu.app', 'lishuyu.app'],
    ['a subdomain of it', 'bounces@mail.lishuyu.app', 'mail.lishuyu.app'],
  ])('reads a spam-filed message whose forwarder authenticated it when Gmail\'s SPF passes %s', async (_case, mailfrom, relay) => {
    const notes: [boolean, string][] = []
    const auth = [...gmailNeutral(mailfrom), PROOFPOINT, cloudflare('pass'), ['Authentication-Results', 'mx.cloudflare.net; dkim=pass header.d=example.co.uk']] as const
    const h = fixture([message('spam', 'Your verification code is 7314', { labels: ['SPAM'], auth })])
    const onSpam = (authenticated: boolean, summary: string) => notes.push([authenticated, summary])
    const lookup = { ...LOOKUP, forwarders: FORWARDERS, onSpam }
    expect(await h.run(lookup)).toEqual(result('7314'))
    expect(notes).toEqual([[true, `${NEUTRAL_WORDS} spf=pass@${relay}; mx.cloudflare.net: dkim=pass@example.co.uk dmarc=pass@mail.example.co.uk spf=none spf=pass@bounce.example.co.uk`]])
  })

  it.each([
    ['no forwarder configured', [...gmailNeutral('cfbounces+ndrdrop@lishuyu.app'), cloudflare('pass')], undefined, `${NEUTRAL_WORDS} spf=pass@lishuyu.app`],
    ['Gmail\'s SPF passing another envelope', [...gmailNeutral('bounce@attacker.example'), cloudflare('pass')], FORWARDERS, `${NEUTRAL_WORDS} spf=pass@attacker.example`],
    ['the forwarder failing DMARC', [...gmailNeutral('cfbounces+ndrdrop@lishuyu.app'), cloudflare('fail'), cloudflare('pass')], FORWARDERS,
      `${NEUTRAL_WORDS} spf=pass@lishuyu.app; mx.cloudflare.net: dkim=fail@example.co.uk dmarc=fail@mail.example.co.uk spf=none spf=pass@bounce.example.co.uk`],
    ['no stamp by the forwarder', gmailNeutral('cfbounces+ndrdrop@lishuyu.app'), FORWARDERS, `${NEUTRAL_WORDS} spf=pass@lishuyu.app; mx.cloudflare.net: no verdict`],
    ['an SPF pass that names no envelope', ['mx.google.com; dkim=neutral header.i=@mail.example.co.uk; spf=pass smtp.helo=relay.example', cloudflare('pass')], FORWARDERS,
      'dkim=neutral@mail.example.co.uk spf=pass'],
  ])('skips a spam-filed message with %s', async (_case, auth, forwarders, verdict) => {
    const notes: [boolean, string][] = []
    const h = fixture([message('spam', 'Your verification code is 7314', { labels: ['SPAM'], auth })])
    const onSpam = (authenticated: boolean, summary: string) => notes.push([authenticated, summary])
    const lookup = { ...LOOKUP, ...forwarders === undefined ? {} : { forwarders }, onSpam }
    expect(await h.run(lookup)).toBeNull()
    expect(notes).toEqual([[false, verdict]])
  })

  it('finds nothing when no message matches', async () => {
    expect(await fixture([]).run()).toBeNull()
  })

  it('skips a message without exactly one plain From address or without a receipt time', async () => {
    const bare = message('bare', 'Verification code 1234')
    const h = fixture([
      { ...bare, id: 'none', payload: {} },
      { ...bare, id: 'two', payload: { headers: [...bare.payload?.headers ?? [], { name: 'From', value: 'other@example.co.uk' }] } },
      message('malformed', 'Verification code 1234', { sender: 'Careers <not an address>' }),
      { ...bare, id: 'undated', internalDate: undefined },
    ])
    expect(await h.run()).toBeNull()
  })

  it('reads text nested in an inline multipart body, including a part without a media type', async () => {
    const h = fixture([message('nested', 'Your account', { body: { mimeType: 'multipart/alternative', parts: [
      { body: { data: Buffer.from('ignored').toString('base64url') } },
      { mimeType: 'multipart/related', parts: [simplePart('Verification code was 5678')] },
    ] } })])
    expect(await h.run()).toEqual(result('5678'))
  })

  it('breaks a tie in receipt time by message id', async () => {
    const h = fixture([message('b', 'Verification code 2222'), message('a', 'Verification code 1111')])
    expect(await h.run()).toEqual(result('1111', NOW - 1000, true))
  })

  it.each([
    ['wording just before it', 'Account', 'Click to verify your account: https://mail.example.co.uk/welcome?t=1', 'https://mail.example.co.uk/welcome?t=1'],
    ['a verification subject when it is the only link', 'Verify your account', 'Open https://mail.example.co.uk/welcome?t=2', 'https://mail.example.co.uk/welcome?t=2'],
    ['none of those', 'Account', 'Open https://mail.example.co.uk/welcome?t=3', null],
  ])('takes a link that carries no verification path by %s', async (_case, subject, body, link) => {
    const h = fixture([message('link', subject, { body: simplePart(body) })])
    expect(await h.run()).toEqual(link === null ? null : { code: null, link, domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
  })

  it('does not call the same link in two messages ambiguous', async () => {
    const h = fixture([
      message('new', 'Verify account', { body: simplePart('https://mail.example.co.uk/verify?a=same') }),
      message('old', 'Verify account', { beforeMs: 2000, body: simplePart('https://mail.example.co.uk/verify?a=same') }),
    ])
    expect(await h.run()).toEqual({ code: null, link: 'https://mail.example.co.uk/verify?a=same', domain: 'example.co.uk', receivedAt: NOW - 1000, ambiguous: false })
  })

  describe('codes the verification wording does not sit next to', () => {
    // Live 2026-11-28 15:23 ET: Waymo's Clinch Talent identity email, read under its pinned sender host, gave no code.
    it('reads a code that the word "code" introduces under a verification-worded subject', async () => {
      const body = 'Hi Ada,\nPlease enter the following code to continue your application:\n\n482913\n\nWaymo Careers'
      expect(await fixture([message('worded', 'Verify your identity', { body: simplePart(body) })]).run()).toEqual(result('482913'))
      expect(await fixture([message('plain', 'Thanks for applying', { body: simplePart(body) })]).run()).toBeNull()
    })

    it('reads a code of capital letters and digits only where no digit code is next to the wording', async () => {
      const read = async (body: string) => fixture([message('mixed', 'Your verification code', { body: simplePart(body) })]).run()
      expect(await read('Your verification code is X4K9P2.')).toEqual(result('X4K9P2'))
      expect(await read('Your verification code: 1234 (or X4K9P2)')).toEqual(result('1234'))
      expect(await read('Enter the code below.\n\nQ7Z3MW')).toEqual(result('Q7Z3MW'))
      expect(await read(`Your verification code is in the app. ${'Our offices are open every weekday. '.repeat(2)}Requisition R0139248`)).toBeNull()
      expect(await read('Verify with x4k9p2 or ABCDEFG or 12345678901')).toBeNull()
    })

    // Live 2026-11-28 17:06 ET: after the Waymo sender fix the same email still gave no code. Its one token holding a digit near "code"
    // had the shape AAA99, five characters, and the message had no digit run.
    it('reads the one short token of letters and digits the word "code" introduces, in either case', async () => {
      const read = async (body: string, subject = 'Verify your identity') => fixture([message('short', subject, { body: simplePart(body) })]).run()
      expect(await read('Hi Ada,\nPlease enter the following code to continue your application with Waymo:\n\nQZT48\n\nWaymo Careers'))
        .toEqual(result('QZT48'))
      expect(await read('Enter this code on the careers page to continue: qzt48')).toEqual(result('qzt48'))
      expect(await read('QZT48\n\nEnter the code above on the careers page.')).toEqual(result('QZT48'))
      expect(await read('Your verification code is x4k9p2 or ABCDEFG or 12345678901')).toEqual(result('x4k9p2'))
      // Not under a plain subject, not a quantity, not one of two, not 80 characters away, and not four characters.
      expect(await read('Please enter the following code: QZT48', 'Thanks for applying')).toBeNull()
      expect(await read('This code expires in 10min.')).toBeNull()
      expect(await read('Enter the code QZT48 or QZT49.')).toBeNull()
      expect(await read(`Enter the code below. ${'We are glad you applied to us today. '.repeat(3)}QZT48`)).toBeNull()
      expect(await read('Enter the code QZ48.')).toBeNull()
    })

    it('tells onNoCode the shapes near "code" of a worded message that gave none, never a token', async () => {
      const shapes: string[] = []
      const body = 'Your code appears in the image above. Reference 12ab34cd56, sent from https://other.example/x?code=99'
      const h = fixture([
        message('worded', 'Verify your identity', { body: simplePart(body) }),
        message('receipt', 'Thanks for applying', { beforeMs: 2000, body: simplePart('We received your application 2026.') }),
      ])
      expect(await h.run({ ...LOOKUP, onNoCode: shape => shapes.push(shape) })).toBeNull()
      expect(shapes).toEqual(['subject worded, 1 wording, 1 "code", 0 digit runs, 71 characters, tokens with a digit near "code": 99aa99aa99 (+43)'])
      expect(shapes.join(' ')).not.toContain('12ab34')
      const cased: string[] = []
      await fixture([message('cased', 'Verify your identity', { body: simplePart('Ab3dEf5gH9 is the code.') })])
        .run({ ...LOOKUP, onNoCode: shape => cased.push(shape) })
      expect(cased).toEqual(['subject worded, 0 wording, 1 "code", 0 digit runs, 23 characters, tokens with a digit near "code": Aa9aAa9aA9 (-18)'])
      const twice: string[] = []
      for (const text of ['The code: Ab3dEf5gH9. Re-enter the code if asked.', 'See the code below, please. Ab3dEf5gH9 is the code.']) {
        await fixture([message('twice', 'Verify your identity', { body: simplePart(text) })]).run({ ...LOOKUP, onNoCode: shape => twice.push(shape) })
      }
      expect(twice).toEqual(['subject worded, 0 wording, 2 "code", 0 digit runs, 49 characters, tokens with a digit near "code": Aa9aAa9aA9 (+6)',
        'subject worded, 0 wording, 2 "code", 0 digit runs, 51 characters, tokens with a digit near "code": Aa9aAa9aA9 (-18)'])
      const none: string[] = []
      await fixture([message('bare', 'Sign in', { body: simplePart('Open the app to sign in.') })]).run({ ...LOOKUP, onNoCode: shape => none.push(shape) })
      expect(none).toEqual(['subject worded, 1 wording, 0 "code", 0 digit runs, 24 characters, tokens with a digit near "code": none'])
      const body2: string[] = []
      await fixture([message('body', 'Hello', { body: simplePart('Your verification is pending.') })]).run({ ...LOOKUP, onNoCode: shape => body2.push(shape) })
      expect(body2).toEqual(['subject not worded, 1 wording, 0 "code", 0 digit runs, 29 characters, tokens with a digit near "code": none'])
    })
  })

  describe('with the employer named', () => {
    // Live 2026-11-28: Greenhouse mailed Nuro's security code at 13:20 and AppLovin's at 13:25 ET, both from
    // us.greenhouse-mail.io, and AppLovin's 10-minute lookup answered ambiguous, so its worker stopped at the code step.
    const securityCode = (id: string, employer: string, code: string, beforeMs: number) => message(id, `Security code for your application to ${employer}`, {
      beforeMs, body: simplePart(`Copy and paste this code into the security code field on your application: ${code}`),
    })
    const fullReads = (calls: readonly URL[]) => calls.filter(url => url.searchParams.get('format') === 'full').map(url => url.pathname.split('/').at(-1))

    it('weighs the messages that name it first, so another employer\'s code from the same sender does not compete', async () => {
      const mail = [securityCode('applovin', 'AppLovin', '12345678', 12_000), securityCode('nuro', 'Nuro', '87654321', 300_000)]
      expect(await fixture(mail).run()).toEqual(result('12345678', NOW - 12_000, true))
      const h = fixture(mail)
      const counts: [number, number][] = []
      expect(await h.run({ ...LOOKUP, employer: 'AppLovin, Inc.', onEmployer: (named, all) => counts.push([named, all]) }))
        .toEqual({ ...result('12345678', NOW - 12_000), named: true })
      expect(counts).toEqual([[1, 2]])
      // Nuro's subject does not name AppLovin, so its body is read once for the name and never again for the proof.
      expect(fullReads(h.calls)).toEqual(['nuro', 'applovin'])
    })

    it('finds the name in the body, matches whole words only, and keeps ambiguity between two codes that name it', async () => {
      const body = message('body', 'Your security code', { beforeMs: 2000, body: simplePart('Thanks for applying to AppLovin. Your security code: 11112222') })
      const dropbox = securityCode('dropbox', 'Dropbox', '33334444', 1000)
      expect(await fixture([dropbox, body]).run({ ...LOOKUP, employer: 'applovin' })).toEqual({ ...result('11112222', NOW - 2000), named: true })
      expect(await fixture([dropbox, body]).run({ ...LOOKUP, employer: 'Box' })).toEqual({ ...result('33334444', NOW - 1000, true), named: false })
      const resent = [securityCode('again', 'AppLovin', '55556666', 1000), securityCode('first', 'AppLovin', '12345678', 60_000)]
      expect(await fixture(resent).run({ ...LOOKUP, employer: 'AppLovin' })).toEqual({ ...result('55556666', NOW - 1000, true), named: true })
    })

    it('weighs every candidate when none names it, when those that do hold no proof, or when the name has no word', async () => {
      const mail = [securityCode('nuro', 'Nuro', '87654321', 1000)]
      const counts: [number, number][] = []
      expect(await fixture(mail).run({ ...LOOKUP, employer: 'Stripe', onEmployer: (named, all) => counts.push([named, all]) }))
        .toEqual({ ...result('87654321'), named: false })
      expect(counts).toEqual([[0, 1]])
      const receipt = message('receipt', 'Thank you for applying to AppLovin', { beforeMs: 500, body: simplePart('We received your application.') })
      expect(await fixture([receipt, ...mail]).run({ ...LOOKUP, employer: 'AppLovin' })).toEqual({ ...result('87654321'), named: false })
      const silent: [number, number][] = []
      expect(await fixture(mail).run({ ...LOOKUP, employer: ', Inc.', onEmployer: (named, all) => silent.push([named, all]) })).toEqual(result('87654321'))
      expect(silent).toEqual([])
    })

    it('skips a message whose receipt changed between the metadata and the full read', async () => {
      const changed = securityCode('moved', 'Nuro', '87654321', 1000)
      const h = fixture([changed], { full: [{ ...changed, internalDate: String(NOW - 999_999_999) }] })
      expect(await h.run({ ...LOOKUP, employer: 'AppLovin' })).toBeNull()
      expect(fullReads(h.calls)).toEqual(['moved'])
    })
  })
})
