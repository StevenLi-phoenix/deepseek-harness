/**
 * The keyboard and pointer tools beyond click and type, as Claude in Chrome's
 * computer tool offers them: `headless_browser_key` presses keys and chords at
 * the focused element, and `headless_browser_hover` moves the mouse over an
 * element or a point without pressing.
 *
 * Each one acts on the page, so a page the user holds refuses it, and each
 * press the action guard would refuse as a click or a type comes back as a
 * `blocked` result instead.
 *
 * @module @deepseek-ai/dsh-headless-browser/input-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { chordName, MAX_KEY_REPEAT, parseKeys, type KeyChord } from './keys.ts'
import type { ActionOutcome, KeyOutcome, TargetRequest } from './session.ts'
import type { TakeoverState } from './takeover.ts'
import {
  AX_ID_ROUTE,
  BLOCKED_SCHEMA,
  describeTarget,
  DOWNLOADS_SCHEMA,
  downloadFields,
  ERROR_SCHEMA,
  guarded,
  outcomeFields,
  POPUPS_SCHEMA,
  registerTool,
  renderJson,
  TARGET_SCHEMA,
  targetOf,
  type TargetArgs,
} from './tools.ts'

/** The browser operations the input tools call; the session class satisfies them. */
export interface InputToolBrowser {
  press(chords: readonly KeyChord[], repeat: number, tabId?: string, allowOrigin?: boolean): Promise<KeyOutcome>
  hover(request: TargetRequest, tabId?: string): Promise<ActionOutcome>
}

/** What the input tools act on. */
export interface InputToolDeps {
  readonly browser: InputToolBrowser
  readonly takeover: TakeoverState
}

/** Arguments accepted by `headless_browser_key`. */
interface KeyArgs {
  readonly text: string
  readonly repeat?: number
  readonly allowOrigin?: boolean
  readonly tab?: string
}

/**
 * Register `headless_browser_key` and `headless_browser_hover`.
 * @param ctx - the mounting scope's context.
 * @param deps - the browser and the control state.
 * @param register - optional scoped registration decorator.
 */
export function registerInputTools(ctx: Context, deps: InputToolDeps, register = registerTool): void {
  register(ctx, defineTool({
    name: 'headless_browser_key',
    description: 'Press keys in a tab as a person at the keyboard would: each key goes to the element that has the focus (the field a click or type left it in, else the page). An Enter or Space press on a focused button or link is judged like a click, and a typed character in a field like a type, so either can come back blocked. Use it for Escape on a dialog, ArrowDown through a list, Tab between fields, or a shortcut such as ctrl+a; to write text into a field, use headless_browser_type.',
    parameters: {
      text: {
        type: 'string',
        required: true,
        description: 'Space-separated keys or chords, such as "Backspace Backspace Delete", "Escape", "Tab Tab Enter", or "ctrl+a" (cmd+a on a Mac). A chord joins ctrl, shift, alt, or cmd to the key with +. Keys: Enter (Return), Tab, Escape, Backspace, Delete, Space, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, F1-F12, or one character. Page zoom chords (ctrl+=, cmd+-, ctrl+0) are refused: take a snapshot with a region instead.',
      },
      repeat: { type: 'integer', description: `Times to press the whole sequence, 1 to ${String(MAX_KEY_REPEAT)}; 1 when omitted.` },
      allowOrigin: { type: 'boolean', description: 'Allow a move to another registrable domain; only after the owner agreed.' },
      tab: { type: 'string', description: 'Tab id to press keys in; the active tab when omitted.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              pressed: { type: 'string', required: true },
              repeat: { type: 'integer' },
              url: { type: 'string', required: true },
              downloads: DOWNLOADS_SCHEMA,
              popups: POPUPS_SCHEMA,
            },
          },
          BLOCKED_SCHEMA,
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: async (args: KeyArgs) => {
      const parsed = parseKeys(args.text)
      if (!parsed.ok) return { error: parsed.error }
      // A model that fills every argument sends repeat 0 for the single press it means.
      const repeat = args.repeat === undefined || args.repeat === 0 ? 1 : args.repeat
      if (repeat < 1 || repeat > MAX_KEY_REPEAT) return { error: `repeat must be 1 to ${String(MAX_KEY_REPEAT)}` }
      const pressed = parsed.chords.map(chordName).join(' ')
      return await guarded(deps, `pressing ${pressed}`, async () => {
        const outcome = await deps.browser.press(parsed.chords, repeat, args.tab, args.allowOrigin === true)
        return {
          pressed,
          ...repeat === 1 ? {} : { repeat },
          url: outcome.url,
          ...outcome.downloads === undefined ? {} : downloadFields(outcome.downloads),
          ...outcome.popups === undefined ? {} : { popups: outcome.popups.map(popup => ({ ...popup })) },
        }
      })
    },
    presentCall: args => ({ card: 'generic', title: `Press ${args.text}`, kind: 'execute' }),
  }))

  register(ctx, defineTool({
    name: 'headless_browser_hover',
    description: 'Move the mouse over an element or a viewport point without clicking, to open a menu or tooltip that shows on hover; then read or snapshot the page to see it. A selector\'s matches are scored and the element a person would reach wins; a hidden one comes back blocked.',
    parameters: {
      selector: { type: 'string', description: 'CSS selector; every match is scored and the element a person would reach wins.' },
      axId: { type: 'string', description: AX_ID_ROUTE },
      x: { type: 'number', description: 'Viewport x in CSS pixels; give with y and no selector.' },
      y: { type: 'number', description: 'Viewport y in CSS pixels; give with x and no selector.' },
      tab: { type: 'string', description: 'Tab id to hover in; the active tab when omitted.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              hovered: { type: 'string', required: true },
              url: { type: 'string', required: true },
              target: TARGET_SCHEMA,
            },
          },
          BLOCKED_SCHEMA,
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: async (args: Omit<TargetArgs, 'allowOrigin'> & { tab?: string }) => {
      const parsed = targetOf(args)
      if (!parsed.ok) return { error: parsed.error }
      return await guarded(deps, `hovering over ${describeTarget(parsed.request)}`, async () => {
        const outcome = await deps.browser.hover(parsed.request, args.tab)
        return { hovered: outcome.target?.ref ?? describeTarget(parsed.request), url: outcome.url, ...outcomeFields(outcome.url, outcome) }
      })
    },
    presentCall: args => ({
      card: 'generic',
      title: `Hover over ${args.selector ?? args.axId ?? (args.x === undefined ? 'a point' : `(${String(args.x)}, ${String(args.y ?? 0)})`)}`,
      kind: 'execute',
    }),
  }))
}
