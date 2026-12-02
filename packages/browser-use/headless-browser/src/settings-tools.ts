/**
 * `headless_browser_get_config` and `headless_browser_set_config`, as Claude
 * in Chrome's get_config and set_config: read the browser's settings (the
 * default, each open tab's overrides, the catalog of recognized settings, and
 * the humanize hand in use) and change one, for every tab or for one tab. A
 * setting changes how later actions run, never a page, so a page the user
 * holds does not refuse it.
 *
 * @module @deepseek-ai/dsh-headless-browser/settings-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { TabInfo } from './input.ts'
import { SETTING_KEYS, type BrowserSettings, type SettingKey, type SettingValue } from './settings.ts'
import { ERROR_SCHEMA, registerTool, renderJson } from './tools.ts'

/** The browser state the settings tools read; the session class satisfies it. */
export interface SettingsToolBrowser {
  tabsState(): TabInfo[]
}

/** What the settings tools use. */
export interface SettingsToolDeps {
  readonly browser: SettingsToolBrowser
  readonly settings: BrowserSettings
  readonly log: Pick<Context['logger'], 'info'>
}

/** A seed, or null for a fresh hand. */
const SEED_SCHEMA = { oneOf: [{ type: 'integer' }, { type: 'null' }] } as const

/** A value some setting takes. */
const VALUE_SCHEMA = { oneOf: [{ type: 'boolean' }, { type: 'string' }, { type: 'integer' }, { type: 'null' }] } as const

/** Every setting's value. */
const VALUES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    humanize: { type: 'boolean', required: true },
    humanize_speed: { type: 'string', required: true },
    humanize_seed: { ...SEED_SCHEMA, required: true },
    audit_mode: { type: 'string', required: true },
  },
} as const

/** The humanize hand in use. */
const HAND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    seed: SEED_SCHEMA,
    speed: { type: 'number', required: true },
    steadiness: { type: 'number', required: true },
    overshoot: { type: 'number', required: true },
    typeTempo: { type: 'number', required: true },
  },
} as const

/** Arguments of `headless_browser_set_config`. */
interface SetArgs {
  readonly key: SettingKey
  readonly value: SettingValue
  readonly tab?: string
}

/** The setting names, for the key parameter. */
const KEYS = Object.keys(SETTING_KEYS) as SettingKey[]

/**
 * The reason a tab id names no open tab.
 * @param browser - the browser.
 * @param tab - the tab id.
 * @returns the error, or nothing when the tab is open.
 */
function unknownTab(browser: SettingsToolBrowser, tab: string | undefined): string | undefined {
  if (tab === undefined || browser.tabsState().some(open => open.id === tab)) return undefined
  return `no open tab has id ${tab}; headless_browser_tabs lists the open tabs`
}

/**
 * Register `headless_browser_get_config` and `headless_browser_set_config`.
 * @param ctx - the mounting scope's context.
 * @param deps - the browser and its settings.
 * @param register - optional scoped registration decorator.
 */
export function registerSettingsTools(ctx: Context, deps: SettingsToolDeps, register = registerTool): void {
  const { browser, settings } = deps
  const open = (): string[] => browser.tabsState().map(tab => tab.id)

  /**
   * The settings get_config reports.
   * @param tab - the tab whose settings to add, if any.
   * @returns the report, or an error for a tab that is not open.
   */
  const readSettings = (tab: string | undefined) => {
    const error = unknownTab(browser, tab)
    if (error !== undefined) return { error }
    return {
      default: settings.defaults,
      perTab: settings.perTab(open()),
      recognizedKeys: SETTING_KEYS,
      activeHand: settings.activeHand() ?? null,
      ...tab === undefined ? {} : { effectiveForTab: { tab, config: settings.effective(tab) } },
    }
  }

  register(ctx, defineTool({
    name: 'headless_browser_get_config',
    description: 'Read the browser settings, as Claude in Chrome\'s get_config does: the default (every tab), each open tab\'s'
      + ' overrides, recognizedKeys (what each setting does; read it before setting one), and activeHand, the humanize'
      + ' persona in use (null before the first humanized action). Pass tab to also see the settings that tab uses.',
    parameters: {
      tab: { type: 'string', description: 'Also report the settings this tab uses: its overrides over the default.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              default: { ...VALUES_SCHEMA, required: true },
              perTab: { type: 'object', additionalProperties: true, required: true },
              recognizedKeys: { type: 'object', additionalProperties: true, required: true },
              activeHand: { oneOf: [HAND_SCHEMA, { type: 'null' }], required: true },
              effectiveForTab: {
                type: 'object',
                additionalProperties: false,
                properties: { tab: { type: 'string', required: true }, config: { ...VALUES_SCHEMA, required: true } },
              },
            },
          },
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: (args: { readonly tab?: string }) => Promise.resolve(readSettings(args.tab)),
    presentCall: () => ({ card: 'generic', title: 'Read browser settings', kind: 'read' }),
  }))

  /**
   * Change one setting as set_config asks.
   * @param args - the setting, its value, and the tab to override it for.
   * @returns what the scope now uses, or the reason the change was refused.
   */
  const change = (args: SetArgs) => {
    const missing = unknownTab(browser, args.tab)
    if (missing !== undefined) return { error: missing }
    const effective = settings.set(args.key, args.value, args.tab)
    if (typeof effective === 'string') return { error: effective }
    deps.log.info('headless-browser: set %s to %s for %s', args.key, JSON.stringify(args.value), args.tab ?? 'every tab')
    // Build the hand now, so a pinned seed or a new speed can be read back before an action relies on it.
    const hand = args.key.startsWith('humanize') ? settings.hand(effective) : undefined
    return {
      key: args.key,
      value: args.value,
      scope: args.tab === undefined ? 'default (every tab)' : `tab ${args.tab}`,
      effective,
      ...hand === undefined ? {} : { activeHand: settings.viewOf(hand) },
    }
  }

  register(ctx, defineTool({
    name: 'headless_browser_set_config',
    description: 'Change one browser setting, as Claude in Chrome\'s set_config does; read headless_browser_get_config first'
      + ' for what each does. Without tab it sets the default for every tab; with tab it overrides the setting for that'
      + ' tab alone (an override wins, and goes when the tab closes). A null value clears it: a tab goes back to the'
      + ' default, the default to the browser\'s configuration. A setting lasts until it is changed or the browser plugin'
      + ' restarts.',
    parameters: {
      key: { type: 'string', required: true, enum: KEYS, description: 'The setting, as get_config lists it.' },
      value: { ...VALUE_SCHEMA, required: true, description: 'Its new value: true or false, a speed name, an integer seed, or null to clear it.' },
      tab: { type: 'string', description: 'Override the setting for this tab only, instead of the default for every tab.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              key: { type: 'string', required: true },
              value: { ...VALUE_SCHEMA, required: true },
              scope: { type: 'string', required: true },
              effective: { ...VALUES_SCHEMA, required: true },
              activeHand: HAND_SCHEMA,
            },
          },
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: (args: SetArgs) => Promise.resolve(change(args)),
    presentCall: args => ({ card: 'generic', title: `Set ${args.key}${args.tab === undefined ? '' : ` for ${args.tab}`}`, kind: 'execute' }),
  }))
}
