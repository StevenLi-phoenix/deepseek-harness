/**
 * The settings tools over a fake browser: what get_config reports, what
 * set_config changes and refuses, and the result fields the model reads.
 */

import { Context } from '@deepseek-ai/cordis'
import { validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { BrowserSettings, SETTING_KEYS } from '../src/settings.ts'
import { registerSettingsTools } from '../src/settings-tools.ts'

/**
 * The run context a tool body receives. These tools read none of it; the ids are
 * minted here because the executor that normally brands them is not in the test.
 */
const EXEC: ToolRunContext = {
  callId: 'settings-tools-call' as ToolRunContext['callId'],
  rootCallId: 'settings-tools-call' as ToolRunContext['rootCallId'],
  name: 'settings-tools',
  arguments: {},
  token: Symbol('settings-tools') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

function setup() {
  const settings = new BrowserSettings({ humanize: false, humanize_speed: 'fast', humanize_seed: null, audit_mode: 'off' }, () => 99)
  const logged: unknown[][] = []
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  registerSettingsTools(ctx, {
    browser: { tabsState: () => [{ id: 't1', url: 'about:blank', title: '', loading: false, active: true }, { id: 't2', url: 'about:blank', title: '', loading: false, active: false }] },
    settings,
    log: { info: (...args: unknown[]) => { logged.push(args) } },
  })
  return {
    settings,
    logged,
    definitions,
    call: async (name: string, args: object): Promise<unknown> => {
      const definition = definitions.get(name)
      if (definition === undefined) throw new Error(`no tool named ${name}`)
      const value = await definition.execute(args, EXEC)
      // The pipeline refuses a result its output schema does not admit, so every call here is held to it too.
      expect(validateJsonSchemaValue(definition.output.schema, JSON.parse(JSON.stringify(value)))).toEqual([])
      return value
    },
  }
}

describe('reading the settings', () => {
  it('reports the default, the overrides, the catalog, and no hand before one is built', async () => {
    const { call } = setup()
    expect(await call('headless_browser_get_config', {})).toEqual({
      default: { humanize: false, humanize_speed: 'fast', humanize_seed: null, audit_mode: 'off' },
      perTab: {},
      recognizedKeys: SETTING_KEYS,
      activeHand: null,
    })
  })

  it('reports the settings one tab uses, and refuses a tab that is not open', async () => {
    const { call, settings } = setup()
    settings.set('humanize', true, 't2')
    expect(await call('headless_browser_get_config', { tab: 't2' })).toMatchObject({
      perTab: { t2: { humanize: true } },
      effectiveForTab: { tab: 't2', config: { humanize: true, humanize_speed: 'fast', humanize_seed: null } },
    })
    expect(await call('headless_browser_get_config', { tab: 't9' })).toEqual({ error: 'no open tab has id t9; headless_browser_tabs lists the open tabs' })
  })
})

describe('changing a setting', () => {
  it('sets the default, builds the hand, and logs the change', async () => {
    const { call, logged } = setup()
    const result = await call('headless_browser_set_config', { key: 'humanize', value: true })
    expect(result).toMatchObject({
      key: 'humanize',
      value: true,
      scope: 'default (every tab)',
      effective: { humanize: true, humanize_speed: 'fast', humanize_seed: null },
      activeHand: { seed: null },
    })
    expect(logged).toEqual([['headless-browser: set %s to %s for %s', 'humanize', 'true', 'every tab']])
    expect(await call('headless_browser_get_config', {})).toMatchObject({ activeHand: { seed: null } })
  })

  it('overrides one tab, pins a seed, and clears with null', async () => {
    const { call } = setup()
    expect(await call('headless_browser_set_config', { key: 'humanize_seed', value: 42, tab: 't1' })).toMatchObject({
      scope: 'tab t1', effective: { humanize_seed: 42 }, activeHand: { seed: 42 },
    })
    expect(await call('headless_browser_set_config', { key: 'humanize_seed', value: null, tab: 't1' })).toMatchObject({
      value: null, effective: { humanize_seed: null },
    })
  })

  it('refuses a value the setting does not take, and a tab that is not open', async () => {
    const { call } = setup()
    expect(await call('headless_browser_set_config', { key: 'humanize_speed', value: 'warp' }))
      .toEqual({ error: 'humanize_speed takes one of fastest, fast, natural, relaxed' })
    expect(await call('headless_browser_set_config', { key: 'humanize', value: true, tab: 't7' }))
      .toEqual({ error: 'no open tab has id t7; headless_browser_tabs lists the open tabs' })
  })

  it('presents each call by what it does', () => {
    const { definitions } = setup()
    expect(definitions.get('headless_browser_get_config')?.presentCall?.({})).toEqual({ card: 'generic', title: 'Read browser settings', kind: 'read' })
    expect(definitions.get('headless_browser_set_config')?.presentCall?.({ key: 'humanize', value: true }))
      .toEqual({ card: 'generic', title: 'Set humanize', kind: 'execute' })
    expect(definitions.get('headless_browser_set_config')?.presentCall?.({ key: 'humanize', value: true, tab: 't1' }))
      .toEqual({ card: 'generic', title: 'Set humanize for t1', kind: 'execute' })
  })
})
