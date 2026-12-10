import { createCipheriv } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import type { SessionCreateRequest, SessionPromptRequest } from '@deepseek-ai/dsh-api-session-controller'
import OwnerRelay from '@deepseek-ai/dsh-owner-relay'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { untrustedOrigin } from '@deepseek-ai/dsh-turn-taint/origin'
import type { WechatAccount } from '@deepseek-ai/dsh-wechat/ilink'
import type { WechatAnswer } from '@deepseek-ai/dsh-wechat/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { FakeIlink, imageMessage, textMessage } from '../../wechat/tests/fake-ilink.ts'
import { guestAnswerText } from '../src/answer.ts'
import WechatGuestChannel, { type Config } from '../src/index.ts'
import { WECHAT_GUEST_PATH } from '../src/view.ts'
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
    /** Prompts wait for their abort signal. */
    holdPrompts: false,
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
    prompt: async (request: SessionPromptRequest, signal: AbortSignal) => {
      state.prompts.push(request)
      if (state.promptErrorsOnce.length > 0) throw state.promptErrorsOnce.shift()
      if (state.holdPrompts) {
        await new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('prompt aborted')) }) })
      }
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
  /** A `ctx.eventBus` double; omitted means the bus is not mounted. */
  bus?: unknown
  /** Leave `accountFile` unset, so the channel derives it from DSH_HOME (the test's directory). */
  defaultAccountFile?: boolean
}

async function harness(options: HarnessOptions = {}) {
  const ilink = new FakeIlink()
  vi.stubGlobal('fetch', ilink.fetch)
  const accountFile = options.defaultAccountFile === true ? join(dir, 'wechat-guest', 'account.json') : join(dir, 'account.json')
  if (options.defaultAccountFile === true) {
    vi.stubEnv('DSH_HOME', dir)
    mkdirSync(join(dir, 'wechat-guest'))
  }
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
  if (options.bus !== undefined) ctx.provide('eventBus', options.bus as never)
  if (options.relay !== false) await ctx.plugin(OwnerRelay)
  const config: Config = ConfigSchema({
    ...options.defaultAccountFile === true ? {} : { accountFile }, chat: { workspacePath: join(dir, 'guest') }, cdnBaseUrl: CDN, ...options.config,
  } as never)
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
  vi.unstubAllEnvs()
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

  it('starts a new chat Session when the stored one is gone', async () => {
    const h = await harness()
    await h.says('第一句')
    h.sessions.live.delete('guest-chat-1')
    await h.says('第二句')

    expect(h.sessions.prompts.map(prompt => prompt.sessionId)).toEqual(['guest-chat-1', 'guest-chat-2'])
    expect(h.logs.some(line => line.text === 'wechat-guest: chat Session guest-chat-1 is unavailable (session/not-found); starting a new one')).toBe(true)
  })

  it('answers /new before any chat Session exists', async () => {
    const h = await harness()
    await h.says('/new', GUEST, 'ctx-new')

    expect(h.ilink.sent).toEqual([{ to: GUEST, text: NEW_CHAT_REPLY, contextToken: 'ctx-new' }])
    expect(h.sessions.created).toEqual([])
  })

  describe('when the bound user changes', () => {
    const MOTHER = 'mother@im.wechat'
    /** Replace the account file as an unbind and a new scan would, and have the channel read it. */
    const rebind = async (h: Awaited<ReturnType<typeof harness>>, account: Partial<WechatAccount>): Promise<void> => {
      writeAccount(h.accountFile, account)
      h.ctx.wechatGuest.reloadAccount('test rebind')
      await vi.advanceTimersByTimeAsync(0)
    }

    it('never delivers the previous user\'s queued answer to the user bound next', async () => {
      const h = await harness({ config: { contextTtlMs: 60_000 } })
      await h.says('帮我查一下', GUEST, 'ctx-1')
      await h.finishTurn('guest-chat-1', '第一条答案。')
      expect(h.ilink.sent).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(61_000)
      await h.finishTurn('guest-chat-1', '这是给第一位的答案。')
      expect(h.ilink.sent).toHaveLength(1)
      expect(h.ctx.wechatGuest.status().outbox.count).toBe(1)

      await rebind(h, { botId: 'motherbot@im.bot', ownerUserId: MOTHER })
      await h.says('你好', MOTHER, 'ctx-m1')

      expect(h.ilink.sent.map(sent => sent.text).join('\n')).not.toContain('这是给第一位的答案。')
      expect(h.ilink.sent).toHaveLength(1)
      expect(h.ctx.wechatGuest.status().outbox.count).toBe(0)
      expect(h.sessions.created).toHaveLength(2)
      expect(h.sessions.prompts.at(-1)?.sessionId).toBe('guest-chat-2')
      expect(h.logs.some(line => line.text.includes('the bound user changed; forgot 1 chat Session(s) of the previous user and 1 queued text(s)'))).toBe(true)
    })

    it('leaves the answer of the previous user\'s still-running turn in its Session', async () => {
      const h = await harness()
      await h.says('讲个长故事', GUEST, 'ctx-1')
      await rebind(h, { botId: 'motherbot@im.bot', ownerUserId: MOTHER })

      await h.finishTurn('guest-chat-1', '故事讲完了。')
      expect(h.ilink.sent).toEqual([])
      expect(h.ctx.wechatGuest.status().outbox.count).toBe(0)
      expect(h.logs.some(line => line.text.includes('belongs to a previously bound user') || line.text.includes('is not a guest chat'))).toBe(true)

      await h.says('你好', MOTHER, 'ctx-m1')
      expect(h.ilink.sent.map(sent => sent.text).join('\n')).not.toContain('故事讲完了。')
    })

    it('forgets the previous user once, whichever of their answer and the new user\'s message comes first', async () => {
      const h = await harness()
      await h.says('讲个长故事', GUEST, 'ctx-1')
      await rebind(h, { botId: 'motherbot@im.bot', ownerUserId: MOTHER })

      h.ilink.updates([textMessage(MOTHER, '你好', 'ctx-m1')])
      await h.finishTurn('guest-chat-1', '故事讲完了。')
      expect(h.ilink.sent.map(sent => sent.text).join('\n')).not.toContain('故事讲完了。')
      expect(h.logs.filter(line => line.text.includes('the bound user changed'))).toHaveLength(1)
    })

    it('keeps the Sessions and queued answers of a user who scans again with a new bot', async () => {
      const h = await harness({ config: { contextTtlMs: 60_000 } })
      await h.says('帮我查一下', GUEST, 'ctx-1')
      await vi.advanceTimersByTimeAsync(61_000)
      await h.finishTurn('guest-chat-1', '查到了：明天下雨。')

      await rebind(h, { botId: 'newbot@im.bot' })
      await h.says('在吗', GUEST, 'ctx-2')

      expect(h.ilink.sent.map(sent => sent.text).join('\n')).toContain('查到了：明天下雨。')
      expect(h.sessions.created).toHaveLength(1)
      expect(h.sessions.prompts.at(-1)?.sessionId).toBe('guest-chat-1')
      expect(h.logs.some(line => line.text.includes('the bound user changed'))).toBe(false)
    })

    it('queues the answer of a turn that ends while nobody is bound, for the same user to scan again', async () => {
      const h = await harness()
      await h.says('讲个长故事', GUEST, 'ctx-1')
      rmSync(h.accountFile)
      h.ctx.wechatGuest.reloadAccount('test unbind')
      await vi.advanceTimersByTimeAsync(0)

      await h.finishTurn('guest-chat-1', '故事讲完了。')
      expect(h.ilink.sent).toEqual([])
      expect(h.ctx.wechatGuest.status().outbox.count).toBe(1)

      await rebind(h, { botId: 'newbot@im.bot' })
      await h.says('在吗', GUEST, 'ctx-2')
      expect(h.ilink.sent.map(sent => sent.text).join('\n')).toContain('故事讲完了。')
    })
  })

  it('remembers at most 50 chat Sessions and releases the oldest one\'s claim', async () => {
    const h = await harness()
    const release = vi.spyOn(h.ctx.ownerRelay, 'release')
    for (let n = 0; n < 51; n += 1) {
      await h.says(`问题 ${n}`)
      await h.says('/new')
    }

    expect(h.sessions.created).toHaveLength(51)
    expect(release).toHaveBeenCalledWith('guest-chat-1')
    expect(release).toHaveBeenCalledTimes(1)
    await h.finishTurn('guest-chat-1', '太旧了')
    expect(h.ilink.sent.map(sent => sent.text)).not.toContain('太旧了')
  })

  it('protects only the current chat Session from the event bus\'s archive sweep', async () => {
    const claims = new Map<string, (session: { id: string }) => boolean>()
    const bus = {
      protectSessions: (label: string, check: (session: { id: string }) => boolean) => {
        claims.set(label, check)
        return () => { claims.delete(label) }
      },
    }
    const h = await harness({ bus })
    await h.says('你好')
    await h.says('/new')
    await h.says('再来')

    const protects = claims.get('wechat-guest')!
    expect(protects({ id: 'guest-chat-2' })).toBe(true)
    expect(protects({ id: 'guest-chat-1' })).toBe(false)
    await h.ctx.fiber.dispose()
    expect(claims.size).toBe(0)
  })

  it('ignores a message that is not the user\'s own, and one with nothing it can read', async () => {
    const h = await harness()
    h.ilink.updates([
      { ...textMessage(GUEST, 'bot echo'), message_type: 2 },
      { from_user_id: GUEST, context_token: 'ctx-x', item_list: [{ type: 1, text_item: { text: '没有类型' } }] },
      { message_type: 1, context_token: 'ctx-y', item_list: [{ type: 1, text_item: { text: '没有发送者' } }] },
      { from_user_id: GUEST, message_type: 1, context_token: 'ctx-z', item_list: [{ type: 99 }] },
    ])
    await vi.advanceTimersByTimeAsync(0)

    expect(h.sessions.prompts).toEqual([])
    expect(h.ilink.sent).toEqual([])
    expect(h.logs.some(line => line.text === 'wechat-guest: ignored a message of type 2')).toBe(true)
    expect(h.logs.some(line => line.text === 'wechat-guest: ignored a message of type unknown')).toBe(true)
    expect(h.logs.some(line => line.text === 'wechat-guest: dropped a message from an unknown user, who is not the bound user')).toBe(true)
  })

  it('keeps the answer for later when a message carries no reply token', async () => {
    const h = await harness()
    h.ilink.updates([{ from_user_id: GUEST, message_type: 1, item_list: [{ type: 1, text_item: { text: '你好' } }] }])
    await vi.advanceTimersByTimeAsync(0)
    await h.finishTurn('guest-chat-1', '你好呀')

    expect(h.ilink.sent).toEqual([])
    expect(h.logs.some(line => line.type === 'warn' && line.text === 'wechat-guest: message carries no context_token; replies wait in the outbox')).toBe(true)
    expect(h.logs.some(line => line.text.startsWith('wechat-guest: relayed the answer of Session guest-chat-1: 0/1 message(s) sent; 1 queued ('))).toBe(true)
  })

  it('reads back the text of a quoted answer, which WeChat delivers without it', async () => {
    const h = await harness()
    await h.says('明天几度', GUEST, 'ctx-1')
    await h.finishTurn('guest-chat-1', '明天 12 度。')
    const quoted = { type: 1, text_item: { text: '要穿外套吗' }, ref_msg: { message_item: { type: 1, create_time_ms: Date.now() } } }
    h.ilink.updates([{ from_user_id: GUEST, message_type: 1, context_token: 'ctx-2', item_list: [quoted] }])
    await vi.advanceTimersByTimeAsync(0)

    expect(h.sessions.prompts.at(-1)!.content[0]).toEqual({ type: 'text', text: '[引用] 明天 12 度。\n要穿外套吗' })
  })

  it('names files and videos without fetching them, and tells the model which pictures it could not get', async () => {
    const h = await harness()
    h.ilink.cdn.set('not-a-picture', encryptMedia(Buffer.from('plain bytes')))
    const key = MEDIA_KEY.toString('hex')
    h.ilink.updates([{
      from_user_id: GUEST, message_type: 1, context_token: 'ctx-1', item_list: [
        { type: 2, image_item: { aeskey: key, media: { encrypt_query_param: 'not-a-picture' } } },
        { type: 2, image_item: { aeskey: key, media: { encrypt_query_param: 'missing' } } },
        { type: 4, file_item: { file_name: '体检报告.pdf', media: { encrypt_query_param: 'file-1' } } },
        { type: 5, video_item: { media: { encrypt_query_param: 'video-1' } } },
      ],
    }])
    await vi.advanceTimersByTimeAsync(0)

    expect(h.sessions.prompts[0]!.content).toEqual([{
      type: 'text',
      text: `[图片]\n[图片]\n[文件 体检报告.pdf]\n[视频]\n\n${attachmentNote({ attached: 0, unseen: 2, other: 2 })}`,
    }])
    expect(h.ilink.requestsTo('cdn/download').map(request => request.query['encrypted_query_param'])).toEqual(['not-a-picture', 'missing'])
    expect(h.logs.some(line => line.text === 'wechat-guest: a picture of type application/octet-stream cannot go to the model')).toBe(true)
    expect(h.logs.some(line => line.type === 'warn' && line.text.startsWith('wechat-guest: could not receive a picture: '))).toBe(true)
  })

  it('says nothing about a message the shutdown cut off', async () => {
    const h = await harness()
    h.sessions.holdPrompts = true
    await h.says('你好', GUEST, 'ctx-1')
    expect(h.sessions.prompts).toHaveLength(1)
    await h.ctx.fiber.dispose()

    expect(h.ilink.sent).toEqual([])
    expect(h.logs.some(line => line.text.startsWith('wechat-guest: forwarding the message failed'))).toBe(false)
  })

  it('warns that answers cannot come back without the owner relay', async () => {
    const h = await harness({ relay: false })
    await h.says('你好')

    expect(h.sessions.prompts).toHaveLength(1)
    expect(h.logs.some(line => line.type === 'warn' && line.text === 'wechat-guest: no ownerRelay is mounted, so the answer will not reach WeChat')).toBe(true)
  })

  it('reads the account from DSH_HOME when no account file is configured', async () => {
    const h = await harness({ defaultAccountFile: true })
    await h.says('你好')

    expect(h.sessions.prompts).toHaveLength(1)
  })

  it('answers without the typing line when WeChat gives no typing ticket', async () => {
    const h = await harness()
    h.ilink.reply('ilink/bot/getconfig', { body: { ret: 0 } })
    await h.says('你好', GUEST, 'ctx-1')
    await h.finishTurn('guest-chat-1', '你好呀')

    expect(h.ilink.sent).toEqual([{ to: GUEST, text: '你好呀', contextToken: 'ctx-1' }])
    expect(h.ilink.typing).toEqual([])
    expect(h.logs.some(line => line.type === 'warn' && line.text.startsWith('wechat-guest: typing unavailable: no typing ticket (the server gave no typing ticket)'))).toBe(true)
  })

  it('logs an unfinished turn without a failure reason and still asks to send again', async () => {
    const h = await harness()
    await h.says('讲完', GUEST, 'ctx-1')
    await h.finishTurn('guest-chat-1', '说到一半', { kind: 'max-tokens' })

    expect(h.ilink.sent).toEqual([{ to: GUEST, text: `说到一半\n\n${UNFINISHED_REPLY}`, contextToken: 'ctx-1' }])
    expect(h.logs.some(line => line.text === 'wechat-guest: chat Session guest-chat-1 ended a turn max-tokens; the guest is asked to send again')).toBe(true)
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

  it('keeps the text of an unfinished turn that carries no warning, and adds the request to send again', () => {
    expect(guestAnswerText({ sessionId: 's', text: '写到这里', outcome: 'interrupted' })).toBe(`写到这里\n\n${UNFINISHED_REPLY}`)
  })
})

describe('attachmentNote', () => {
  it('counts pictures in the plural and names files and videos once', () => {
    expect(attachmentNote({ attached: 0, unseen: 0, other: 0 })).toBe('')
    expect(attachmentNote({ attached: 2, unseen: 3, other: 2 })).toBe([
      '[The 2 pictures marked [图片] are attached.]',
      '[3 pictures marked [图片] could not be shown to you; say you cannot see them and ask what they show.]',
      '[You cannot open files or videos ([文件], [视频]); ask what is in them if it matters.]',
    ].join('\n'))
  })
})
