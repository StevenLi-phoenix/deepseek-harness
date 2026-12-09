import { describe, expect, it } from 'vitest'
import { GmailApi } from '../src/api.ts'
import type { GmailMessage, GmailPart } from '../src/message.ts'
import { readVerificationMail, unwrapProofpoint, type VerificationLookup, type VerificationMailbox } from '../src/verification.ts'

const NOW = 1_700_000_000_000
const LOOKUP: VerificationLookup = { recipient: 'cv@jobs.example.org', after: NOW - 30 * 60_000, before: NOW, signal: new AbortController().signal }

const simplePart = (body: string, mimeType = 'text/plain'): GmailPart => ({ mimeType, body: { data: Buffer.from(body).toString('base64url') } })

function message(
  id: string, subject: string,
  options: { beforeMs?: number; sender?: string; date?: string; labels?: string[]; body?: GmailPart } = {},
): GmailMessage {
  const headers = [{ name: 'From', value: options.sender ?? 'Careers <verify@Mail.Example.Co.Uk>' }, { name: 'Subject', value: subject }]
  return { id, threadId: 't1', internalDate: options.date ?? String(NOW - (options.beforeMs ?? 1000)), labelIds: options.labels ?? ['INBOX'], payload: { ...options.body, headers } }
}

function fixture(messages: GmailMessage[], options: { nextPageToken?: string } = {}) {
  const calls: URL[] = []
  const api = new GmailApi({
    timeoutMs: 1000, accessToken: async () => 'fake-token', retryDelaysMs: [],
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      calls.push(url)
      if (url.pathname.endsWith('/messages')) {
        // Gmail leaves out `messages` when nothing matches.
        const ids = messages.length === 0 ? {} : { messages: messages.map(({ id }) => ({ id })) }
        return Response.json({ ...ids, nextPageToken: options.nextPageToken })
      }
      const mail = messages.find(row => row.id === url.pathname.split('/').at(-1))
      return mail === undefined ? new Response(null, { status: 404 }) : Response.json(mail)
    },
  })
  const run = (lookup: VerificationLookup = LOOKUP, limit = 20) => readVerificationMail(api, lookup, limit, 10_000, 1_000)
  return { calls, run }
}

const codeOf = async (box: Promise<VerificationMailbox>) => (await box).mails[0]?.code ?? null
const linkOf = async (box: Promise<VerificationMailbox>) => (await box).mails[0]?.link ?? null
const one = (subject: string, body: string) => fixture([message('m', subject, { body: simplePart(body) })]).run()

describe('Gmail verification mail', () => {
  it('reads every message to the recipient since the window opened, in full, with no sender filter', async () => {
    const h = fixture([message('a', 'Your verification code: 2222')])
    await h.run()
    expect(h.calls[0]?.searchParams.get('q')).toBe('to:cv@jobs.example.org after:1699998199 in:anywhere -in:sent -in:drafts')
    const named = fixture([])
    await named.run({ ...LOOKUP, words: 'Meta  Careers' })
    expect(named.calls[0]?.searchParams.get('q')).toBe('to:cv@jobs.example.org "Meta" "Careers" after:1699998199 in:anywhere -in:sent -in:drafts')
    expect(h.calls[0]?.searchParams.get('maxResults')).toBe('20')
    expect(h.calls.slice(1).map(url => url.searchParams.get('format'))).toEqual(['full'])
    expect(h.calls.some(url => url.pathname.includes('/threads') || url.pathname.includes('/attachments'))).toBe(false)
    const all = fixture([])
    expect(await all.run({ after: LOOKUP.after, before: NOW, signal: LOOKUP.signal })).toEqual({ mails: [], more: false })
    expect(all.calls[0]?.searchParams.get('q')).toBe('after:1699998199 in:anywhere -in:sent -in:drafts')
  })

  it('returns mail from a sender whose domain is not the employer\'s, newest first, spam included and marked', async () => {
    // Koch's Avature mail came from iatsapp-prod-en14.avature.net, and Oracle tenants mail from oraclecloud.com hosts.
    const h = fixture([
      message('oracle', 'Confirm your identity', { beforeMs: 5000, sender: 'egay.fa.sender@workflow.email.us-ashburn-1.ocs.oraclecloud.com', body: simplePart('Your one-time code is 445566.') }),
      message('avature', 'Password activation', { sender: 'Koch <noreply@iatsapp-prod-en14.avature.net>', labels: ['SPAM'],
        body: simplePart('Dear candidate, follow the link: https://koch.avature.net/en_US/careers/Login/password/t10') }),
      message('receipt', 'Thank you for applying', { beforeMs: 3000, sender: 'jobs@icims.com', body: simplePart('We received your application.') }),
    ])
    expect(await h.run()).toEqual({ more: false, mails: [
      { from: 'noreply@iatsapp-prod-en14.avature.net', subject: 'Password activation', receivedAt: NOW - 1000, spam: true, code: null, link: 'https://koch.avature.net/en_US/careers/Login/password/t10', links: ['https://koch.avature.net/en_US/careers/Login/password/t10'], text: null, plainLinks: [] },
      { from: 'jobs@icims.com', subject: 'Thank you for applying', receivedAt: NOW - 3000, spam: false, code: null, link: null, links: [] , text: null, plainLinks: [] },
      { from: 'egay.fa.sender@workflow.email.us-ashburn-1.ocs.oraclecloud.com', subject: 'Confirm your identity', receivedAt: NOW - 5000, spam: false, code: '445566', link: null, links: [] , text: null, plainLinks: [] },
    ] })
  })

  it('gives Gmail\'s snippet of a message no code or link was read from, and none when one was', async () => {
    // Bombardier's SuccessFactors one-time password mail: its code follows "set your password:", which no code rule reads.
    const body = 'One-Time Password for External Candidate Account Creation\n\n| Hello, The system has identified you as a new account! '
      + 'Please use the below to set your password: 847402 Regards, Talent Acquisition |'
    const snippet = 'Hello, The system has identified you as a new account! Please use the below to set your password: 847402 Regards'
    const h = fixture([
      { ...message('otp', 'One-Time Password for External Candidate Account Creation', { body: simplePart(body) }), snippet },
      { ...message('coded', 'Your verification code', { beforeMs: 2000, body: simplePart('Your verification code is 112233.') }), snippet: 'Your verification code is 112233.' },
      { ...message('empty', 'Thank you for applying', { beforeMs: 3000, body: simplePart('We received it.') }), snippet: '' },
    ])
    const { mails } = await h.run()
    expect(mails.map(({ code, text }) => ({ code, text }))).toEqual([
      { code: null, text: snippet }, { code: '112233', text: null }, { code: null, text: null },
    ])
    expect((await fixture([{ ...message('amp', 'Account', { body: simplePart('Hi') }), snippet: 'use&#39;s code &amp; 9 &lt;x&gt;' }]).run()).mails[0]?.text)
      .toBe('use\'s code & 9 <x>')
  })

  it('lists the plain links of a message no code or ranked link was read from, in order, and none beside a code or a ranked link', async () => {
    // EBSCO's iCIMS mail: a "Start Your Application" button behind a tracking address, under a subject no rule reads.
    const html = '<p>Please start your job application below.</p><a href="https://tracking.ats.example/f/a/S8Gb9N">Start Your Application</a>'
      + '<a href="https://ats.example/unsubscribe">Unsubscribe</a><a href="https://ats.example/careers">Careers</a>'
    const h = fixture([
      { ...message('start', 'User account with EBSCO', { body: simplePart(html, 'text/html') }), snippet: 'Please start your job application below.' },
      // The sole link under a verification-worded subject is ranked, as before.
      message('coded', 'Your verification code', { beforeMs: 2000, body: simplePart('Your verification code is 112233. https://ats.example/careers') }),
      message('ranked', 'Account', { beforeMs: 3000, body: simplePart('Verify your account: https://ats.example/verify?t=1 or https://ats.example/careers') }),
    ])
    const { mails } = await h.run()
    expect(mails.map(({ code, link, plainLinks, text }) => ({ code, link, plainLinks, text }))).toEqual([
      { code: null, link: null, plainLinks: ['https://tracking.ats.example/f/a/S8Gb9N', 'https://ats.example/careers'], text: 'Please start your job application below.' },
      { code: '112233', link: 'https://ats.example/careers', plainLinks: [], text: null },
      { code: null, link: 'https://ats.example/verify?t=1', plainLinks: [], text: null },
    ])
  })

  it('leaves out sent and draft messages and those outside the window, and says when Gmail held more', async () => {
    const h = fixture([
      message('sent', 'Verification code 1111', { labels: ['SENT'] }),
      message('draft', 'Verification code 1112', { labels: ['DRAFT'] }),
      message('old', 'Verification code 1113', { beforeMs: 31 * 60_000 }),
      message('future', 'Verification code 1114', { date: String(NOW + 1) }),
      message('undated', 'Verification code 1115', { date: 'soon' }),
      { ...message('no-date', 'Verification code 1118'), internalDate: undefined },
      message('kept', 'Verification code 1116', { labels: ['TRASH'] }),
      { ...message('unlabeled', 'Verification code 1117', { beforeMs: 2000 }), labelIds: undefined },
    ], { nextPageToken: 'more' })
    expect(await h.run()).toEqual({ more: true, mails: [expect.objectContaining({ code: '1116' }), expect.objectContaining({ code: '1117', spam: false })] })
    const limited = fixture([message('a', 'Verification code 2221'), message('b', 'Verification code 2222', { beforeMs: 2000 })])
    expect((await limited.run(LOOKUP, 1)).mails.map(mail => mail.code)).toEqual(['2221'])
  })

  it('shows the From address without its display name, or the header itself when it holds no single address', async () => {
    const h = fixture([
      message('named', 'Verification code 1234', { sender: 'verify@workday.com <evil@spoof.example>' }),
      message('broken', 'Verification code 1234', { beforeMs: 2000, sender: 'Careers\u0007 <not an address>' }),
      { ...message('none', 'Verification code 1234', { beforeMs: 3000 }), payload: { headers: [{ name: 'Subject', value: 'x'.repeat(300) }] } },
    ])
    const { mails } = await h.run()
    expect(mails.map(mail => mail.from)).toEqual(['evil@spoof.example', 'Careers <not an address>', ''])
    expect(mails[2]?.subject).toHaveLength(200)
  })

  it('refuses a recipient that is not one plain address before searching', async () => {
    const h = fixture([])
    await expect(h.run({ ...LOOKUP, recipient: 'cv@jobs.example.org OR from:x' })).rejects.toMatchObject({ failure: 'invalid' })
    await expect(h.run({ ...LOOKUP, words: 'Meta" OR from:x' })).rejects.toMatchObject({ failure: 'invalid' })
    expect(h.calls).toHaveLength(0)
  })

  it.each([
    ['Your verification is ready', 'ID 123456789 and A3456; verification code: 00001111', '00001111'],
    ['Login', '  0123  ', '0123'],
    ['7890', 'The other number was 9876', '7890'],
    ['验证码', '本次验证码001234', '001234'],
    ['Welcome', 'Use 482913 to sign in. Our office is at 11300 Switzer Road.', '482913'],
    ['Application submitted', 'Your reference number is 23456789.', null],
    ['Application submitted', 'Your unrelated mixed id is a1234b.', null],
  ])('reads subject %s and body %s as code %s', async (subject, body, code) => {
    expect(await codeOf(one(subject, body))).toBe(code)
  })

  it('reads no code hidden in attachments or forwarded messages', async () => {
    const h = fixture([message('bad', 'Account verification', { body: { mimeType: 'multipart/mixed', parts: [
      { ...simplePart('Verification code was 1111'), filename: 'secret.txt' },
      { mimeType: 'message/rfc822', parts: [simplePart('Verification code was 2222')] },
      { ...simplePart('Verification code was 3333'), headers: [{ name: 'Content-Disposition', value: 'attachment' }] },
      { body: { data: Buffer.from('ignored').toString('base64url') } },
      { mimeType: 'multipart/related', parts: [simplePart('Verification code was 5678')] },
    ] } })])
    expect(await codeOf(h.run())).toBe('5678')
  })

  it('reads the verification link from HTML without taking its numeric token for a code', async () => {
    const html = simplePart('<p><a href="https://tenant.myworkday.com/verify?token=001234&amp;other=x">Verify account</a></p>', 'text/html')
    const box = fixture([message('html', 'Verify your account', { body: html })]).run()
    expect((await box).mails[0]).toMatchObject({ code: null, link: 'https://tenant.myworkday.com/verify?token=001234&other=x' })
  })

  it('reads the verification link a Proofpoint gateway wrapped, as NYU wrapped Paradox.ai\'s (2026-12-03)', async () => {
    const v2 = 'https://urldefense.proofpoint.com/v2/url?u=https-3A__mail.example.co.uk_verify-3Ftoken-3Dabc&d=DwMF&c=slrr&r=x&m=y&s=z&e='
    expect(await linkOf(one('Verify your account', `Verify: ${v2}`))).toBe('https://mail.example.co.uk/verify?token=abc')
    const v3 = `https://urldefense.com/v3/__https://mail.example.co.uk/verify*token*abc__;${Buffer.from('?=').toString('base64url')}!!Abc!Def$`
    expect(await linkOf(one('Verify your account', `Verify: ${v3}`))).toBe('https://mail.example.co.uk/verify?token=abc')
  })

  it('decodes Proofpoint wrappers and refuses one that does not decode', async () => {
    expect(unwrapProofpoint(new URL('https://urldefense.proofpoint.com/v2/url?d=x'))).toBeNull()
    expect(unwrapProofpoint(new URL('https://urldefense.com/v3/__https://a.example/x*y__;!!A$'))).toBeNull()
    expect(unwrapProofpoint(new URL(`https://urldefense.com/v3/__https://a.example/**Bx__;${Buffer.from('abc').toString('base64url')}!!A$`))?.href).toBe('https://a.example/abcx')
    expect(unwrapProofpoint(new URL('https://urldefense.proofpoint.com/v1/url?u=https%3A%2F%2Fa.example%2Fverify'))?.href).toBe('https://a.example/verify')
    expect(unwrapProofpoint(new URL('https://urldefense.proofpoint.com/v2/url?u=https-3A__a.example_x-ZZ'))).toBeNull()
    expect(unwrapProofpoint(new URL('https://urldefense.com/v4/__https://a.example/x__;!!A$'))).toBeNull()
    expect(unwrapProofpoint(new URL('https://urldefense.com/v3/__https://a.example/**!x__;YWJj!!A$'))).toBeNull()
    expect(await linkOf(one('Verify your account', 'Verify: https://urldefense.proofpoint.com/v2/url?d=x'))).toBeNull()
    expect(await linkOf(one('Verify your account', 'Verify: https://% now'))).toBeNull()
    const plain = new URL('https://mail.example.co.uk/verify')
    expect(unwrapProofpoint(plain)).toBe(plain)
  })

  it.each([
    'http://mail.example.co.uk/verify?token=foo',
    'https://mail.example.co.uk@evil.example/verify?token=foo',
    'https://evil.example@mail.example.co.uk/verify?token=foo',
    'https://mail.example.co.uk:1234/verify?token=foo',
  ])('takes no plain-HTTP, credentialed or ported link: %s', async (link) => {
    expect(await linkOf(one('Verify your account', `Verify: ${link}`))).toBeNull()
  })

  it('takes the verification link over a number far from any verification wording, as in a Workday account email', async () => {
    const link = 'https://mail.example.co.uk/verify?token=abc'
    const body = ['Hi, please verify your account to finish creating it.', link, '', 'If you did not create this account, ignore this email.',
      'Office: 11300 Switzer Road, Overland Park, KS 66210', '© 2026 Workday, Inc. All rights reserved.'].join('\n')
    expect((await one('Verify your account', body)).mails[0]).toMatchObject({ code: null, link })
  })

  it('returns a message\'s code and its link together', async () => {
    expect((await one('Verify account with 4321', 'Or open https://mail.example.co.uk/verify?a=1')).mails[0]).toMatchObject({ code: '4321', link: 'https://mail.example.co.uk/verify?a=1' })
  })

  it.each([
    ['its path', 'Password Reset', 'Hello, we received your request. https://mail.example.co.uk/en-US/Site/passwordreset/abc123'],
    ['wording just before it', 'Your account', 'Click the link below to reset your password: https://mail.example.co.uk/welcome?t=7'],
    ['a reset subject when it is the only link', 'Reset Password', 'Open https://mail.example.co.uk/welcome?t=8'],
    ['wording that says resetting', 'Your account', 'we will give instructions for resetting your password.\n\nReferences\n\n\tVisible links\n\t1. https://mail.example.co.uk/en_US/careers/Login/password/t9'],
    ['Avature\'s "Password activation" subject when it is the only link', 'Password activation', 'Dear candidate, follow the link: https://mail.example.co.uk/en_US/careers/Login/password/t10'],
    ['verification wording just before it', 'Account', 'Click to verify your account: https://mail.example.co.uk/welcome?t=1'],
    ['a verification subject when it is the only link', 'Verify your account', 'Open https://mail.example.co.uk/welcome?t=2'],
  ])('takes a link by %s', async (_case, subject, body) => {
    const box = one(subject, `${body}\nOffice: 800 Connecticut Avenue, Norwalk, CT 06854`)
    expect((await box).mails[0]).toMatchObject({ code: null, link: body.slice(body.indexOf('https://')) })
  })

  it('takes no link that neither its path nor nearby wording marks', async () => {
    expect(await linkOf(one('Account', 'Open https://mail.example.co.uk/welcome?t=3'))).toBeNull()
  })

  describe('confirmation links in HTML mail', () => {
    // Shapes seen on 2026-12-07 with made-up hosts paths and tokens: a button whose address is only in the HTML part, a
    // tracking redirect that carries the destination, and footers full of other links.
    const TOKEN = 'AbCdEf0123456789GhIjKlMnOpQr'
    const multipart = (plain: string, html: string): GmailPart => ({ mimeType: 'multipart/alternative', parts: [simplePart(plain), simplePart(html, 'text/html')] })
    const footer = '<a href="https://www.example-social.test/legal/privacy">Privacy</a> <a href="https://mail.example-social.test/unsubscribe?u=1">Unsubscribe</a>'
      + ' <a href="https://www.linkedin.com/company/example">LinkedIn</a> <img src="https://static.example-social.test/images/logo.png" alt="Logo">'

    it('takes a confirm button that only the HTML part holds, as a career-profile e-mail confirmation sends it', async () => {
      const link = `https://www.example-social.test/n/?careers%2Fprofile&aref=${TOKEN}&medium=email`
      const html = '<p>Hi Ada,</p><p>Confirm your Career Profile email address to finish setting up your profile.</p>'
        + `<table><tr><td><a href="${link.replaceAll('&', '&amp;')}" style="background:#1877f2">Confirm email address</a></td></tr></table>${footer}`
      const box = await fixture([message('meta', 'Confirm your Example Career Profile email address', {
        sender: 'do-not-reply@recruiting.example-social.test',
        body: multipart('Hi Ada,\nConfirm your Career Profile email address to finish setting up your profile.\n\nThe Careers team', html),
      })]).run()
      expect(box.mails[0]).toMatchObject({ code: null, link, links: [link] })
    })

    it('decodes a tracking redirect and a Proofpoint wrapper around the confirmation link', async () => {
      const inner = `https://careers.example-ats.test/account/confirm?token=${TOKEN}`
      const tracked = `https://click.example-mailer.test/l.php?u=${encodeURIComponent(inner)}&h=AT0x`
      const html = `<p>Please verify your account.</p><a href="${tracked.replaceAll('&', '&amp;')}">Verify account</a>${footer}`
      expect((await fixture([message('track', 'Your account', { body: simplePart(html, 'text/html') })]).run()).mails[0]?.link).toBe(inner)
      const wrapped = `https://urldefense.com/v3/__${inner.replace('?', '*')}__;${Buffer.from('?').toString('base64url')}!!A$`
      const plain = `Activate your account:\n${wrapped}\n\nQuestions? https://careers.example-ats.test/help`
      expect((await fixture([message('pp', 'Activate your account', { body: simplePart(plain) })]).run()).mails[0]?.links).toEqual([inner])
    })

    it('ranks every candidate, best first, and leaves out footers, social links and images', async () => {
      const reset = `https://tenant.example-hcm.test/hcmUI/CandidateExperience/reset-password?token=${TOKEN}`
      const signIn = 'https://tenant.example-hcm.test/hcmUI/CandidateExperience/en/sites/CX/my-profile/sign-in'
      const html = `<p>To set a new password, use the button below.</p><a href="${reset}">Reset password</a>`
        + `<p>Already have one? <a href="${signIn}">Sign in</a></p><p><a href="https://tenant.example-hcm.test/jobs/123">View the job</a></p>${footer}`
      const box = await fixture([message('oracle', 'Your account', { body: simplePart(html, 'text/html') })]).run()
      expect(box.mails[0]).toMatchObject({ link: reset, links: [reset, signIn] })
    })

    it('keeps a redirect it cannot decode, keeps equal candidates in message order, and lists a repeated link once', async () => {
      const first = `https://careers.example-ats.test/verify/${TOKEN}`
      const second = `https://careers.example-ats.test/confirm/${TOKEN}`
      const opaque = 'https://click.example-mailer.test/r?u=https://%zz&s=1'
      const plain = `Verify here: ${first}\nOr confirm here: ${second}\nOr open https://click.example-mailer.test/r/verify?u=https://%zz`
      const box = await fixture([message('two', 'Verify your account', { body: multipart(plain, `<a href="${first}">Verify</a> <a href="${opaque}">Open</a>`) })]).run()
      expect(box.mails[0]?.links).toEqual([first, second, 'https://click.example-mailer.test/r/verify?u=https://%zz'])
    })

    it('reads an activation link from an ATS page path and an A to Z style one-time code with no link', async () => {
      const activation = `https://tenant.example-avature.test/en_US/careers/Login/password/${TOKEN}`
      const avature = await fixture([message('avature', 'Password activation', { body: simplePart(`Dear candidate,\n\nReferences\n1. ${activation}\n2. https://tenant.example-avature.test/en_US/careers/Home`) })]).run()
      expect(avature.mails[0]).toMatchObject({ link: activation, links: [activation] })
      const otp = await fixture([message('otp', 'Your one-time passcode', { sender: 'noreply@otp.example-workday.test', body: simplePart('Your one-time passcode is 482913. It expires in 10 minutes.') })]).run()
      expect(otp.mails[0]).toMatchObject({ code: '482913', link: null, links: [] })
      const amazon = await fixture([message('amazon', 'Verify your identity', { body: simplePart('<p>Your verification code is</p><h2>773311</h2><p><a href="https://www.example-shop.test/help">Help</a></p>', 'text/html') })]).run()
      expect(amazon.mails[0]).toMatchObject({ code: '773311', links: [] })
    })
  })

  describe('codes the verification wording does not sit next to', () => {
    // Waymo's Clinch Talent identity email (2026-11-28) puts its code under the word "code" only.
    it('reads a code that the word "code" introduces under a verification-worded subject', async () => {
      const body = 'Hi Ada,\nPlease enter the following code to continue your application:\n\n482913\n\nWaymo Careers'
      expect(await codeOf(fixture([message('worded', 'Verify your identity', { body: simplePart(body) })]).run())).toBe('482913')
      expect(await codeOf(fixture([message('plain', 'Thanks for applying', { body: simplePart(body) })]).run())).toBeNull()
    })

    it('reads a code of capital letters and digits only where no digit code is next to the wording', async () => {
      const read = async (body: string) => codeOf(fixture([message('mixed', 'Your verification code', { body: simplePart(body) })]).run())
      expect(await read('Your verification code is X4K9P2.')).toEqual('X4K9P2')
      expect(await read('Your verification code: 1234 (or X4K9P2)')).toEqual('1234')
      expect(await read('Enter the code below.\n\nQ7Z3MW')).toEqual('Q7Z3MW')
      expect(await read(`Your verification code is in the app. ${'Our offices are open every weekday. '.repeat(2)}Requisition R0139248`)).toBeNull()
      expect(await read('Verify with x4k9p2 or ABCDEFG or 12345678901')).toBeNull()
    })

    // The same email's one token holding a digit near "code" had the shape AAA99, five characters, and no digit run.
    it('reads the one short token of letters and digits the word "code" introduces, in either case', async () => {
      const read = async (body: string, subject = 'Verify your identity') => codeOf(fixture([message('short', subject, { body: simplePart(body) })]).run())
      expect(await read('Hi Ada,\nPlease enter the following code to continue your application with Waymo:\n\nQZT48\n\nWaymo Careers'))
        .toEqual('QZT48')
      expect(await read('Enter this code on the careers page to continue: qzt48')).toEqual('qzt48')
      expect(await read('QZT48\n\nEnter the code above on the careers page.')).toEqual('QZT48')
      expect(await read('Your verification code is x4k9p2 or ABCDEFG or 12345678901')).toEqual('x4k9p2')
      // Not under a plain subject, not a quantity, not one of two, not 80 characters away, and not four characters.
      expect(await read('Please enter the following code: QZT48', 'Thanks for applying')).toBeNull()
      expect(await read('This code expires in 10min.')).toBeNull()
      expect(await read('Enter the code QZT48 or QZT49.')).toBeNull()
      expect(await read(`Enter the code below. ${'We are glad you applied to us today. '.repeat(3)}QZT48`)).toBeNull()
      expect(await read('Enter the code QZ48.')).toBeNull()
    })
  })
})
