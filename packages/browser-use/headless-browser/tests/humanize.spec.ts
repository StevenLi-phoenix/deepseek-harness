/**
 * The humanize planners: the random source and its distributions, the cursor's
 * path, the keys a character maps to, the steps of each action, and how a plan
 * is dispatched. The invariant every test holds: randomness changes where
 * inside a target and when, never what is pressed or typed.
 */

import { describe, expect, it } from 'vitest'
import {
  clamp,
  createHand,
  distance,
  interKeyMs,
  keyDescriptor,
  keyHoldMs,
  makePersona,
  makeRng,
  planClick,
  planDrag,
  planHover,
  planPath,
  planType,
  randomSeed,
  rngFrom,
  runPlan,
  sampleInBox,
  TEMPOS,
  thinkDelay,
  type HumanHand,
  type HumanStep,
  type PlanInput,
} from '../src/humanize.ts'

/** Seeds enough for every branch a draw can take to come up. */
const SEEDS = Array.from({ length: 200 }, (_, index) => index + 1)

/**
 * A hand at a speed tier.
 * @param seed - the seed.
 * @param speed - the tier.
 * @returns the hand.
 */
function hand(seed: number, speed: keyof typeof TEMPOS = 'natural'): HumanHand {
  return createHand(seed, speed)
}

/**
 * Text a plan inserts, in order.
 * @param plan - the steps.
 * @returns the inserted text.
 */
function inserted(plan: readonly HumanStep[]): string {
  return plan.map(step => step.kind === 'text' ? step.text : '').join('')
}

describe('the random source', () => {
  it('repeats for one seed, differs across seeds, and takes 0 as 1', () => {
    const draws = (seed: number): number[] => { const rng = makeRng(seed); return [rng.next(), rng.next(), rng.next()] }
    expect(draws(7)).toEqual(draws(7))
    expect(draws(7)).not.toEqual(draws(8))
    expect(draws(0)).toEqual(draws(1))
    for (const value of draws(42)) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
  })

  it('draws uniform, integer, chance, Gaussian, log-normal, and bounded delays in their ranges', () => {
    const rng = makeRng(99)
    for (let index = 0; index < 500; index += 1) {
      const uniform = rng.uniform(2, 5)
      expect(uniform).toBeGreaterThanOrEqual(2)
      expect(uniform).toBeLessThan(5)
      expect([-1, 0, 1]).toContain(rng.int(-1, 1))
      expect(rng.logNormal(100, 1.3)).toBeGreaterThan(0)
      const delay = rng.delay(80, 1.5, 30, 120)
      expect(delay).toBeGreaterThanOrEqual(30)
      expect(delay).toBeLessThanOrEqual(120)
    }
    expect(rng.chance(1)).toBe(true)
    expect(rng.chance(0)).toBe(false)
    const mean = Array.from({ length: 2_000 }, () => rng.gauss(10, 2)).reduce((sum, value) => sum + value, 0) / 2_000
    expect(mean).toBeGreaterThan(9.7)
    expect(mean).toBeLessThan(10.3)
  })

  it('draws again past a zero, which a logarithm cannot take', () => {
    const values = [0, 0.5, 0, 0.25]
    const rng = rngFrom(() => values.shift() ?? 0.5)
    expect(rng.gauss(0, 1)).toBeCloseTo(Math.sqrt(-2 * Math.log(0.5)) * Math.cos(2 * Math.PI * 0.25))
  })

  it('holds a value between bounds and draws a 32-bit seed', () => {
    expect(clamp(5, 0, 3)).toBe(3)
    expect(clamp(-1, 0, 3)).toBe(0)
    expect(clamp(2, 0, 3)).toBe(2)
    const seed = randomSeed()
    expect(Number.isInteger(seed)).toBe(true)
    expect(seed).toBeGreaterThanOrEqual(0)
    expect(seed).toBeLessThanOrEqual(0xffff_ffff)
  })

  it('draws a persona within its ranges', () => {
    const persona = makePersona(makeRng(3))
    expect(persona.speed).toBeGreaterThanOrEqual(0.82)
    expect(persona.speed).toBeLessThan(1.25)
    expect(persona.steadiness).toBeGreaterThanOrEqual(0.7)
    expect(persona.overshoot).toBeGreaterThanOrEqual(0.55)
    expect(persona.typeTempo).toBeGreaterThanOrEqual(0.8)
  })
})

describe('the point aimed at inside a box', () => {
  it('lands inside the box and off its edges, not on one pixel every time', () => {
    const box = { x: 100, y: 50, width: 120, height: 32 }
    const seen = new Set<string>()
    for (const seed of SEEDS) {
      const h = hand(seed)
      const point = sampleInBox(box, h.rng, h.persona)
      expect(point.x).toBeGreaterThanOrEqual(106)
      expect(point.x).toBeLessThanOrEqual(214)
      expect(point.y).toBeGreaterThanOrEqual(55)
      expect(point.y).toBeLessThanOrEqual(77)
      seen.add(`${String(point.x)},${String(point.y)}`)
    }
    expect(seen.size).toBeGreaterThan(20)
  })

  it('gives the edge of a box with no area', () => {
    const h = hand(1)
    expect(sampleInBox({ x: 10, y: 20, width: 0, height: 0 }, h.rng, h.persona)).toEqual({ x: 10, y: 20 })
  })
})

describe('the cursor path', () => {
  it('is empty when the cursor is already there', () => {
    expect(planPath({ x: 10, y: 10 }, { x: 11, y: 10 }, hand(1), 24)).toEqual([])
  })

  it('ends exactly on the target, moves a pixel or more per sample, and samples on the device clock', () => {
    const from = { x: 20, y: 30 }
    const to = { x: 640, y: 410 }
    let overshoots = 0
    for (const seed of SEEDS) {
      const path = planPath(from, to, hand(seed), 24)
      expect(path.at(-1)).toMatchObject(to)
      let previous = from
      for (const step of path) {
        expect(step.x !== previous.x || step.y !== previous.y).toBe(true)
        expect(step.ms).toBeGreaterThanOrEqual(1)
        previous = step
      }
      const farthest = Math.max(...path.map(step => distance(from, step)))
      if (farthest > distance(from, to) + 4) overshoots += 1
      expect(path.filter(step => step.ms > 20).length).toBeLessThanOrEqual(1)
    }
    // A long move sometimes passes the target and corrects back, and mostly does not.
    expect(overshoots).toBeGreaterThan(0)
    expect(overshoots).toBeLessThan(SEEDS.length / 2)
  })

  it('bows to either side of the straight line', () => {
    const sides = new Set<number>()
    for (const seed of SEEDS.slice(0, 40)) {
      const path = planPath({ x: 0, y: 0 }, { x: 400, y: 0 }, hand(seed), 24)
      const middle = path[Math.floor(path.length / 2)]
      if (middle !== undefined && middle.y !== 0) sides.add(Math.sign(middle.y))
    }
    expect([...sides].sort()).toEqual([-1, 1])
  })

  it('takes longer at a slower tier and for a smaller target', () => {
    const total = (speed: keyof typeof TEMPOS, size: number): number =>
      SEEDS.slice(0, 30).reduce((sum, seed) => sum + planPath({ x: 0, y: 0 }, { x: 300, y: 200 }, hand(seed, speed), size).length, 0)
    expect(total('fastest', 24)).toBeLessThan(total('fast', 24))
    expect(total('fast', 24)).toBeLessThan(total('natural', 24))
    expect(total('natural', 200)).toBeLessThan(total('natural', 8))
  })

  it('adds the end point when the last sample stops short of it, as a short slow move can', () => {
    for (const seed of SEEDS.slice(0, 50)) {
      expect(planPath({ x: 0, y: 0 }, { x: 3, y: 1 }, hand(seed, 'relaxed'), 24).at(-1)).toMatchObject({ x: 3, y: 1 })
    }
  })
})

describe('keys', () => {
  it('maps letters, digits, shifted digits, punctuation, and space to the key a US keyboard reports', () => {
    expect(keyDescriptor('a')).toEqual({ code: 'KeyA', keyCode: 65, shift: false })
    expect(keyDescriptor('Q')).toEqual({ code: 'KeyQ', keyCode: 81, shift: true })
    expect(keyDescriptor('7')).toEqual({ code: 'Digit7', keyCode: 55, shift: false })
    expect(keyDescriptor('!')).toEqual({ code: 'Digit1', keyCode: 49, shift: true })
    expect(keyDescriptor(')')).toEqual({ code: 'Digit0', keyCode: 48, shift: true })
    expect(keyDescriptor('@')).toEqual({ code: 'Digit2', keyCode: 50, shift: true })
    expect(keyDescriptor(' ')).toEqual({ code: 'Space', keyCode: 32, shift: false })
    expect(keyDescriptor('?')).toEqual({ code: 'Slash', keyCode: 0, shift: true })
    expect(keyDescriptor('-')).toEqual({ code: 'Minus', keyCode: 0, shift: false })
  })

  it('maps nothing for a character no US key types', () => {
    expect(keyDescriptor('é')).toBeUndefined()
    expect(keyDescriptor('中')).toBeUndefined()
    expect(keyDescriptor('😀')).toBeUndefined()
  })

  it('holds a key under the repeat delay, and waits longer after a space and longer still after punctuation', () => {
    const typing = hand(11)
    for (let index = 0; index < 200; index += 1) {
      expect(keyHoldMs(typing)).toBeLessThanOrEqual(Math.round(typing.typematic.initialDelayMs * 0.45))
      const gap = interKeyMs(typing, 'a')
      expect(gap).toBeGreaterThanOrEqual(28)
      expect(gap).toBeLessThanOrEqual(1_100)
    }
    const mean = (previous: string): number =>
      SEEDS.reduce((sum, seed) => sum + interKeyMs(hand(seed), previous), 0) / SEEDS.length
    expect(mean(' ')).toBeGreaterThan(mean('a'))
    expect(mean('.')).toBeGreaterThan(mean(' '))
  })
})

describe('action plans', () => {
  it('clicks: moves onto the point, then presses and releases there with a hold between', () => {
    const plan = planClick(hand(5), { x: 0, y: 0 }, { x: 300, y: 200 }, { button: 'left', clickCount: 1, targetSize: 40 })
    const presses = plan.filter(step => step.kind === 'down' || step.kind === 'up')
    expect(presses).toEqual([
      { kind: 'down', x: 300, y: 200, button: 'left', clickCount: 1 },
      { kind: 'up', x: 300, y: 200, button: 'left', clickCount: 1 },
    ])
    const lastMove = plan.filter(step => step.kind === 'move').at(-1)
    expect(lastMove).toEqual({ kind: 'move', x: 300, y: 200 })
    expect(plan[plan.indexOf(presses[0] as HumanStep) + 1]?.kind).toBe('sleep')
  })

  it('double-clicks as two presses with counts 1 and 2, drifting a pixel between them on some hands', () => {
    let drifted = 0
    for (const seed of SEEDS.slice(0, 40)) {
      const plan = planClick(hand(seed), { x: 300, y: 200 }, { x: 300, y: 200 }, { button: 'right', clickCount: 2, targetSize: 24 })
      expect(plan.filter(step => step.kind === 'down').map(step => step.kind === 'down' ? step.clickCount : 0)).toEqual([1, 2])
      expect(plan.every(step => step.kind !== 'down' || step.button === 'right')).toBe(true)
      const between = plan.slice(plan.findIndex(step => step.kind === 'up'), plan.findLastIndex(step => step.kind === 'down'))
      if (between.some(step => step.kind === 'move')) drifted += 1
    }
    expect(drifted).toBeGreaterThan(0)
    expect(drifted).toBeLessThan(40)
  })

  it('hovers: moves onto the point and holds still', () => {
    const plan = planHover(hand(8), { x: 10, y: 10 }, { x: 200, y: 120 }, 24)
    expect(plan.filter(step => step.kind === 'move').at(-1)).toEqual({ kind: 'move', x: 200, y: 120 })
    expect(plan.at(-1)?.kind).toBe('sleep')
    expect(plan.some(step => step.kind === 'down')).toBe(false)
  })

  it('drags: presses at the start, travels, and releases at the end', () => {
    const plan = planDrag(hand(9), { x: 0, y: 0 }, { x: 50, y: 60 }, { x: 400, y: 60 })
    const presses = plan.filter(step => step.kind === 'down' || step.kind === 'up')
    expect(presses).toEqual([
      { kind: 'down', x: 50, y: 60, button: 'left', clickCount: 1 },
      { kind: 'up', x: 400, y: 60, button: 'left', clickCount: 1 },
    ])
    const down = plan.findIndex(step => step.kind === 'down')
    expect(plan.slice(down).filter(step => step.kind === 'move').length).toBeGreaterThan(3)
  })

  it('types each character exactly once, between a key down and a key up for one a key types', () => {
    const text = 'Hi, 中文 test@example.com!'
    const plan = planType(hand(4, 'fast'), text)
    expect(inserted(plan)).toBe(text)
    const downs = plan.filter(step => step.kind === 'keydown')
    expect(downs.length).toBe(Array.from(text).filter(character => keyDescriptor(character) !== undefined).length)
    expect(plan.filter(step => step.kind === 'keyup').length).toBe(downs.length)
    expect(downs[0]).toEqual({ kind: 'keydown', key: 'H', code: 'KeyH', keyCode: 72, shift: true })
    const first = plan.findIndex(step => step.kind === 'text')
    expect(plan[first - 1]?.kind).toBe('keydown')
    expect(plan[first + 1]?.kind).toBe('sleep')
    expect(plan[first + 2]?.kind).toBe('keyup')
    expect(planType(hand(4), '')).toEqual([])
  })

  it('types faster at a faster tier', () => {
    const time = (speed: keyof typeof TEMPOS): number =>
      planType(hand(4, speed), 'the quick brown fox').reduce((sum, step) => sum + (step.kind === 'sleep' ? step.ms : 0), 0)
    expect(time('fastest')).toBeLessThan(time('fast'))
    expect(time('fast')).toBeLessThan(time('natural'))
  })

  it('pauses before acting, scaled by the tier', () => {
    const slow = thinkDelay(hand(2, 'natural'), 1)
    expect(slow).toBeGreaterThanOrEqual(60)
    expect(slow).toBeLessThanOrEqual(900)
    expect(thinkDelay(hand(2, 'fastest'), 1)).toBeLessThan(slow)
  })
})

describe('dispatching a plan', () => {
  it('sends each step in order, and moves onto a press point the cursor drifted off', async () => {
    const sent: string[] = []
    const input: PlanInput = {
      move: async (x, y) => { sent.push(`move ${String(x)},${String(y)}`) },
      down: async (button, count) => { sent.push(`down ${button} ${String(count)}`) },
      up: async (button, count) => { sent.push(`up ${button} ${String(count)}`) },
      key: async (type, key) => { sent.push(`${type} ${key.key} ${key.code}`) },
      insertText: async (text) => { sent.push(`text ${text}`) },
    }
    const slept: number[] = []
    const plan: HumanStep[] = [
      { kind: 'sleep', ms: 5 },
      { kind: 'move', x: 10, y: 10 },
      { kind: 'down', x: 10, y: 10, button: 'left', clickCount: 1 },
      { kind: 'move', x: 11, y: 9 },
      { kind: 'up', x: 10, y: 10, button: 'left', clickCount: 1 },
      { kind: 'keydown', key: 'a', code: 'KeyA', keyCode: 65, shift: false },
      { kind: 'text', text: 'a' },
      { kind: 'keyup', key: 'a', code: 'KeyA', keyCode: 65, shift: false },
    ]
    await runPlan(plan, input, async (ms) => { slept.push(ms) }, undefined)
    expect(sent).toEqual([
      'move 10,10', 'down left 1', 'move 11,9', 'move 10,10', 'up left 1', 'rawKeyDown a KeyA', 'text a', 'keyUp a KeyA',
    ])
    expect(slept).toEqual([5])
    sent.length = 0
    await runPlan([{ kind: 'down', x: 4, y: 4, button: 'left', clickCount: 1 }], input, async () => {}, { x: 4, y: 4 })
    expect(sent).toEqual(['down left 1'])
    sent.length = 0
    await runPlan([{ kind: 'up', x: 4, y: 4, button: 'left', clickCount: 1 }], input, async () => {}, undefined)
    expect(sent).toEqual(['move 4,4', 'up left 1'])
  })
})
