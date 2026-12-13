/** The DM channel alone: which answers go to the owner through bili-svc, and what falls back to WeChat. */
import type { OwnerNote } from '@deepseek-ai/dsh-event-bus'
import { describe, expect, it, vi } from 'vitest'
import { BILI_FALLBACK_LABEL, DmChannel, type DmOutcome } from '../src/dm.ts'

const SENT: DmOutcome = { status: 'sent', detail: 'sent' }

/** A host double whose replies wait until the test settles them. */
/** How the host double answers: its notifier, the share's bili-svc outcome, whether the share is current, and how a share is recorded. */
interface HostOptions {
  notifier?: false | ((note: OwnerNote) => Promise<void>)
  share?: DmOutcome
  current?: boolean
  settled?: () => Promise<void>
  scouted?: () => Promise<void>
}

function host(options: HostOptions = {}) {
  const pending: Array<(outcome: DmOutcome) => void> = []
  const notes: OwnerNote[] = []
  const send = options.notifier === undefined ? (note: OwnerNote) => { notes.push(note); return Promise.resolve() } : options.notifier
  const value = {
    replyOwner: vi.fn((_text: string) => new Promise<DmOutcome>((resolve) => { pending.push(resolve) })),
    shareOwner: vi.fn((_text: string) => Promise.resolve(options.share ?? SENT)),
    shareCurrent: vi.fn((_sessionId: string) => options.current ?? true),
    shareSettled: vi.fn((_sessionId: string, _outcome: string, _detail: string, _text?: string) => (
      options.settled === undefined ? Promise.resolve() : options.settled()
    )),
    scoutEnded: vi.fn((_sessionId: string, _completed: boolean) => (options.scouted === undefined ? Promise.resolve() : options.scouted())),
    hold: <T>(work: Promise<T>): Promise<T> => work,
    notifier: () => (send === false ? undefined : { send }),
    logger: { info: vi.fn((_message: string) => {}), warn: vi.fn((_message: string) => {}) },
  }
  /** Answer every waiting reply with `outcome`. */
  const settle = async (outcome: DmOutcome): Promise<void> => {
    for (const resolve of pending.splice(0)) resolve(outcome)
    await new Promise(resolve => setImmediate(resolve))
  }
  return { host: value, notes, settle }
}


describe('DmChannel', () => {
  it('sends the answer of a turn the owner\'s messages started as replies, even when the next prompt comes before the last answer went out', async () => {
    const h = host()
    const dm = new DmChannel(h.host)
    dm.expectReply('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    const first = dm.deliver({ sessionId: 'bili-1', text: '在的', outcome: 'completed' })
    // The owner writes again before bili-svc answered the first reply.
    dm.expectReply('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    const second = dm.deliver({ sessionId: 'bili-1', text: '刚睡醒', outcome: 'completed' })
    await new Promise(resolve => setImmediate(resolve))
    await h.settle(SENT)
    expect(await first).toBe('sent')
    expect(await second).toBe('sent')
    expect(h.host.replyOwner.mock.calls.map(([text]) => text)).toEqual(['在的', '刚睡醒'])
    expect(h.notes).toEqual([])
  })

  it('keeps the answer of a turn the owner\'s messages did not start, including the turn after a reply turn that sent nothing', async () => {
    const h = host()
    const dm = new DmChannel(h.host)
    expect(await dm.deliver({ sessionId: 'bili-1', text: 'a Web UI answer', outcome: 'completed' })).toBe('kept')
    dm.expectReply('bili-1')
    dm.onTurnEnd('bili-1', 'silent')
    dm.onTurnEnd('bili-1', 'answer')
    expect(await dm.deliver({ sessionId: 'bili-1', text: 'the next Web UI answer', outcome: 'completed' })).toBe('kept')
    expect(h.host.replyOwner).not.toHaveBeenCalled()
  })

  it('says in its log how the turn ended, with the detail when the relay gave one', async () => {
    const h = host()
    const dm = new DmChannel(h.host)
    expect(await dm.deliver({ sessionId: 'bili-1', text: 'x', outcome: 'aborted', detail: 'stopped by the owner' })).toBe('kept')
    expect(h.host.logger.info).toHaveBeenCalledWith(expect.stringContaining('ended a turn the owner\'s messages did not start (aborted: stopped by the owner)'))
  })

  it('forgets the mark of a prompt that failed', async () => {
    const h = host()
    const dm = new DmChannel(h.host)
    dm.expectReply('bili-1')
    dm.dropReply('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    expect(await dm.deliver({ sessionId: 'bili-1', text: 'x', outcome: 'completed' })).toBe('kept')
  })

  it('sends what the Reply Gate held or blocked to WeChat with the reason, labelled as the account\'s', async () => {
    for (const status of ['held', 'blocked', 'failed'] as const) {
      const h = host()
      const dm = new DmChannel(h.host)
      dm.expectReply('bili-1')
      dm.onTurnEnd('bili-1', 'answer')
      const answer = dm.deliver({ sessionId: 'bili-1', text: '在 https://www.bilibili.com/video/BV1aa4y1X7aa', outcome: 'completed' })
      await new Promise(resolve => setImmediate(resolve))
      await h.settle({ status, detail: `bili-svc's Reply Gate answered ${status} (r-1)` })
      expect(await answer).toBe('sent')
      expect(h.notes).toEqual([{
        title: '📺 B站：这条没能用 B站私信发出，改发微信',
        body: `在 https://www.bilibili.com/video/BV1aa4y1X7aa\n\n原因：bili-svc's Reply Gate answered ${status} (r-1)`,
        origin: BILI_FALLBACK_LABEL,
      }])
    }
  })

  it('splits a long answer into two replies, and sends the rest to WeChat once one is held', async () => {
    const h = host()
    const dm = new DmChannel(h.host)
    dm.expectReply('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    const answer = dm.deliver({ sessionId: 'bili-1', text: `${'a'.repeat(450)}\n\n${'b'.repeat(450)}`, outcome: 'completed' })
    await new Promise(resolve => setImmediate(resolve))
    await h.settle(SENT)
    await h.settle({ status: 'held', detail: 'bili-svc\'s Reply Gate answered held' })
    expect(await answer).toBe('sent')
    expect(h.host.replyOwner.mock.calls.map(([text]) => text)).toEqual(['a'.repeat(450), 'b'.repeat(450)])
    expect(h.notes.map(note => note.body)).toEqual([`${'b'.repeat(450)}\n\n原因：bili-svc's Reply Gate answered held`])
  })

  it('rejects when WeChat cannot take the answer either, so the relay knows it was not delivered', async () => {
    const missing = host({ notifier: false })
    const dm = new DmChannel(missing.host)
    dm.expectReply('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    const answer = expect(dm.deliver({ sessionId: 'bili-1', text: 'a reply', outcome: 'completed' })).rejects.toThrow('no ownerNotifier is mounted')
    await new Promise(resolve => setImmediate(resolve))
    await missing.settle({ status: 'blocked', detail: 'bili-svc\'s Reply Gate answered blocked' })
    await answer
  })
})

describe('DmChannel and the scouting wakes', () => {
  it('keeps a wake\'s answer, tells the wakes how its turn ended, and logs a failed record', async () => {
    const h = host()
    const dm = new DmChannel(h.host)
    dm.expectScout('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    expect(await dm.deliver({ sessionId: 'bili-1', text: 'graded two', outcome: 'completed' })).toBe('kept')
    dm.expectScout('bili-1')
    dm.onTurnEnd('bili-1', 'stopped')
    expect(h.host.scoutEnded.mock.calls).toEqual([['bili-1', true], ['bili-1', false]])
    expect(h.host.replyOwner).not.toHaveBeenCalled()
    const broken = host({ scouted: () => Promise.reject(new Error('disk full')) })
    const channel = new DmChannel(broken.host)
    channel.expectScout('bili-1')
    channel.onTurnEnd('bili-1', 'silent')
    await new Promise(resolve => setImmediate(resolve))
    expect(broken.host.logger.warn).toHaveBeenCalledWith('bili: recording the scouting wake\'s end failed: disk full')
  })
})

describe('DmChannel and the daily share', () => {
  it('settles a share turn the owner stopped as failed and an empty one as silent, and only logs a record that failed', async () => {
    const h = host()
    const dm = new DmChannel(h.host)
    dm.expectShare('bili-1')
    dm.onTurnEnd('bili-1', 'stopped')
    dm.expectShare('bili-1')
    dm.onTurnEnd('bili-1', 'empty')
    expect(h.host.shareSettled.mock.calls).toEqual([
      ['bili-1', 'failed', 'the owner stopped the turn'], ['bili-1', 'silent', 'the turn ended without an answer'],
    ])
    for (const failure of [new Error('disk full'), 'gone']) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the non-Error arm is the case under test.
      const broken = host({ settled: () => Promise.reject(failure) })
      const channel = new DmChannel(broken.host)
      channel.expectShare('bili-1')
      channel.onTurnEnd('bili-1', 'silent')
      await new Promise(resolve => setImmediate(resolve))
      expect(broken.host.logger.warn).toHaveBeenCalledWith(`bili: recording the share's outcome failed: ${failure instanceof Error ? failure.message : failure}`)
    }
  })

  it('records a share bili-svc held as failed when no notifier is mounted, and fails the delivery', async () => {
    const h = host({ notifier: false, share: { status: 'held', detail: 'bili-svc answered held' } })
    const dm = new DmChannel(h.host)
    dm.expectShare('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    await expect(dm.deliver({ sessionId: 'bili-1', text: '今天的推荐', outcome: 'completed' })).rejects.toThrow('no ownerNotifier is mounted')
    expect(h.host.shareSettled).toHaveBeenCalledWith('bili-1', 'failed', 'bili-svc did not send it (bili-svc answered held) and no ownerNotifier is mounted')
  })

  it('sends nothing for a share turn that was already given up, and keeps its answer in the Session', async () => {
    const h = host({ current: false })
    const dm = new DmChannel(h.host)
    dm.expectShare('bili-1')
    dm.onTurnEnd('bili-1', 'answer')
    expect(await dm.deliver({ sessionId: 'bili-1', text: '今天的推荐', outcome: 'completed' })).toBe('kept')
    expect(h.host.shareOwner).not.toHaveBeenCalled()
    expect(h.host.shareSettled).not.toHaveBeenCalled()
    expect(h.host.logger.warn).toHaveBeenCalledWith(expect.stringContaining('already given up as failed; nothing is sent'))
  })
})
