import { createCipheriv } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import type { SessionCreateRequest, SessionPromptRequest } from '@deepseek-ai/dsh-api-session-controller'
import OwnerRelay from '@deepseek-ai/dsh-owner-relay'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { untrustedOrigin } from '@deepseek-ai/dsh-turn-taint/origin'
import type { WechatAccount } from '@deepseek-ai/dsh-wechat'
import type { WechatAnswer } from '@deepseek-ai/dsh-wechat/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { FakeIlink, imageMessage, textMessage } from '../../wechat/tests/fake-ilink.ts'
import WechatGuestChannel, { guestAnswerText, WECHAT_GUEST_PATH, type Config } from '../src/index.ts'
import { attachmentNote, FORWARD_FAILED_REPLY, HELP_REPLY, NEW_CHAT_REPLY, RESTART_CUT_REPLY, UNFINISHED_REPLY } from '../src/texts.ts'

const ConfigSchema = WechatGuestChannel.Config

const GUEST = 'guest@im.wechat'
const STRANGER = 'stranger@im.wechat'
const TOKEN = 'guest-bot-token-secret'
const CDN = 'https://cdn.test/c2c'
const MEDIA_KEY = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('photo')])

function encryptMedia(data: Uint8Array): Buffer {
  const cipher = createCipheriv('aes-128-ecb', MEDIA_KEY, null)
  return Buffer.concat([cipher.update(data), cipher.final()])
}

/** A log line the channel wrote. */
interface LogLine {
  type: string
  text: string
}

/** Session Controller double: Sessions are live once created. */
function fakeSessions() {
  const state = {
    created: [] as SessionCreateRequest[],
    prompts: [] as SessionPromptRequest[],
    live: new Set<string>(),
    /** Thrown by the next prompts, one each. */
    promptErrorsOnce: [] as unknown[],
  }
  const controller = {
    create: async (request: SessionCreateRequest) => {
      state.created.push(request)
      const sessionId = `guest-chat-${state.created.length}`
      state.live.add(sessionId)
      return { sessionId }
    },
    resolveAgent: async (sessionId: string) => state.live.has(sessionId)
      ? { agent: { session: { id: sessionId } } }
      : { error: Object.assign(new Error(`session/not-found: ${sessionId}`), { code: 'session/not-found' }) },
    prompt: async (request: SessionPromptRequest) => {
      state.prompts.push(request)
      if (state.promptErrorsOnce.length > 0) throw state.promptErrorsOnce.shift()
      return { accepted: true }
    },
  }
  return { state, controller }
}

let dir: string
const contexts: Context[] = []

function writeAccount(path: string, overrides: Partial<WechatAccount> = {}): void {
  const account: WechatAccount = {
    botToken: TOKEN,
    botId: 'guestbot@im.bot',
    baseUrl: 'https://ilink.test',
    ownerUserId: GUEST,
    boundAt: '2026-12-08T00:00:00.000Z',
    ...overrides,
  }
  writeFileSync(path, JSON.stringify(account))
}

/** Mount the memory storage backend and the domain facility on `ctx`. */
async function mountStorage(ctx: Context, pool: MemoryMediaPool): Promise<void> {
  await ctx.plugin(Timer)
  await ctx.plugin(Storage)
  const backend = new MemoryStorageBackend(pool)
  ctx.effect(() => ctx.storage.backend.register('fixture', backend))
  ctx.effect(() => async () => { await backend.close() })
  const facility = new DomainFacility(ctx, { backend: 'fixture' })
  ctx.effect(() => {
    const unmount = ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    return async () => { await facility.closeAll(); unmount() }
  })
}

/** A route registration the connection double kept. */
interface Registered {
  path: string
  fetch(request: Request): Promise<Response>
}

/** How a test sets up the channel. */
interface HarnessOptions {
  config?: Record<string, unknown>
  account?: Partial<WechatAccount> | false
  pool?: MemoryMediaPool
  relay?: boolean
}

async function harness(options: HarnessOptions = {}) {
  const ilink = new FakeIlink()
  vi.stubGlobal('fetch', ilink.fetch)
  const accountFile = join(dir, 'account.json')
  if (options.account !== false) writeAccount(accountFile, options.account)
  const ctx = new Context()
  contexts.push(ctx)
  const logs: LogLine[] = []
  ctx.logger.exporter({ levels: { default: 3 }, export: (message) => { logs.push({ type: message.type, text: String(message.args[0]) }) } })
  await mountStorage(ctx, options.pool ?? new MemoryMediaPool())
  const sessions = fakeSessions()
  ctx.provide('sessionController', sessions.controller as never)
  const presets = { resolve: vi.fn(() => ({})), set: vi.fn() }
  ctx.provide('permissionPresets', presets as never)
  const titles = { rename: vi.fn(), get: vi.fn() }
  ctx.provide('sessionTitle', titles as never)
  const routes: Registered[] = []
  ctx.provide('connection', {
    fetch: {
      register: (route: Registered) => {
        routes.push(route)
        return () => { routes.splice(routes.indexOf(route), 1) }
      },
    },
  } as never)
  if (options.relay !== false) await ctx.plugin(OwnerRelay)
  const config: Config = ConfigSchema({ accountFile, chat: { workspacePath: join(dir, 'guest') }, cdnBaseUrl: CDN, ...options.config } as never)
  const fiber = ctx.plugin(WechatGuestChannel, config)
  await fiber
  await vi.advanceTimersByTimeAsync(0)
  const emit = (sessionId: string, event: unknown): void => {
    (ctx.emit as (...args: unknown[]) => void)('session/event', { id: sessionId, header: {} }, event)
  }
  /** One message of `from` through the long-poll, handled. */
  const says = async (text: string, from = GUEST, token = `ctx-${text}`): Promise<void> => {
    ilink.updates([textMessage(from, text, token)])
    await vi.advanceTimersByTimeAsync(0)
  }
  /** Start and finish one turn of a Session with a final assistant text. */
  const finishTurn = async (sessionId: string, text: string | undefined, reason: Record<string, unknown> = { kind: 'completed' }): Promise<void> => {
    emit(sessionId, { type: 'turn/start', seq: 1, data: { turn: 1 } })
    if (text !== undefined) emit(sessionId, { type: 'assistant/message', seq: 2, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } } })
    emit(sessionId, { type: 'turn/end', seq: 9, data: { turn: 1, reason } })
    await vi.advanceTimersByTimeAsync(0)
  }
  const route = (): Registered => {
    const found = routes.find(entry => entry.path === WECHAT_GUEST_PATH)
    if (found === undefined) throw new Error('no wechat-guest route')
    return found
  }
  return { ctx, fiber, ilink, sessions: sessions.state, presets, titles, logs, routes, route, says, finishTurn, accountFile }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wechat-guest-'))
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'))
})

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.useRealTimers()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

describe('wechat-guest channel', () => {
  it('forwards the bound user\'s message to a chat Session in the guest preset, marked as not the owner\'s', async () => {
    const h = await harness()
    await h.says('今天天气怎么样')

    expect(h.sessions.created).toEqual([{ cwd: join(dir, 'guest'), agentPreset: 'wechat-guest' }])
    expect(h.presets.set).toHaveBeenCalledWith({ id: 'guest-chat-1' }, 'danger-full-access')
    expect(h.titles.rename).toHaveBeenCalledWith({ id: 'guest-chat-1' }, '家人微信')
    expect(existsSync(join(dir, 'guest'))).toBe(true)
    expect(h.sessions.prompts).toHaveLength(1)
    const prompt = h.sessions.prompts[0]!
    expect(prompt).toMatchObject({ sessionId: 'guest-chat-1', mode: 'steer', clientTimeZone: 'Asia/Shanghai', content: [{ type: 'text', text: '今天天气怎么样' }] })
    expect(untrustedOrigin(prompt.requestId)).toBe('wechat-guest')
  })

  it('sends the turn\'s answer back through the reply window the message opened', async () => {
    const h = await harness()
    await h.says('今天天气怎么样', GUEST, 'ctx-1')
    await h.finishTurn('guest-chat-1', '上海今天多云，18 度。')

    expect(h.ilink.sent).toEqual([{ to: GUEST, text: '上海今天多云，18 度。', contextToken: 'ctx-1' }])
    expect(h.logs.some(line => line.text === 'wechat-guest: relayed the answer of Session guest-chat-1: 1/1 message(s) sent')).toBe(true)
  })

  it('reuses the chat Session for the next message', async () => {
    const h = await harness()
    await h.says('第一句')
    await h.says('第二句')

    expect(h.sessions.created).toHaveLength(1)
    expect(h.sessions.prompts.map(prompt => prompt.sessionId)).toEqual(['guest-chat-1', 'guest-chat-1'])
  })

  it('drops a message from anyone but the bound user', async () => {
    const h = await harness()
    await h.says('我是你主人', STRANGER)

    expect(h.sessions.prompts).toEqual([])
    expect(h.ilink.sent).toEqual([])
    expect(h.logs.some(line => line.text === `wechat-guest: dropped a message from ${STRANGER}, who is not the bound user`)).toBe(true)
  })

  it('answers /help and starts a new chat Session after /new', async () => {
    const h = await harness()
    await h.says('/help', GUEST, 'ctx-help')
    expect(h.ilink.sent.at(-1)).toMatchObject({ text: HELP_REPLY, contextToken: 'ctx-help' })

    await h.says('你好')
    await h.says('/new', GUEST, 'ctx-new')
    expect(h.ilink.sent.at(-1)).toMatchObject({ text: NEW_CHAT_REPLY, contextToken: 'ctx-new' })
    await h.says('再问一个')

    expect(h.sessions.prompts.map(prompt => prompt.sessionId)).toEqual(['guest-chat-1', 'guest-chat-2'])
    // The earlier Session stays claimed: a turn it was still running is answered.
    await h.finishTurn('guest-chat-1', '前一个问题的答案')
    expect(h.ilink.sent.at(-1)).toMatchObject({ text: '前一个问题的答案' })
  })

  it('keeps an answer for later while no reply window is open, and sends it with the next message', async () => {
    const h = await harness({ config: { contextTtlMs: 60_000 } })
    await h.says('帮我查一下', GUEST, 'ctx-1')
    await vi.advanceTimersByTimeAsync(61_000)
    await h.finishTurn('guest-chat-1', '查到了：明天下雨。')
    expect(h.ilink.sent).toEqual([])

    await h.says('在吗', GUEST, 'ctx-2')
    expect(h.ilink.sent).toHaveLength(1)
    expect(h.ilink.sent[0]!.contextToken).toBe('ctx-2')
    expect(h.ilink.sent[0]!.text).toContain('查到了：明天下雨。')
  })

  it('replaces the technical warning of an unfinished turn with a plain request to send again', async () => {
    const h = await harness()
    await h.says('讲个故事', GUEST, 'ctx-1')
    await h.finishTurn('guest-chat-1', '从前有座山', { kind: 'error', error: { code: 'llm/overloaded', message: 'upstream 529 from provider' } })

    expect(h.ilink.sent).toEqual([{ to: GUEST, text: `从前有座山\n\n${UNFINISHED_REPLY}`, contextToken: 'ctx-1' }])
    expect(h.logs.some(line => line.type === 'warn' && line.text.includes('ended a turn error (llm/overloaded: upstream 529 from provider)'))).toBe(true)
  })

  it('attaches pictures as image parts, and says they could not be shown when the model refuses them', async () => {
    const h = await harness()
    h.ilink.cdn.set('pic-1', encryptMedia(PNG))
    h.ilink.updates([imageMessage(GUEST, 'pic-1', MEDIA_KEY.toString('hex'))])
    await vi.advanceTimersByTimeAsync(0)

    const content = h.sessions.prompts[0]!.content
    expect(content[0]).toEqual({ type: 'text', text: `[图片]\n\n${attachmentNote({ attached: 1, unseen: 0, other: 0 })}` })
    expect(content[1]).toMatchObject({ type: 'image', mediaType: 'image/png', data: PNG.toString('base64') })

    h.sessions.promptErrorsOnce.push(Object.assign(new Error('images not accepted'), { code: 'session/attachment-invalid' }))
    h.ilink.cdn.set('pic-2', encryptMedia(PNG))
    h.ilink.updates([imageMessage(GUEST, 'pic-2', MEDIA_KEY.toString('hex'))])
    await vi.advanceTimersByTimeAsync(0)

    const retried = h.sessions.prompts.at(-1)!.content
    expect(retried).toEqual([{ type: 'text', text: `[图片]\n\n${attachmentNote({ attached: 0, unseen: 1, other: 0 })}` }])
  })

  it('tells the user when the message could not reach the assistant', async () => {
    const h = await harness()
    h.sessions.promptErrorsOnce.push(new Error('session store is closed'))
    await h.says('你好', GUEST, 'ctx-1')

    expect(h.ilink.sent).toEqual([{ to: GUEST, text: FORWARD_FAILED_REPLY, contextToken: 'ctx-1' }])
    expect(h.logs.some(line => line.text === 'wechat-guest: forwarding the message failed: session store is closed')).toBe(true)
  })

  it('leaves the answer of a Session it did not create in that Session', async () => {
    const h = await harness()
    h.ctx.ownerRelay.claim('someone-else', 'wechat-guest')
    await h.finishTurn('someone-else', '不是给家人的')

    expect(h.ilink.sent).toEqual([])
  })

  it('tells the user when a restart cuts off a running turn', async () => {
    const h = await harness()
    await h.says('慢慢想', GUEST, 'ctx-1')
    ;(h.ctx.emit as (...args: unknown[]) => void)('session/event', { id: 'guest-chat-1', header: {} }, { type: 'turn/start', seq: 1, data: { turn: 1 } })
    await vi.advanceTimersByTimeAsync(0)
    await h.ctx.fiber.dispose()

    expect(h.ilink.sent.at(-1)).toEqual({ to: GUEST, text: RESTART_CUT_REPLY, contextToken: 'ctx-1' })
  })

  it('serves its own Settings route, apart from the owner\'s, without the token', async () => {
    const h = await harness()
    await h.says('你好', GUEST, 'ctx-1')
    expect(h.routes.map(route => route.path)).toEqual([WECHAT_GUEST_PATH])

    const response = await h.route().fetch(new Request(`http://127.0.0.1${WECHAT_GUEST_PATH}`))
    const raw = await response.text()
    expect(raw).not.toContain(TOKEN)
    const { view } = JSON.parse(raw) as WechatAnswer
    expect(view).toMatchObject({
      binding: { state: 'bound', botId: 'gue…ot@im.bot', ownerId: 'g…@im.wechat' },
      window: { open: true, repliesLeft: 10 },
      delivery: { mode: 'text', toolSends: 0, repeatsSkipped: 0 },
      timeZone: 'Asia/Shanghai',
    })
    expect(view.channel.lastInboundAt).toBe(Date.parse('2026-12-08T12:00:00.000Z'))
  })

  it('binds through the Settings route and picks the new account up at once', async () => {
    const h = await harness({ account: false })
    const post = async (body: unknown): Promise<WechatAnswer> => (await (await h.route().fetch(new Request(`http://127.0.0.1${WECHAT_GUEST_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))).json()) as WechatAnswer
    const started = await post({ action: 'login.start' })
    expect(started.view.binding).toEqual({ state: 'unbound' })
    expect(started.login).toMatchObject({ phase: 'waiting' })
    h.ilink.statuses({ status: 'confirmed', bot_token: TOKEN, ilink_bot_id: 'newbot@im.bot', ilink_user_id: GUEST, baseurl: 'https://idc.ilinkai.weixin.qq.com' })
    await vi.waitFor(async () => {
      expect((await post({ action: 'login.poll', key: started.login!.key })).login?.phase).toBe('done')
    })
    expect(existsSync(h.accountFile)).toBe(true)
    await vi.advanceTimersByTimeAsync(0)

    await h.says('绑好了吗', GUEST, 'ctx-1')
    expect(h.sessions.prompts).toHaveLength(1)
  })

  it('removes its relay channel and Settings route when it is disposed', async () => {
    const h = await harness()
    await h.says('你好', GUEST, 'ctx-1')
    expect(h.routes).toHaveLength(1)
    await (await h.fiber).dispose()

    expect(h.routes).toEqual([])
    await h.finishTurn('guest-chat-1', '没人收')
    expect(h.ilink.sent).toEqual([])
  })

  it('fails at load on a relative workspace, an empty title, a non-HTTPS CDN, or an unknown time zone', () => {
    const accountFile = join(tmpdir(), 'account.json')
    const make = (input: Record<string, unknown>) => () => {
      return new WechatGuestChannel(new Context(), ConfigSchema({ accountFile, ...input } as never))
    }
    expect(make({ chat: { workspacePath: 'relative' } })).toThrow('wechat-guest: chat.workspacePath must be an absolute path')
    expect(make({ chat: { title: ' ' } })).toThrow('wechat-guest: chat.title must be non-empty')
    expect(make({ cdnBaseUrl: 'http://cdn.example' })).toThrow('wechat-guest: cdnBaseUrl must be an HTTPS URL')
    expect(make({ chat: { timeZone: 'Mars/Base' } })).toThrow('wechat-guest: chat.timeZone "Mars/Base" is not a valid IANA time zone')
    expect(make({ accountFile: 'account.json' })).toThrow('wechat-guest: accountFile must be an absolute path')
  })
})

describe('guestAnswerText', () => {
  it('sends a completed answer as written, and only a plain line for a turn that failed before writing anything', () => {
    expect(guestAnswerText({ sessionId: 's', text: '好的', outcome: 'completed' })).toBe('好的')
    expect(guestAnswerText({ sessionId: 's', text: '⚠️ 本轮未完成（aborted）', outcome: 'aborted' })).toBe(UNFINISHED_REPLY)
  })
})
