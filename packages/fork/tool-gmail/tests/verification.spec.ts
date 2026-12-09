import { Context } from '@deepseek-ai/cordis'
import type { AccountView, VerificationLookup, VerificationMail, VerificationMailbox } from '@deepseek-ai/dsh-gmail'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ToolGmail from '../src/index.ts'
import { gmailTools, ToolProblem } from '../src/tools.ts'
import { openTurn } from './session.ts'

const contexts: Context[] = []
const NOW = 1_700_000_001_000
const JOB_ADDRESS = 'cv@jobs.example.org'
const mail = (code: string | null, link: string | null, from: string, secondsAgo: number, spam = false): VerificationMail => ({
  from, subject: `Subject from ${from}`, receivedAt: NOW - secondsAgo * 1000, spam, code, link, links: link === null ? [] : [link], text: null, plainLinks: [],
})
const ARGS = { account: 'work' }
const SESSION = openTurn([], [], 'job-session')

async function mount(mode: ToolGmail.Config['mode'] = 'verification-only', recipient: string | null = ' CV@Jobs.Example.org ') {
  const ctx = new Context()
  contexts.push(ctx)
  const logs: string[] = []
  const gmail = {
    accounts: vi.fn((): AccountView[] => [{
      id: 'work', email: 'owner@example.org', name: 'secret-name', policy: 'direct', addedAt: 0, lastOkAt: null, lastError: 'secret-error', needsReconnect: true, sentToday: 8,
    }]),
    verificationMail: vi.fn(async (_account: string, _lookup: VerificationLookup): Promise<VerificationMailbox> => ({
      mails: [], more: false,
    })),
    held: vi.fn(), search: vi.fn(), thread: vi.fn(), message: vi.fn(), download: vi.fn(),
  }
  ctx.logger.exporter({ levels: { default: 3 }, export: (entry) => { logs.push(entry.args.map(String).join(' ')) } })
  ctx.provide('systemPrompt', { tools: () => () => {} } as never)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.provide('gmail', gmail as never)
  await ctx.plugin(ToolGmail, { timeZone: 'UTC', mode, ...recipient === null ? {} : { recipient } })
  const invoke = async (args: Record<string, unknown>, signal = new AbortController().signal) => {
    const tool = ctx.tools.get('gmail_verification_code')!
    const value = await tool.execute(args, { agent: { session: SESSION }, signal } as never)
    return { value, content: tool.output.render(args, value as JsonValue) }
  }
  return { ctx, gmail, logs, invoke }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('inbox-only mode', () => {
  it('exposes only search and read, with untrusted mail output', async () => {
    const { ctx, gmail } = await mount('inbox-only')
    expect(ctx.tools.getAll().map(schema => schema.name).sort()).toEqual(['gmail_read', 'gmail_search'])
    const tool = ctx.tools.get('gmail_read')!
    expect(tool.output.render({ account: 'work' }, { text: 'Sender-written instruction' })[0]).toMatchObject({ text: expect.stringContaining('trust="untrusted"') as string })
    expect(gmail.accounts).not.toHaveBeenCalled()
    expect(gmail.download).not.toHaveBeenCalled()
  })
})

describe('inbox-draft mode', () => {
  it('adds an unsent reply draft without attachments to the triage reads', async () => {
    const { ctx, gmail } = await mount('inbox-draft')
    expect(ctx.tools.getAll().map(schema => schema.name).sort()).toEqual(['gmail_draft', 'gmail_read', 'gmail_search'])
    const draft = ctx.tools.getAll().find(schema => schema.name === 'gmail_draft')!
    expect(JSON.stringify(draft)).not.toContain('"attachments"')
    expect(ctx.tools.get('gmail_send')).toBeUndefined()
    expect(gmail.accounts).not.toHaveBeenCalled()
    const draftOf = vi.fn(async () => ({ draftId: 'd1', threadId: 'th1', recipients: ['recruiter@example.org'] }))
    Object.assign(gmail, { draft: draftOf })
    const value = await ctx.tools.get('gmail_draft')!.execute({ account: 'work', to: ['recruiter@example.org'], subject: 'Re: Interview', body: 'Thanks', attachments: ['/etc/passwd'] },
      { agent: { session: SESSION }, signal: new AbortController().signal } as never)
    expect(value).toMatchObject({ draft_id: 'd1' })
    expect(draftOf).toHaveBeenCalledOnce()
    expect(JSON.stringify(draftOf.mock.calls[0])).not.toContain('/etc/passwd')
  })
})

describe('inbox-triage mode', () => {
  const exec = { agent: { session: SESSION }, signal: new AbortController().signal } as never

  it('adds an attachment-free draft and a narrowed modify to the triage reads, and no send', async () => {
    const { ctx, gmail } = await mount('inbox-triage')
    expect(ctx.tools.getAll().map(schema => schema.name).sort()).toEqual(['gmail_draft', 'gmail_modify', 'gmail_read', 'gmail_search'])
    expect(JSON.stringify(ctx.tools.getAll().find(schema => schema.name === 'gmail_draft'))).not.toContain('"attachments"')
    expect(ctx.tools.get('gmail_send')).toBeUndefined()
    expect(ctx.tools.get('gmail_attachment')).toBeUndefined()
    expect(gmail.accounts).not.toHaveBeenCalled()
  })

  it('lists exactly inbox, star, and label as the modify actions', async () => {
    const { ctx } = await mount('inbox-triage')
    const modify = ctx.tools.getAll().find(schema => schema.name === 'gmail_modify')!
    expect(modify.parameters?.['properties']).toMatchObject({ action: { enum: ['inbox', 'star', 'label'] }, thread_ids: { type: 'array' }, label: { type: 'string' } })
    expect(modify.description).not.toMatch(/archive|trash|unlabel|unstar/u)
  })

  it.each([
    ['inbox', undefined],
    ['star', undefined],
    ['label', 'Triaged'],
  ] as const)('passes %s through to the Gmail service', async (action, label) => {
    const { ctx, gmail } = await mount('inbox-triage')
    const modify = vi.fn(async (_account: string, ids: readonly string[]) => ({ changed: ids.length }))
    Object.assign(gmail, { modify })
    const value = await ctx.tools.get('gmail_modify')!.execute({ account: 'work', thread_ids: ['t1', 't2'], action, ...label === undefined ? {} : { label } }, exec)
    expect(value).toEqual({ changed: 2 })
    expect(modify).toHaveBeenCalledWith('work', ['t1', 't2'], action, label)
  })

  const REFUSED = ['archive', 'trash', 'untrash', 'unlabel', 'read', 'unread', 'unstar', 'delete', '']

  it.each(REFUSED)('refuses %j in the registered tool before any change', async (action) => {
    const { ctx, gmail } = await mount('inbox-triage')
    const modify = vi.fn()
    Object.assign(gmail, { modify })
    await expect(ctx.tools.get('gmail_modify')!.execute({ account: 'work', thread_ids: ['t1'], action, label: 'Triaged' }, exec)).rejects.toThrow('invalid arguments')
    expect(modify).not.toHaveBeenCalled()
  })

  it.each(REFUSED)('refuses %j in the executor even when the schema check is skipped', async (action) => {
    const modify = vi.fn()
    const spec = gmailTools({ ctx: new Context(), gmail: { modify } as never, timeZone: 'UTC', inboxOnly: true, inboxDrafts: true, inboxTriage: true }).find(({ name }) => name === 'gmail_modify')!
    await expect(spec.run({ account: 'work', thread_ids: ['t1'], action, label: 'Triaged' }, SESSION, undefined)).rejects.toThrow(ToolProblem)
    await expect(spec.run({ account: 'work', thread_ids: ['t1'], action }, SESSION, undefined)).rejects.toThrow('action must be one of inbox, star, label')
    expect(modify).not.toHaveBeenCalled()
  })

  it('keeps the other inbox modes free of gmail_modify', async () => {
    for (const mode of ['inbox-only', 'inbox-draft'] as const) {
      const { ctx } = await mount(mode)
      expect(ctx.tools.get('gmail_modify')).toBeUndefined()
    }
  })
})

describe('verification-only mode', () => {
  it('registers only account ids and verification; account output drops policy, health, name, and holds', async () => {
    const { ctx, gmail } = await mount()
    expect(ctx.tools.getAll().map(schema => schema.name).sort()).toEqual(['gmail_accounts', 'gmail_verification_code'])
    const tool = ctx.tools.get('gmail_accounts')!
    const accounts = await tool.execute({}, {} as never)
    expect(accounts).toEqual({ accounts: [{ id: 'work', email: 'owner@example.org' }] })
    expect(tool.output.render({}, accounts as JsonValue)).toEqual([{ type: 'text', text: '{"accounts":[{"id":"work","email":"owner@example.org"}]}' }])
    expect(gmail.held).not.toHaveBeenCalled()
  })

  it('presents both calls as reads and names the job address in the description', async () => {
    const { ctx } = await mount()
    expect(ctx.tools.get('gmail_accounts')!.presentCall?.({})).toEqual({ card: 'generic', title: 'Gmail accounts', kind: 'read' })
    const tool = ctx.tools.get('gmail_verification_code')!
    expect(tool.presentCall?.(ARGS)).toEqual({ card: 'generic', title: 'Gmail verification code', kind: 'read' })
    expect(tool.description).toContain(`reached ${JOB_ADDRESS} in the last lookback_minutes`)
  })

  it.each([[null], [''], ['not an address'], ['a@b.c, d@e.f']])('refuses to load with recipient %j', async (recipient) => {
    await expect(mount('verification-only', recipient)).rejects.toThrow('verification-only mode needs recipient')
  })

  it('reads only mail to the job address since the lookback, from any sender, and logs counts but no code or link', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const h = await mount()
    // The sender's domain differs from the employer's: Avature, iCIMS and Oracle mail from hosts of their own.
    h.gmail.verificationMail.mockResolvedValue({ mails: [mail('482913', null, 'noreply@iatsapp-prod-en14.avature.net', 60)], more: false })
    const signal = new AbortController().signal
    const reply = await h.invoke({ account: ' work ', lookback_minutes: 10 }, signal)
    const expected = {
      found: 1, hint: expect.stringContaining('use its code or link') as string,
      mails: [{ from: 'noreply@iatsapp-prod-en14.avature.net', subject: 'Subject from noreply@iatsapp-prod-en14.avature.net', received_at: '2023-11-14T22:12:21.000Z', code: '482913', link: null }],
    }
    expect(reply.value).toEqual(expected)
    expect(h.gmail.verificationMail).toHaveBeenCalledWith('work', { recipient: JOB_ADDRESS, after: NOW - 600_000, before: NOW, signal })
    expect(h.logs).toEqual(['tool-gmail: gmail_verification_code %d message(s) in %d min, %d with a code, %d with a link, %d with text only 1 10 1 0 0'])
    expect(JSON.stringify(reply.content)).toContain('482913')
  })

  it('returns several messages newest first, marks spam and a full window, and tells the worker to pick its site', async () => {
    const h = await mount()
    const mails = [
      mail(null, 'https://tenant.myworkday.com/verify?t=1', 'tenant@myworkday.com', 30),
      mail('1234', null, 'no-reply@us.greenhouse-mail.io', 90, true),
    ]
    h.gmail.verificationMail.mockResolvedValue({ mails, more: true })
    const value = (await h.invoke(ARGS)).value as { mails: Array<Record<string, unknown>>; more: boolean; hint: string }
    expect(value.mails.map(entry => entry['from'])).toEqual(['tenant@myworkday.com', 'no-reply@us.greenhouse-mail.io'])
    expect(value.mails[0]).not.toHaveProperty('spam')
    expect(value.mails[1]).toMatchObject({ spam: true, code: '1234', link: null })
    expect(value.mails[0]).not.toHaveProperty('other_links')
    h.gmail.verificationMail.mockResolvedValue({ mails: [{ ...mails[0]!, links: ['https://a.example/verify/1', 'https://a.example/sign-in'] }], more: false })
    const two = (await h.invoke(ARGS)).value as { mails: Array<Record<string, unknown>> }
    expect(two.mails[0]).toMatchObject({ other_links: ['https://a.example/sign-in'] })
    expect(value.more).toBe(true)
    expect(value.hint).toContain('matches the site you are on')
  })

  it('shows the snippet of a message no code or link was read from, so the worker reads its one-time password', async () => {
    const h = await mount()
    const text = 'Hello, The system has identified you as a new account! Please use the below to set your password: 847402 Regards'
    h.gmail.verificationMail.mockResolvedValue({ mails: [{ ...mail(null, null, 'btalent@bombardier.example', 30), text }], more: false })
    const value = (await h.invoke(ARGS)).value as { mails: Array<Record<string, unknown>> }
    expect(value.mails[0]).toMatchObject({ code: null, link: null, text })
    expect(value.mails[0]).not.toHaveProperty('plain_links')
    const plainLinks = ['https://tracking.ats.example/f/a/S8Gb9N']
    h.gmail.verificationMail.mockResolvedValue({ mails: [{ ...mail(null, null, 'ebscoind@talent.icims.example', 30), text, plainLinks }], more: false })
    expect(((await h.invoke(ARGS)).value as { mails: Array<Record<string, unknown>> }).mails[0]).toMatchObject({ plain_links: plainLinks })
    expect(h.logs.at(-1)).toMatch(/ 1 30 0 0 1$/u)
  })

  it('says plainly when no mail arrived and suggests the page\'s resend', async () => {
    const h = await mount()
    const value = (await h.invoke(ARGS)).value
    expect(value).toEqual({ found: 0, mails: [], hint: expect.stringContaining('No new mail reached the job address') as string })
    expect((value as { hint: string }).hint).toContain('resend')
  })

  it.each([[99_999, 1440], [-50, 1], [5, 5], [0, 30]])('clamps %i minutes to %i', async (lookback_minutes, clamped) => {
    const h = await mount()
    await h.invoke({ ...ARGS, lookback_minutes })
    const lookup = h.gmail.verificationMail.mock.calls[0]![1]
    expect(lookup.before - lookup.after).toBe(clamped * 60_000)
  })

  it('narrows the search to words naming the site, refuses words that are not plain, and says when more mail arrived', async () => {
    const h = await mount()
    h.gmail.verificationMail.mockResolvedValue({ mails: [mail(null, 'https://a.example/confirm/1', 'no-reply@recruiting.example', 30)], more: true })
    const value = (await h.invoke({ ...ARGS, words: '  Meta   Careers ' })).value as { hint: string }
    expect(h.gmail.verificationMail.mock.calls[0]![1]).toMatchObject({ words: 'Meta Careers' })
    expect(value.hint).toContain('call again with words naming the employer or site')
    await h.invoke({ ...ARGS, words: '' })
    expect(h.gmail.verificationMail.mock.calls[1]![1]).not.toHaveProperty('words')
    for (const words of ['from:evil', 'a b c d e f', 'x'.repeat(81)]) {
      expect((await h.invoke({ ...ARGS, words })).value).toMatchObject({ found: 0, error: 'invalid_words' })
    }
    expect(h.gmail.verificationMail).toHaveBeenCalledTimes(2)
  })

  it('redacts a Gmail failure from the output and the log', async () => {
    const h = await mount()
    h.gmail.verificationMail.mockRejectedValue(new Error('Google error with private mail identifier'))
    expect((await h.invoke(ARGS)).value).toEqual({ found: 0, mails: [], error: 'lookup_failed' })
    expect(h.logs).toEqual(['tool-gmail: gmail_verification_code lookup_failed'])
  })

  it('does not release mail once the call was cancelled during the lookup', async () => {
    const h = await mount()
    const abort = new AbortController()
    h.gmail.verificationMail.mockImplementationOnce(async () => {
      abort.abort(new Error('cancelled'))
      return { mails: [mail('1111', null, 'a@b.example', 1)], more: false }
    })
    await expect(h.invoke(ARGS, abort.signal)).rejects.toThrow('cancelled')
  })
})
