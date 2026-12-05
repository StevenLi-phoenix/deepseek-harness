/**
 * The browser's runtime settings, as Claude in Chrome's get_config and
 * set_config keep them: a default for every tab, which starts from the plugin
 * configuration, and overrides for single tabs that win over it. A change lasts
 * while the plugin runs; the plugin configuration is the default again at the
 * next start. The settings also own the browser's one humanize hand, so every
 * humanized action and tab shares one persona, and a pinned seed rebuilds it.
 *
 * @module @deepseek-ai/dsh-headless-browser/settings
 */

import { createHand, HUMAN_SPEEDS, randomSeed, TEMPOS, type HumanHand, type HumanSpeed } from './humanize.ts'

/** What the audit records: nothing, or every action and the DOM of the pages it touched. */
export const AUDIT_MODES = ['off', 'audit'] as const

/** One audit mode. */
export type AuditMode = typeof AUDIT_MODES[number]

/** Every setting's value. */
export interface SettingValues {
  readonly humanize: boolean
  readonly humanize_speed: HumanSpeed
  readonly humanize_seed: number | null
  readonly audit_mode: AuditMode
}

/** A setting's name. */
export type SettingKey = keyof SettingValues

/** A value some setting takes. */
export type SettingValue = SettingValues[SettingKey]

/** One tab's overrides. */
export type SettingOverrides = Partial<Record<SettingKey, SettingValue>>

/** The recognized settings and what each does; `headless_browser_get_config` reports this catalog. */
export const SETTING_KEYS: Readonly<Record<SettingKey, string>> = {
  humanize: 'Drive the mouse and keyboard as a person does: curved cursor paths that accelerate, decelerate, and sometimes'
    + ' overshoot, clicks that land off-centre inside the target with a real press, a moment of approach before a scroll,'
    + ' and typing with a key down and up per character and human gaps between keys. The outcome is the same (the same'
    + ' element, text, and scroll position); only motion and timing change, so actions take longer. Default false.',
  humanize_speed: 'How much time humanized motion may take, fastest to slowest: "fastest", "fast" (default), "natural",'
    + ' "relaxed". "natural" is human cadence; faster tiers compress it, never dropping the movement before a click or the'
    + ' key events. Applies only while humanize is true.',
  humanize_seed: 'A 32-bit integer that pins the humanize hand (its tempo, steadiness, overshoot, and typing speed) so a'
    + ' run can be repeated; null draws a fresh hand.',
  audit_mode: 'Record what agents do in the browser so a person can watch it back. "off" (default) records nothing and costs'
    + ' nothing. "audit" starts a DOM recording in each tab the first time an action touches it, and keeps one timeline of'
    + ' actions per DSH Session, replayable on the take-over page\'s audits view. The recorder runs where the page cannot'
    + ' observe it, and records the DOM rather than pixels: canvas and video content are not captured, and password fields'
    + ' are masked unless this deployment records typed text.',
}

/** The hand in use, as get_config reports it. */
export interface HandView {
  readonly seed: number | null
  readonly speed: number
  readonly steadiness: number
  readonly overshoot: number
  readonly typeTempo: number
}

/**
 * Whether a setting takes a value.
 * @param key - the setting.
 * @param value - the value a tool call carried.
 * @returns true when the value has the setting's type and range.
 */
function accepts(key: SettingKey, value: unknown): value is SettingValue {
  switch (key) {
    case 'humanize':
      return typeof value === 'boolean'
    case 'humanize_speed':
      return HUMAN_SPEEDS.some(speed => speed === value)
    case 'humanize_seed':
      return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff
    case 'audit_mode':
      return AUDIT_MODES.some(mode => mode === value)
  }
}

/**
 * What a setting takes, for a value it refused.
 * @param key - the setting.
 * @returns the reason.
 */
function invalidReason(key: SettingKey): string {
  switch (key) {
    case 'humanize':
      return 'humanize takes true or false'
    case 'humanize_speed':
      return `humanize_speed takes one of ${HUMAN_SPEEDS.join(', ')}`
    case 'humanize_seed':
      return 'humanize_seed takes an integer from 0 to 4294967295, or null'
    case 'audit_mode':
      return `audit_mode takes one of ${AUDIT_MODES.join(', ')}`
  }
}

/** Default and per-tab settings, and the humanize hand built from them. */
export class BrowserSettings {
  readonly #initial: SettingValues
  #defaults: SettingValues
  readonly #byTab = new Map<string, SettingOverrides>()
  readonly #seed: () => number
  #hand: HumanHand | undefined
  #handSeed: number | null = null

  /**
   * @param initial - the defaults from the plugin configuration.
   * @param seed - draws the seed of a hand no setting pins.
   */
  constructor(initial: SettingValues, seed: () => number = randomSeed) {
    this.#initial = initial
    this.#defaults = initial
    this.#seed = seed
  }

  /** The default every tab without an override uses. */
  get defaults(): SettingValues {
    return this.#defaults
  }

  /**
   * The overrides of tabs still open, dropping those of closed tabs.
   * @param open - the ids of the open tabs.
   * @returns each open tab's overrides.
   */
  perTab(open: readonly string[]): Record<string, SettingOverrides> {
    for (const tab of this.#byTab.keys()) if (!open.includes(tab)) this.#byTab.delete(tab)
    return Object.fromEntries(this.#byTab)
  }

  /**
   * The settings one tab uses: its overrides over the default.
   * @param tabId - the tab.
   * @returns the settings.
   */
  effective(tabId: string): SettingValues {
    // `set` checked each override against its own setting before storing it.
    return { ...this.#defaults, ...this.#byTab.get(tabId) } as SettingValues
  }

  /**
   * Whether any tab may be humanized, so an action reads its tab's settings only then.
   * @returns true when the default or an override turns humanize on.
   */
  humanizing(): boolean {
    return this.#defaults.humanize || [...this.#byTab.values()].some(values => values.humanize === true)
  }

  /**
   * Whether any tab may be audited, so a tool call reads its tab's settings only then.
   * @returns true when the default or an override turns the audit on.
   */
  auditing(): boolean {
    return this.#defaults.audit_mode === 'audit' || [...this.#byTab.values()].some(values => values.audit_mode === 'audit')
  }

  /**
   * Change one setting for every tab, or override it for one tab; null clears it, back to the plugin configuration for
   * the default and to the default for a tab.
   * @param key - the setting.
   * @param value - its value, or null.
   * @param tabId - the tab to override it for, or nothing for the default.
   * @returns the settings the scope now uses, or the reason the setting does not take the value.
   */
  set(key: SettingKey, value: unknown, tabId?: string): SettingValues | string {
    if (value !== null && !accepts(key, value)) return invalidReason(key)
    if (tabId === undefined) {
      this.#defaults = { ...this.#defaults, [key]: value ?? this.#initial[key] }
      return this.#defaults
    }
    const overrides: SettingOverrides = { ...this.#byTab.get(tabId) }
    if (value === null) Reflect.deleteProperty(overrides, key)
    else overrides[key] = value
    if (Object.keys(overrides).length === 0) this.#byTab.delete(tabId)
    else this.#byTab.set(tabId, overrides)
    return this.effective(tabId)
  }

  /**
   * The hand for one tab's settings: the browser's one hand at their speed, rebuilt when their seed differs from the one
   * it was built from.
   * @param values - the tab's settings.
   * @returns the hand.
   */
  hand(values: SettingValues): HumanHand {
    const seed = values.humanize_seed
    if (this.#hand === undefined || seed !== this.#handSeed) {
      this.#hand = createHand(seed ?? this.#seed(), values.humanize_speed)
      this.#handSeed = seed
    }
    this.#hand.tempo = TEMPOS[values.humanize_speed]
    return this.#hand
  }

  /**
   * The hand built last, for get_config to show which persona actions use.
   * @returns its seed and persona rounded to three places, or nothing before the first humanized action.
   */
  activeHand(): HandView | undefined {
    return this.#hand === undefined ? undefined : this.viewOf(this.#hand)
  }

  /**
   * How get_config shows a hand.
   * @param hand - a hand {@link hand} built.
   * @returns the seed it was built from and its persona rounded to three places.
   */
  viewOf(hand: HumanHand): HandView {
    const round = (value: number): number => Math.round(value * 1_000) / 1_000
    const { speed, steadiness, overshoot, typeTempo } = hand.persona
    return {
      seed: this.#handSeed, speed: round(speed), steadiness: round(steadiness), overshoot: round(overshoot), typeTempo: round(typeTempo),
    }
  }
}
