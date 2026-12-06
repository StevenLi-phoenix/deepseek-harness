import { describe, expect, it } from 'vitest'
import { applyEdit, editKey, parseEditAnswer, parsePanel, type StylePanel } from '../src/client/style.ts'

const ORIGIN = { platform: 'qq', groups: 1, speakers: 2, days: 1 } as const
const panel = (over: Partial<StylePanel> = {}): StylePanel => ({
  enabled: true, review: 'optional', limits: { maxActive: 60, maxOwner: 20, maxMemes: 40, maxTraits: 10, cardChars: 600 }, running: false, lastRun: null, lastMine: null, nextRunAt: null, trend: [],
  samples: [
    { id: 'a', source: 'qq', owner: false, status: 'active', addedAt: 'x', prompt: '周末去哪', reply: '宅着', origin: ORIGIN },
    { id: 'b', source: 'qq', owner: false, status: 'pending', addedAt: 'x', prompt: '在吗', reply: '在', origin: ORIGIN },
  ],
  parts: { tone: true, memes: true, traits: true, persona: true, miner: true },
  notes: [{ id: 'm1', kind: 'meme', term: '典中典', meaning: '老套到成了经典', example: '典中典', source: 'qq', firstSeen: 1, lastSeen: 2 }],
  hot: [{ title: '某某热梗', heat: 90 }],
  cards: [],
  ...over,
})

describe('applyEdit', () => {
  it('removes a sample, a note, and a HotWatch title from the page', () => {
    expect(applyEdit(panel(), { op: 'remove', id: 'a' }, 0).samples.map(sample => sample.id)).toEqual(['b'])
    expect(applyEdit(panel(), { op: 'remove', id: 'm1' }, 0).notes).toEqual([])
    const blocked = applyEdit(panel(), { op: 'block', term: '某某热梗' }, 0)
    expect(blocked.hot).toEqual([])
    expect(blocked.notes).toHaveLength(1)
  })

  it('marks a kept sample active', () => {
    expect(applyEdit(panel(), { op: 'keep', id: 'b' }, 0).samples.find(sample => sample.id === 'b')!.status).toBe('active')
  })

  it('shows the owner\'s card edit, rollback, and a deleted history version', () => {
    const cards = [
      { version: 1, card: '第一版', author: 'agent' as const, reason: 'a', at: 1 },
      { version: 2, card: '第二版', author: 'agent' as const, reason: 'b', at: 2 },
    ]
    const edited = applyEdit(panel({ cards }), { op: 'card', card: '魔女的版本' }, 9)
    expect(edited.cards.at(-1)).toMatchObject({ version: 3, card: '魔女的版本', author: 'owner', at: 9 })
    const rolled = applyEdit(edited, { op: 'rollback', version: 1 }, 9)
    expect(rolled.cards.at(-1)).toMatchObject({ version: 4, card: '第一版', author: 'owner' })
    const dropped = applyEdit(rolled, { op: 'deleteVersion', version: 2 }, 9)
    expect(dropped.cards.map(card => card.version)).toEqual([1, 3, 4])
    // The current version is never dropped from the page.
    expect(applyEdit(dropped, { op: 'deleteVersion', version: 4 }, 9).cards.map(card => card.version)).toEqual([1, 3, 4])
  })

  it('leaves the page alone for a rollback to a version that is not there, and numbers the first card 1', () => {
    expect(applyEdit(panel(), { op: 'rollback', version: 7 }, 3).cards).toEqual([])
    expect(applyEdit(panel(), { op: 'card', card: '第一张' }, 3).cards)
      .toEqual([{ version: 1, card: '第一张', author: 'owner', reason: 'edited on the Settings page', at: 3 }])
  })
})

describe('editKey', () => {
  it('names what the edit is acted on', () => {
    expect([
      editKey({ op: 'remove', id: 'a' }), editKey({ op: 'keep', id: 'b' }), editKey({ op: 'block', term: '热梗' }),
      editKey({ op: 'card', card: 'x' }), editKey({ op: 'rollback', version: 2 }), editKey({ op: 'deleteVersion', version: 3 }),
    ]).toEqual(['remove:a', 'keep:b', 'block:热梗', 'card', 'rollback:2', 'deleteVersion:3'])
  })
})

describe('parsing', () => {
  it('refuses a body that is not an object, and keeps the Host\'s error name', () => {
    expect(() => parsePanel(null)).toThrow(/unexpected/u)
    expect(() => parsePanel('panel')).toThrow(/unexpected/u)
    expect(() => parseEditAnswer(null)).toThrow(/unexpected/u)
    expect(parseEditAnswer({ ok: false, panel: panel(), error: 'not_found' })).toMatchObject({ ok: false, error: 'not_found' })
  })

  it('accepts the Host\'s answers and refuses anything else', () => {
    expect(parsePanel(panel()).enabled).toBe(true)
    expect(() => parsePanel({ error: 'unauthorized' })).toThrow(/unexpected/u)
    expect(parseEditAnswer({ ok: true, panel: panel() }).ok).toBe(true)
    expect(parseEditAnswer({ ok: false, panel: panel() })).toMatchObject({ ok: false, error: 'invalid_input' })
  })
})
