/**
 * Moving the mouse and typing as a person does, as Claude in Chrome's humanize
 * setting does: the cursor travels a curved path that accelerates, cruises, and
 * decelerates, sometimes overshoots and corrects, and lands off-centre inside
 * the target; a press holds the button for a moment; each typed character is a
 * key down, the character, and a key up, with right-skewed gaps between keys.
 * One hand (a seeded random source and a persona: tempo, steadiness, overshoot,
 * typing speed) serves every action, so a session is consistent with itself.
 *
 * The planners are pure: each returns the steps an action takes, and
 * {@link runPlan} dispatches them. Randomness changes where inside a target the
 * pointer lands, the path to it, and the timing; never what is clicked, what
 * text goes in, or where a scroll ends. The text comes only from `text` steps,
 * once per character; key events are the kind that insert nothing.
 *
 * @module @deepseek-ai/dsh-headless-browser/humanize
 */

/** A point in CSS pixels. */
export interface PlanPoint {
  readonly x: number
  readonly y: number
}

/** A box in CSS pixels: its top-left corner and size. */
export interface PlanBox extends PlanPoint {
  readonly width: number
  readonly height: number
}

/** A random source and the distributions the planners sample from. */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number
  /** Uniform in [lo, hi). */
  uniform(lo: number, hi: number): number
  /** Uniform integer in [lo, hi]. */
  int(lo: number, hi: number): number
  /** True with probability p. */
  chance(p: number): boolean
  /** Gaussian around a mean. */
  gauss(mean: number, sd: number): number
  /** Log-normal by its median and spread factor: a floor and a long tail, as human delays have. */
  logNormal(median: number, spread: number): number
  /** A log-normal delay held between two bounds. */
  delay(median: number, spread: number, lo: number, hi: number): number
}

/**
 * Hold a value between two bounds.
 * @param value - the value.
 * @param lo - the lower bound.
 * @param hi - the upper bound.
 * @returns the value, or the bound it passed.
 */
export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value))
}

/**
 * The distributions over one uniform source.
 * @param next - a source of uniform numbers in [0, 1).
 * @returns the random source.
 */
export function rngFrom(next: () => number): Rng {
  const gauss = (mean: number, sd: number): number => {
    let u = 0
    let v = 0
    while (u === 0) u = next()
    while (v === 0) v = next()
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  }
  const logNormal = (median: number, spread: number): number => median * Math.exp(gauss(0, Math.log(spread)))
  return {
    next,
    uniform: (lo, hi) => lo + next() * (hi - lo),
    int: (lo, hi) => Math.floor(lo + next() * (hi - lo + 1)),
    chance: p => next() < p,
    gauss,
    logNormal,
    delay: (median, spread, lo, hi) => clamp(logNormal(median, spread), lo, hi),
  }
}

/**
 * A seeded random source (mulberry32): fast and repeatable, for movement jitter, not for secrets.
 * @param seed - a 32-bit seed; 0 is taken as 1.
 * @returns the random source.
 */
export function makeRng(seed: number): Rng {
  let state = (seed >>> 0) || 1
  return rngFrom(() => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  })
}

/**
 * A fresh 32-bit seed, so two browsers do not share one hand.
 * @returns the seed.
 */
export function randomSeed(): number {
  return Math.floor(Math.random() * 0x1_0000_0000) >>> 0
}

/** How one hand moves and types; every planner scales its samples by it. */
export interface Persona {
  /** Below 1 moves faster. */
  readonly speed: number
  /** Below 1 jitters less. */
  readonly steadiness: number
  /** How readily a long move overshoots and corrects. */
  readonly overshoot: number
  /** Below 1 types faster. */
  readonly typeTempo: number
}

/**
 * Draw a persona.
 * @param rng - the random source.
 * @returns the persona.
 */
export function makePersona(rng: Rng): Persona {
  return {
    speed: rng.uniform(0.82, 1.25),
    steadiness: rng.uniform(0.7, 1.35),
    overshoot: rng.uniform(0.55, 1.45),
    typeTempo: rng.uniform(0.8, 1.3),
  }
}

/**
 * Distance between two points.
 * @param a - one point.
 * @param b - the other.
 * @returns the distance in CSS pixels.
 */
export function distance(a: PlanPoint, b: PlanPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

/**
 * The point to aim at inside a box: Gaussian around its centre, scaled to its size, and held off its edges so the
 * press stays inside it.
 * @param box - the target's box.
 * @param rng - the random source.
 * @param persona - the hand, whose steadiness scales the spread.
 * @returns the point; a box with no width or height gives its edge.
 */
export function sampleInBox(box: PlanBox, rng: Rng, persona: Persona): PlanPoint {
  const sdx = Math.min(box.width / 5, 14) * persona.steadiness
  const sdy = Math.min(box.height / 5, 10) * persona.steadiness
  const mx = Math.min(box.width * 0.32, 6)
  const my = Math.min(box.height * 0.32, 5)
  return {
    x: Math.round(clamp(rng.gauss(box.x + box.width / 2, sdx), box.x + mx, box.x + box.width - mx)),
    y: Math.round(clamp(rng.gauss(box.y + box.height / 2, sdy), box.y + my, box.y + box.height - my)),
  }
}

/** Milliseconds between cursor samples: a mouse reports on a steady clock, under one frame. */
const CADENCE_MS = 8

/** Longest one cursor movement takes, in milliseconds. */
const MAX_MOVE_MS = 2_000

/**
 * The gap before one cursor sample: the device clock with a fraction of a millisecond of scheduling noise.
 * @param rng - the random source.
 * @returns milliseconds.
 */
function cadence(rng: Rng): number {
  return Math.max(1, Math.round(CADENCE_MS + rng.gauss(0, 0.8)))
}

/**
 * Ease-in-out: accelerate, then decelerate into the target.
 * @param t - progress from 0 to 1.
 * @returns eased progress.
 */
function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
}

/**
 * A point on a cubic Bézier curve.
 * @param points - the start, two control points, and the end.
 * @param t - progress from 0 to 1.
 * @returns the point.
 */
function bezier(points: readonly [PlanPoint, PlanPoint, PlanPoint, PlanPoint], t: number): PlanPoint {
  const [p0, p1, p2, p3] = points
  const u = 1 - t
  const a = u * u * u
  const b = 3 * u * u * t
  const c = 3 * u * t * t
  const d = t * t * t
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y }
}

/** One cursor sample: where it is and how long after the previous one. */
export interface PathStep extends PlanPoint {
  readonly ms: number
}

/**
 * The cursor's path from one point to another: a curve bowed to a random side, sampled on the device clock, with speed
 * carried by the spacing of the samples, and on a long move sometimes an overshoot and a correction. Its last sample is
 * always the end point; a path shorter than 1.5 pixels is empty.
 * @param from - where the cursor is.
 * @param to - where it must end.
 * @param hand - the random source, persona, and speed.
 * @param targetSize - the target's smaller side in CSS pixels; a smaller target takes longer to reach (Fitts's law).
 * @returns the samples, each with the delay before it.
 */
export function planPath(from: PlanPoint, to: PlanPoint, hand: HumanHand, targetSize: number): PathStep[] {
  const { rng, persona } = hand
  const dist = distance(from, to)
  if (dist < 1.5) return []
  const width = clamp(targetSize, 8, 260)
  const moveMs = clamp(rng.logNormal(90 + 105 * Math.log2(1 + dist / width), 1.22) * persona.speed, 45, 1_500)
  const totalMs = clamp(moveMs * hand.tempo.time, 40, MAX_MOVE_MS)
  const samples = Math.max(3, Math.round(totalMs / CADENCE_MS))
  const dx = to.x - from.x
  const dy = to.y - from.y
  const px = -dy / dist
  const py = dx / dist
  const bow = clamp(dist * rng.uniform(0.05, 0.22), 4, 130) * (rng.chance(0.5) ? 1 : -1)
  const near = { along: rng.uniform(0.15, 0.42), across: rng.uniform(0.4, 1) }
  const far = { along: rng.uniform(0.58, 0.88), across: rng.uniform(0.2, 0.8) }
  const c1 = { x: from.x + dx * near.along + px * bow * near.across, y: from.y + dy * near.along + py * bow * near.across }
  const c2 = { x: from.x + dx * far.along + px * bow * far.across, y: from.y + dy * far.along + py * bow * far.across }
  const overshoot = dist > 180 && rng.chance(clamp(0.28 * persona.overshoot, 0, 0.5))
  const past = overshoot ? rng.uniform(6, 26) : 0
  const aim = { x: to.x + dx / dist * past, y: to.y + dy / dist * past }
  const steps: PathStep[] = []
  let previous = from
  for (let index = 1; index <= samples; index += 1) {
    const point = bezier([from, c1, c2, aim], easeInOut(index / samples))
    const x = Math.round(point.x + rng.gauss(0, 0.55 * persona.steadiness))
    const y = Math.round(point.y + rng.gauss(0, 0.55 * persona.steadiness))
    if (x === previous.x && y === previous.y) continue
    steps.push({ x, y, ms: cadence(rng) })
    previous = { x, y }
  }
  if (overshoot) {
    // The correction is a burst of its own, with a reaction gap before it.
    const hops = rng.int(1, 2)
    for (let hop = 1; hop <= hops; hop += 1) {
      const t = hop / hops
      steps.push({
        x: Math.round(aim.x + (to.x - aim.x) * t),
        y: Math.round(aim.y + (to.y - aim.y) * t),
        ms: hop === 1 ? Math.round(rng.delay(60, 1.25, 30, 140)) : cadence(rng),
      })
    }
  }
  const last = steps.at(-1)
  if (last?.x !== to.x || last.y !== to.y) steps.push({ x: to.x, y: to.y, ms: cadence(rng) })
  return steps
}

/** When a held key starts repeating and how fast it repeats, in milliseconds; set per machine, so drawn per hand. */
export interface Typematic {
  readonly initialDelayMs: number
  readonly repeatMs: number
}

/**
 * Draw the hand's key repeat settings.
 * @param rng - the random source.
 * @returns the settings.
 */
export function typematic(rng: Rng): Typematic {
  return { initialDelayMs: rng.uniform(280, 520), repeatMs: rng.uniform(24, 38) }
}

/**
 * How long a typed key is held: well under the repeat delay, so no key repeats while typing.
 * @param hand - the random source, persona, and key repeat settings.
 * @returns milliseconds.
 */
export function keyHoldMs(hand: HumanHand): number {
  return Math.round(clamp(hand.rng.logNormal(62 * hand.persona.typeTempo, 1.3), 22, hand.typematic.initialDelayMs * 0.45))
}

/**
 * The gap before the next character: right-skewed, longer after a space or punctuation, now and then a hesitation.
 * @param hand - the random source and persona.
 * @param previous - the character typed before it.
 * @returns milliseconds.
 */
export function interKeyMs(hand: HumanHand, previous: string): number {
  const { rng, persona } = hand
  const factor = previous === ' ' ? 1.35 : '.,;:!?'.includes(previous) ? 1.7 : 1
  const hesitation = rng.chance(0.035) ? rng.uniform(240, 700) : 0
  return Math.round(clamp(rng.logNormal(108 * persona.typeTempo * factor, 1.42) + hesitation, 28, 1_100))
}

/** The key identity a US keyboard reports for a character. */
export interface KeyDescriptor {
  readonly code: string
  readonly keyCode: number
  readonly shift: boolean
}

/** Punctuation keys by character, with whether shift is held for it. */
const PUNCTUATION = new Map<string, readonly [code: string, shift: boolean]>([
  [' ', ['Space', false]], ['-', ['Minus', false]], ['_', ['Minus', true]], ['=', ['Equal', false]], ['+', ['Equal', true]],
  ['[', ['BracketLeft', false]], ['{', ['BracketLeft', true]], [']', ['BracketRight', false]], ['}', ['BracketRight', true]],
  ['\\', ['Backslash', false]], ['|', ['Backslash', true]], [';', ['Semicolon', false]], [':', ['Semicolon', true]],
  ['\'', ['Quote', false]], ['"', ['Quote', true]], [',', ['Comma', false]], ['<', ['Comma', true]], ['.', ['Period', false]],
  ['>', ['Period', true]], ['/', ['Slash', false]], ['?', ['Slash', true]], ['`', ['Backquote', false]], ['~', ['Backquote', true]],
])

/** The shifted characters of the number row, in digit order 1 to 0. */
const SHIFTED_DIGITS = '!@#$%^&*()'

/**
 * The `code` and `keyCode` a US keyboard reports for one character, so a page reading either sees a real key.
 * @param character - one character.
 * @returns its key, or nothing for a character no US key types (an emoji, CJK), which goes in as text alone.
 */
export function keyDescriptor(character: string): KeyDescriptor | undefined {
  if (/^[a-z]$/u.test(character)) return { code: `Key${character.toUpperCase()}`, keyCode: character.toUpperCase().charCodeAt(0), shift: false }
  if (/^[A-Z]$/u.test(character)) return { code: `Key${character}`, keyCode: character.charCodeAt(0), shift: true }
  if (/^[0-9]$/u.test(character)) return { code: `Digit${character}`, keyCode: character.charCodeAt(0), shift: false }
  const shifted = SHIFTED_DIGITS.indexOf(character)
  if (shifted >= 0) {
    const digit = String((shifted + 1) % 10)
    return { code: `Digit${digit}`, keyCode: digit.charCodeAt(0), shift: true }
  }
  const punctuation = PUNCTUATION.get(character)
  if (punctuation === undefined) return undefined
  // Punctuation key codes depend on the layout; 0 is safer than a wrong guess, and Space is the same everywhere.
  return { code: punctuation[0], keyCode: character === ' ' ? 32 : 0, shift: punctuation[1] }
}

/** How much time humanized motion may take, fastest to slowest. */
export const HUMAN_SPEEDS = ['fastest', 'fast', 'natural', 'relaxed'] as const

/** One speed tier. */
export type HumanSpeed = typeof HUMAN_SPEEDS[number]

/** How a speed tier scales delays: `time` the cursor, press, and scroll delays, `keys` the gaps between keys. */
export interface Tempo {
  readonly time: number
  readonly keys: number
}

/** Each tier's scaling; typing is scaled apart, because it pays per character where a click pays once. */
export const TEMPOS: Readonly<Record<HumanSpeed, Tempo>> = {
  fastest: { time: 0.14, keys: 0.2 },
  fast: { time: 0.38, keys: 0.42 },
  natural: { time: 1, keys: 1 },
  relaxed: { time: 1.5, keys: 1.12 },
}

/** The browser's one hand: a random source, a persona, key repeat settings, and the speed tier now in use. */
export interface HumanHand {
  readonly rng: Rng
  readonly persona: Persona
  readonly typematic: Typematic
  tempo: Tempo
}

/**
 * Make a hand.
 * @param seed - the random source's seed.
 * @param speed - the speed tier.
 * @returns the hand.
 */
export function createHand(seed: number, speed: HumanSpeed): HumanHand {
  const rng = makeRng(seed)
  const persona = makePersona(rng)
  return { rng, persona, typematic: typematic(rng), tempo: TEMPOS[speed] }
}

/** One primitive input step a plan takes. */
export type HumanStep =
  | { readonly kind: 'sleep'; readonly ms: number }
  | { readonly kind: 'move'; readonly x: number; readonly y: number }
  | {
    readonly kind: 'down' | 'up'
    readonly x: number
    readonly y: number
    readonly button: 'left' | 'right'
    readonly clickCount: number
  }
  | { readonly kind: 'keydown' | 'keyup'; readonly key: string; readonly code: string; readonly keyCode: number; readonly shift: boolean }
  | { readonly kind: 'text'; readonly text: string }

/**
 * A delay scaled by the tier's time factor.
 * @param hand - the hand.
 * @param ms - the unscaled delay.
 * @returns the sleep step.
 */
function pause(hand: HumanHand, ms: number): HumanStep {
  return { kind: 'sleep', ms: Math.max(1, Math.round(ms * hand.tempo.time)) }
}

/**
 * The pause a person takes to orient before acting.
 * @param hand - the hand.
 * @param weight - how much of a full pause.
 * @returns milliseconds.
 */
export function thinkDelay(hand: HumanHand, weight: number): number {
  return Math.max(1, Math.round(clamp(hand.rng.logNormal(190 * weight * hand.persona.speed, 1.5), 60, 900) * hand.tempo.time))
}

/**
 * The cursor's moves along a planned path; the path already carries the tier's timing.
 * @param hand - the hand.
 * @param from - where the cursor is.
 * @param to - where it must end.
 * @param targetSize - the target's smaller side.
 * @returns the steps.
 */
function moveSteps(hand: HumanHand, from: PlanPoint, to: PlanPoint, targetSize: number): HumanStep[] {
  return planPath(from, to, hand, targetSize).flatMap(({ x, y, ms }): HumanStep[] => [{ kind: 'sleep', ms }, { kind: 'move', x, y }])
}

/** How one humanized click presses. */
export interface PlanPress {
  readonly button: 'left' | 'right'
  readonly clickCount: number
  readonly targetSize: number
}

/**
 * Move to a point and click it. A double or triple click is that many press and release pairs, with a real gap and
 * sometimes a pixel of drift between them, as an operating system reports one.
 * @param hand - the hand.
 * @param from - where the cursor is.
 * @param to - the point to press.
 * @param press - the button, the presses in a row, and the target's smaller side.
 * @returns the steps.
 */
export function planClick(hand: HumanHand, from: PlanPoint, to: PlanPoint, press: PlanPress): HumanStep[] {
  const { rng } = hand
  const plan = moveSteps(hand, from, to, press.targetSize)
  plan.push(pause(hand, rng.delay(75, 1.4, 25, 320)))
  for (let count = 1; count <= press.clickCount; count += 1) {
    if (count > 1) {
      plan.push(pause(hand, rng.delay(105, 1.25, 60, 190)))
      if (rng.chance(0.55)) plan.push({ kind: 'move', x: to.x + rng.int(-1, 1), y: to.y + rng.int(-1, 1) })
    }
    plan.push({ kind: 'down', x: to.x, y: to.y, button: press.button, clickCount: count })
    plan.push(pause(hand, rng.delay(78, 1.35, 38, 190)))
    plan.push({ kind: 'up', x: to.x, y: to.y, button: press.button, clickCount: count })
  }
  return plan
}

/**
 * Move to a point and hold still there, so a tooltip or menu that opens on hover stays open.
 * @param hand - the hand.
 * @param from - where the cursor is.
 * @param to - the point to rest on.
 * @param targetSize - the target's smaller side.
 * @returns the steps.
 */
export function planHover(hand: HumanHand, from: PlanPoint, to: PlanPoint, targetSize: number): HumanStep[] {
  return [...moveSteps(hand, from, to, targetSize), pause(hand, hand.rng.delay(210, 1.4, 90, 700))]
}

/**
 * Move to the start, press, travel a curve to the end, settle, and release.
 * @param hand - the hand.
 * @param from - where the cursor is.
 * @param start - where the button goes down.
 * @param end - where it comes up.
 * @returns the steps.
 */
export function planDrag(hand: HumanHand, from: PlanPoint, start: PlanPoint, end: PlanPoint): HumanStep[] {
  const { rng } = hand
  return [
    ...moveSteps(hand, from, start, 24),
    pause(hand, rng.delay(120, 1.3, 50, 320)),
    { kind: 'down', x: start.x, y: start.y, button: 'left', clickCount: 1 },
    pause(hand, rng.delay(90, 1.3, 40, 240)),
    ...moveSteps(hand, start, end, 24),
    pause(hand, rng.delay(130, 1.3, 60, 380)),
    { kind: 'up', x: end.x, y: end.y, button: 'left', clickCount: 1 },
  ]
}

/**
 * Type text: per character a key down that inserts nothing, the character itself, a held moment, and a key up, with a
 * human gap before the next. A character no US key types goes in as text alone.
 * @param hand - the hand.
 * @param text - the text, typed exactly once.
 * @returns the steps.
 */
export function planType(hand: HumanHand, text: string): HumanStep[] {
  const plan: HumanStep[] = []
  let previous: string | undefined
  for (const character of text) {
    if (previous !== undefined) plan.push({ kind: 'sleep', ms: Math.max(1, Math.round(interKeyMs(hand, previous) * hand.tempo.keys)) })
    previous = character
    const key = keyDescriptor(character)
    if (key === undefined) {
      plan.push({ kind: 'text', text: character })
      continue
    }
    const identity = { key: character, code: key.code, keyCode: key.keyCode, shift: key.shift }
    const hold = Math.min(Math.max(1, Math.round(keyHoldMs(hand) * hand.tempo.keys)), Math.round(hand.typematic.initialDelayMs * 0.45))
    plan.push({ kind: 'keydown', ...identity }, { kind: 'text', text: character }, { kind: 'sleep', ms: hold }, { kind: 'keyup', ...identity })
  }
  return plan
}

/** What a plan is dispatched through; a page's mouse and its CDP session satisfy it. */
export interface PlanInput {
  move(x: number, y: number): Promise<void>
  down(button: 'left' | 'right', clickCount: number): Promise<void>
  up(button: 'left' | 'right', clickCount: number): Promise<void>
  /** A key event that inserts no text: `rawKeyDown` or `keyUp`. */
  key(type: 'rawKeyDown' | 'keyUp', key: KeyDescriptor & { readonly key: string }): Promise<void>
  insertText(text: string): Promise<void>
}

/**
 * Dispatch a plan step by step. A press or release moves the cursor onto its point first when a drift left it a pixel
 * away, so the button always goes down and up where the plan says.
 * @param plan - the steps.
 * @param input - where they go.
 * @param sleep - how a delay waits.
 * @param from - where the cursor is, if known.
 */
export async function runPlan(
  plan: readonly HumanStep[],
  input: PlanInput,
  sleep: (ms: number) => Promise<void>,
  from: PlanPoint | undefined,
): Promise<void> {
  let at = from
  for (const step of plan) {
    switch (step.kind) {
      case 'sleep':
        await sleep(step.ms)
        break
      case 'move':
        await input.move(step.x, step.y)
        at = { x: step.x, y: step.y }
        break
      case 'down':
      case 'up':
        if (at?.x !== step.x || at.y !== step.y) {
          await input.move(step.x, step.y)
          at = { x: step.x, y: step.y }
        }
        await (step.kind === 'down' ? input.down(step.button, step.clickCount) : input.up(step.button, step.clickCount))
        break
      case 'keydown':
      case 'keyup':
        await input.key(step.kind === 'keydown' ? 'rawKeyDown' : 'keyUp', step)
        break
      case 'text':
        await input.insertText(step.text)
        break
      /* v8 ignore start -- the union is closed and every kind is handled above. */
      default: {
        const unhandled: never = step
        throw new Error(`unknown plan step ${JSON.stringify(unhandled)}`)
      }
      /* v8 ignore stop */
    }
  }
}

/**
 * Whether typing reaches an element as text a person types: an editable text field, a text area, or editable content.
 * Runs inside the page, so it references nothing outside itself.
 * @param element - the element.
 * @returns true for a field typed key by key; false for one only a written value fills, as a date or a select.
 */
export function acceptsTyping(element: Element): boolean {
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled
  if (element instanceof HTMLInputElement) {
    return !element.readOnly && !element.disabled && ['text', 'search', 'email', 'tel', 'url', 'password', 'number'].includes(element.type)
  }
  const editable = element.closest('[contenteditable]')
  return editable !== null && editable.getAttribute('contenteditable') !== 'false'
}
