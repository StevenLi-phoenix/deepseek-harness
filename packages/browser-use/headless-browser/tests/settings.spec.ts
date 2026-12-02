/**
 * The browser settings: the default every tab uses, per-tab overrides that win
 * over it, values a setting refuses, clearing back to the configuration, and the
 * one humanize hand the settings build.
 */

import { describe, expect, it } from 'vitest'
import { TEMPOS } from '../src/humanize.ts'
import { BrowserSettings, SETTING_KEYS, type SettingValues } from '../src/settings.ts'

const INITIAL: SettingValues = { humanize: false, humanize_speed: 'fast', humanize_seed: null, audit_mode: 'off' }

describe('browser settings', () => {
  it('starts from the configuration, for every tab', () => {
    const settings = new BrowserSettings(INITIAL)
    expect(settings.defaults).toEqual(INITIAL)
    expect(settings.effective('t1')).toEqual(INITIAL)
    expect(settings.humanizing()).toBe(false)
    expect(Object.keys(SETTING_KEYS)).toEqual(['humanize', 'humanize_speed', 'humanize_seed', 'audit_mode'])
  })

  it('changes the default for every tab, and clears it back to the configuration', () => {
    const settings = new BrowserSettings(INITIAL)
    expect(settings.set('humanize', true)).toEqual({ ...INITIAL, humanize: true })
    expect(settings.effective('t3').humanize).toBe(true)
    expect(settings.humanizing()).toBe(true)
    expect(settings.set('humanize', null)).toEqual(INITIAL)
  })

  it('turns the audit on for every tab or one', () => {
    const settings = new BrowserSettings(INITIAL)
    expect(settings.auditing()).toBe(false)
    settings.set('audit_mode', 'audit', 't1')
    expect(settings.auditing()).toBe(true)
    expect(settings.effective('t2').audit_mode).toBe('off')
    settings.set('audit_mode', null, 't1')
    settings.set('audit_mode', 'audit')
    expect(settings.auditing()).toBe(true)
  })

  it('overrides one tab over the default, and drops the override when cleared or when the tab closed', () => {
    const settings = new BrowserSettings(INITIAL)
    expect(settings.set('humanize', true, 't2')).toEqual({ ...INITIAL, humanize: true })
    expect(settings.set('humanize_speed', 'natural', 't2')).toEqual({ ...INITIAL, humanize: true, humanize_speed: 'natural' })
    expect(settings.effective('t1')).toEqual(INITIAL)
    expect(settings.humanizing()).toBe(true)
    expect(settings.perTab(['t1', 't2'])).toEqual({ t2: { humanize: true, humanize_speed: 'natural' } })
    expect(settings.set('humanize_speed', null, 't2')).toEqual({ ...INITIAL, humanize: true })
    expect(settings.set('humanize', null, 't2')).toEqual(INITIAL)
    expect(settings.perTab(['t2'])).toEqual({})
    settings.set('humanize_seed', 5, 't4')
    expect(settings.perTab(['t1'])).toEqual({})
    expect(settings.effective('t4')).toEqual(INITIAL)
  })

  it('refuses a value of the wrong kind or out of range, and keeps what it had', () => {
    const settings = new BrowserSettings(INITIAL)
    expect(settings.set('audit_mode', 'video')).toBe('audit_mode takes one of off, audit')
    expect(settings.set('humanize', 'yes')).toBe('humanize takes true or false')
    expect(settings.set('humanize_speed', 'warp')).toBe('humanize_speed takes one of fastest, fast, natural, relaxed')
    for (const seed of [-1, 1.5, 2 ** 32, '7']) {
      expect(settings.set('humanize_seed', seed, 't1')).toBe('humanize_seed takes an integer from 0 to 4294967295, or null')
    }
    expect(settings.set('humanize_seed', 0xffff_ffff)).toEqual({ ...INITIAL, humanize_seed: 0xffff_ffff })
    expect(settings.perTab(['t1'])).toEqual({})
  })

  it('builds one hand, keeps it across speeds and tabs, and rebuilds it for another seed', () => {
    let drawn = 0
    const settings = new BrowserSettings(INITIAL, () => { drawn += 1; return 1234 })
    expect(settings.activeHand()).toBeUndefined()
    const first = settings.hand({ ...INITIAL, humanize: true })
    expect(drawn).toBe(1)
    expect(first.tempo).toBe(TEMPOS.fast)
    const slower = settings.hand({ ...INITIAL, humanize: true, humanize_speed: 'relaxed' })
    expect(slower).toBe(first)
    expect(slower.tempo).toBe(TEMPOS.relaxed)
    expect(settings.activeHand()?.seed).toBeNull()
    const pinned = settings.hand({ ...INITIAL, humanize_seed: 77 })
    expect(pinned).not.toBe(first)
    expect(settings.hand({ ...INITIAL, humanize_seed: 77 })).toBe(pinned)
    expect(drawn).toBe(1)
    const view = settings.activeHand()
    expect(view?.seed).toBe(77)
    expect(view?.speed).toBe(Math.round(pinned.persona.speed * 1_000) / 1_000)
    expect(new BrowserSettings(INITIAL).hand({ ...INITIAL, humanize_seed: 77 }).persona).toEqual(pinned.persona)
  })
})
