/**
 * The keyboard and pointer tools beyond click and type, as Claude in Chrome's
 * computer tool offers them: `headless_browser_key` presses keys and chords at
 * the focused element, `headless_browser_hover` moves the mouse over an
 * element or a point without pressing, `headless_browser_drag` drags from
 * one point to another, `headless_browser_wait` lets a page settle,
 * `headless_browser_resize` sets a tab's viewport, and `headless_browser_focus_tab`
 * brings a tab to the front as Claude in Chrome's set_tab_focus does.
 *
 * Each one acts on the page, so a page the user holds refuses it, and each
 * press the action guard would refuse as a click or a type comes back as a
 * `blocked` result instead.
 *
 * @module @deepseek-ai/dsh-headless-browser/input-tools
 */

import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { chordName, MAX_KEY_REPEAT, parseKeys, type KeyChord } from './keys.ts'
import type { ActionOutcome, KeyOutcome, TargetRequest, ViewportPoint, ViewportSize } from './session.ts'
import type { TakeoverState } from './takeover.ts'
import {
  acting,
  attempt,
  AX_ID_ROUTE,
  BLOCKED_SCHEMA,
  describeTarget,
  DOWNLOADS_SCHEMA,
  ERROR_SCHEMA,
  guarded,
  openedFields,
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
  drag(from: ViewportPoint, to: ViewportPoint, tabId?: string, allowOrigin?: boolean): Promise<ActionOutcome>
  resize(size: ViewportSize, tabId?: string): Promise<ViewportSize & { readonly url: string }>
  focusTab(tabId: string, focusWindow: boolean): Promise<{ readonly tab: string; readonly url: string; readonly window?: 'raised' | 'headless' }>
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

/** Longest wait one call takes, in seconds, as Claude in Chrome caps it. */
export const MAX_WAIT_SECONDS = 10

/** Smallest and largest viewport a resize sets, in CSS pixels: a small phone to a 4K screen. */
export const VIEWPORT_LIMITS = { minWidth: 320, maxWidth: 3840, minHeight: 240, maxHeight: 2160 } as const

/** Arguments accepted by `headless_browser_drag`. */
interface DragArgs {
  readonly x: number
  readonly y: number
  readonly toX: number
  readonly toY: number
  readonly allowOrigin?: boolean
  readonly tab?: string
}

/**
 * Register `headless_browser_key`, `headless_browser_hover`, `headless_browser_drag`, `headless_browser_wait`, and
 * `headless_browser_resize`.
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
          ...openedFields(outcome),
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

  register(ctx, defineTool({
    name: 'headless_browser_drag',
    description: 'Drag with the left button from one viewport point to another, as a person drags a slider, a map, a card between columns, or a file onto a drop zone; the pointer travels in steps, so the page sees the drag. Both points are judged like a click at a point, so a drag that starts on or drops onto a control the guard refuses comes back blocked. Take a snapshot first to read the points off it.',
    parameters: {
      x: { type: 'number', required: true, description: 'Viewport x in CSS pixels where the button goes down.' },
      y: { type: 'number', required: true, description: 'Viewport y in CSS pixels where the button goes down.' },
      toX: { type: 'number', required: true, description: 'Viewport x in CSS pixels where the button comes up.' },
      toY: { type: 'number', required: true, description: 'Viewport y in CSS pixels where the button comes up.' },
      allowOrigin: { type: 'boolean', description: 'Allow a move to another registrable domain; only after the owner agreed.' },
      tab: { type: 'string', description: 'Tab id to drag in; the active tab when omitted.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              dragged: { type: 'string', required: true },
              url: { type: 'string', required: true },
              note: { type: 'string' },
            },
          },
          BLOCKED_SCHEMA,
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: async (args: DragArgs) => {
      if (Math.min(args.x, args.y, args.toX, args.toY) < 0) return { error: 'x, y, toX, and toY must not be negative' }
      const dragged = `(${String(args.x)}, ${String(args.y)}) to (${String(args.toX)}, ${String(args.toY)})`
      return await guarded(deps, `dragging ${dragged}`, async () => {
        const outcome = await deps.browser.drag({ x: args.x, y: args.y }, { x: args.toX, y: args.toY }, args.tab, args.allowOrigin === true)
        return { dragged, url: outcome.url, ...outcomeFields(outcome.url, outcome) }
      })
    },
    presentCall: args => ({ card: 'generic', title: `Drag (${String(args.x)}, ${String(args.y)}) to (${String(args.toX)}, ${String(args.toY)})`, kind: 'execute' }),
  }))

  register(ctx, defineTool({
    name: 'headless_browser_wait',
    description: `Wait up to ${String(MAX_WAIT_SECONDS)} seconds for a page to finish something it shows in progress (a spinner, a list that loads, an upload), then read or snapshot it again. It touches no page.`,
    parameters: {
      seconds: { type: 'number', required: true, description: `Seconds to wait, 0 to ${String(MAX_WAIT_SECONDS)}; fractions allowed.` },
    },
    output: {
      schema: {
        oneOf: [
          { type: 'object', additionalProperties: false, properties: { waited: { type: 'number', required: true } } },
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    // Waiting touches no page, so it stays available while the user holds control.
    execute: async (args: { seconds: number }, exec) => {
      if (args.seconds < 0 || args.seconds > MAX_WAIT_SECONDS) return { error: `seconds must be 0 to ${String(MAX_WAIT_SECONDS)}` }
      return await attempt('waiting', async () => {
        await delay(args.seconds * 1000, undefined, { signal: exec.signal })
        return { waited: args.seconds }
      })
    },
    presentCall: args => ({ card: 'generic', title: `Wait ${String(args.seconds)} s`, kind: 'other' }),
  }))

  register(ctx, defineTool({
    name: 'headless_browser_resize',
    description: 'Set a tab\'s viewport to a width and height in CSS pixels, so the page lays itself out as on that screen (390x844 for a phone, 1920x1080 for a wide desktop); other tabs keep their size. Later snapshots and points use the new size.',
    parameters: {
      width: { type: 'integer', required: true, description: `Viewport width, ${String(VIEWPORT_LIMITS.minWidth)} to ${String(VIEWPORT_LIMITS.maxWidth)}.` },
      height: { type: 'integer', required: true, description: `Viewport height, ${String(VIEWPORT_LIMITS.minHeight)} to ${String(VIEWPORT_LIMITS.maxHeight)}.` },
      tab: { type: 'string', description: 'Tab id to resize; the active tab when omitted.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              width: { type: 'integer', required: true },
              height: { type: 'integer', required: true },
              url: { type: 'string', required: true },
            },
          },
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: async (args: { width: number; height: number; tab?: string }) => {
      const { minWidth, maxWidth, minHeight, maxHeight } = VIEWPORT_LIMITS
      if (args.width < minWidth || args.width > maxWidth || args.height < minHeight || args.height > maxHeight) {
        return { error: `width must be ${String(minWidth)} to ${String(maxWidth)} and height ${String(minHeight)} to ${String(maxHeight)}` }
      }
      return await acting(deps, 'resizing the tab', async () => await deps.browser.resize({ width: args.width, height: args.height }, args.tab))
    },
    presentCall: args => ({ card: 'generic', title: `Resize to ${String(args.width)}x${String(args.height)}`, kind: 'execute' }),
  }))

  register(ctx, defineTool({
    name: 'headless_browser_focus_tab',
    description: 'Bring a tab to the user\'s attention, as Claude in Chrome\'s set_tab_focus does: it becomes the active tab, the one the'
      + ' take-over view shows and calls without tab act on. Automation never needs it, since every tool takes a tab; use it when'
      + ' the user should look at that page: they asked to follow along, a decision or confirmation is due before something'
      + ' consequential, a result they wait for is ready, or the page works only while it is in front. Routine progress does not'
      + ' warrant it.',
    parameters: {
      tab: { type: 'string', required: true, description: 'Tab id to bring to the front; headless_browser_tabs lists them.' },
      focusWindow: { type: 'boolean', description: 'Also restore and raise the browser window above other applications, interrupting the user; for a headed browser only, and only when that is warranted.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              tab: { type: 'string', required: true },
              url: { type: 'string', required: true },
              window: { type: 'string', enum: ['raised', 'headless'] },
            },
          },
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: async (args: { readonly tab: string; readonly focusWindow?: boolean }) =>
      await acting(deps, 'focusing the tab', async () => await deps.browser.focusTab(args.tab, args.focusWindow === true)),
    presentCall: args => ({ card: 'generic', title: `Bring ${args.tab} to the front`, kind: 'execute' }),
  }))
}
