/**
 * One persistent Chromium per plugin instance. The profile directory is the
 * browser's own state, so sign-ins survive a host restart; the launch is lazy
 * and single-flight, because the first tool call and the first page view race
 * each other and one Chromium must win.
 *
 * The browser keeps a tab model over that one context. Tools and the take-over
 * page act on the active tab unless they name another, and every tab shares the
 * profile, cookies, and context; only the page and its CDP session differ.
 *
 * @module @deepseek-ai/dsh-headless-browser/session
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { basename, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { chromium, selectors, type BrowserContext, type CDPSession, type ElementHandle, type FileChooser, type Frame, type JSHandle, type Locator, type Page, type Request, type Response } from 'playwright-core'
import { CaptchaWatch, type CaptchaView } from './captcha.ts'
import { probeChallenge, readChallengeFacts, type ChallengeFacts } from './challenge.ts'
import { DEFAULT_DISPLAY_SIZE, DEFAULT_TAB_IDLE_MINUTES, type Config } from './config.ts'
import { cookieSnapshot, cookieSummary, type CookieResult } from './cookies.ts'
import { DOWNLOAD_START_WAIT_MS, DownloadStore, ensureDownloadPrefs, isDownloadStarting, type DownloadRecord } from './downloads.ts'
import { AxRefs, type ElementTree, type ElementTreeRequest, type FoundElements } from './ax-refs.ts'
import { firstLine } from './error.ts'
import { childFrames, embeddedFrames, formFrames } from './frames.ts'
import {
  ActionGuard, ActionRefusedError, blockedAction, pageOrigin, refusalOf, untrusted,
  type Decision, type PointChoice, type PointDecisionInput, type TargetChoice, type TargetDecisionInput,
} from './guard.ts'
import type { InputCommand, TabInfo, TabMessage } from './input.ts'
import { browserProcesses, killBrowserSync, recoverStaleProfile, removeBrowserOwner, writeBrowserOwner, type ProfileProbe } from './profile.ts'
import { FIELD_SELECTOR, quoteFieldSelector, readField, readFieldFacts, registerFieldEngine, yesNoOption, type FieldFacts, type YesNoOption } from './fields.ts'
import { findNearMisses, identifierKey, missAdvice, selectorKey } from './near-miss.ts'
import { coverSentences, uncover } from './mask.ts'
import {
  readText, SelectorMissError,
  type PageScreen, type ReadPage, type ReadRequest, type ReadResult,
} from './read.ts'
import { cdpScrollChannel, scrollPage, type ScrollRequest, type ScrollResult } from './scroll.ts'
import {
  findPickerSearch, isComboboxInput, isPickerOpen, isPickerTrigger, matchOption, matchSuggestion, optionMiss, readComboboxOptions,
  readOptions, readPickerChoice, readPickerOptions, readSelectOptions, suggestionList, type SelectOption, type Suggestion,
} from './select.ts'
import type { KeepalivePage } from './keepalive.ts'
import { deniedJobUrl, JobNavigationRefused, protectJobPage, safeHost } from './job-apply-network.ts'
import { JobSnapshots, type SnapshotMiss } from './job-snapshots.ts'
import { needsVirtualDisplay, startVirtualDisplay, type DisplayDeps, type VirtualDisplay } from './display.ts'
import { applyStealth, identityApplies, stealthIdentity, stealthLaunch, type StealthLaunchOptions } from './stealth.ts'
import type { TabStore } from './tab-store.ts'
import { TOGGLE_POLL_MS, TOGGLE_SETTLE_MS, parseToggle, readToggle, shownState, stateWord, toggleWanted, type ToggleState } from './toggle.ts'
import { BrowserTabs, MAX_TABS, ResumeTabError, TabLimitError, TabNavigationError, type ActiveTab, type ClosedTab, type ListedTab, type PopupTab, type ResumedTab, type ResumeProbe, type ResumeTarget } from './tabs.ts'
import {
  findFileInputCover, findHiddenTextHolder, findSameNameCover, findSelectStandIn, findToggleAim, findToggleStandIn,
  probeElement, readElementFacts,
  scoreVisibility, undrawn,
  VISIBILITY_THRESHOLD,
  type ElementFacts,
} from './visibility.ts'
import { stripInvisible, visibleText, type SeenText } from './visible-text.ts'
import { MAIN_CONTENT_SELECTORS, MIN_MAIN_TEXT, mainContent, mainPlace, parseMainFacts, type MainFacts } from './main-content.ts'
import { isIllegalReturn, pinnedExpression, SCRIPT_TIMEOUT_MS, scriptOutcome, type EvaluateAnswer, type ScriptOutcome } from './javascript.ts'
import { chordName, keyRole, typedText, type KeyChord } from './keys.ts'
import { dropAt } from './drop.ts'
import { LeaveRefusedError, wouldPromptOnLeave } from './leave.ts'
import { PageLog, type ConsoleQuery, type LogView, type NetworkQuery } from './page-log.ts'
import { RendererWatchdog, type RendererWatchdogDeps } from './renderer-watchdog.ts'
import { ServiceWorkerReaper, type ServiceWorkerReaperDeps } from './service-worker-reaper.ts'
import { acceptsTyping, planClick, planDrag, planHover, planType, runPlan, sampleInBox, thinkDelay, type HumanHand, type HumanStep, type PlanInput } from './humanize.ts'
import type { BrowserSettings } from './settings.ts'
import { cdpAuditChannel, cdpWorldChannel, type AuditLog } from './audit.ts'
import { setCdpStealth, type CdpStealthDeps } from './cdp-stealth.ts'
import { checkGpu } from './gpu.ts'
import { TEACH_BINDING, TEACH_WORLD, teachSource } from './teach.ts'
import { pollPage, selectorCheckScript, type PageWaitOutcome, type PageWaitRequest } from './wait.ts'

/** How long a context gets to close before shutdown stops waiting for it. */
export const SHUTDOWN_TIMEOUT_MS = 10_000

/**
 * How long a click waits for a download it may have started. A download event
 * follows the click within about a hundred milliseconds; a click that downloads
 * nothing pays this once.
 */
export const CLICK_DOWNLOAD_WAIT_MS = 250

/** How long choosing a `<select>` option waits; the option was just read, so a long wait only hides a stuck page. */
const SELECT_TIMEOUT_MS = 5_000

/** How long a searchable dropdown may take to list options after typing; an address lookup answers from the network. */
const COMBOBOX_WAIT_MS = 2_500

/** How often the dropdown's list is read while waiting for it. */
const COMBOBOX_POLL_MS = 250

/** Let segmented widgets finish handling one key before sending the next. */
const FIELD_KEY_SETTLE_MS = 55

/** How long a listed option may take to finish appearing (a fade or slide-in) before the guard judges it. */
const OPTION_SETTLE_MS = 1_500

/**
 * How long a page that switched pointer events off everywhere gets to take them again before the guard judges its
 * field: PeopleSoft does so while it saves a changed field, so Northwestern University's Confirm Password, right after
 * the password, scored pointerEvents 0 under the html element (2026-11-28). A target with no box that no style hides
 * gets as long to be drawn: LinkedIn's Next, right after a page change, scored area 0 (2026-11-28).
 */
const BUSY_SETTLE_MS = 3_000

/**
 * How long a selector that matches nothing gets to appear before the miss is
 * reported: a click that opens the next step returns before the step draws, and
 * the next call usually names an element of that step. The wait ends as soon as
 * a match attaches, so only a selector that is wrong pays all of it.
 */
export const MISS_SETTLE_MS = 1_500

/** How long a recovery waits after the old context closes, before it relaunches. */
export const RELAUNCH_SETTLE_MS = 1_500

/**
 * Failures that mean the context is gone rather than the request being wrong: a
 * browser that was killed under a live context, or a launch that came up while
 * the previous browser still owned the profile. Chromium's answer to a target
 * request in that state is `Target.createTarget: Failed to open a new tab`, and
 * Playwright's is `Target page, context or browser has been closed`.
 */
const LOST_CONTEXT = new RegExp([
  'Target\\.createTarget',
  'Failed to open a new tab',
  'Target page, context or browser has been closed',
  'browser has been closed',
  'Target closed',
  'Session closed',
  'ProcessSingleton',
  'has been disconnected',
  'Browser closed',
  'Protocol error \\(Target\\.',
].join('|'), 'iu')

/**
 * Whether one error says the browser context is gone, so a relaunch can put it back.
 * @param error - what the context or a page threw.
 * @returns whether a relaunch is worth trying.
 */
export function isLostContextError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return LOST_CONTEXT.test(text)
}

/** How the session reaches the browser and the machine; a test replaces every part. */
export interface SessionDeps {
  /** Launch a persistent context; the real Chromium by default. */
  readonly launch?: (profileDir: string, options: Record<string, unknown>) => Promise<BrowserContext>
  /** Wait between closing a lost context and relaunching; a timer by default. */
  readonly sleep?: (ms: number) => Promise<void>
  /** How the stale-profile check reads the machine. */
  readonly probe?: ProfileProbe
  /** Register the process-exit cleanup; `process.once('exit')` by default. */
  readonly onExit?: (run: () => void) => () => void
  /** Kill one browser pid; a synchronous `SIGKILL` by default. */
  readonly kill?: (pid: number) => boolean
  /** How the renderer watchdog lists, kills, and times renderers; `ps`, `SIGKILL`, and `Date.now` by default. */
  readonly renderers?: RendererWatchdogDeps
  /** How the service-worker reaper reaches the browser; a DevTools session on an open page by default. */
  readonly serviceWorkers?: Partial<ServiceWorkerReaperDeps>
  /** Plugin-owned metadata journal; direct callers can construct an ephemeral browser. */
  readonly tabStore?: TabStore
  /** How long a job-apply Session must make no browser call before another may take over its tabs. */
  readonly jobTabIdleMs?: number
  /** Whether the live agent registry reports a turn in progress for this Session. */
  readonly isSessionRunning?: (id: string) => boolean
  /** Clock for tab activity and scoped leases; tests pass a fake one. */
  readonly now?: () => number
  /** Screens page text before a read returns it or a screenshot shows it; reads are not screened without it. */
  readonly screen?: PageScreen
  /** Checks text before it is typed into a page; text is typed unchecked without it. */
  readonly checkWrite?: PageWriteCheck
  /** The runtime settings, whose humanize setting makes the pointer and keys move as a person's; actions are direct without it. */
  readonly settings?: BrowserSettings
  /** The host platform, which decides the reported identity and the virtual display; `process.platform` by default. */
  readonly platform?: NodeJS.Platform
  /** How a windowed browser's virtual display is started; Xvfb under `process.env` by default. */
  readonly display?: DisplayDeps
  /** How the `cdpStealth` switch reads the installed Playwright and the environment; the real ones by default. */
  readonly cdpStealth?: CdpStealthDeps
}

/**
 * Checks text an agent is about to type into a page.
 * @param text - the text as it would be typed.
 * @param url - the page typed into.
 * @throws with a reason the model may read when the text must not be typed or could not be checked.
 */
export type PageWriteCheck = (text: string, url: string) => Promise<void>

const JOB_OWNER_PREFIX = 'job-apply:'

function ownerSessionId(owner: string): string {
  return owner.startsWith(JOB_OWNER_PREFIX) ? owner.slice(JOB_OWNER_PREFIX.length) : owner
}
/** How long a job-apply tab must stay in an idle Session before another may take it over. */
export const JOB_TAB_IDLE_MS = 5 * 60_000

/** How long reading a job page's links may take before it counts as none. */
const JOB_LINK_READ_MS = 2_000

interface JobCall {
  readonly owner: string
  readonly guard: ActionGuard
}

/** In-memory attachment validated and read from one file descriptor. */
export interface UploadPayload {
  readonly name: string
  readonly mimeType: string
  readonly buffer: Buffer
}

/** The browser cannot run, so a tool reports the reason instead of retrying. */
export class BrowserUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BrowserUnavailableError'
  }
}

/** No tab is open, so there is nothing to close. */
export class NoOpenTabError extends Error {
  constructor() {
    super('no tab is open; call headless_browser_open before closing one')
    this.name = 'NoOpenTabError'
  }
}

/** What the status route and a tool result can say about the browser without launching it. */
export interface BrowserStatus {
  /** Whether a Chromium context is open. */
  readonly launched: boolean
  /** Identity of the current launch; changes after a restart. */
  readonly sessionId?: string
  /** URL of the active tab while one is open. */
  readonly url?: string
  /** Number of open tabs. */
  readonly tabs?: number
  /** Tabs automatically closed since the plugin mounted. */
  readonly evictedTabs: number
}

/** A screencast target: the active tab and the CDP session that carries its frames and input. */
export interface CastTarget {
  readonly tabId: string
  readonly cdp: CDPSession
}

/** Which element a mutating tool acts on. */
export interface ActionTarget {
  /** CSS selector; every match is scored and the element a person would reach wins. */
  readonly selector?: string
  /** Accessibility id from a page read; it names exactly one element. */
  readonly axId?: string
  /** Viewport point in CSS pixels; the action lands there and the guard inspects what it hit. */
  readonly point?: { readonly x: number; readonly y: number }
}

/** A part of the viewport, from its top-left corner (x0, y0) to its bottom-right corner (x1, y1), in CSS pixels. */
export interface SnapshotRegion {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

/** A saved screenshot. */
export interface SnapshotResult {
  /** The PNG's path, or the snapshot id a job-apply Session reads it by. */
  readonly path: string
  /** The page it captured. */
  readonly url: string
  /** Image pixels per CSS pixel, for a region; a point in the image is region corner plus image point divided by it. */
  readonly scale?: number
  /** The CAPTCHAs on the page that show, passed, or closed with no pass. */
  readonly captcha?: readonly CaptchaView[]
}

/** Largest scale a snapshot draws a region at. */
export const MAX_ZOOM_SCALE = 4

/** A viewport's width and height, in CSS pixels. */
export interface ViewportSize {
  readonly width: number
  readonly height: number
}

/** A point in the viewport, in CSS pixels. */
export interface ViewportPoint {
  readonly x: number
  readonly y: number
}

/** Mouse moves a drag takes between its two points, as Claude in Chrome's drag does, so a page sees the pointer travel. */
const DRAG_STEPS = 10

/** The smaller side assumed for a point's target, in CSS pixels, when a humanized move has no element to measure. */
const HUMAN_TARGET_SIZE = 24

/** How long a humanized press waits for a drawn point inside its element to be pressable before aiming at the centre. */
const HUMAN_AIM_TIMEOUT_MS = 1_000

/** The CDP modifier bit for Shift. */
const SHIFT_MODIFIER = 8

/** What a trial of a direct action takes: a position inside the element and a time limit. */
interface HumanTrial {
  readonly position?: { readonly x: number; readonly y: number }
  readonly timeout?: number
}

/** Where a humanized press or hover lands, and the element's smaller side, which sets how long the move takes. */
interface HumanAim {
  readonly point: ViewportPoint
  readonly size: number
}

/** One click or type request, as the model asked for it. */
export interface TargetRequest extends ActionTarget {
  /** Allow a move to another registrable domain, as the agent re-requested it after a refusal. */
  readonly allowOrigin?: boolean
}

/** A key held down through a click. */
export type ClickModifier = 'Alt' | 'Control' | 'Meta' | 'Shift'

/** How one click presses: the button, the presses in a row, and the keys held through them. */
export interface ClickPress {
  /** The mouse button; right fires the page's context menu handler. */
  readonly button: 'left' | 'right'
  /** Presses in a row: 2 is a double click, 3 a triple click. */
  readonly clickCount: 1 | 2 | 3
  /** Keys held down through every press, in the order they go down. */
  readonly modifiers: readonly ClickModifier[]
}

/** One left press with no key held, the click a person makes most. */
export const LEFT_CLICK: ClickPress = { button: 'left', clickCount: 1, modifiers: [] }

/** The element a type of "true" or "false" names: a checkbox or radio by its accessibility id or a selector. */
type ToggleTarget = { readonly axId: string } | { readonly selector: string }

/** How a type finishes once the text is in. */
export interface FillOptions {
  /** Press Enter in the field after typing, for a search box that lists its matches only on Enter. */
  readonly enter?: boolean
  /** An equivalent, documented résumé title for the same experience, used only by the title autocomplete. */
  readonly resumeTitle?: string
}

/** What a mutating tool reports about the element it acted on. */
export interface ActionOutcome {
  /** Page URL after the action settled. */
  readonly url: string
  /** The element that was chosen, for a selector or an accessibility id. */
  readonly target?: TargetChoice
  /** The point a coordinate action hit, with the element and score it found there. */
  readonly point?: PointChoice
  /** Files the action made the browser download, already saved. */
  readonly downloads?: readonly DownloadRecord[]
  /** Windows the action opened (a "Continue with Google" sign-in), each now a tab and the active one. */
  readonly popups?: readonly PopupTab[]
  /** The option a type chose, when the field was a native `<select>`. */
  readonly selected?: string
  /** The state a type of "true" or "false" left a checkbox or radio in. */
  readonly checked?: boolean
  /** The state that checkbox or radio showed before: checked, unchecked, mixed, selected, or not selected. */
  readonly previous?: string
  /** The CAPTCHAs on the page after a click or a drag that show, passed, or closed with no pass. */
  readonly captcha?: readonly CaptchaView[]
}

/** What a key press reports: the page it left, and the files and windows it opened. */
export type KeyOutcome = Pick<ActionOutcome, 'url' | 'downloads' | 'popups'>

/** What opening a URL settled on. */
export interface OpenResult {
  /** The tab's URL after the navigation. */
  readonly url: string
  /** The tab's document title. */
  readonly title: string
  /**
   * Id of the tab the URL loaded in. Agents sharing the browser pass it as `tab`
   * on every later call, since another agent can change the active tab.
   */
  readonly tab: string
  /** Files the URL turned out to be, already saved; set instead of a page. */
  readonly downloads?: readonly DownloadRecord[]
}

/** The element handle an accessibility id resolves to. */
export type AxTargetHandle = ElementHandle<Element>

/**
 * Resolves an accessibility id from a page read to the element it names. The
 * id map belongs to the read tool that produced the ids; this package consumes
 * it and keeps no second map, so an id can never name two different elements.
 */
export interface AxTargetResolver {
  /**
   * @param page - the page the id was read from.
   * @param axId - the id the model named.
   * @returns the element, or nothing when the id is unknown or the page moved since the read.
   */
  resolve(page: Page, axId: string): Promise<AxTargetHandle | undefined>
}

/** The entries a title field's list shows: a web component's suggestions, or the options of a plain listbox. */
interface TitleChoices {
  readonly suggestions: readonly Suggestion[]
  readonly options: readonly SelectOption[]
}

/** What a locator or an element handle both offer a guarded action. */
type Actionable = (Locator | ElementHandle<Element>) & {
  evaluate<R>(probe: (node: Element) => R): Promise<R>
  evaluate<R, A>(probe: (node: Element, arg: A) => R, arg: A): Promise<R>
  evaluateHandle<R>(probe: (node: Element) => R): Promise<JSHandle<R>>
}

/** Untrusted page text cut to one short line for an error. */
function shortText(text: string, max = 60): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** A file as a file input's `accept` judges it: its name and media type. */
interface AcceptedFile {
  readonly name: string
  readonly type: string
}

/** Media types of the extensions an application form is sent, for an `accept` that lists types instead of extensions. */
const UPLOAD_MEDIA_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  rtf: 'application/rtf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
}

/**
 * The files an attach sends, as `accept` judges them.
 * @param paths - absolute paths, or payloads with their own name and type.
 */
function acceptedFiles(paths: readonly string[] | readonly UploadPayload[]): AcceptedFile[] {
  return paths.map((file) => {
    if (typeof file !== 'string') return { name: file.name, type: file.mimeType }
    const name = basename(file)
    const extension = /\.([^.]+)$/u.exec(name)?.[1]?.toLowerCase() ?? ''
    return { name, type: UPLOAD_MEDIA_TYPES[extension] ?? '' }
  })
}

/**
 * Whether a file input's `accept` admits every file. No `accept` admits all; a
 * file of unknown type passes a type-only token, since the page has the last say.
 * Playwright serialises this function.
 * @param node - the file input.
 * @param files - the files' names and media types.
 */
function acceptsFiles(node: Element, files: readonly AcceptedFile[]): boolean {
  const tokens = ((node as HTMLInputElement).accept || '').split(',').map(token => token.trim().toLowerCase()).filter(token => token !== '')
  if (tokens.length === 0) return true
  return files.every((file) => {
    const name = file.name.toLowerCase()
    const type = file.type.toLowerCase()
    return tokens.some(token => token.startsWith('.')
      ? name.endsWith(token)
      : type === '' || (token.endsWith('/*') ? type.startsWith(token.slice(0, -1)) : type === token))
  })
}

/**
 * Choose the file input that takes the files: the one an index names, or else
 * the first whose `accept` admits them. SAP's SmartRecruiters form puts an
 * image-only avatar input before its résumé drop zones, so page order alone
 * sent a PDF where only pictures go.
 * @param ref - the selector or trigger, for errors.
 * @param inputs - candidate indices of the file inputs.
 * @param index - the index the call gave.
 * @param element - the candidate at an index.
 * @param files - the files.
 * @returns the candidate index and its position among the file inputs.
 * @throws Error - when the index is out of range, or no named input admits the files.
 */
async function pickFileInput(ref: string, inputs: readonly number[], index: number | undefined,
  element: (index: number) => Actionable, files: readonly AcceptedFile[]): Promise<{ readonly pick: number; readonly position: number }> {
  if (index !== undefined && inputs[index] === undefined) throw new Error(await indexOutOfRange(ref, inputs, index, element))
  const admits: boolean[] = []
  for (const candidate of inputs) admits.push(await element(candidate).evaluate(acceptsFiles, files))
  const position = index ?? admits.indexOf(true)
  const pick = inputs[position]
  if (pick !== undefined && admits[position] === true) return { pick, position }
  const names = files.map(file => file.name).join(', ')
  const which = await describeFileInputs(inputs, element)
  throw new Error(index === undefined
    ? `${ref}: none of its ${String(inputs.length)} file input(s) accepts ${names} (${which}); nothing was attached. Name the upload field the form asks for this file in.`
    : `${ref} index ${String(index)} does not accept ${names} (${which}); nothing was attached. Choose the index whose accept lists this file type.`)
}

/**
 * The error for an upload index past the file inputs a target found: the valid range, what each input is, and why one
 * may be missing (workers passed index 1 for a cover-letter field 44 times in one round, and most forms show that
 * field only after the résumé is attached).
 * @param ref - the selector or reference the inputs came from.
 * @param inputs - candidate indices of the file inputs.
 * @param index - the index the call gave.
 * @param element - the candidate at an index.
 */
async function indexOutOfRange(ref: string, inputs: readonly number[], index: number | undefined,
  element: (index: number) => Actionable): Promise<string> {
  return `${ref} matches ${String(inputs.length)} file input(s), so index runs from 0 to ${String(inputs.length - 1)} (${await describeFileInputs(inputs, element)});`
    + ` index ${String(index)} is out of range. A second upload field often appears only after the first takes a file:`
    + ' attach to index 0, read the form again, then upload to the field that appeared.'
}

/**
 * The first few file inputs, one entry each: position, name, id, accept and label.
 * @param inputs - candidate indices of the file inputs.
 * @param element - the candidate at an index.
 */
async function describeFileInputs(inputs: readonly number[], element: (index: number) => Actionable): Promise<string> {
  const described: string[] = []
  for (const [position, candidate] of inputs.slice(0, 6).entries()) {
    const facts = await element(candidate).evaluate((node) => {
      const input = node as HTMLInputElement
      const forLabel = input.id === '' ? undefined : [...document.querySelectorAll('label')].find(label => label.htmlFor === input.id)
      const label = forLabel?.textContent ?? input.closest('label')?.textContent ?? input.getAttribute('aria-label') ?? ''
      return [input.name && `name=${input.name}`, input.id && `id=${input.id}`, input.accept && `accept=${input.accept}`, label]
        .filter(Boolean).join(' ')
    }).catch(() => '')
    described.push(`${String(position)}: ${shortText(facts) || 'unnamed'}`)
  }
  return described.join('; ')
}

/**
 * What holds focus after a point click that reached no editable field, as a short tag, type, role and name, and a
 * selector that matches it by its id or else its name attribute: legacy iCIMS names its EEO selects
 * `icims_f_Veteran_DD` and gives them no such id, so the name shown bare was retried as `#icims_f_Veteran_DD`.
 * @param page - the tab's page.
 */
async function focusedDescription(page: Page | Frame): Promise<string> {
  const described = await page.evaluate(() => {
    let element = document.activeElement
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
    if (element === null || element === document.body || element === document.documentElement) return undefined
    const tag = element.tagName.toLowerCase()
    const type = element instanceof HTMLInputElement ? ` type=${element.type}` : ''
    const role = element.getAttribute('role')
    const name = element.getAttribute('aria-label') ?? element.getAttribute('name') ?? element.textContent
    const quoted = (key: string, value: string): string => `[${key}="${value.replace(/["\\]/gu, '\\$&')}"]`
    const field = element.getAttribute('name')
    let selector = field === null ? '' : tag + quoted('name', field)
    if (element.id !== '') selector = /^[A-Za-z_][\w-]*$/u.test(element.id) ? `#${element.id}` : quoted('id', element.id)
    return { text: `<${tag}${type}${role === null ? '' : ` role=${role}`}> ${name}`, selector }
  }).catch(() => undefined)
  if (described === undefined) return 'nothing (the page kept focus)'
  const selector = described.selector === '' ? '' : ` (selector ${shortText(described.selector, 120)})`
  return shortText(described.text, 90) + selector
}

/**
 * Press at a viewport point with the keys of a click held down. The page mouse
 * takes no modifiers, so the keys go down before the presses and come up after
 * them, even when a press throws.
 * @param page - the page the point is on.
 * @param at - the viewport point in CSS pixels.
 * @param press - the button, the presses in a row, and the keys held.
 */
async function clickAtPoint(page: Page, at: { readonly x: number; readonly y: number }, press: ClickPress): Promise<void> {
  for (const key of press.modifiers) await page.keyboard.down(key)
  try {
    await page.mouse.click(at.x, at.y, { button: press.button, clickCount: press.clickCount })
  } finally {
    for (const key of [...press.modifiers].reverse()) await page.keyboard.up(key)
  }
}

/** How many embedded pages deep a point is followed, as the mouse event that lands there is. */
const MAX_POINT_FRAMES = 3

/** Most fields one error or refusal lists. */
const MAX_LISTED_FIELDS = 6

/** Most fields a refusal reads to find the visible ones of the refused kind. */
const MAX_SCANNED_FIELDS = 80

/** What a viewport point reaches. */
interface PointHit {
  /** The element there, measured; nothing for a blank point. */
  readonly facts?: ElementFacts
  /** The embedded page the element is in, when the point was over one. */
  readonly frame?: Frame
}

/**
 * The element a click at a point reaches. Playwright serialises this function.
 * @param at - the point in this document's viewport, and whether job-apply runs it.
 * @returns the element, following open shadow roots down; in job-apply, the control or the labelled field it belongs to.
 */
function hitElement(at: { x: number; y: number; job: boolean }): Element | null {
  // Follow open shadow roots down, as the probe does, to the element a click there reaches.
  let hit = document.elementFromPoint(at.x, at.y)
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(at.x, at.y)
    if (inner === null || inner === hit) break
    hit = inner
  }
  if (at.job && hit !== null && hit.tagName !== 'IFRAME' && hit.tagName !== 'FRAME') {
    const control = 'a,button,input,textarea,select,label,[role=button],[role=link],[role=checkbox],[contenteditable=true]'
    let from: Element | null = hit
    while (from !== null) {
      const action: Element | null = from.closest(control)
      if (action instanceof HTMLLabelElement && action.control !== null) return action.control
      if (action !== null) return action
      const root = from.getRootNode()
      from = root instanceof ShadowRoot ? root.host : null
    }
  }
  return hit
}

/**
 * A document's window scroll. Playwright serialises this function.
 * @returns the scroll offsets in CSS pixels.
 */
function windowScroll(): { x: number; y: number } {
  return { x: window.scrollX, y: window.scrollY }
}

/**
 * Put a document's window scroll back. Playwright serialises this function.
 * @param to - the offsets {@link windowScroll} read.
 */
function scrollWindowTo(to: { x: number; y: number }): void {
  if (window.scrollX !== to.x || window.scrollY !== to.y) window.scrollTo({ left: to.x, top: to.y, behavior: 'instant' })
}

/**
 * Whether an element holds an embedded page. Playwright serialises this function.
 * @param element - the element a hit test or the focus reached.
 * @returns true for an iframe or frame.
 */
function isFrameElement(element: Element): boolean {
  return element.tagName === 'IFRAME' || element.tagName === 'FRAME'
}

/**
 * Where an embedded page's viewport starts, in its frame element's document: inside the frame's border and padding.
 * Playwright serialises this function.
 * @param frame - the iframe.
 * @returns the offset in CSS pixels.
 */
function frameContentOffset(frame: Element): { x: number; y: number } {
  const box = frame.getBoundingClientRect()
  // A computed padding is always a length in pixels.
  const style = window.getComputedStyle(frame)
  return {
    x: box.left + frame.clientLeft + Number.parseFloat(style.paddingLeft),
    y: box.top + frame.clientTop + Number.parseFloat(style.paddingTop),
  }
}

/**
 * The element that has the focus in a document, followed down open shadow roots. Playwright serialises this function.
 * @returns the focused element, or nothing.
 */
function focusedElement(): Element | null {
  let element = document.activeElement
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
  return element
}

/**
 * Whether a focused element takes typed text. Playwright serialises this function.
 * @param element - the focused element.
 * @returns true for a writable text input, textarea, or contenteditable element.
 */
function isEditableField(element: Element): boolean {
  return element instanceof HTMLElement && element.isContentEditable
    || element instanceof HTMLTextAreaElement && !element.readOnly
    || element instanceof HTMLInputElement && !element.readOnly && /^(?:text|search|email|tel|url|password|number)$/u.test(element.type)
}

/**
 * Whether a focused element is the document itself, as it is when nothing on the page has the focus. Playwright
 * serialises this function.
 * @param element - the focused element.
 * @returns true for the body or the root element.
 */
function isDocumentRoot(element: Element): boolean {
  return element === element.ownerDocument.body || element === element.ownerDocument.documentElement
}

/**
 * Whether a field is a plain one-line text input, the kind a typeahead without ARIA roles is built on (Lever's Current
 * location searches on keydown). Playwright serialises this function.
 * @param element - the field a type wrote.
 * @returns true for a writable text or search input.
 */
function isPlainTextInput(element: Element): boolean {
  return element instanceof HTMLInputElement && !element.readOnly && (element.type === 'text' || element.type === 'search')
}

/** A selector matched several fields a person can see, so typing would choose one of them by page order. */
export class AmbiguousTargetError extends Error {
  /**
   * @param ref - the selector.
   * @param count - how many visible fields it matched.
   * @param fields - one line per listed field: its words and a selector for it alone.
   */
  constructor(ref: string, count: number, fields: readonly string[]) {
    super(`${ref} matches ${String(count)} fields a person can see, so nothing was typed: page order would pick one of them,`
      + ` and an answer can land in the wrong field. The fields, as the page names them: ${fields.join('; ')}.`
      + ' Type again with the selector of the field you mean, or name it with field=<words of its label or question>.')
    this.name = 'AmbiguousTargetError'
  }
}

/**
 * One listed field: its words and a selector that names only it.
 * @param field - what the page reported.
 * @returns e.g. `"How did you hear about us?" → #q1`, or nothing when the field has neither words nor a selector.
 */
function fieldLine(field: FieldFacts): string | undefined {
  const words = field.words[0]
  const selector = field.selector ?? (words === undefined ? undefined : `field=${JSON.stringify(words.slice(0, 60))}`)
  if (selector === undefined) return undefined
  return `${labelOf(words)} → ${selector}`
}

/**
 * One of several alike fields a refused target matched: its words and its own selector, or its position in the match.
 * @param field - what the page reported.
 * @param positional - the match's position, such as `:nth-match(textarea, 2)` or `field="Title" >> nth=1`.
 * @returns e.g. `"Title" → field="Title" >> nth=1`.
 */
function alikeFieldLine(field: FieldFacts, positional: string): string {
  return `${labelOf(field.words[0])} → ${field.selector ?? positional}`
}

function labelOf(words: string | undefined): string {
  return words === undefined ? '(no label)' : JSON.stringify(shortText(words, 80))
}

/**
 * @param resolution - the candidates a target resolved to.
 * @returns indices of the candidates that are `input[type=file]`, in document order.
 */
/** The element handle behind a candidate, which a locator resolves to now. */
async function pin(element: Actionable): Promise<ElementHandle<Element>> {
  return 'elementHandle' in element ? await element.elementHandle() : element
}

async function fileInputsOf(resolution: Resolution): Promise<number[]> {
  const inputs: number[] = []
  for (let index = 0; index < resolution.facts.length; index += 1) {
    if (await resolution.element(index).evaluate(node => node instanceof HTMLInputElement && node.type === 'file')) inputs.push(index)
  }
  return inputs
}

function passwordInput(node: Element): boolean {
  return node instanceof HTMLInputElement && node.type === 'password'
}

/** Which half of a saved account a secret fill writes. */
export type SecretField = 'password' | 'username'

/**
 * Mark or unmark the file inputs in a page or embedded page, around an upload trigger's click.
 * @param scope - the page or embedded page the trigger is in.
 * @param on - whether to set the mark or take it off.
 */
async function markFileInputs(scope: Page | Frame, on: boolean): Promise<void> {
  const inputs = scope.locator('input[type=file]')
  const count = await inputs.count()
  for (let index = 0; index < count; index += 1) {
    await inputs.nth(index).evaluate((node, [name, set]) => { node.toggleAttribute(name, set) }, [FILE_INPUT_BEFORE, on] as const)
  }
}

/** Where `attachFiles` puts the files: a file input, or a control that opens the file chooser. */
export interface AttachTarget {
  /** CSS selector of an `input[type=file]`; hidden inputs are expected and allowed. */
  readonly selector?: string
  /** Which matching file input, in document order; when omitted, the first whose accept admits the files. */
  readonly index?: number
  /**
   * A visible control whose click opens the file chooser, guarded like a click;
   * one that names only file inputs is used as a selector is.
   */
  readonly trigger?: TargetRequest
}

/** What one attach did. */
export interface AttachOutcome {
  /** Page URL after the attach. */
  readonly url: string
  /** The selector or trigger that received the files. */
  readonly ref: string
  /** How many file inputs the selector matched, when a selector was used. */
  readonly inputs?: number
  /** The trigger the guard cleared, when one was used. */
  readonly target?: TargetChoice
  /** Which of the matched file inputs took the files, counted from 0, when a selector named several. */
  readonly index?: number
}

/** A secret fill that the page refused before any character was written. */
export class SecretFieldError extends Error {
  override readonly name = 'SecretFieldError'
}

/** How long a trigger click waits for the file chooser. */
const FILE_CHOOSER_WAIT_MS = 10_000
/** Marks the file inputs on a page before an upload trigger's click, so one the click adds is told apart. */
const FILE_INPUT_BEFORE = 'data-dsh-file-before'

/**
 * The bare host of a page address, lower case, for the credential host check.
 * @param url - the page URL.
 * @returns the host, or an empty string for an address without one.
 */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** An element scored in place of a candidate the page hides: what a person's click reaches for it. */
interface StandIn {
  readonly facts: ElementFacts
  readonly element: Actionable
  /** Where inside it a click lands, when not at its centre. */
  readonly aim?: ClickPoint
  /** The hidden select this stand-in is the drawn dropdown of. */
  readonly select?: Actionable
}

/** The elements one target request resolved to, before the guard chose among them. */
interface Resolution {
  /** The selector, accessibility id, or point, as the model wrote it. */
  readonly ref: string
  /** Facts for every candidate, in document order. */
  readonly facts: readonly ElementFacts[]
  /** The candidate at one index, ready to act on. */
  readonly element: (index: number) => Actionable
  /** Where inside that candidate a click lands, when not at its centre. */
  readonly aim?: (index: number) => ClickPoint | undefined
  /** The accessibility id that resolved to nothing, when it did. */
  readonly staleAxId?: string
  /** URL of the document the candidates are in: the page, or the embedded page that held the selector's matches. */
  readonly url: string
  /** Where follow-up lookups for the same element run, such as a dropdown's options: the page or that embedded page. */
  readonly scope: Page | Frame
  /** How many elements a selector itself matched, 0 for an accessibility id; the candidates after them stand in for those. */
  readonly matches: number
  /** The hidden native select a candidate is the drawn dropdown of (select2), which a type chooses its option in. */
  readonly select?: (index: number) => Actionable | undefined
}

/**
 * The candidates a resolution offers the guard: the elements the target itself named, then what stands in for them.
 * @param ref - the selector or accessibility id, for the error when an index is out of range.
 * @param named - facts for each element the target named.
 * @param nth - the named element at one index.
 * @param aims - click points inside named elements, by index, when not their centres.
 * @param covers - the stand-ins, scored after the named elements.
 * @returns the facts, and the element, click point and hidden select at each index.
 */
function candidatesOf(
  ref: string, named: readonly ElementFacts[], nth: (index: number) => Actionable, aims: ReadonlyMap<number, ClickPoint | undefined>,
  covers: readonly StandIn[],
): Pick<Resolution, 'facts' | 'element' | 'aim' | 'select'> {
  const count = named.length
  return {
    facts: [...named, ...covers.map(cover => cover.facts)],
    element: (index) => {
      if (index < count) return nth(index)
      const cover = covers[index - count]
      if (cover === undefined) throw new Error(`${ref} has no candidate ${String(index)}`)
      return cover.element
    },
    aim: index => index < count ? aims.get(index) : covers[index - count]?.aim,
    select: index => (index < count ? undefined : covers[index - count]?.select),
  }
}

/**
 * @param page - a job page.
 * @returns distinct http(s) hostnames of the main frame's first 500 anchors, or none when the page does not answer
 *   within {@link JOB_LINK_READ_MS}.
 */
async function linkHosts(page: Page): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<string[]>((resolve) => { timer = setTimeout(() => { resolve([]) }, JOB_LINK_READ_MS) })
  const read = page.evaluate(() => Array.from(document.querySelectorAll('a[href]'), anchor => (anchor as HTMLAnchorElement).href).slice(0, 500))
    .catch((): string[] => [])
  try {
    const hosts = new Set<string>()
    for (const href of await Promise.race([read, late])) {
      // A page's malformed href parses to null and names no host.
      const url = URL.parse(href)
      if (url !== null && (url.protocol === 'https:' || url.protocol === 'http:')) hosts.add(url.hostname)
    }
    return [...hosts]
  } finally {
    clearTimeout(timer)
  }
}

/**
 * What a page has yet to do before the guard judges a guarded action on it, when every candidate fails because of it:
 * take pointer events again after switching them off everywhere, as PeopleSoft does while it saves a field (one
 * candidate is click-through with the document itself under its centre), or draw a target that no style hides but that
 * has no box yet, as LinkedIn's pagination right after a page change.
 * @param facts - the candidates' measurements.
 * @returns what the guard gives the page a moment for, or nothing when it may judge now.
 */
function unsettled(facts: readonly ElementFacts[]): string | undefined {
  const scores = facts.map(candidate => scoreVisibility(candidate))
  if (scores.length === 0 || scores.some(({ score }) => score >= VISIBILITY_THRESHOLD)) return undefined
  const clickThrough = facts.some(({ pointerEvents, coveredBy }) =>
    pointerEvents === 'none' && coveredBy !== undefined && /^(?:html|body)\b/u.test(coveredBy))
  if (clickThrough) return 'take pointer events again'
  return scores.some(({ factors }) => undrawn(factors)) ? 'draw the target' : undefined
}

/** A click position inside an element, in CSS pixels from its top-left corner. */
interface ClickPoint {
  readonly x: number
  readonly y: number
}

/** Launch, navigate, inspect, and close one persistent Chromium with tabs. */
export class HeadlessBrowserSession {
  readonly #config: Config
  readonly #log: Pick<Context['logger'], 'debug' | 'info' | 'warn'>
  readonly #guard: ActionGuard
  readonly #deps: SessionDeps
  readonly #job = new AsyncLocalStorage<JobCall>()
  readonly #jobPages = new WeakSet<Page>()
  /** When a job-apply Session last acted on each of its tabs, or a site opened it as a popup. */
  readonly #jobTabUse = new Map<string, number>()
  /** When each job-apply Session, by owner, last started or finished a browser call. */
  readonly #jobOwnerUse = new Map<string, number>()
  /** The owner of each job-apply browser call in flight, once per call. */
  readonly #jobInFlight: string[] = []
  readonly #jobSnapshots = new JobSnapshots()
  /** The ref maps `headless_browser_read_page` and `_find` fill. */
  readonly #refs: AxRefs
  #axResolver: AxTargetResolver
  #context: BrowserContext | undefined
  #launching: Promise<BrowserContext> | undefined
  #recovering: Promise<void> | undefined
  #closed = false
  #evictedTabs = 0
  #sessionId: string | undefined
  #browserPid: number | undefined
  /** Kills a renderer that runs a full core for minutes; runs while a context is up. */
  #watchdog: RendererWatchdog | undefined
  #reaper: ServiceWorkerReaper | undefined
  #detachExit: (() => void) | undefined
  #tabs: BrowserTabs<Page> | undefined
  /** Stops watching for pages once the context is gone. */
  #stopStealth: (() => void) | undefined
  /** The virtual display this session started for a windowed browser; it outlives a relaunch. */
  #display: VirtualDisplay | undefined
  /** Pages a keepalive opened: never a tab, so never part of the tab cap. */
  readonly #background = new WeakSet<object>()
  readonly #cdps = new WeakMap<Page, CDPSession>()
  readonly #httpErrors = new WeakMap<Page, string>()
  readonly #navigationMethods = new WeakMap<Page, string>()
  /** What each adopted page logged and requested, for the console and network tools. */
  readonly #pageLog = new PageLog()
  /** Pages the audit records. */
  readonly #audited = new WeakSet<Page>()
  /** Pages a teach recording's capture runs in. */
  readonly #taught = new WeakSet<Page>()
  /** Where a humanized or point action left each page's cursor, so the next humanized move starts there. */
  readonly #cursor = new WeakMap<Page, ViewportPoint>()
  /** When each page's CAPTCHAs were first seen showing. */
  readonly #captchas = new CaptchaWatch()
  readonly #relaunchListeners = new Set<() => void>()
  /** Keeps what the pages download; see `downloads.ts`. */
  readonly #downloads: DownloadStore

  /**
   * @param config - profile, viewport, and snapshot settings.
   * @param log - plugin logger for launch and shutdown facts.
   * @param guard - the action guard the tools consult.
   * @param deps - the launcher, timer, and machine access; the real ones by default.
   */
  constructor(
    config: Config,
    log: Pick<Context['logger'], 'debug' | 'info' | 'warn'>,
    guard: ActionGuard = new ActionGuard(),
    deps: SessionDeps = {},
  ) {
    this.#config = config
    this.#log = log
    this.#guard = guard
    this.#deps = deps
    this.#downloads = new DownloadStore({
      dir: config.downloadDir,
      maxBytes: config.maxDownloadMB * 1024 * 1024,
      retainMs: config.downloadRetainDays * 86_400_000,
      log,
    })
    this.#refs = new AxRefs(log)
    this.#axResolver = this.#refs
  }

  /**
   * The newest files the browser downloaded, once the ones in flight finished.
   * @param limit - most records to return.
   * @param waitMs - how long to wait for a download to start when none is in flight.
   * @returns the records, oldest first.
   */
  async downloads(limit: number, waitMs: number): Promise<DownloadRecord[]> {
    return await this.#downloads.recent(limit, waitMs)
  }

  /**
   * Replace the ref map click, type, and upload resolve a ref through; the
   * session's own map, which the element tree and find fill, by default.
   * @param resolver - the map to resolve refs through.
   */
  setAxResolver(resolver: AxTargetResolver): void {
    this.#axResolver = resolver
  }

  /**
   * Observe a relaunch: the context that was there is gone and a new one runs.
   * Keepalives re-arm from this, because their timers point at pages of the old
   * context.
   * @param listener - what to run after the browser came back.
   * @returns how to stop listening.
   */
  onRelaunch(listener: () => void): () => void {
    this.#relaunchListeners.add(listener)
    return () => {
      this.#relaunchListeners.delete(listener)
    }
  }

  /**
   * Pid of the Chromium this session launched, once one is known.
   * @returns the pid, or nothing before a launch, after a close, or when the process list did not show it.
   */
  browserPid(): number | undefined {
    return this.#browserPid
  }

  /**
   * Open the persistent context, reusing a live one.
   * @returns the open Chromium context.
   */
  async ensure(): Promise<BrowserContext> {
    if (this.#closed) throw new BrowserUnavailableError('the browser plugin is shutting down')
    const launch = this.#launching ??= this.#launch()
    try {
      return await launch
    } catch (error: unknown) {
      // Do not clear a newer launch if a second caller already retried this one.
      if (this.#launching === launch) this.#launching = undefined
      throw error
    }
  }

  /**
   * The tab cap: the configured `maxTabs`, or {@link MAX_TABS}.
   * @returns the most tabs this browser keeps open.
   */
  #maxTabs(): number {
    return this.#config.maxTabs ?? MAX_TABS
  }

  /**
   * The tab model over the persistent context, created on first use.
   * @returns the tab manager; its pages are the context's Playwright pages.
   */
  tabs(): BrowserTabs<Page> {
    if (this.#tabs === undefined) this.#log.info('headless-browser: tab cap %d', this.#maxTabs())
    this.#tabs ??= new BrowserTabs<Page>({
      context: async () => await this.ensure(),
      log: this.#log,
      maxTabs: this.#maxTabs(),
      navigationTimeoutMs: this.#config.navigationTimeoutMs,
      now: () => this.#now(),
      ...(this.#config.tabIdleMinutes ?? DEFAULT_TAB_IDLE_MINUTES) === 0 ? {} : {
        eviction: {
          isOwnerRunning: owner => this.#isOwnerRunning(owner),
          onEvict: (id, age, owner, reason) => {
            this.#evictedTabs++
            this.#log.info('headless-browser: evicted tab %s idleMs=%d owner=%s reason=%s', id, age, owner === null ? '(none)' : ownerSessionId(owner), reason)
          },
        },
      },
      // A keepalive's offscreen page is nobody's tab: adopting it would spend
      // one of the slots a person's tabs share.
      reserved: page => this.#background.has(page),
      onAdopt: (page, owner, id) => {
        // A popup the site opened for a job Session is that Session's newest tab, so a code typed next goes to it.
        if (owner?.startsWith(JOB_OWNER_PREFIX) === true) this.#jobTabUse.set(id, this.#now())
        const stop = this.#observePage(page, owner?.startsWith(JOB_OWNER_PREFIX) !== true)
        return () => {
          this.#jobTabUse.delete(id)
          stop()
        }
      },
      preparePopup: async (page, owner) => {
        if (owner?.startsWith(JOB_OWNER_PREFIX) !== true) return undefined
        try { await this.#protectJobPage(page) } catch (error: unknown) {
          await page.close().catch((closed: unknown) => { void closed })
          throw error
        }
        return owner
      },
      ...this.#deps.tabStore === undefined ? {} : { store: this.#deps.tabStore, nextId: () => `t-${randomUUID()}` },
    })
    return this.#tabs
  }

  /**
   * Bind a scoped tool call to a trusted owner and tab policy without changing shared defaults.
   * @param session - trusted Session identity supplied by the tool executor.
   * @param guard - enforced action guard for this call.
   * @param run - one restricted tool invocation.
   * @returns the invocation result.
   */
  async runJob<T>(session: string, guard: ActionGuard, run: () => Promise<T>): Promise<T> {
    const owner = JOB_OWNER_PREFIX + session
    this.#jobOwnerUse.set(owner, this.#now())
    this.#jobInFlight.push(owner)
    try {
      return await this.#job.run({ owner, guard }, run)
    } finally {
      this.#jobInFlight.splice(this.#jobInFlight.indexOf(owner), 1)
      this.#jobOwnerUse.set(owner, this.#now())
    }
  }

  #isOwnerRunning(owner: string): boolean {
    return this.#jobInFlight.includes(owner) || this.#deps.isSessionRunning?.(ownerSessionId(owner)) === true
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /**
   * @param owner - a tab's recorded owner.
   * @returns whether it is a job-apply Session with no call in flight and none for {@link JOB_TAB_IDLE_MS}; one
   * unseen since this process started (a restart ends every turn) counts as idle.
   */
  #jobOwnerIdle(owner: string | null | undefined): boolean {
    if (owner?.startsWith(JOB_OWNER_PREFIX) !== true || this.#isOwnerRunning(owner)) return false
    const used = this.#jobOwnerUse.get(owner)
    return used === undefined || this.#now() - used >= (this.#deps.jobTabIdleMs ?? JOB_TAB_IDLE_MS)
  }

  /**
   * @param tab - live tab id.
   * @param caller - the scoped owner.
   * @returns whether the caller owns the tab or may take it over from an idle job-apply Session.
   */
  #jobMayUse(tab: string, caller: string): boolean {
    const owner = this.tabs().owner(tab)
    return owner === caller || this.#jobOwnerIdle(owner)
  }

  /**
   * Name the host of the caller's current job tab, for checks that the page matches an approved site.
   * @param session - trusted identity of the calling Session.
   * @param signal - cancellation of the verification request.
   * @returns hostname of the current owned, admitted tab, or null.
   */
  async currentJobHost(session: string, signal?: AbortSignal): Promise<string | null> {
    signal?.throwIfAborted()
    const page = await this.#currentJobPage(session)
    return page === null ? null : safeHost(page.url())
  }

  /**
   * Hosts the caller's pages on its current job site link to, so an enterprise ATS can vouch for its employer's mail
   * domain: Tenet's Oracle application step links nowhere, while its posting page on the same host links
   * www.tenethealth.com.
   * @param session - trusted identity of the calling Session.
   * @param signal - cancellation of the verification request.
   * @returns distinct http(s) link hostnames from the main frames of the caller's tabs on its current tab's host, at
   *   most 500 anchors each, current tab first; empty when unknown.
   */
  async currentJobLinkHosts(session: string, signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted()
    const { host: site, pages } = await this.#currentJobSitePages(session)
    const hosts = new Set<string>()
    for (const page of pages) {
      if (signal?.aborted === true) break
      for (const host of await linkHosts(page)) hosts.add(host)
    }
    if (pages.length > 1) this.#log.info('headless-browser: read links of %d tabs on %s for a job-apply Session', pages.length, site)
    return [...hosts]
  }

  /**
   * Hosts of the pages the caller's current job page embeds, so an ATS form inside an employer's careers page can take
   * its vendor's mail: Esri's posting at www.esri.com embeds Greenhouse's application form.
   * @param session - trusted identity of the calling Session.
   * @param signal - cancellation of the verification request.
   * @returns distinct http(s) hostnames of the current page's child frames, in document order; empty when unknown.
   */
  async currentJobFrameHosts(session: string, signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted()
    const page = await this.#currentJobPage(session)
    if (page === null) return []
    const hosts = new Set<string>()
    // Frames without a box count: a mailed code vouches by the vendor's host, not by where the frame sits (Greenhouse mail
    // for a form an employer page embeds).
    for (const frame of embeddedFrames(page)) {
      const url = URL.parse(frame.url())
      if (url !== null) hosts.add(safeHost(url.href))
    }
    return [...hosts]
  }

  /**
   * The active tab is whichever Session acted last; the caller's page is its own most recently used tab.
   * @param session - trusted identity of the calling Session.
   * @returns that tab's live, protected, admitted page, or null.
   */
  async #currentJobPage(session: string): Promise<Page | null> {
    const [tab] = this.#ownedJobTabs(session)
    return tab === undefined ? null : await this.#admittedJobPage(tab)
  }

  /**
   * @param session - trusted identity of the calling Session.
   * @returns the host of the caller's current page, and that page followed by its other live, admitted pages on the
   *   same host; no pages when the caller has no current page.
   */
  async #currentJobSitePages(session: string): Promise<{ readonly host: string; readonly pages: readonly Page[] }> {
    const [current, ...rest] = this.#ownedJobTabs(session)
    const page = current === undefined ? null : await this.#admittedJobPage(current)
    if (page === null) return { host: '', pages: [] }
    const host = safeHost(page.url())
    const pages = [page]
    for (const tab of rest) {
      const other = await this.#admittedJobPage(tab)
      if (other !== null && safeHost(other.url()) === host) pages.push(other)
    }
    return { host, pages }
  }

  /**
   * @param session - trusted identity of the calling Session.
   * @returns ids of the tabs the caller owns, most recently used first, the active tab breaking ties.
   */
  #ownedJobTabs(session: string): string[] {
    const tabs = this.#tabs
    if (tabs === undefined) return []
    const owner = JOB_OWNER_PREFIX + session
    return this.tabsState()
      .filter(entry => tabs.owner(entry.id) === owner)
      .sort((a, b) => this.#jobTabUsedAt(b.id) - this.#jobTabUsedAt(a.id) || Number(b.active) - Number(a.active))
      .map(entry => entry.id)
  }

  /**
   * @param tab - a tab id.
   * @returns when a job-apply call last used the tab, or 0 when none has.
   */
  #jobTabUsedAt(tab: string): number {
    return this.#jobTabUse.get(tab) ?? 0
  }

  /**
   * @param tab - a live tab id.
   * @returns the tab's page while it is open, protected, and on an admitted URL, or null.
   */
  async #admittedJobPage(tab: string): Promise<Page | null> {
    const page = await this.tabs().page(tab)
    return page.isClosed() || !this.#jobPages.has(page) || deniedJobUrl(page.url()) ? null : page
  }

  async #protectJobPage(page: Page, onRefused?: (url: string) => void): Promise<void> {
    // A page retrying a refused subresource (one LinkedIn page asked for "https://invalid" 11k times) logs it once.
    const logged = new Set<string>()
    await protectJobPage(page, (url, closing) => {
      if (closing) onRefused?.(url)
      const host = safeHost(url)
      if (!closing && logged.has(host)) return
      logged.add(host)
      this.#log.warn('headless-browser: %s', new JobNavigationRefused(url).message)
    })
    this.#jobPages.add(page)
  }

  #assertJobUrl(url: string): void {
    if (this.#job.getStore() === undefined || !deniedJobUrl(url)) return
    const error = new JobNavigationRefused(url)
    this.#log.warn('headless-browser: %s', error.message)
    throw error
  }

  #activeGuard(): ActionGuard {
    return this.#job.getStore()?.guard ?? this.#guard
  }

  #assertJobOwner(tab: string | undefined): void {
    const scoped = this.#job.getStore()
    if (scoped === undefined) return
    if (tab === undefined) throw new Error('the tab is not owned by this job-apply Session; name one of its tabs (headless_browser_tabs lists them)')
    const owner = this.tabs().owner(tab)
    if (owner === undefined) {
      throw new Error(`tab ${tab} is closed (DSH restarted, or it sat idle and was closed for another worker); open the posting again`)
    }
    if (owner !== scoped.owner) {
      if (!this.#jobOwnerIdle(owner)) {
        throw new Error('the tab is not owned by this job-apply Session; another job-apply Session is still working in it')
      }
      this.tabs().setOwner(tab, scoped.owner)
      this.#log.info('headless-browser: %s took over idle job-apply tab %s from %s', scoped.owner, tab, owner)
    }
    this.#jobTabUse.set(tab, this.#now())
  }

  /**
   * Close expired tabs without launching a browser.
   * @param keepActive - whether someone is using the take-over view.
   */
  async sweepIdleTabs(keepActive: () => boolean = () => false): Promise<void> {
    const minutes = this.#config.tabIdleMinutes ?? DEFAULT_TAB_IDLE_MINUTES
    if (minutes === 0 || this.#closed || this.#context === undefined) return
    await this.#tabs?.sweepIdle(minutes * 60_000, keepActive)
    await this.#deps.tabStore?.flush()
  }

  /** At plugin boot, reconcile a previous run's open tabs immediately; otherwise launch on demand. */
  async reconcileTabsOnBoot(): Promise<void> {
    const store = this.#deps.tabStore
    if (store === undefined || !await store.hasOpenTabs() || this.#closed) return
    await this.ensure()
  }

  /**
   * Discover interactive tabs without changing focus or launching a browser.
   * @returns the context's open tabs, or an empty list if none are open.
   */
  async listTabs(): Promise<ListedTab[]> {
    const context = await this.#launching
    if (context === undefined || this.#context !== context) return []
    const tabs = await this.tabs().list(context)
    await this.#deps.tabStore?.flush()
    const scoped = this.#job.getStore()
    // An idle job Session's tabs are listed too: a worker sent to continue a form takes its tab over.
    return scoped === undefined ? tabs : tabs.filter(tab => this.#jobMayUse(tab.id, scoped.owner) && !deniedJobUrl(tab.url))
  }

  /**
   * Activate an existing form tab without replacing a healthy document.
   * @param target - the live tab id or a substring of exactly one live URL.
   * @returns the tab's current metadata and whether it contains form controls.
   */
  async resumeTab(target: ResumeTarget): Promise<ResumedTab> {
    const resolved = this.#jobResumeTarget(target)
    this.#assertJobOwner('tab' in resolved ? resolved.tab : undefined)
    const context = await this.#launching
    if (context === undefined || this.#context !== context) {
      throw new ResumeTabError('no tab is open; reopen the page and refill the form')
    }
    try {
      return await this.tabs().resume(context, resolved, (page) => {
        this.#assertJobUrl(page.url())
        return probeResume(page, this.#navigationMethods.get(page), this.#httpErrors.get(page))
      })
    } finally {
      await this.#deps.tabStore?.flush()
    }
  }

  /**
   * A job Session resumes by URL only among the tabs it may use, so the match cannot land on another worker's form.
   * @param target - the tab id or URL substring the worker gave.
   * @returns the target, with a URL resolved to one tab id inside a job-apply call.
   */
  #jobResumeTarget(target: ResumeTarget): ResumeTarget {
    const scoped = this.#job.getStore()
    if (scoped === undefined || 'tab' in target) return target
    const matches = this.tabsState().filter(tab => tab.url.includes(target.urlSubstring) && this.#jobMayUse(tab.id, scoped.owner))
    const [match] = matches
    if (match === undefined) throw new ResumeTabError('no tab this job-apply Session may use matches that URL; reopen the page and refill the form')
    if (matches.length > 1) throw new ResumeTabError('more than one tab matches that URL; use headless_browser_tabs and give a tab id')
    return { tab: match.id }
  }

  #observePage(page: Page, downloads: boolean): () => void {
    const detachDownloads = downloads ? this.#downloads.attach(page) : undefined
    const detachLog = this.#pageLog.attach(page)
    const isMainNavigation = (request: Request): boolean => {
      if (!request.isNavigationRequest()) return false
      try {
        return request.frame() === page.mainFrame()
      } catch {
        // A popup's first request can precede its frame.
        return false
      }
    }
    const requested = (req: Request): void => {
      if (isMainNavigation(req)) this.#navigationMethods.set(page, req.method())
    }
    const response = (res: Response): void => {
      if (!isMainNavigation(res.request())) return
      if (res.status() >= 400) this.#httpErrors.set(page, res.url())
      else this.#httpErrors.delete(page)
    }
    page.on('request', requested)
    page.on('response', response)
    return () => {
      page.off('request', requested)
      page.off('response', response)
      detachLog()
      detachDownloads?.()
    }
  }

  /**
   * The tab strip's state, without launching the browser.
   * @returns the open tabs in opening order, or an empty list before the browser starts.
   */
  tabsState(): TabInfo[] {
    return this.#tabs?.state() ?? []
  }

  /**
   * Observe tab and active-tab changes.
   * @param listener - called after every change; it reads the new state from {@link tabsState}.
   * @returns how to stop listening.
   */
  onTabsChange(listener: () => void): () => void {
    return this.tabs().onChange(listener)
  }

  /**
   * The page an operation acts on; a closed page is replaced, because a
   * crashed renderer must not strand every later operation.
   * @param id - tab id, or nothing for the active tab.
   * @returns the live page.
   */
  async page(id?: string): Promise<Page> {
    this.#assertJobOwner(id)
    const page = await this.tabs().page(id, true)
    if (this.#job.getStore() !== undefined) {
      if (!this.#jobPages.has(page)) throw new Error('no protected job-apply tab is open')
      this.#assertJobUrl(page.url())
    }
    return page
  }

  /**
   * Record one tab for the audit, once per page: its current document from now on, and every later one as it loads.
   * @param tabId - the tab.
   * @param audit - the audit log the recording goes to.
   */
  async auditTab(tabId: string, audit: AuditLog): Promise<void> {
    const page = await this.page(tabId)
    if (this.#audited.has(page)) return
    // Marked before the install, so a failed one is not installed twice over the listener it already added.
    this.#audited.add(page)
    await audit.attach(tabId, cdpAuditChannel(await this.#cdpFor(page), this.#config.cdpStealth === true))
  }

  /**
   * Make one tab the active one and bring its page to the front, as Claude in Chrome's set_tab_focus selects a tab: the
   * take-over view and the in-app page then show it, and later calls without a tab act on it.
   * @param tabId - the tab.
   * @param focusWindow - also restore and raise the browser window, as set_tab_focus's focus_window does; a headless
   *   browser has no window to raise, and says so.
   * @returns the tab, its page URL, and with `focusWindow` whether a window was raised.
   * @throws TabNotFoundError - when no open tab has that id.
   */
  async focusTab(tabId: string, focusWindow: boolean): Promise<{ readonly tab: string; readonly url: string; readonly window?: 'raised' | 'headless' }> {
    return await this.#guarded('focusing a tab', async () => {
      const page = await this.page(tabId)
      await this.tabs().activate(tabId)
      this.#log.info('headless-browser: brought tab %s to the front', tabId)
      if (!focusWindow) return { tab: tabId, url: page.url() }
      if (this.#config.headless) return { tab: tabId, url: page.url(), window: 'headless' }
      // A minimized window comes back to its normal state; bringing the page to the front then raises it.
      const cdp = await this.#cdpFor(page)
      const { windowId } = await cdp.send('Browser.getWindowForTarget')
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
      await page.bringToFront()
      this.#log.info('headless-browser: raised the browser window of tab %s', tabId)
      return { tab: tabId, url: page.url(), window: 'raised' }
    })
  }

  /**
   * Type into the field that has the focus, as Claude in Chrome's computer type does: the text goes in at the caret, after
   * the write check reads it and the guard judges the focused field as a type target.
   * @param text - the text.
   * @param tabId - tab id, or nothing for the active tab.
   * @param enter - press Enter after the text.
   * @returns the page URL after typing.
   * @throws Error - when no editable field has the focus; nothing is typed.
   * @throws ActionRefusedError - when the guard refuses the focused field.
   */
  async typeFocused(text: string, tabId: string | undefined, enter: boolean): Promise<ActionOutcome> {
    return await this.#guarded('typing', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      await this.#deps.checkWrite?.(text, page.url())
      await this.#onFocused(page, async (scope, element) => { await this.#guardFocused(scope, element, 'The focus is not on an editable field') })
      const hand = await this.#handFor(tabId)
      if (hand === undefined) await page.keyboard.insertText(text)
      else await this.#runHuman(page, 'type', planType(hand, text), [])
      if (enter) await page.keyboard.press('Enter')
      this.#log.info('headless-browser: typed %d character(s) into the focused field%s', Array.from(text).length, enter ? ' and pressed Enter' : '')
      this.#activeGuard().anchor(page.url())
      this.#assertJobUrl(page.url())
      return { url: page.url() }
    })
  }

  /**
   * Install a teach recording's capture in one tab, once per page: its current document from now on, and every later
   * one as it loads. The capture keeps sending after a recording stops; the recorder drops what arrives then.
   * @param tabId - the tab.
   * @param listener - hears each message the capture sends.
   */
  async teachTab(tabId: string, listener: (payload: string) => void): Promise<void> {
    const page = await this.page(tabId)
    if (this.#taught.has(page)) return
    this.#taught.add(page)
    const channel = cdpWorldChannel(await this.#cdpFor(page), TEACH_WORLD, TEACH_BINDING, this.#config.cdpStealth === true)
    channel.onBatch(listener)
    await channel.install(teachSource(this.#config.cdpStealth === true))
  }

  /**
   * A JPEG of one tab's viewport, for a teach recording's frames.
   * @param tabId - the tab.
   * @returns the image.
   */
  async frame(tabId: string): Promise<Buffer> {
    return await (await this.page(tabId)).screenshot({ type: 'jpeg', quality: 70 })
  }

  /**
   * The CDP session of one tab's page, created once per page.
   * @param id - tab id, or nothing for the active tab.
   * @returns the session that carries both live-view frames and forwarded input.
   */
  async cdp(id?: string): Promise<CDPSession> {
    return await this.#cdpFor(await this.page(id))
  }

  async #cdpFor(page: Page): Promise<CDPSession> {
    const cached = this.#cdps.get(page)
    if (cached !== undefined) return cached
    const cdp = await page.context().newCDPSession(page)
    this.#cdps.set(page, cdp)
    return cdp
  }

  /**
   * The active tab and its CDP session, which is what the screencast follows.
   * @returns the tab id and its CDP session.
   */
  async castTarget(): Promise<CastTarget> {
    const tab: ActiveTab<Page> = await this.tabs().active()
    return { tabId: tab.id, cdp: await this.#cdpFor(tab.page) }
  }

  /**
   * Perform one input command from the take-over page on one tab.
   * @param command - the validated command; `method` selects the CDP operation.
   * @param tabId - the tab the page sent it for, or nothing for the active tab.
   */
  async dispatch(command: InputCommand, tabId?: string): Promise<void> {
    const cdp = await this.cdp(tabId)
    switch (command.method) {
      case 'Input.dispatchMouseEvent':
        await cdp.send('Input.dispatchMouseEvent', command.params)
        return
      case 'Input.dispatchKeyEvent':
        await cdp.send('Input.dispatchKeyEvent', command.params)
        return
      case 'Input.insertText':
        await cdp.send('Input.insertText', command.params)
    }
  }

  /**
   * Apply one tab command from the take-over page.
   * @param message - the validated tab message.
   */
  async applyTabCommand(message: TabMessage): Promise<void> {
    try {
      await this.#guarded('applying a tab command', async () => {
        await this.tabs().command(message.action, message.tabId, message.url)
      })
    } finally {
      await this.#deps.tabStore?.flush()
    }
  }

  /**
   * Open a URL in the active tab, a named tab, or a new one.
   * @param url - absolute URL; the page reports a relative one as invalid.
   * @param newTab - open a new tab instead of reusing one; a named tab is then ignored.
   * @param allowOrigin - allow the move when the destination is another registrable domain.
   * @param tabId - tab to load the URL in; the active tab when omitted.
   * @param openedBySessionId - the DSH Session opening a new tab or using an unclaimed blank tab.
   * @param force - leave a page that would ask before discarding unsaved changes, discarding them.
   * @returns the settled URL, the document title, and the tab it loaded in.
   * @throws ActionRefusedError - when the destination is another site and this call did not allow it.
   * @throws TabNotFoundError - when `tabId` names no open tab.
   * @throws LeaveRefusedError - when the tab's page would ask before discarding unsaved changes and `force` is off.
   */
  async open(
    url: string, newTab = false, allowOrigin = false, tabId?: string, openedBySessionId?: string, force = false,
  ): Promise<OpenResult> {
    const named = newTab ? undefined : tabId
    return await this.#guarded('opening the page', async () => {
      this.#assertJobUrl(url)
      const current = newTab
        ? this.#job.getStore() === undefined ? await this.tabs().page() : undefined
        : await this.page(named)
      const decision = this.#activeGuard().decideNavigation({ action: 'open', url: current?.url() ?? 'about:blank', target: url, allowOrigin })
      if (!decision.allowed) throw new ActionRefusedError(blockedAction(refusalOf(decision)))
      if (!newTab && current !== undefined) await this.#refuseUnsavedLeave(current, force)
      const mark = this.#downloads.mark()
      let opened: { url: string; title: string; tab: string }
      try {
        opened = newTab
          ? await this.#openTab(url, openedBySessionId)
          : await this.#openHere(url, named, openedBySessionId)
      } catch (error: unknown) {
        // A URL that answers with an attachment is a file, not a page: the
        // navigation fails and the download follows. Report the file.
        if (this.#job.getStore() !== undefined || !(error instanceof TabNavigationError) || !isDownloadStarting(error.message)) throw error
        const downloads = await this.#downloads.since(mark, DOWNLOAD_START_WAIT_MS)
        if (downloads.length === 0) throw error
        const page = await this.page(named)
        const tab = named ?? (await this.tabs().active()).id
        this.#log.info('headless-browser: %s was a download, %d file(s) kept', url.split('?')[0], downloads.length)
        return { url: page.url(), title: await page.title(), tab, downloads }
      } finally {
        await this.#deps.tabStore?.flush()
      }
      this.#assertJobUrl(opened.url)
      this.#activeGuard().anchor(opened.url)
      this.#log.info('headless-browser: opened %s in tab %s%s', pageOrigin(opened.url), opened.tab, newTab ? ' (new)' : '')
      return opened
    })
  }

  /**
   * Move a tab one step back or forward through its history after the guard clears the page it lands on, as Claude in
   * Chrome's navigate takes "back" and "forward".
   * @param direction - back or forward.
   * @param allowOrigin - whether the agent allowed a move to another registrable domain.
   * @param tabId - tab id, or nothing for the active tab.
   * @param force - leave a page that would ask before discarding unsaved changes, discarding them.
   * @returns the settled URL, the document title, and the tab's id.
   * @throws ActionRefusedError - when the page it lands on is on another site and the agent did not allow it.
   * @throws Error - when the tab's history has no page that way.
   * @throws LeaveRefusedError - when the page would ask before discarding unsaved changes and `force` is off.
   */
  async history(direction: 'back' | 'forward', allowOrigin = false, tabId?: string, force = false): Promise<OpenResult> {
    return await this.#guarded(`going ${direction}`, async () => {
      const page = await this.page(tabId)
      const { currentIndex, entries } = await (await this.#cdpFor(page)).send('Page.getNavigationHistory')
      const destination = entries[currentIndex + (direction === 'back' ? -1 : 1)]
      if (destination === undefined) throw new Error(`the tab has no page to go ${direction} to`)
      this.#assertJobUrl(destination.url)
      const decision = this.#activeGuard().decideNavigation({ action: 'open', url: page.url(), target: destination.url, allowOrigin })
      if (!decision.allowed) throw new ActionRefusedError(blockedAction(refusalOf(decision)))
      await this.#refuseUnsavedLeave(page, force)
      const tab = tabId ?? (await this.tabs().active()).id
      await (direction === 'back' ? this.tabs().back(tab) : this.tabs().forward(tab))
      this.#assertJobUrl(page.url())
      this.#activeGuard().anchor(page.url())
      this.#log.info('headless-browser: went %s to %s in tab %s', direction, pageOrigin(page.url()), tab)
      return { url: page.url(), title: await page.title(), tab }
    })
  }

  /**
   * Refuse to leave a page that would ask before discarding unsaved changes, as Claude in Chrome's navigate refuses a
   * "Leave site?" dialog unless forced. A page that cannot be asked (one still loading) is left.
   * @param page - the page about to be left.
   * @param force - leave it anyway.
   * @throws LeaveRefusedError - when the page would ask and `force` is off.
   */
  async #refuseUnsavedLeave(page: Page, force: boolean): Promise<void> {
    if (force) return
    const prompts = await page.evaluate(wouldPromptOnLeave).catch((error: unknown) => {
      this.#log.debug('headless-browser: could not ask %s about unsaved changes: %s', pageOrigin(page.url()), firstLine(error))
      return false
    })
    if (!prompts) return
    this.#log.info('headless-browser: kept %s, which holds unsaved changes', pageOrigin(page.url()))
    throw new LeaveRefusedError()
  }

  /**
   * Navigate the active or a named tab and report what settled.
   * @param url - absolute URL to load.
   * @param tabId - tab to navigate; the active tab when omitted.
   * @param openedBySessionId - caller to credit for first use of an unclaimed blank page.
   * @returns the settled URL, the document title, and the tab's id.
   */
  async #openHere(url: string, tabId?: string, openedBySessionId?: string): Promise<{ url: string; title: string; tab: string }> {
    const tab = tabId ?? (await this.tabs().active()).id
    await this.tabs().navigate(url, tab, openedBySessionId)
    const page = await this.page(tab)
    return { url: page.url(), title: await page.title(), tab }
  }

  /**
   * Open a URL in a new tab and report what settled.
   * @param url - absolute URL to load.
   * @param openedBySessionId - the DSH Session that opened the tab, when one did.
   * @returns the new tab's URL, title and id.
   */
  async #openTab(url: string, openedBySessionId?: string): Promise<{ url: string; title: string; tab: string }> {
    const scoped = this.#job.getStore()
    let refused: JobNavigationRefused | undefined
    const prepare = scoped === undefined ? undefined : async (page: Page) => {
      await this.#protectJobPage(page, (url) => { refused = new JobNavigationRefused(url) })
    }
    let tab: TabInfo
    try {
      tab = await this.tabs().create(url, scoped?.owner ?? openedBySessionId, prepare)
    } catch (error: unknown) {
      // A denied landing reports only its host; a full tab strip or a page that failed to load says so.
      if (scoped !== undefined) {
        const ownsNone = !this.tabsState().some(open => this.tabs().owner(open.id) === scoped.owner)
        if (refused === undefined && error instanceof TabLimitError && ownsNone) {
          throw new TabLimitError(this.#maxTabs(), 'every tab belongs to a Session still working; retry in a few minutes. This is browser capacity, not the employer')
        }
        if (refused === undefined && !(error instanceof TabLimitError) && !(error instanceof TabNavigationError)) {
          // The agent gets the bare message; the log keeps the cause so a repeated failure can be diagnosed.
          this.#log.warn('headless-browser: job-apply open for %s failed: %s', scoped.owner, firstLine(error))
        }
        throw refused ?? (error instanceof TabLimitError || error instanceof TabNavigationError ? error : new Error('job-apply navigation failed'))
      }
      throw error
    }
    if (scoped !== undefined) this.#jobTabUse.set(tab.id, this.#now())
    return { url: tab.url, title: tab.title, tab: tab.id }
  }

  /**
   * Close one tab; the last tab is replaced by a blank one so the browser stays open.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the closed id, whether a blank tab replaced it, and the tabs that remain.
   * @throws NoOpenTabError - when no tab is open, so closing cannot start the browser.
   */
  async closeTab(tabId?: string): Promise<ClosedTab> {
    return await this.#guarded('closing a tab', async () => {
      this.#assertJobOwner(tabId)
      if (this.tabsState().length === 0) throw new NoOpenTabError()
      try {
        const scoped = this.#job.getStore()
        const closed = await this.tabs().close(tabId)
        return scoped === undefined ? closed : { ...closed, tabs: closed.tabs.filter(tab => this.#jobMayUse(tab.id, scoped.owner)) }
      } finally {
        await this.#deps.tabStore?.flush()
      }
    })
  }

  /**
   * Scroll one tab by a vertical distance or to an edge, without evaluating page script.
   * @param request - distance or edge, and the point whose element receives the wheel.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the resulting scroll position, page height, and whether an edge was reached.
   */
  async scroll(request: ScrollRequest, tabId?: string): Promise<ScrollResult> {
    return await this.#guarded('scrolling', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const hand = await this.#handFor(tabId)
      if (hand === undefined) return await this.#scrollPage(page, request, tabId)
      // The wheel itself is the same single event: a humanized scroll ends where a direct one does. The cursor's approach
      // to the wheel point and the pause after it are what change.
      const size = this.#viewportOf(page)
      const at = { x: Math.round(request.x ?? size.width / 2), y: Math.round(request.y ?? size.height / 2) }
      const from = this.#cursor.get(page)
      if (from !== undefined && (from.x !== at.x || from.y !== at.y)) await this.#runHuman(page, 'scroll', planHover(hand, from, at, HUMAN_TARGET_SIZE), [])
      const result = await this.#scrollPage(page, request, tabId)
      await (this.#deps.sleep ?? sleepMs)(thinkDelay(hand, 0.5))
      return result
    })
  }

  /**
   * Scroll the element a person would reach among a selector's matches, or the one element an accessibility id names,
   * into view, as Claude in Chrome's scroll_to does. The guard chooses among the matches by visibility and refuses a
   * hidden one; scrolling presses nothing, so no name or site is refused.
   * @param request - the selector or accessibility id.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the resulting scroll position, the page the element is on, and the element.
   * @throws ActionRefusedError - when no match is visible enough to reach.
   */
  async scrollTo(request: ActionTarget, tabId?: string): Promise<ScrollResult & { readonly url: string; readonly target: TargetChoice }> {
    return await this.#guarded('scrolling to an element', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const resolution = await this.#resolveSettled(page, request)
      const target = await this.#decideVisible('hover', resolution, false)
      await resolution.element(target.index).scrollIntoViewIfNeeded()
      this.#log.info('headless-browser: scrolled %s into view', resolution.ref)
      return { ...await this.#scrollPage(page, {}, tabId), url: page.url(), target }
    })
  }

  /**
   * Run one scroll request over a tab's CDP session and read where it left the page.
   * @param page - the tab's page.
   * @param request - distance or edge, or nothing to read the position alone.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the scroll position and page size.
   */
  async #scrollPage(page: Page, request: ScrollRequest, tabId: string | undefined): Promise<ScrollResult> {
    const cdp = await this.cdp(tabId)
    return await scrollPage(cdpScrollChannel(cdp), request, this.#viewportOf(page))
  }

  /**
   * A page's viewport size.
   * @param page - the page.
   * @returns its size, or the configured one when the page reports none.
   */
  #viewportOf(page: Page): ViewportSize {
    return page.viewportSize() ?? { width: this.#config.viewportWidth, height: this.#config.viewportHeight }
  }

  /**
   * Save a PNG of one tab for the model to read.
   * @param tabId - tab id, or nothing for the active tab.
   * @param fullPage - capture the whole scrollable page instead of the viewport.
   * @param region - a part of the viewport to capture alone, rendered larger, as Claude in Chrome's zoom does.
   * @param shrink - a factor from 0.1 to 1 the image is drawn smaller by, as Claude in Chrome's screenshot scale does.
   * @returns the file path, the page it captured, and for a region how many image pixels show one CSS pixel.
   */
  async snapshot(tabId?: string, fullPage = false, region?: SnapshotRegion, shrink?: number): Promise<SnapshotResult> {
    return await this.#guarded('taking a snapshot', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const covered = await this.#coverScreened(page)
      try {
        const url = page.url()
        const zoom = region === undefined
          ? shrink === undefined ? undefined : await this.#shrunkShot(tabId, fullPage, shrink)
          : await this.#zoomOf(page, tabId, region, shrink ?? 1)
        const data = zoom === undefined ? await page.screenshot({ fullPage, type: 'png' }) : zoom.data
        const scale = zoom === undefined ? {} : { scale: zoom.scale }
        const scoped = this.#job.getStore()
        if (scoped !== undefined) {
          this.#assertJobUrl(page.url())
          if (page.isClosed() || page.url() !== url) throw new Error('The tab moved during screenshot capture.')
          return { path: this.#jobSnapshots.add(scoped.owner, data), url, ...scale, ...await this.#captchaOf(page) }
        }
        await mkdir(this.#config.snapshotDir, { recursive: true })
        const path = join(this.#config.snapshotDir, `page-${new Date().toISOString().replaceAll(':', '-')}.png`)
        await writeFile(path, data)
        return { path, url, ...scale, ...await this.#captchaOf(page) }
      } finally {
        if (covered) await uncoverFrames(page)
      }
    })
  }

  /**
   * Capture one part of the viewport at a larger scale: the region is drawn again at that scale, so small text and
   * icons gain real detail rather than bigger pixels.
   * @param page - the tab's page.
   * @param tabId - tab id, or nothing for the active tab.
   * @param region - the part of the viewport, in CSS pixels.
   * @param shrink - a factor from 0.1 to 1 the drawn region is made smaller by, to spend fewer image tokens.
   * @returns the PNG and its scale: as large as fits the viewport, from 1 to {@link MAX_ZOOM_SCALE}, times `shrink`.
   */
  async #zoomOf(
    page: Page,
    tabId: string | undefined,
    region: SnapshotRegion,
    shrink: number,
  ): Promise<{ readonly data: Buffer; readonly scale: number }> {
    const cdp = await this.cdp(tabId)
    const view = (await cdp.send('Page.getLayoutMetrics')).cssVisualViewport
    const width = region.x1 - region.x0
    const height = region.y1 - region.y0
    const fit = Math.min(view.clientWidth / width, view.clientHeight / height)
    const scale = Math.round(Math.min(MAX_ZOOM_SCALE, Math.max(1, fit)) * shrink * 100) / 100
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: view.pageX + region.x0, y: view.pageY + region.y0, width, height, scale },
    })
    this.#log.info('headless-browser: captured region %dx%d of %s at %sx', width, height, page.url().split('?')[0], String(scale))
    return { data: Buffer.from(shot.data, 'base64'), scale }
  }

  /**
   * Capture the viewport or the whole page smaller, as Claude in Chrome's screenshot scale does: the browser draws it at
   * the factor, so the image costs fewer tokens while a point on it maps back as viewport x = image x / scale.
   * @param tabId - tab id, or nothing for the active tab.
   * @param fullPage - capture the whole scrollable page instead of the viewport.
   * @param scale - the factor, from 0.1 to 1.
   * @returns the PNG and its scale.
   */
  async #shrunkShot(
    tabId: string | undefined,
    fullPage: boolean,
    scale: number,
  ): Promise<{ readonly data: Buffer; readonly scale: number }> {
    const cdp = await this.cdp(tabId)
    const metrics = await cdp.send('Page.getLayoutMetrics')
    const view = metrics.cssVisualViewport
    const clip = fullPage
      ? { x: 0, y: 0, width: metrics.cssContentSize.width, height: metrics.cssContentSize.height, scale }
      : { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale }
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: fullPage })
    this.#log.info('headless-browser: captured %s at %sx', fullPage ? 'the whole page' : 'the viewport', String(scale))
    return { data: Buffer.from(shot.data, 'base64'), scale }
  }

  /**
   * Cover, for one capture, the sentences a read of this page leaves out as written to an automated reader.
   * @param page - the page about to be captured.
   * @returns whether boxes were added and must be removed after the capture.
   * @throws when the text cannot be screened, or a screened sentence cannot be found to cover.
   */
  async #coverScreened(page: Page): Promise<boolean> {
    const screen = this.#deps.screen
    if (screen === undefined) return false
    // Without a selector the read always answers text, the empty string for a page with none.
    const { removed } = await screen(stripInvisible((await readable(page, 'body').innerText()) as string), page.url())
    if (removed.length === 0) return false
    const found = new Set<number>()
    for (const frame of page.frames()) {
      // A frame that went away has nothing left to show.
      const indexes = await frame.evaluate(coverSentences, removed).catch(() => [] as number[])
      for (const index of indexes) found.add(index)
    }
    if (found.size < removed.length) {
      await uncoverFrames(page)
      throw new Error('This page holds text that could not be hidden from a screenshot; read the page as text instead.')
    }
    this.#log.info('headless-browser: covered %d screened sentences on %s for a screenshot', removed.length, pageOrigin(page.url()))
    return true
  }

  /**
   * Read what the CAPTCHAs on a page are doing, for a result to carry, and log each one.
   * @param page - the tab's page.
   * @returns the views under `captcha`, or nothing when no CAPTCHA shows, passed, or closed on the page.
   */
  async #captchaOf(page: Page): Promise<{ readonly captcha?: readonly CaptchaView[] }> {
    const views = await this.#captchas.look(page)
    if (views.length === 0) return {}
    for (const view of views) {
      this.#log.info('headless-browser: %s CAPTCHA %s on %s%s', view.provider, view.state, pageOrigin(page.url()),
        view.seconds === undefined ? '' : ` for ${String(view.seconds)} s`)
    }
    return { captcha: views }
  }

  /**
   * Read back a screenshot this job-apply Session captured.
   * @param session - trusted calling Session.
   * @param id - snapshot identifier returned by the screenshot call.
   * @returns the PNG bytes, or undefined when the id is unknown, evicted, or owned by another Session.
   */
  jobSnapshot(session: string, id: string): Buffer | undefined {
    return this.#jobSnapshots.get(JOB_OWNER_PREFIX + session, id)
  }

  /**
   * Say why {@link HeadlessBrowserSession.jobSnapshot} found nothing for an identifier.
   * @param session - trusted calling Session.
   * @param id - the identifier the caller wrote.
   * @returns `malformed`, `evicted` (this Session's image was dropped for room), or `unknown`.
   */
  jobSnapshotMiss(session: string, id: string): SnapshotMiss {
    return this.#jobSnapshots.miss(JOB_OWNER_PREFIX + session, id)
  }

  /**
   * Read one tab's text, cut to a character window.
   * @param request - the selector and the character window.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the window, the whole text's length, and the header line.
   * @throws SelectorMissError - when the selector matches no element.
   */
  async read(request: ReadRequest, tabId?: string): Promise<ReadResult> {
    return await this.#guarded('reading the page', async () => {
      this.#assertJobOwner(tabId)
      const tab = tabId ?? (await this.tabs().active()).id
      const page = await this.page(tab)
      this.#assertJobUrl(page.url())
      const missAdvice = async (selector: string): Promise<string> => await this.#missAdvice(page, selector)
      const result = await readText({ ...readable(page, 'main'), missAdvice }, tab, request, this.#deps.screen)
      // Counts only: the withheld text must not reach a log either.
      if (result.withheld !== undefined) {
        const origin = pageOrigin(result.url)
        this.#log.info('headless-browser: a read of %s on %s left out %d characters a person cannot see', tab, origin, result.withheld)
      }
      return result
    })
  }

  /**
   * List one tab's elements as an accessibility tree whose refs click, type,
   * and upload resolve. With `screenReads` the tree text is screened like a read.
   * @param request - filter, depth, focus ref, and character budget.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the tree text, the viewport, what the tree left out, and the page's CAPTCHAs.
   * @throws StaleRefError - when the request's ref names no element on the page now.
   */
  async elementTree(request: ElementTreeRequest, tabId?: string): Promise<ElementTree> {
    return await this.#guarded('reading the elements', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const tree = { ...await this.#refs.tree(page, request), ...await this.#captchaOf(page) }
      const screen = this.#deps.screen
      return screen === undefined || tree.text === '' ? tree : { ...tree, text: (await screen(tree.text, tree.url)).text }
    })
  }

  /**
   * Rank one tab's elements against a query in plain words. With `screenReads`
   * the answer is screened like a read.
   * @param query - what the model called the element.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the best matches with their refs.
   * @throws FindMissError - when nothing on the page matches.
   */
  async findElements(query: string, tabId?: string): Promise<FoundElements> {
    return await this.#guarded('finding elements', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const found = await this.#refs.find(page, query)
      const screen = this.#deps.screen
      if (screen === undefined) return found
      return { ...found, answer: { ...found.answer, text: (await screen(found.answer.text, found.url)).text } }
    })
  }

  /**
   * Click the element a person would reach among a selector's matches, the one
   * element an accessibility id names, or a viewport point, after the action
   * guard clears it.
   * @param request - the selector, accessibility id, or point, and whether the agent allowed a site change.
   * @param tabId - tab id, or nothing for the active tab.
   * @param press - the button, the presses in a row, and the keys held; the guard judges every variant alike.
   * @returns the page URL after the click and the element or point it acted on.
   * @throws ActionRefusedError - when visibility, a sensitive name, or origin refuses the click.
   */
  async click(request: TargetRequest, tabId?: string, press: ClickPress = LEFT_CLICK): Promise<ActionOutcome> {
    return await this.#guarded('clicking', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      if (request.point !== undefined) {
        const point = await this.#decideAtPoint(page, request.point, 'click', request.allowOrigin === true, tabId)
        const mark = this.#downloads.mark()
        const popupMark = this.tabs().popupMark()
        const at = request.point
        const hand = await this.#handFor(tabId)
        await this.#clickOn(page, async () => {
          if (hand === undefined) await clickAtPoint(page, at, press)
          else await this.#runHuman(page, 'click', planClick(hand, this.#cursorFrom(page, at), at, { ...press, targetSize: HUMAN_TARGET_SIZE }), press.modifiers)
        })
        this.#cursor.set(page, at)
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), point, ...await this.#openedSince(mark, popupMark), ...await this.#captchaOf(page) }
      }
      const resolution = await this.#resolveSettled(page, request)
      const target = await this.#decideVisible('click', resolution, request.allowOrigin === true)
      this.#authorizeTarget(resolution.url, resolution.facts[target.index])
      const mark = this.#downloads.mark()
      const popupMark = this.tabs().popupMark()
      const position = resolution.aim?.(target.index)
      const options = {
        ...position === undefined ? {} : { position },
        button: press.button,
        clickCount: press.clickCount,
        modifiers: [...press.modifiers],
      }
      const hand = await this.#handFor(tabId)
      const element = resolution.element(target.index)
      await this.#clickOn(page, async () => {
        if (hand === undefined) {
          await element.click(options)
          return
        }
        const trial = async (extra: HumanTrial): Promise<void> => { await element.click({ ...options, trial: true, ...extra }) }
        const aimed = await this.#humanAim(element, position, hand, trial)
        await this.#runHuman(page, 'click', planClick(hand, this.#cursorFrom(page, aimed.point), aimed.point, { ...press, targetSize: aimed.size }), press.modifiers)
      })
      this.#activeGuard().anchor(page.url())
      this.#assertJobUrl(page.url())
      return { url: page.url(), target, ...await this.#openedSince(mark, popupMark), ...await this.#captchaOf(page) }
    })
  }

  /**
   * Press keys in one tab as a person at the keyboard would: each chord goes to the element that has the focus. The
   * write check reads every character the presses type before the first press; before each Enter or Space press the
   * guard judges the focused element as a click target, and before each typed character as a type target.
   * @param chords - the keys and chords, in order.
   * @param repeat - times the whole sequence is pressed.
   * @param tabId - tab id, or nothing for the active tab.
   * @param allowOrigin - whether the caller allowed a move to another registrable domain.
   * @returns the page URL after the presses, with the files they downloaded and the windows they opened.
   * @throws ActionRefusedError - when the guard refuses the focused element; that key and every later one stay unpressed.
   */
  async press(chords: readonly KeyChord[], repeat: number, tabId?: string, allowOrigin = false): Promise<KeyOutcome> {
    return await this.#guarded('pressing keys', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const typed = typedText(chords)
      if (typed !== '') await this.#deps.checkWrite?.(typed.repeat(repeat), page.url())
      const mark = this.#downloads.mark()
      const popupMark = this.tabs().popupMark()
      let pressed = 0
      for (const chord of Array.from({ length: repeat }, () => chords).flat()) {
        // A key that closed the page (Escape on a sign-in popup) leaves nothing for the rest to reach.
        if (page.isClosed()) break
        const role = keyRole(chord)
        if (role !== 'move') await this.#guardKeyFocus(page, role, allowOrigin)
        await this.#clickOn(page, async () => { await page.keyboard.press(chordName(chord)) })
        pressed += 1
      }
      this.#log.info('headless-browser: pressed %d key(s) of %s', pressed, chords.map(chordName).join(' '))
      this.#activeGuard().anchor(page.url())
      this.#assertJobUrl(page.url())
      return { url: page.url(), ...await this.#openedSince(mark, popupMark) }
    })
  }

  /**
   * Move the mouse over the element a person would reach among a selector's matches, the one element an accessibility
   * id names, or a viewport point, and press nothing: a menu or tooltip that opens on hover opens. The guard chooses
   * among a selector's matches by visibility and refuses a hidden target; a hover presses nothing, so no name or site
   * is refused.
   * @param request - the selector, accessibility id, or point.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the page URL and the element the mouse is over, for a selector or an accessibility id.
   * @throws ActionRefusedError - when no match is visible enough to reach.
   */
  async hover(request: TargetRequest, tabId?: string): Promise<ActionOutcome> {
    return await this.#guarded('hovering', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const hand = await this.#handFor(tabId)
      if (request.point !== undefined) {
        const at = request.point
        if (hand === undefined) await page.mouse.move(at.x, at.y)
        else await this.#runHuman(page, 'hover', planHover(hand, this.#cursorFrom(page, at), at, HUMAN_TARGET_SIZE), [])
        this.#cursor.set(page, at)
        return { url: page.url() }
      }
      const resolution = await this.#resolveSettled(page, request)
      const target = await this.#decideVisible('hover', resolution, false)
      const element = resolution.element(target.index)
      if (hand === undefined) {
        await element.hover()
      } else {
        const aimed = await this.#humanAim(element, undefined, hand, async (extra) => { await element.hover({ trial: true, ...extra }) })
        await this.#runHuman(page, 'hover', planHover(hand, this.#cursorFrom(page, aimed.point), aimed.point, aimed.size), [])
      }
      this.#log.info('headless-browser: hovering over %s', resolution.ref)
      return { url: page.url(), target }
    })
  }

  /**
   * Drag with the left button from one viewport point to another, as a person drags a slider, a card, or a file. The
   * guard judges both points like a point click, so a drag cannot start on or drop onto a control it would refuse.
   * @param from - where the button goes down, in CSS pixels.
   * @param to - where it comes up.
   * @param tabId - tab id, or nothing for the active tab.
   * @param allowOrigin - whether the caller allowed a move to another registrable domain.
   * @returns the page URL after the drop, and what the start point hit.
   * @throws ActionRefusedError - when the guard refuses either point; the mouse does not move.
   */
  async drag(from: ViewportPoint, to: ViewportPoint, tabId?: string, allowOrigin = false): Promise<ActionOutcome> {
    return await this.#guarded('dragging', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const point = await this.#decideAtPoint(page, from, 'click', allowOrigin, tabId)
      await this.#decideAtPoint(page, to, 'click', allowOrigin, tabId)
      const hand = await this.#handFor(tabId)
      if (hand === undefined) {
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        try {
          await page.mouse.move(to.x, to.y, { steps: DRAG_STEPS })
        } finally {
          await page.mouse.up()
        }
      } else {
        await this.#runHuman(page, 'drag', planDrag(hand, this.#cursor.get(page) ?? from, from, to), [])
      }
      this.#cursor.set(page, to)
      this.#log.info('headless-browser: dragged from (%d, %d) to (%d, %d)', from.x, from.y, to.x, to.y)
      this.#activeGuard().anchor(page.url())
      this.#assertJobUrl(page.url())
      return { url: page.url(), point, ...await this.#captchaOf(page) }
    })
  }

  /**
   * Set one tab's viewport, as Claude in Chrome's resize_window sets the window: the page lays itself out again at the
   * new size, as a responsive site does for a phone or a wide screen. Other tabs keep their size.
   * @param size - the viewport width and height in CSS pixels.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the size the tab now has and its URL.
   */
  async resize(size: ViewportSize, tabId?: string): Promise<ViewportSize & { readonly url: string }> {
    return await this.#guarded('resizing', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      await page.setViewportSize({ width: size.width, height: size.height })
      this.#log.info('headless-browser: resized %s to %dx%d', page.url().split('?')[0], size.width, size.height)
      return { width: size.width, height: size.height, url: page.url() }
    })
  }

  /**
   * List one tab's console messages since it opened, or since its last move to another site or the last clear.
   * @param query - which messages, how many, and whether to forget them after.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the messages, redacted, oldest first.
   */
  async consoleMessages(query: ConsoleQuery, tabId?: string): Promise<LogView> {
    return await this.#guarded('reading the console', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      return this.#pageLog.console(page, query)
    })
  }

  /**
   * List one tab's requests since it opened, or since its last move to another site or the last clear.
   * @param query - which requests, how many, and whether to forget them after.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the requests, redacted, oldest first.
   */
  async networkRequests(query: NetworkQuery, tabId?: string): Promise<LogView> {
    return await this.#guarded('reading the requests', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      return this.#pageLog.network(page, query)
    })
  }

  /**
   * Run a script in one tab's page, as Claude in Chrome's javascript_tool does. The guard reads the URLs the script
   * names and refuses one on another site unless allowed, and the write check reads the script as text the agent puts
   * into the page. The run is pinned to the page the call was judged on, so a navigation in between runs nothing.
   * @param code - the script; its last expression's value comes back, and a top-level `return` works too.
   * @param tabId - tab id, or nothing for the active tab.
   * @param allowOrigin - whether the caller allowed a URL of another registrable domain in the script.
   * @returns the page URL after the run and how the run ended.
   * @throws ActionRefusedError - when the guard refuses a URL in the script; nothing runs.
   */
  async evaluate(code: string, tabId?: string, allowOrigin = false): Promise<{ readonly url: string; readonly outcome: ScriptOutcome }> {
    return await this.#guarded('running a script', async () => {
      const page = await this.page(tabId)
      const url = await this.#judgeScript(page.url(), code, allowOrigin)
      const outcome = await this.#runScript(await this.cdp(tabId), url, code)
      this.#log.info('headless-browser: ran a %d-character script on %s: %s', code.length, pageOrigin(url), outcome.kind)
      this.#activeGuard().anchor(page.url())
      this.#assertJobUrl(page.url())
      return { url: page.url(), outcome }
    })
  }

  /**
   * Check one tab's page once per interval until the check's result is non-empty or changes, the timeout passes, a
   * check throws, or the call is cancelled. A code check is judged once, as {@link evaluate} judges a script, and every
   * check is pinned to the page the wait was judged on; a selector check reads the text of the elements it matches.
   * The tab is held against idle and capacity reclaim until the wait ends, and each check touches it.
   * @param request - the check, when the wait is met, its timing, and the tab.
   * @param signal - cancellation of the call; no check starts after it aborts.
   * @param beforeCheck - runs before each check and throws to end the wait, as when the user takes the browser.
   * @returns how the wait ended; met and changed results are screened as a read is.
   * @throws ActionRefusedError - when the guard refuses a URL in a code check; nothing runs.
   */
  async waitForPage(request: PageWaitRequest, signal: AbortSignal, beforeCheck: () => void): Promise<PageWaitOutcome> {
    const { check } = request
    const judged = await this.#guarded('judging a page check', async () => {
      const page = await this.page(request.tabId)
      const url = check.kind === 'code' ? await this.#judgeScript(page.url(), check.code, request.allowOrigin) : page.url()
      return { url, tab: request.tabId ?? (await this.tabs().active()).id }
    })
    const script = check.kind === 'code' ? check.code : selectorCheckScript(check.selector)
    let checks = 0
    const release = this.tabs().hold(judged.tab)
    try {
      const outcome = await pollPage(request, {
        signal,
        check: async () => {
          beforeCheck()
          if (this.#closed) throw new BrowserUnavailableError('the browser plugin is shutting down')
          checks += 1
          return await this.#guarded('checking the page', async () => {
            const page = await this.page(judged.tab)
            return { url: page.url(), outcome: await this.#runScript(await this.#cdpFor(page), judged.url, script) }
          })
        },
      })
      this.#log.info('headless-browser: a %s wait on %s ended %s after %d checks in %d ms',
        check.kind, pageOrigin(judged.url), outcome.kind, checks, outcome.waitedMs)
      const screen = this.#deps.screen
      if (screen === undefined) return outcome
      if (outcome.kind === 'met') return { ...outcome, text: (await screen(outcome.text, outcome.url)).text }
      if (outcome.kind === 'timeout' && outcome.last !== undefined) return { ...outcome, last: (await screen(outcome.last, outcome.url)).text }
      return outcome
    } catch (error: unknown) {
      this.#log.info('headless-browser: a %s wait on %s stopped after %d checks: %s', check.kind, pageOrigin(judged.url), checks, firstLine(error))
      throw error
    } finally {
      release()
    }
  }

  /**
   * Judge a script before it runs: the job-application deny list, the guard's site boundary for URLs it names, and the
   * write check, which reads it as text the agent puts into the page.
   * @param url - the page it would run on.
   * @param code - the script.
   * @param allowOrigin - whether the caller allowed a URL of another registrable domain in it.
   * @returns the page URL its runs are pinned to.
   * @throws ActionRefusedError - when the guard refuses a URL in the script.
   */
  async #judgeScript(url: string, code: string, allowOrigin: boolean): Promise<string> {
    this.#assertJobUrl(url)
    const decision = this.#activeGuard().decideEval({ url, script: code, allowOrigin })
    if (!decision.allowed) throw new ActionRefusedError(blockedAction(refusalOf(decision)))
    await this.#deps.checkWrite?.(code, url)
    return url
  }

  /**
   * Run a judged script once with REPL semantics, again inside an async function when it uses a top-level `return`.
   * @param cdp - the tab's CDP session.
   * @param url - the page it was judged on; a tab showing another page runs nothing.
   * @param code - the script.
   * @returns how the run ended.
   */
  async #runScript(cdp: CDPSession, url: string, code: string): Promise<ScriptOutcome> {
    const nonce = `_${randomUUID().replaceAll('-', '')}`
    const run = async (body: string, replMode: boolean): Promise<EvaluateAnswer> => await cdp.send('Runtime.evaluate', {
      expression: pinnedExpression(url, nonce, body), returnByValue: true, awaitPromise: true, replMode, timeout: SCRIPT_TIMEOUT_MS,
    })
    const first = await run(`{${code}\n}`, true)
    const answer = isIllegalReturn(first) ? await run(`(async()=>{\n${code}\n})()`, false) : first
    return scriptOutcome(answer, nonce)
  }

  /**
   * Drop one file on the page at a viewport point, as a person drags it onto a drop zone that has no file input. The
   * guard judges the point like a click.
   * @param at - the viewport point in CSS pixels.
   * @param file - the file's name, type, and bytes.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the page URL and what the point hit.
   * @throws ActionRefusedError - when the guard refuses the point.
   * @throws Error - when no element there accepts a drop.
   */
  async dropFile(at: ViewportPoint, file: UploadPayload, tabId?: string): Promise<ActionOutcome> {
    return await this.#guarded('dropping a file', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      const point = await this.#decideAtPoint(page, at, 'click', false, tabId)
      const taken = await page.evaluate(dropAt, { x: at.x, y: at.y, name: file.name, type: file.mimeType, data: file.buffer.toString('base64') })
      if (!taken) {
        throw new Error(`nothing at (${String(at.x)}, ${String(at.y)}) accepts a dropped file; drop on the page's drop zone, or attach to its file input`)
      }
      this.#log.info('headless-browser: dropped %d bytes at (%d, %d) on %s', file.buffer.length, at.x, at.y, pageOrigin(page.url()))
      this.#activeGuard().anchor(page.url())
      this.#assertJobUrl(page.url())
      return { url: page.url(), point }
    })
  }

  /**
   * Run one click. A page that closes itself in answer, as a sign-in popup does
   * when it hands back to its opener, took the click: Playwright reports the
   * closed page as a lost target, but the browser and its other tabs are up, so
   * the click succeeded and nothing is relaunched.
   * @param page - the page the click lands on.
   * @param click - the click itself.
   */
  /**
   * The humanize hand for one tab, when its settings turn humanize on.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the hand, or nothing for a direct action.
   */
  async #handFor(tabId: string | undefined): Promise<HumanHand | undefined> {
    const settings = this.#deps.settings
    if (settings?.humanizing() !== true) return undefined
    const values = settings.effective(tabId ?? (await this.tabs().active()).id)
    return values.humanize ? settings.hand(values) : undefined
  }

  /**
   * Where a humanized move to a point starts: where the page's cursor was left, or up and to the left of the point
   * before the first move.
   * @param page - the page.
   * @param to - the point the move ends at.
   * @returns the start.
   */
  #cursorFrom(page: Page, to: ViewportPoint): ViewportPoint {
    return this.#cursor.get(page) ?? { x: Math.max(0, to.x - 220), y: Math.max(0, to.y - 160) }
  }

  /**
   * Where a humanized press or hover lands on an element. A trial of the direct action first scrolls the element into
   * view and waits until it is ready, as the direct action does, without acting. Then the point is the position the
   * resolution aims at, or one drawn inside the element's box when the element itself receives it there; a drawn point
   * something else covers gives way to the centre, where the direct action lands.
   * @param element - the element.
   * @param position - the position inside it the resolution aims at, if any.
   * @param hand - the hand that draws the point.
   * @param trial - the direct action as a trial, at a position and within a time limit when given.
   * @returns the viewport point and the element's smaller side.
   */
  async #humanAim(
    element: Actionable,
    position: ClickPoint | undefined,
    hand: HumanHand,
    trial: (extra: HumanTrial) => Promise<void>,
  ): Promise<HumanAim> {
    await trial(position === undefined ? {} : { position })
    let offset = position
    if (offset === undefined) {
      const size = await this.#boxOf(element)
      const drawn = sampleInBox({ x: 0, y: 0, width: size.width, height: size.height }, hand.rng, hand.persona)
      offset = drawn
      try {
        await trial({ position: drawn, timeout: HUMAN_AIM_TIMEOUT_MS })
      } catch (error: unknown) {
        this.#log.debug('headless-browser: the drawn point (%d, %d) is covered, so the humanized pointer aims at the centre: %s',
          drawn.x, drawn.y, firstLine(error))
        // A trial that failed may have scrolled the page to try other alignments, so the centre is tried where it is now.
        offset = { x: size.width / 2, y: size.height / 2 }
        await trial({})
      }
    }
    // Read after every trial, since a trial may scroll the element.
    const box = await this.#boxOf(element)
    return { point: { x: Math.round(box.x + offset.x), y: Math.round(box.y + offset.y) }, size: Math.min(box.width, box.height) }
  }

  /**
   * An element's box in the viewport, which a trial of an action just found visible.
   * @param element - the element.
   * @returns the box.
   */
  async #boxOf(element: Actionable): Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number }> {
    const box = await element.boundingBox()
    /* v8 ignore next -- the trial just found the element visible, so only a detach in between leaves it without a box. */
    if (box === null) throw new Error('the element left the page before the humanized pointer reached it')
    return box
  }

  /**
   * Click into a field as a person does and type the text with a key down and up per character, replacing what the
   * field held.
   * @param page - the page.
   * @param element - the field.
   * @param ref - the selector or accessibility id, for the log.
   * @param text - the text.
   * @param hand - the hand.
   */
  async #humanTypeInto(page: Page, element: Actionable, ref: string, text: string, hand: HumanHand): Promise<void> {
    const aimed = await this.#humanAim(element, undefined, hand, async (extra) => { await element.click({ trial: true, ...extra }) })
    await this.#runHuman(page, 'click', planClick(hand, this.#cursorFrom(page, aimed.point), aimed.point, { ...LEFT_CLICK, targetSize: aimed.size }), [])
    // What the field held goes as a person removes it, so the typed text replaces it as a written value does.
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await this.#guardJobFocus(page)
    await this.#runHuman(page, 'type', planType(hand, text), [])
    this.#log.info('headless-browser: typed %d character(s) into %s as a person types', Array.from(text).length, ref)
  }

  /**
   * Dispatch a humanize plan on a page, with keys held through it.
   * @param page - the page.
   * @param action - what the plan does, for the log.
   * @param plan - the steps.
   * @param modifiers - keys held down through the plan, in the order they go down.
   */
  async #runHuman(page: Page, action: string, plan: readonly HumanStep[], modifiers: readonly ClickModifier[]): Promise<void> {
    const cdp = await this.#cdpFor(page)
    const input: PlanInput = {
      move: async (x, y) => {
        await page.mouse.move(x, y)
        this.#cursor.set(page, { x, y })
      },
      down: async (button, clickCount) => { await page.mouse.down({ button, clickCount }) },
      up: async (button, clickCount) => { await page.mouse.up({ button, clickCount }) },
      key: async (type, key) => {
        await cdp.send('Input.dispatchKeyEvent', {
          type, key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, modifiers: key.shift ? SHIFT_MODIFIER : 0,
        })
      },
      insertText: async (text) => { await cdp.send('Input.insertText', { text }) },
    }
    const started = Date.now()
    for (const key of modifiers) await page.keyboard.down(key)
    try {
      await runPlan(plan, input, this.#deps.sleep ?? sleepMs, this.#cursor.get(page))
    } finally {
      for (const key of [...modifiers].reverse()) await page.keyboard.up(key)
    }
    this.#log.debug('headless-browser: humanized %s in %d steps over %d ms', action, plan.length, Date.now() - started)
  }

  async #clickOn(page: Page, click: () => Promise<void>): Promise<void> {
    try {
      await click()
    } catch (error: unknown) {
      const browserUp = this.#context?.pages().some(open => !open.isClosed()) === true
      if (!page.isClosed() || !browserUp || !isLostContextError(error)) throw error
      this.#log.info('headless-browser: the page closed itself on the click (%s)', firstLine(error))
    }
  }

  /**
   * The files a click started and the windows it opened, waited for together.
   * @param mark - the download marker taken before the click.
   * @param popupMark - the popup marker taken before the click.
   * @returns `downloads` and `popups` fields, each only when there is one.
   */
  async #openedSince(mark: number, popupMark: number): Promise<Pick<ActionOutcome, 'downloads' | 'popups'>> {
    const scoped = this.#job.getStore()
    if (scoped !== undefined) {
      const popups = (await this.tabs().popupsSince(popupMark, CLICK_DOWNLOAD_WAIT_MS))
        .filter(popup => this.tabs().owner(popup.tab) === scoped.owner && !deniedJobUrl(popup.url))
      return popups.length === 0 ? {} : { popups }
    }
    const [downloads, popups] = await Promise.all([
      this.#downloadsSince(mark),
      this.tabs().popupsSince(popupMark, CLICK_DOWNLOAD_WAIT_MS),
    ])
    return { ...downloads, ...popups.length === 0 ? {} : { popups } }
  }

  /**
   * The files a click started, for the click's own result.
   * @param mark - the download marker taken before the click.
   * @returns a `downloads` field, or nothing when the click downloaded no file.
   */
  async #downloadsSince(mark: number): Promise<{ downloads: readonly DownloadRecord[] } | Record<string, never>> {
    const downloads = await this.#downloads.since(mark, CLICK_DOWNLOAD_WAIT_MS)
    return downloads.length === 0 ? {} : { downloads }
  }

  /**
   * Replace the editable value of the element a person would reach among a
   * selector's matches, the one element an accessibility id names, or the field
   * a viewport point focuses, after the action guard clears it.
   * @param request - the selector, accessibility id, or point, and whether the agent allowed a site change.
   * @param text - the value to write.
   * @param tabId - tab id, or nothing for the active tab.
   * @param options - whether to press Enter in the field once the text is in; a native select ignores it.
   * @returns the page URL after typing and the element or point it acted on.
   * @throws ActionRefusedError - when visibility, a sensitive name, or origin refuses the type.
   * @throws when the write check refuses the text or cannot run; nothing is typed.
   */
  async fill(request: TargetRequest, text: string, tabId?: string, options: FillOptions = {}): Promise<ActionOutcome> {
    const enter = options.enter === true
    const wanted = toggleWanted(text)
    const named = request.axId !== undefined ? { axId: request.axId }
      : request.selector !== undefined ? { selector: request.selector } : undefined
    if (wanted !== undefined && named !== undefined) {
      const set = await this.#setToggle(request, named, wanted, tabId)
      if (set !== undefined) return set
    }
    if (request.selector !== undefined) {
      // Ashby's yes/no question is a hidden checkbox between two aria-pressed buttons: answer it with the button a
      // person would press, through the click guard (OpenAI RSI, Clay and Handshake ML stalled on it, 2026-12-01).
      const option = await this.#yesNoOption(request.selector, text, tabId)
      if (option !== undefined) {
        const outcome = await this.click({ ...request, selector: option.selector }, tabId)
        this.#log.info('headless-browser: answered yes/no question %s with %s', request.selector, option.label)
        return { ...outcome, selected: option.label }
      }
    }
    return await this.#guarded('typing', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      await this.#deps.checkWrite?.(text, page.url())
      if (request.point !== undefined) {
        const point = await this.#decideAtPoint(page, request.point, 'type', request.allowOrigin === true, tabId)
        const at = request.point
        const hand = await this.#handFor(tabId)
        if (hand === undefined) await page.mouse.click(at.x, at.y)
        else await this.#runHuman(page, 'click', planClick(hand, this.#cursorFrom(page, at), at, { ...LEFT_CLICK, targetSize: HUMAN_TARGET_SIZE }), [])
        this.#cursor.set(page, at)
        await this.#guardJobFocus(page)
        if (hand === undefined) await page.keyboard.insertText(text)
        else await this.#runHuman(page, 'type', planType(hand, text), [])
        if (enter) {
          await this.#guardJobFocus(page)
          await page.keyboard.press('Enter')
          this.#log.info('headless-browser: pressed Enter after typing at (%d, %d)', request.point.x, request.point.y)
        }
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), point }
      }
      const resolution = await this.#resolveSettled(page, request)
      const target = await this.#decideVisible('type', resolution, request.allowOrigin === true)
      this.#authorizeTarget(resolution.url, resolution.facts[target.index])
      await this.#refuseAmbiguous(resolution)
      const element = resolution.element(target.index)
      const hiddenSelect = resolution.select?.(target.index)
      if (hiddenSelect !== undefined) {
        const selected = await this.#chooseThroughDropdown(page, resolution, hiddenSelect, element, text, request.allowOrigin === true)
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), target, selected }
      }
      if (resolution.facts[target.index]?.tag === 'select') {
        const selected = await this.#choose(element, resolution.ref, text)
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), target, selected }
      }
      const allowOrigin = request.allowOrigin === true
      if (text !== '' && await element.evaluate(isExperienceTitleInput)) {
        const selected = await this.#typeExperienceTitle(page, resolution, element, text, options.resumeTitle, allowOrigin)
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), target, ...selected === undefined ? {} : { selected } }
      }
      const inputCombobox = await element.evaluate(isComboboxInput)
      const dateMenu = /(?:^|\.)myworkdayjobs\.com$/u.test(URL.parse(resolution.url)?.hostname ?? '') && await element.evaluate(isDateMenu)
      if (dateMenu && !inputCombobox) {
        const pageUrl = page.url()
        this.#accept(this.#activeGuard().decideTarget({ action: 'click', url: resolution.url, ref: resolution.ref, candidates: resolution.facts.slice(target.index, target.index + 1), allowOrigin }))
        await element.click()
        const choices = await this.#comboboxOptions(page, element)
        const index = matchOption(choices, text)
        const option = index === undefined ? undefined : choices[index]
        if (option === undefined) throw new Error(optionMiss(resolution.ref, choices, text))
        this.#assertFieldPage(page, pageUrl, resolution)
        await this.#clickComboboxOption(page, resolution, option, allowOrigin)
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), target, selected: option.label }
      }
      if (inputCombobox) {
        const selected = await this.#typeIntoCombobox(page, resolution, element, text, allowOrigin, enter && !dateMenu)
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), target, ...selected === undefined ? {} : { selected } }
      }
      if (text !== '' && await element.evaluate(isPickerTrigger)) {
        // A button or combobox that opens a list takes no text itself (Workday's "How Did You Hear About Us?"): open it,
        // search it, choose the one option the text names.
        const selected = await this.#typeIntoPicker(page, resolution, target, element, text, allowOrigin)
        this.#activeGuard().anchor(page.url())
        this.#assertJobUrl(page.url())
        return { url: page.url(), target, selected }
      }
      if (/^[0-9]+$/u.test(text) && await element.evaluate(isSpinButton)) {
        await this.#typeDateDigits(page, resolution, element, text)
        this.#activeGuard().anchor(page.url())
        return { url: page.url(), target }
      }
      const length = Array.from(text).length
      const slots = length > 0 ? await element.evaluate(codeSlots, -1) : { count: 0, value: '' }
      const hand = await this.#handFor(tabId)
      // One character into one box of a code row goes in without the Backspace that clears a field first: an empty
      // Oracle box hands focus back a box on Backspace, and the digit meant for the sixth box overwrote the fifth.
      if (slots.count > 1 || (slots.count === 1 && length === 1)) {
        await this.#typeIntoCodeSlots(page, element, resolution.ref, text, slots.count)
      } else if (await element.evaluate(isSpinButton)) {
        // A spin-button segment (Workday's date parts) takes digits from keydown and paints
        // them in a display on top: a click lands on the display and a written value leaves
        // it at "YYYY", so focus the field and send keystrokes.
        await element.focus()
        if (await element.evaluate(segmentHoldsDigits)) {
          await page.keyboard.press('ControlOrMeta+A')
          await page.keyboard.press('Backspace')
        }
        await page.keyboard.type(text)
        this.#log.info('headless-browser: typed %d keystroke(s) into spin button %s', text.length, resolution.ref)
      } else if (hand !== undefined && await element.evaluate(acceptsTyping)) {
        await this.#humanTypeInto(page, element, resolution.ref, text, hand)
      } else {
        const characters = Array.from(text)
        const last = characters.at(-1)
        if (last !== undefined && await element.evaluate(isPlainTextInput)) {
          // A written value fires no keydown, and a typeahead that searches on keydown (Lever's Current location) then
          // lists nothing, so the last character goes in as a keystroke, as a person's typing ends. A key that moves only
          // the caret is no substitute: End at the end of the text is left to the page, and Chrome scrolls it to the bottom.
          await element.fill(characters.slice(0, -1).join(''))
          await page.keyboard.type(last)
          this.#log.info('headless-browser: typed the last character of %s as a keystroke, for a field that searches on keys', resolution.ref)
        } else {
          await element.fill(text)
        }
      }
      if (enter) {
        await element.press('Enter')
        this.#log.info('headless-browser: pressed Enter in %s after typing', resolution.ref)
      }
      this.#activeGuard().anchor(page.url())
      this.#assertJobUrl(page.url())
      return { url: page.url(), target }
    })
  }

  /** Wait for a widget's key or blur handler to update before sending another key or verifying. */
  async #typeDateDigits(page: Page, resolution: Resolution, element: Actionable, text: string): Promise<void> {
    const pinned = await pin(element)
    try {
      const pageUrl = page.url()
      await pinned.focus()
      // An empty segment is typed into as it is: Workday hands focus back a segment on a Backspace in an empty one, and
      // the year typed after the month auto-advanced to it was refused for lost focus.
      const clear = await pinned.evaluate(segmentHoldsDigits) ? ['ControlOrMeta+A', 'Backspace'] : []
      for (const key of [...clear, ...Array.from(text)]) {
        this.#assertFieldPage(page, pageUrl, resolution)
        if (!await pinned.evaluate(hasFieldFocus)) throw new Error(`${resolution.ref} lost focus before all date digits were typed`)
        await page.keyboard.press(key)
        await page.waitForTimeout(FIELD_KEY_SETTLE_MS)
      }
      await this.#commitField(page, pageUrl, resolution, pinned)
      if (!await pinned.evaluate(dateMatches, text)) {
        throw new Error(`${resolution.ref} did not retain the requested date digits after typing. Read the date widget before trying again.`)
      }
    } finally { if (pinned !== element) await pinned.dispose() }
  }

  #assertFieldPage(page: Page, pageUrl: string, resolution: Resolution): void {
    this.#assertJobUrl(page.url())
    this.#assertJobUrl(resolution.scope.url())
    if (page.url() !== pageUrl || resolution.scope.url() !== resolution.url) {
      throw new Error(`${resolution.ref}: the page changed while editing this field; read it again before typing`)
    }
  }

  async #commitField(page: Page, pageUrl: string, resolution: Resolution, field: ElementHandle<Element>): Promise<void> {
    this.#assertFieldPage(page, pageUrl, resolution)
    // Some widgets move focus themselves on their last digit or on selecting an option.
    if (await field.evaluate(hasFieldFocus)) await page.keyboard.press('Tab')
    await page.waitForTimeout(COMBOBOX_POLL_MS)
    this.#assertFieldPage(page, pageUrl, resolution)
  }

  async #typeExperienceTitle(page: Page, resolution: Resolution, element: Actionable, text: string,
    resumeTitle: string | undefined, allowOrigin: boolean): Promise<string | undefined> {
    const pageUrl = page.url()
    const field = await pin(element)
    const ref = resolution.ref
    const guardField = async (): Promise<void> => {
      this.#assertFieldPage(page, pageUrl, resolution)
      if (!await field.evaluate(isExperienceTitleInput)) throw new Error(`${ref} is no longer an editable experience title`)
      const facts = readElementFacts(await field.evaluate(probeElement))
      this.#accept(this.#activeGuard().decideTarget({ action: 'type', url: resolution.url, ref, candidates: [facts], allowOrigin }))
      this.#authorizeTarget(resolution.url, facts)
    }
    const type = async (title: string): Promise<void> => {
      await guardField()
      await field.click()
      await field.focus()
      for (const key of ['ControlOrMeta+A', 'Backspace']) {
        this.#assertFieldPage(page, pageUrl, resolution)
        if (!await field.evaluate(hasFieldFocus)) throw new Error(`${ref} lost focus before typing the experience title`)
        await page.keyboard.press(key)
      }
      this.#assertFieldPage(page, pageUrl, resolution)
      if (!await field.evaluate(hasFieldFocus)) throw new Error(`${ref} lost focus before typing the experience title`)
      await page.keyboard.type(title)
    }
    const choose = async (suggestions: readonly SelectOption[], title: string): Promise<string | undefined> => {
      const normalized = title.trim().replace(/\s+/gu, ' ').toLowerCase()
      const [option, duplicate] = suggestions.filter(item => !item.disabled && item.label.toLowerCase() === normalized)
      if (option === undefined || duplicate !== undefined) return undefined
      this.#assertFieldPage(page, pageUrl, resolution)
      await this.#clickComboboxOption(page, resolution, option, allowOrigin)
      await this.#commitField(page, pageUrl, resolution, field)
      if (!await field.evaluate(titleMatches, option.label)) throw new Error(`${ref} did not retain the chosen experience title`)
      return option.label
    }
    // SmartRecruiters drops a title that was typed but not chosen when the field loses focus, so the entry that offers
    // the typed text (or the site's own entry of that text) is clicked, as a person does.
    const chooseSuggestion = async (suggestions: readonly Suggestion[], title: string): Promise<string | undefined> => {
      const index = matchSuggestion(suggestions, title)
      const suggestion = index === undefined ? undefined : suggestions[index]
      if (index === undefined || suggestion === undefined) return undefined
      this.#assertFieldPage(page, pageUrl, resolution)
      const picked = (await field.evaluateHandle(suggestionList, { index, label: suggestion.label })).asElement()
      if (picked === null) throw new Error(`${ref}: the title suggestions changed while choosing; read the form before trying again`)
      try {
        await this.#clickOption(page, resolution, picked, allowOrigin)
      } finally { await picked.dispose() }
      await this.#commitField(page, pageUrl, resolution, field)
      if (!await field.evaluate(titleMatches, suggestion.label)) throw new Error(`${ref} did not retain the chosen experience title`)
      return suggestion.label
    }
    try {
      await type(text)
      const listed = await this.#titleChoices(page, field)
      if (listed.suggestions.length > 0) {
        const selected = await chooseSuggestion(listed.suggestions, text)
        if (selected !== undefined) {
          this.#log.info('headless-browser: %s experience title committed via %s', ref, 'suggestion')
          return selected
        }
      }
      const options = listed.options
      if (options.length > 0) {
        const selected = await choose(options, text)
        if (selected !== undefined) this.#log.info('headless-browser: %s experience title committed via %s', ref, 'suggestion')
        return selected
      }
      await this.#commitField(page, pageUrl, resolution, field)
      if (await field.evaluate(titleMatches, text)) {
        this.#log.info('headless-browser: %s experience title committed via %s', ref, 'tab')
        return undefined
      }
      const documentedTitle = resumeTitle ?? text
      if (documentedTitle !== text) await this.#deps.checkWrite?.(documentedTitle, pageUrl)
      await type(documentedTitle)
      const documented = await this.#titleChoices(page, field)
      const chosen = documented.suggestions.length > 0 ? await chooseSuggestion(documented.suggestions, documentedTitle) : undefined
      const selected = chosen ?? await choose(documented.options, documentedTitle)
      if (selected !== undefined) {
        this.#log.info('headless-browser: %s experience title committed via %s', ref, 'résumé option')
        return selected
      }
      await guardField()
      await field.focus()
      this.#assertFieldPage(page, pageUrl, resolution)
      await field.evaluate(writeTitleEvents, text)
      await this.#commitField(page, pageUrl, resolution, field)
      if (!await field.evaluate(titleMatches, text)) {
        throw new Error(`${ref} did not retain the experience title; read the form before trying again`)
      }
      this.#log.info('headless-browser: %s experience title committed via %s', ref, 'input/change')
      return undefined
    } finally { if (field !== element) await field.dispose() }
  }

  /**
   * Type a code into a row of one-character boxes (Greenhouse's eight-box
   * security code) one character per box, as a person does. Writing the whole
   * code into the first box leaves seven characters in a box that holds one, and
   * the page's own spreading then scrambles them; so each box is focused and
   * given one keystroke, and the boxes are read back against the code.
   * @param page - the tab's page, whose keyboard types.
   * @param element - the first box to fill.
   * @param ref - the selector, for the log and errors.
   * @param text - the code.
   * @param count - how many boxes there are from this one on.
   * @throws Error - when the code is longer than the boxes, or the boxes read back otherwise.
   */
  async #typeIntoCodeSlots(page: Page, element: Actionable, ref: string, text: string, count: number): Promise<void> {
    const characters = Array.from(text)
    if (characters.length > count) {
      throw new Error(`${ref} is the first of ${String(count)} one-character boxes and the text has ${String(characters.length)} characters;`
        + ' nothing was typed. Type the code into the first box of its row, or check the code.')
    }
    for (const [index, character] of characters.entries()) {
      await element.evaluate(codeSlots, index)
      await this.#guardJobFocus(page)
      await page.keyboard.type(character)
      // Oracle's boxes move focus on from their input handler; the next box is focused only after it has run.
      await page.waitForTimeout(FIELD_KEY_SETTLE_MS)
    }
    const typed = (await element.evaluate(codeSlots, -1)).value.slice(0, characters.length)
    const matches = typed === text
    this.#log.info('headless-browser: typed %d character(s) one per box into %d one-character boxes from %s; read back %s',
      characters.length, count, ref, matches ? 'matches' : 'differs')
    if (!matches) {
      throw new Error(`${ref}: typed ${String(characters.length)} characters one per box, but the boxes read back ${JSON.stringify(typed)};`
        + ' read the page, clear the boxes and type the code again into the first box.')
    }
  }

  /**
   * Type into a searchable dropdown the way a person does, then choose the
   * option the text names. A written value never opens react-select's list, so
   * the text goes in as keystrokes; the list it opens is read, and the one
   * option {@link matchOption} picks is clicked after the guard clears it like
   * any click. No list, or no single match, leaves the typed text with the list
   * open for the model to click the option it means. A search box that lists
   * its matches only on Enter (a Workday prompt) gets Enter after the keystrokes.
   * @param page - the tab's page, whose keyboard types.
   * @param resolution - how the input was found: its reference, its document, and where to look up its options.
   * @param element - the combobox input.
   * @param text - the option's text.
   * @param allowOrigin - whether the agent allowed a site change for this action.
   * @param enter - whether to press Enter after the keystrokes, before reading the list.
   * @returns the chosen option's label, or nothing when none was chosen.
   */
  async #typeIntoCombobox(
    page: Page,
    resolution: Resolution,
    element: Actionable,
    text: string,
    allowOrigin: boolean,
    enter: boolean,
  ): Promise<string | undefined> {
    const ref = resolution.ref
    await element.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await page.keyboard.type(text)
    if (enter) {
      await page.keyboard.press('Enter')
      this.#log.info('headless-browser: pressed Enter in %s after typing', ref)
    }
    const options = await this.#comboboxOptions(page, element)
    const index = matchOption(options, text)
    const option = index === undefined ? undefined : options[index]
    if (index === undefined || option === undefined) {
      this.#log.info('headless-browser: %s listed %d option(s) after typing; none chosen', ref, options.length)
      return undefined
    }
    this.#log.info('headless-browser: %s listed %d option(s) after typing; choosing option %d', ref, options.length, index + 1)
    await this.#clickComboboxOption(page, resolution, option, allowOrigin)
    return option.label
  }

  /**
   * Choose from a picker the way a person does: open the list the trigger controls (unless an earlier type left it
   * open), type the text into the search box the popup shows (Enter too, when the box lists matches only on Enter, as a
   * Workday prompt does), and click the one option {@link matchOption} picks after the guard clears it. The choice is
   * read back from the option (`aria-selected`) or the control's own text. No single match chooses nothing and lists
   * what the list offers (every option, when the search for the text listed none); a choice with a deeper list leaves
   * that list open and lists its options.
   * @param page - the tab's page, whose keyboard types.
   * @param resolution - how the trigger was found.
   * @param target - the guard's choice among the candidates, for the click that opens the list.
   * @param trigger - the button or combobox.
   * @param text - the option's text.
   * @param allowOrigin - whether the agent allowed a site change for this action.
   * @returns the chosen option's label.
   * @throws Error - when no single option matches, the choice opens a deeper list, or the control shows no choice afterwards.
   */
  async #typeIntoPicker(page: Page, resolution: Resolution, target: TargetChoice, trigger: Actionable, text: string,
    allowOrigin: boolean): Promise<string> {
    const ref = resolution.ref
    if (!await trigger.evaluate(isPickerOpen)) {
      this.#accept(this.#activeGuard().decideTarget({
        action: 'click', url: resolution.url, ref, candidates: resolution.facts.slice(target.index, target.index + 1), allowOrigin,
      }))
      await trigger.click()
    }
    const listed = async (): Promise<readonly SelectOption[]> => {
      let options: readonly SelectOption[] = []
      for (let waited = 0; waited <= COMBOBOX_WAIT_MS && options.length === 0; waited += COMBOBOX_POLL_MS) {
        await page.waitForTimeout(COMBOBOX_POLL_MS)
        options = readSelectOptions(await resolution.scope.evaluate(readPickerOptions))
      }
      return options
    }
    let options: readonly SelectOption[] = []
    // A popup with a search box shows it at once; one without lists its options instead.
    await page.waitForTimeout(COMBOBOX_POLL_MS)
    const handle = await resolution.scope.evaluateHandle(findPickerSearch)
    const search = handle.asElement()
    if (search === null) {
      await handle.dispose()
      options = await listed()
    } else {
      try {
        const facts = readElementFacts(await search.evaluate(probeElement))
        this.#accept(this.#activeGuard().decideTarget({ action: 'type', url: resolution.url, ref: `${ref} search`, candidates: [facts], allowOrigin }))
        this.#authorizeTarget(resolution.url, facts)
        await search.click()
        await page.keyboard.press('ControlOrMeta+A')
        await page.keyboard.press('Backspace')
        await page.keyboard.type(text)
        options = await listed()
        if (options.length === 0) {
          await page.keyboard.press('Enter')
          this.#log.info('headless-browser: pressed Enter in the search of %s after typing', ref)
          options = await listed()
        }
        if (options.length === 0) {
          // Nothing matches the words: search for nothing, so the miss lists what the list does offer.
          await page.keyboard.press('ControlOrMeta+A')
          await page.keyboard.press('Backspace')
          await page.keyboard.press('Enter')
          this.#log.info('headless-browser: the search of %s lists nothing for the text; listing every option instead', ref)
          options = await listed()
        }
      } finally {
        await search.dispose()
      }
    }
    // The value of a listed option is only its place in the list, so the words alone are matched and listed.
    const named = options.map(entry => ({ ...entry, value: entry.label }))
    const index = matchOption(named, text)
    const option = index === undefined ? undefined : options[index]
    if (option === undefined) {
      this.#log.info('headless-browser: %s lists %d option(s) for %s; none chosen', ref, options.length, search === null ? 'the open list' : 'the search')
      throw new Error(`${optionMiss(ref, named, text)} The list is open.`)
    }
    await this.#clickOption(page, resolution, resolution.scope.locator(`[data-dsh-option=${JSON.stringify(option.value)}]`), allowOrigin)
    let chosen = await trigger.evaluate(readPickerChoice, option.label)
    for (let waited = 0; waited < COMBOBOX_WAIT_MS && chosen !== 'selected'; waited += COMBOBOX_POLL_MS) {
      await page.waitForTimeout(COMBOBOX_POLL_MS)
      chosen = await trigger.evaluate(readPickerChoice, option.label)
    }
    this.#log.info('headless-browser: %s chose option %s of %d: %s', ref, JSON.stringify(option.label), options.length, chosen)
    if (chosen === 'deeper') {
      const deeper = readSelectOptions(await resolution.scope.evaluate(readPickerOptions))
      throw new Error(`${ref}: ${JSON.stringify(option.label)} opens a deeper list, which is open now and offers `
        + `${deeper.map(entry => JSON.stringify(entry.label)).join(', ')}; type the one you mean.`)
    }
    if (chosen === 'unconfirmed') {
      throw new Error(`${ref}: clicked ${JSON.stringify(option.label)}, but the control does not show it as chosen; read the page before trying again.`)
    }
    return option.label
  }

  /** The title field's list as it opens: a web component's suggestions, or the options of a plain listbox, whichever lists first. */
  async #titleChoices(page: Page, field: Actionable): Promise<TitleChoices> {
    let suggestions: readonly Suggestion[] = []
    let options: readonly SelectOption[] = []
    for (let waited = 0; waited <= COMBOBOX_WAIT_MS && suggestions.length === 0 && options.length === 0; waited += COMBOBOX_POLL_MS) {
      await page.waitForTimeout(COMBOBOX_POLL_MS)
      suggestions = await field.evaluate(suggestionList) as Suggestion[]
      if (suggestions.length === 0) options = readSelectOptions(await field.evaluate(readComboboxOptions, true))
    }
    this.#log.info('headless-browser: experience title list shows %d suggestion(s) and %d option(s)', suggestions.length, options.length)
    return { suggestions, options }
  }

  async #comboboxOptions(page: Page, element: Actionable, useLocalList = false): Promise<readonly SelectOption[]> {
    let options: readonly SelectOption[] = []
    for (let waited = 0; waited <= COMBOBOX_WAIT_MS && options.length === 0; waited += COMBOBOX_POLL_MS) {
      await page.waitForTimeout(COMBOBOX_POLL_MS)
      options = readSelectOptions(await element.evaluate(readComboboxOptions, useLocalList))
    }
    return options
  }

  async #clickComboboxOption(page: Page, resolution: Resolution, option: SelectOption, allowOrigin: boolean): Promise<void> {
    await this.#clickOption(page, resolution, resolution.scope.locator(`[id=${JSON.stringify(option.value)}]`), allowOrigin)
  }

  /** Wait for an option to finish appearing, let the guard judge it like any click, then click it. */
  async #clickOption(page: Page, resolution: Resolution, locator: Pick<Actionable, 'evaluate' | 'click'>, allowOrigin: boolean): Promise<void> {
    const ref = resolution.ref
    // A menu that fades or slides in lists its options before a person can see
    // them (Eightfold's Phone Device Type starts at opacity 0): wait for the
    // option to finish appearing, as a person would, then judge it. One that
    // never shows is still refused.
    let facts = readElementFacts(await locator.evaluate(probeElement))
    let settled = 0
    while (settled < OPTION_SETTLE_MS && scoreVisibility(facts).score < VISIBILITY_THRESHOLD) {
      await page.waitForTimeout(COMBOBOX_POLL_MS)
      settled += COMBOBOX_POLL_MS
      facts = readElementFacts(await locator.evaluate(probeElement))
    }
    if (settled > 0) this.#log.info('headless-browser: %s option took %d ms to appear', ref, settled)
    this.#accept(this.#activeGuard().decideTarget({
      action: 'click',
      url: resolution.url,
      ref: `${ref} option`,
      candidates: [facts],
      allowOrigin,
    }))
    this.#authorizeTarget(resolution.url, facts)
    await locator.click()
  }

  /**
   * Set the checkbox or radio a type names to the state "true" or "false" asks for, as Claude in Chrome's form_input
   * does: click it through the guard when its state differs (its label or the box the page draws, when the native input
   * is hidden), then read it again for up to {@link TOGGLE_SETTLE_MS} until the page shows that state.
   * @param request - the target as the model named it, for the click.
   * @param named - the selector or accessibility id.
   * @param wanted - true to check or select, false to clear.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the click's outcome with `checked` and `previous`; nothing when the target is no single checkbox or radio,
   *   so the type goes on as text.
   * @throws Error - when the control is disabled, a radio is to be cleared, a mixed box would turn the other way, or the
   *   state does not follow the click.
   */
  async #setToggle(request: TargetRequest, named: ToggleTarget, wanted: boolean, tabId?: string): Promise<ActionOutcome | undefined> {
    const ref = 'axId' in named ? named.axId : named.selector
    const found = await this.#guarded('reading a checkbox', async () => {
      const page = await this.page(tabId)
      const element = await this.#toggleElement(page, named)
      return element === undefined ? undefined : { url: page.url(), element }
    })
    if (found === undefined) return undefined
    // The element is held, as a person's eye stays on the box they clicked, so a box the page removes is still read.
    const { element } = found
    try {
      const before = parseToggle(await element.evaluate(readToggle))
      if (before === undefined) return undefined
      const { kind } = before
      const previous = shownState(before)
      if (before.disabled) throw new Error(`the ${kind === 'radio' ? 'radio button' : 'checkbox'} ${ref} is disabled, so it can't be changed`)
      if (before.checked === wanted && !before.mixed) return { url: found.url, checked: wanted, previous }
      if (kind === 'radio' && !wanted) throw new Error(`${ref} is a selected radio button; clear it by typing true into another radio button of its group`)
      if (before.checked === wanted) {
        throw new Error(`the checkbox ${ref} is shown as mixed, and a click would make it ${stateWord(kind, !wanted)};`
          + ` to make it ${stateWord(kind, wanted)}, type ${String(!wanted)} first, then ${String(wanted)}`)
      }
      const outcome = await this.click(request, tabId)
      let after = await this.#readToggle(element)
      for (let waited = 0; waited < TOGGLE_SETTLE_MS && (after.checked !== wanted || after.mixed); waited += TOGGLE_POLL_MS) {
        await delay(TOGGLE_POLL_MS)
        after = await this.#readToggle(element)
      }
      if (after.checked !== wanted || after.mixed) {
        throw new Error(`after the click, ${ref} is ${shownState(after)}, not ${stateWord(kind, wanted)};`
          + ' the page may have refused the change or may still be updating, so read the page before trying again')
      }
      this.#log.info('headless-browser: set %s %s to %s (was %s)', kind, ref, stateWord(kind, wanted), previous)
      return { ...outcome, checked: wanted, previous }
    } finally {
      await element.dispose()
    }
  }

  /**
   * Read a checkbox or radio again after a click.
   * @param element - the control read before the click.
   * @returns its state.
   * @throws Error - when the element is no longer a checkbox or radio.
   */
  async #readToggle(element: ElementHandle<Element>): Promise<ToggleState> {
    const state = parseToggle(await element.evaluate(readToggle))
    if (state === undefined) throw new Error('the checkbox stopped being a checkbox after the click; read the page before trying again')
    return state
  }

  /**
   * The one element a type of "true" or "false" names, for reading its checkbox state.
   * @param page - the tab's page.
   * @param named - the selector or accessibility id.
   * @returns a handle the caller disposes; nothing when the id names nothing or the selector does not match exactly one element.
   */
  async #toggleElement(page: Page, named: ToggleTarget): Promise<ElementHandle<Element> | undefined> {
    if ('axId' in named) return await this.#axResolver.resolve(page, named.axId)
    const located = await locate(page, named.selector)
    return located?.count === 1 ? await located.locator.elementHandle() : undefined
  }

  /**
   * The button that answers a yes/no question a selector names, when it names exactly one such question.
   * @param selector - the agent's selector.
   * @param text - the answer, matched to a button's words without regard to case.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns a selector for that button and its words; nothing for any other field or an answer no button offers.
   */
  async #yesNoOption(selector: string, text: string, tabId?: string): Promise<YesNoOption | undefined> {
    return await this.#guarded('reading a yes/no question', async () => {
      const matches = (await this.page(tabId)).locator(quoteFieldSelector(selector))
      if (await matches.count() !== 1) return undefined
      return await matches.evaluate(yesNoOption, text) ?? undefined
    })
  }

  /**
   * Choose the option of a native `<select>` that a typed text names, since a
   * select has no editable value to replace.
   * @param element - the select.
   * @param ref - the selector or id, for the error.
   * @param text - the option's label or value.
   * @returns the chosen option's label.
   * @throws Error - when no option, or more than one, matches; the message lists the options the text could mean.
   */
  async #choose(element: Actionable, ref: string, text: string): Promise<string> {
    const options = readSelectOptions(await element.evaluate(readOptions))
    const index = matchOption(options, text)
    const option = index === undefined ? undefined : options[index]
    if (index === undefined || option === undefined) {
      throw new Error(optionMiss(ref, options, text))
    }
    await element.selectOption({ index }, { timeout: SELECT_TIMEOUT_MS })
    this.#log.info('headless-browser: %s chose option %d of %d', ref, index + 1, options.length)
    return option.label
  }

  /**
   * Choose an option of a select the page hides behind the dropdown it draws (select2), as that dropdown does: in the
   * select itself when it lists an option the text names, since the widget redraws from the select's change event;
   * otherwise, for a list the widget loads while a person searches (Avature's Institution), open it with the trigger
   * the guard cleared, type into the search box it focuses, and click the one listed option the text names.
   * @param page - the tab's page, whose keyboard types.
   * @param resolution - how the select was found.
   * @param select - the hidden select.
   * @param trigger - the dropdown's trigger, already cleared by the guard.
   * @param text - the option's label or value.
   * @param allowOrigin - whether the agent allowed a site change for this action.
   * @returns the chosen option's label.
   * @throws Error - when neither the select nor the dropdown's search lists one option the text names.
   */
  async #chooseThroughDropdown(page: Page, resolution: Resolution, select: Actionable, trigger: Actionable, text: string,
    allowOrigin: boolean): Promise<string> {
    const ref = resolution.ref
    const options = readSelectOptions(await select.evaluate(readOptions))
    const index = matchOption(options, text)
    const option = index === undefined ? undefined : options[index]
    if (index !== undefined && option !== undefined) {
      // The select is hidden on purpose, so Playwright's visibility wait would only time out.
      await select.selectOption({ index }, { force: true, timeout: SELECT_TIMEOUT_MS })
      this.#log.info('headless-browser: %s chose option %d of %d in the select behind its drawn dropdown', ref, index + 1, options.length)
      return option.label
    }
    await trigger.click()
    const handle = await resolution.scope.evaluateHandle(focusedElement)
    const search = handle.asElement()
    if (search === null || !await search.evaluate(isComboboxInput)) {
      await handle.dispose()
      throw new Error(`no option of ${ref} matches ${JSON.stringify(text)}, and its dropdown opened no search box;`
        + ' read the page to see the options it lists, then click the one you mean')
    }
    const facts = readElementFacts(await search.evaluate(probeElement))
    this.#accept(this.#activeGuard().decideTarget({ action: 'type', url: resolution.url, ref: `${ref} search`, candidates: [facts], allowOrigin }))
    this.#authorizeTarget(resolution.url, facts)
    this.#log.info('headless-browser: %s lists %d option(s) itself; searching its dropdown for the text', ref, options.length)
    const selected = await this.#typeIntoCombobox(page, resolution, search, text, allowOrigin, false)
    if (selected === undefined) {
      throw new Error(`${ref}'s dropdown lists no single option named ${JSON.stringify(text)} after the search; the list is open,`
        + ' so read the page to see what it lists and click the option you mean')
    }
    return selected
  }

  /**
   * Let the guard choose a candidate; a visibility refusal of a selector also lists the visible fields of the same kind
   * in that document, each with a selector for it alone, so the next call can name the field the agent meant (Nuro's
   * `[role='combobox']:nth-child(2)` matched only intl-tel-input's hidden country search, beside three visible questions).
   * @param action - click or type.
   * @param resolution - the candidates.
   * @param allowOrigin - whether the agent allowed a site change.
   * @returns the chosen candidate.
   * @throws ActionRefusedError - when the guard refuses.
   */
  async #decideVisible(action: TargetDecisionInput['action'], resolution: Resolution, allowOrigin: boolean): Promise<TargetChoice> {
    try {
      return this.#decideOn(action, resolution, allowOrigin)
    } catch (error: unknown) {
      if (!(error instanceof ActionRefusedError) || error.blocked.rule !== 'visibility' || resolution.matches === 0) throw error
      const visible = await this.#visibleFieldsLike(resolution).catch((reason: unknown) => {
        this.#log.debug('headless-browser: listing the visible fields beside %s failed: %s', resolution.ref, firstLine(reason))
        return []
      })
      if (visible.length === 0) throw error
      this.#log.info('headless-browser: %s was refused for visibility; the refusal lists %d visible field(s) of its kind',
        resolution.ref, visible.length)
      throw new ActionRefusedError({ ...error.blocked, visible: untrusted(resolution.url, visible.join('\n')) })
    }
  }

  /**
   * The visible fields of the same kind as a refused selector's first match, in its document.
   * @param resolution - the refused candidates.
   * @returns one line per field, at most {@link MAX_LISTED_FIELDS}; none when the match is no field.
   */
  async #visibleFieldsLike(resolution: Resolution): Promise<string[]> {
    const refused = readFieldFacts(await resolution.element(0).evaluate(readField, FIELD_SELECTOR))
    if (refused.kind === 'other') return []
    const fields = resolution.scope.locator(FIELD_SELECTOR)
    const count = Math.min(await fields.count(), MAX_SCANNED_FIELDS)
    const lines: string[] = []
    for (let index = 0; index < count && lines.length < MAX_LISTED_FIELDS; index += 1) {
      const field = readFieldFacts(await fields.nth(index).evaluate(readField, FIELD_SELECTOR))
      const line = field.visible && field.kind === refused.kind ? fieldLine(field) : undefined
      if (line !== undefined) lines.push(line)
    }
    return lines
  }

  /**
   * Refuse a type whose selector matched several fields a person can see: the guard would choose the first by page
   * order, and Ashby's three `input[placeholder='Type here...']` put a sponsorship answer into Name (XDOF, Etched).
   * @param resolution - the candidates the guard chose among.
   * @throws AmbiguousTargetError - when more than one match clears the visibility threshold.
   */
  async #refuseAmbiguous(resolution: Resolution): Promise<void> {
    const seen: number[] = []
    for (let index = 0; index < resolution.matches; index += 1) {
      const facts = resolution.facts[index]
      if (facts !== undefined && scoreVisibility(facts).score >= VISIBILITY_THRESHOLD) seen.push(index)
    }
    if (seen.length < 2) return
    // A CSS selector names its k-th match with Playwright's :nth-match; an engine selector (role=, text=, field=) with
    // ` >> nth=k`. Without the second, SmartRecruiters' repeated Title/Company/City rows listed only `field="Title"`, the
    // very selector that was refused, and the worker could not reach the second row (SF DT 1041).
    const css = !/^[a-z][\w-]*=/iu.test(resolution.ref.trim())
    const lines: string[] = []
    for (const index of seen.slice(0, MAX_LISTED_FIELDS)) {
      const field = readFieldFacts(await resolution.element(index).evaluate(readField, FIELD_SELECTOR))
      const positional = css ? `:nth-match(${resolution.ref}, ${String(index + 1)})` : `${quoteFieldSelector(resolution.ref)} >> nth=${String(index)}`
      lines.push(alikeFieldLine(field, positional))
    }
    this.#log.info('headless-browser: %s matches %d visible fields; refusing to type into one by page order', resolution.ref, seen.length)
    throw new AmbiguousTargetError(resolution.ref, seen.length, lines)
  }

  /**
   * The address of one tab, read without acting on it.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the page URL.
   */
  async pageUrl(tabId?: string): Promise<string> {
    return await this.#guarded('reading the page address', async () => (await this.page(tabId)).url())
  }

  /**
   * The address of the document a field is in: the page, or the embedded page
   * (an iCIMS application iframe) that holds a selector the page itself does not
   * match. A saved credential belongs to that host, since that is where it is typed.
   * @param request - the selector or accessibility id of the field.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the URL of the field's document.
   */
  async fieldUrl(request: TargetRequest, tabId?: string): Promise<string> {
    return await this.#guarded('finding the field', async () => {
      const page = await this.page(tabId)
      if (request.point !== undefined) return page.url()
      return (await this.#resolve(page, request)).url
    })
  }

  /**
   * Write a saved credential into the field a selector or accessibility id
   * names, after the action guard clears the field like a type. The page must
   * still be on the host the credential belongs to at the moment of writing, and
   * a password only goes into an `input[type=password]`, so neither a navigation
   * between lookup and fill nor a page that labels a text box "password" can
   * receive it. The value never reaches a log line or a result.
   * @param request - the selector or accessibility id of the field; a point is refused.
   * @param secret - the value to write.
   * @param field - `password` requires a password input; `username` any editable field.
   * @param host - the host the credential was looked up for: its own, or another host of its site it was found on by label.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the page URL and the element written.
   * @throws SecretFieldError - when the target is a point, the page left the host, or a password target is not a password input.
   */
  async fillSecret(request: TargetRequest, secret: string, field: SecretField, host: string, tabId?: string): Promise<ActionOutcome> {
    if (request.point !== undefined) throw new SecretFieldError('a saved credential goes into a field named by selector or axId, never a point')
    return await this.#guarded('filling a saved credential', async () => {
      const page = await this.page(tabId)
      const resolution = await this.#resolveSettled(page, request)
      const target = this.#decideOn('type', resolution, false)
      const element = resolution.element(target.index)
      if (field === 'password' && !await element.evaluate(passwordInput)) {
        throw new SecretFieldError(`${resolution.ref} is not a password input (input[type=password]); a saved password is only written into one`)
      }
      if (hostOf(resolution.url) !== host) {
        throw new SecretFieldError(`the field is on ${hostOf(resolution.url)}, not ${host}; a saved credential is only written on its own host`)
      }
      if (this.#job.getStore() === undefined) await element.fill(secret)
      else {
        this.#authorizeTarget(resolution.url, resolution.facts[target.index])
        const pinned = await pin(element)
        try {
          const frame = await pinned.ownerFrame()
          if (frame === null || hostOf(frame.url()) !== host) throw new SecretFieldError('the credential target moved away from its saved host')
          if (field === 'password' && !await pinned.evaluate(passwordInput)) {
            throw new SecretFieldError('the credential target is no longer a password input')
          }
          await pinned.fill(secret)
        } finally {
          if (pinned !== element) await pinned.dispose()
        }
      }
      this.#log.info('headless-browser: wrote the saved %s for %s into %s', field, host, resolution.ref)
      return { url: page.url(), target }
    })
  }

  /**
   * Attach local files to a file input, or to the file chooser a visible
   * control opens. A file input is usually hidden behind a styled button, so a
   * selector that names an `input[type=file]` is used without the visibility
   * score; a trigger is a click and passes the guard like one, unless it names
   * only file inputs (a label points at the input), which then take the files
   * as a selector's would. The caller has
   * already checked the paths against the upload directories.
   * @param target - the file input selector, or the trigger control.
   * @param paths - absolute paths of the files.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the page URL and what received the files.
   * @throws Error - when the selector names no file input, or the trigger opened no chooser.
   */
  async attachFiles(target: AttachTarget, paths: string[] | UploadPayload[], tabId?: string): Promise<AttachOutcome> {
    return await this.#guarded('attaching files', async () => {
      const page = await this.page(tabId)
      this.#assertJobUrl(page.url())
      if (target.trigger !== undefined) {
        const resolution = await this.#resolve(page, target.trigger)
        const inputs = await fileInputsOf(resolution)
        if (inputs.length > 0 && inputs.length === resolution.facts.length) {
          // The trigger named the hidden file input itself, as SAP SuccessFactors labels its own with "Upload from Device";
          // it takes the files the way a selector-named input does.
          const files = acceptedFiles(paths)
          const { pick, position } = await pickFileInput(resolution.ref, inputs, target.index, index => resolution.element(index), files)
          const input = resolution.element(pick)
          if (paths.length > 1 && !await input.evaluate(node => node instanceof HTMLInputElement && node.multiple)) {
            throw new Error(`${resolution.ref} takes one file; attach the files one call each`)
          }
          if (this.#job.getStore() !== undefined) this.#authorizeTarget(resolution.url, resolution.facts[pick])
          await input.setInputFiles(paths)
          this.#log.info('headless-browser: trigger %s is a file input; attached %d file(s) to input %d of %d on %s',
            resolution.ref, paths.length, position, inputs.length, pageOrigin(page.url()))
          return { url: page.url(), ref: resolution.ref, inputs: inputs.length, ...inputs.length > 1 ? { index: position } : {} }
        }
        if (resolution.facts.length === 1) {
          const cover = (await (await pin(resolution.element(0))).evaluateHandle(findFileInputCover)).asElement()
          if (cover !== null) {
            // A transparent file input over the button takes its click (SuccessFactors), so it takes the files instead.
            if (paths.length > 1 && !await cover.evaluate(node => node.multiple)) {
              throw new Error(`${resolution.ref} is covered by a file input that takes one file; attach the files one call each`)
            }
            if (this.#job.getStore() !== undefined) {
              this.#authorizeTarget(resolution.url, readElementFacts(await cover.evaluate(probeElement)))
            }
            await cover.setInputFiles(paths)
            this.#log.info('headless-browser: trigger %s is covered by a file input; attached %d file(s) to it on %s',
              resolution.ref, paths.length, pageOrigin(page.url()))
            return { url: page.url(), ref: resolution.ref, inputs: 1 }
          }
        }
        const choice = this.#decideOn('click', resolution, false)
        this.#authorizeTarget(resolution.url, resolution.facts[choice.index])
        try {
          // File inputs already in the trigger's frame are marked, so only one the click adds stands in for a chooser that never
          // opens (#74); the trigger can sit in an embedded form page, which `page.locator` does not reach.
          await markFileInputs(resolution.scope, true)
          const [chooser] = await Promise.all([
            page.waitForEvent('filechooser', { timeout: FILE_CHOOSER_WAIT_MS }).catch((error: unknown) => {
              // Only the wait running out means no chooser opened (#74); a closed page or browser is reported as it is.
              if (!/timeout/iu.test(firstLine(error))) throw error
              return undefined
            }),
            resolution.element(choice.index).click(),
          ])
          if (chooser === undefined) return await this.#attachToAddedInput(page, resolution, paths, choice)
          return await this.#attachThroughChooser(page, resolution.ref, chooser, paths, choice)
        } finally {
          await markFileInputs(resolution.scope, false).catch((error: unknown) => {
            // The page may be gone or have navigated; its marks went with it.
            this.#log.debug('headless-browser: could not clear the file input marks on %s (%s)', pageOrigin(resolution.url), firstLine(error))
          })
        }
      }
      const selector = target.selector
      if (selector === undefined) throw new Error('give a file input selector or a trigger')
      const located = await locate(page, selector)
      const locator = located?.locator ?? page.locator(quoteFieldSelector(selector))
      const count = located?.count ?? 0
      const inputs: number[] = []
      for (let index = 0; index < count; index += 1) {
        if (await locator.nth(index).evaluate(node => node instanceof HTMLInputElement && node.type === 'file')) inputs.push(index)
      }
      if (inputs.length === 0) {
        throw new Error(`${selector} matches no input[type=file] (${String(count)} element(s) matched); name the file input, or pass trigger for the button that opens the chooser`)
      }
      const { pick, position } = await pickFileInput(selector, inputs, target.index, index => locator.nth(index), acceptedFiles(paths))
      const input = locator.nth(pick)
      if (paths.length > 1 && !await input.evaluate(node => node instanceof HTMLInputElement && node.multiple)) {
        throw new Error(`${selector} takes one file; attach the files one call each`)
      }
      if (this.#job.getStore() !== undefined) {
        this.#authorizeTarget(located?.frame?.url() ?? page.url(), readElementFacts(await input.evaluate(probeElement)))
      }
      await input.setInputFiles(paths)
      this.#log.info('headless-browser: attached %d file(s) to %s input %d of %d on %s', paths.length, selector, position, inputs.length, pageOrigin(page.url()))
      return { url: page.url(), ref: selector, inputs: inputs.length, ...inputs.length > 1 ? { index: position } : {} }
    })
  }

  /** Hand the files to the chooser an upload trigger opened. */
  async #attachThroughChooser(page: Page, ref: string, chooser: FileChooser, paths: string[] | UploadPayload[],
    choice: TargetChoice): Promise<AttachOutcome> {
    if (paths.length > 1 && !chooser.isMultiple()) throw new Error(`${ref} opens a chooser that takes one file; attach the files one call each`)
    if (this.#job.getStore() !== undefined) {
      const input = chooser.element()
      const frame = await input.ownerFrame()
      this.#authorizeTarget(frame?.url() ?? '', readElementFacts(await input.evaluate(probeElement)))
    }
    await chooser.setFiles(paths)
    this.#log.info('headless-browser: attached %d file(s) through %s on %s', paths.length, ref, pageOrigin(page.url()))
    return { url: page.url(), ref, target: choice }
  }

  /**
   * Hand the files to the one file input an upload trigger's click added, when it opened no chooser: SuccessFactors'
   * "Upload a Resume" opens a source dialog whose "Upload from Device" is plain text over a hidden file input.
   */
  async #attachToAddedInput(page: Page, resolution: Resolution, paths: string[] | UploadPayload[],
    choice: TargetChoice): Promise<AttachOutcome> {
    const { ref } = resolution
    const added = resolution.scope.locator(`input[type=file]:not([${FILE_INPUT_BEFORE}])`)
    if (await added.count() !== 1) {
      throw new Error(`${ref} opened no file chooser and added no single file input; read the page for the control that takes the file`)
    }
    const input = added.nth(0)
    if (paths.length > 1 && !await input.evaluate(node => node instanceof HTMLInputElement && node.multiple)) {
      throw new Error(`${ref} opens a file input that takes one file; attach the files one call each`)
    }
    this.#authorizeTarget(resolution.url, readElementFacts(await input.evaluate(probeElement)))
    await input.setInputFiles(paths)
    this.#log.info('headless-browser: %s opened no file chooser; attached %d file(s) to the file input it added on %s',
      ref, paths.length, pageOrigin(page.url()))
    return { url: page.url(), ref, inputs: 1, target: choice }
  }

  /**
   * What a viewport point hits, measured with the same probe a selector target
   * gets, so the guard can apply the sensitive-name and origin rules to the
   * element a person would actually reach there. A point over an embedded page
   * (Greenhouse's application inside careers.roblox.com) is followed into it, as
   * the mouse event is, down to {@link MAX_POINT_FRAMES} embedded pages deep. The
   * probe scrolls what it measures into view; the point names where the element
   * is now, so each document's scroll is put back before the click lands.
   * @param page - the page the point is on.
   * @param point - viewport coordinates in CSS pixels.
   * @returns the facts of the element there (nothing for a blank point), and the embedded page it is in, if any.
   */
  async #hitAt(page: Page, point: { readonly x: number; readonly y: number }): Promise<PointHit> {
    let scope: Page | Frame = page
    let frame: Frame | undefined
    let at = { x: point.x, y: point.y }
    const job = this.#job.getStore() !== undefined
    // Every document on the way down, since a scroll into view inside an embedded page scrolls the pages around it too.
    const chain: (Page | Frame)[] = [page]
    for (let depth = 0; ; depth += 1) {
      const handle: JSHandle = await scope.evaluateHandle(hitElement, { x: at.x, y: at.y, job })
      try {
        const element: ElementHandle<Element> | null = handle.asElement()
        if (element === null) return frame === undefined ? {} : { frame }
        if (await element.evaluate(isFrameElement) && depth < MAX_POINT_FRAMES) {
          const inner: Frame | null = await element.contentFrame()
          if (inner !== null) {
            const offset = await element.evaluate(frameContentOffset)
            at = { x: at.x - offset.x, y: at.y - offset.y }
            this.#log.info('headless-browser: point (%d, %d) is over the embedded page %s; hit-testing it at (%d, %d)',
              point.x, point.y, pageOrigin(inner.url()), Math.round(at.x), Math.round(at.y))
            scope = inner
            frame = inner
            chain.push(inner)
            continue
          }
        }
        const scrolled = await Promise.all(chain.map(async document => ({ document, at: await document.evaluate(windowScroll) })))
        const facts = readElementFacts(await element.evaluate(probeElement))
        await Promise.all(scrolled.map(async ({ document, at }) => { await document.evaluate(scrollWindowTo, at) }))
        return { facts, ...frame === undefined ? {} : { frame } }
      } finally {
        await handle.dispose()
      }
    }
  }

  /**
   * The advice a selector miss carries: the elements the page names by the
   * selector's words, each with a selector that matches it, so the model's next
   * call can land without a read. A failure here only costs the advice.
   * @param page - the page the selector missed on.
   * @param selector - the selector that matched nothing.
   * @returns one line for the miss.
   */
  async #missAdvice(page: Page, selector: string): Promise<string> {
    const named = selectorKey(selector)
    // A guessed id (Roblox's `input#legal_name`) still says what the field is called.
    const key = named ?? identifierKey(selector)
    if (key === undefined) return missAdvice(undefined, [])
    try {
      let misses = await findNearMisses(page, key)
      let embedded: string | undefined
      // A selector the page does not match is looked up in its embedded application pages, so a name found there helps too.
      for (const { frame } of misses.length === 0 ? await formFrames(page) : []) {
        misses = await findNearMisses(frame, key)
        if (misses.length > 0) {
          embedded = pageOrigin(frame.url())
          break
        }
      }
      this.#log.info('headless-browser: %s matches nothing on %s; %s names %s on %d element(s)%s', selector, pageOrigin(page.url()),
        embedded ?? 'the page', JSON.stringify(key.text), misses.length, misses.length === 0 ? '' : `: ${misses.map(miss => miss.selector).join(' | ')}`)
      // Words read off an id are a guess, so finding nothing by them says nothing about whether the step loaded.
      if (misses.length === 0 && named === undefined) return missAdvice(undefined, [])
      return missAdvice(key, misses, embedded)
    } catch (error: unknown) {
      this.#log.debug('headless-browser: looking for what %s meant failed: %s', selector, firstLine(error))
      return missAdvice(undefined, [])
    }
  }

  /**
   * Resolve a request to the candidates the guard scores. A selector keeps
   * every match; an accessibility id names one element through the read tool's
   * map, and an id that map does not know is reported as stale rather than
   * falling back to a selector or a coordinate.
   * @param page - the page the action runs in.
   * @param request - the target the model named.
   * @returns the candidates and the way to act on one of them.
   */
  async #resolve(page: Page, request: TargetRequest): Promise<Resolution> {
    if (request.axId !== undefined) {
      const handle = await this.#axResolver.resolve(page, request.axId)
      if (handle === undefined) {
        return {
          ref: request.axId,
          facts: [],
          element: () => { throw new Error(`accessibility id ${request.axId} resolved to no element`) },
          staleAxId: request.axId,
          url: page.url(),
          scope: page,
          matches: 0,
        }
      }
      const frame = this.#job.getStore() === undefined ? null : await handle.ownerFrame()
      const url = frame?.url() ?? page.url()
      this.#assertJobUrl(url)
      const facts = readElementFacts(await handle.evaluate(probeElement))
      // An accessibility id names one element, not a selector's matches; what stands in for a hidden one is scored after it,
      // as for a selector: Oracle's styled disability radio, named by ref from read_page, was refused at opacity 0 (Tradeweb).
      const { aim, covers } = await this.#standInsOf(handle, facts, request.axId, 0)
      const candidates = candidatesOf(request.axId, [facts], () => handle, new Map([[0, aim]]), covers)
      return { ref: request.axId, url, scope: frame ?? page, matches: 0, ...candidates }
    }
    const selector = request.selector
    if (selector === undefined) throw new Error('a guarded action needs a selector, an accessibility id, or a point')
    const located = await locate(page, selector)
    const quoted = quoteFieldSelector(selector)
    if (quoted !== selector) this.#log.info('headless-browser: %s reaches Playwright as %s, its words in one quoted string', selector, quoted)
    if (located === undefined) throw new SelectorMissError(selector, await this.#missAdvice(page, selector))
    const { locator, count, frame } = located
    this.#assertJobUrl(frame?.url() ?? page.url())
    if (located.waited) this.#log.info('headless-browser: %s appeared on %s within the settle wait', selector, pageOrigin(page.url()))
    if (frame !== undefined) {
      this.#log.info('headless-browser: %s acts in the embedded page %s of %s', selector, pageOrigin(frame.url()), pageOrigin(page.url()))
    }
    const facts: ElementFacts[] = []
    const covers: StandIn[] = []
    const aims = new Map<number, ClickPoint | undefined>()
    for (let index = 0; index < count; index += 1) {
      const candidate = readElementFacts(await locator.nth(index).evaluate(probeElement))
      facts.push(candidate)
      const found = await this.#standInsOf(locator.nth(index), candidate, selector, index)
      aims.set(index, found.aim)
      covers.push(...found.covers)
    }
    return {
      ref: selector,
      url: frame?.url() ?? page.url(),
      scope: frame ?? page,
      matches: count,
      ...candidatesOf(selector, facts, index => locator.nth(index), aims, covers),
    }
  }

  /**
   * What stands in for one candidate the page hides or covers: the dropdown it draws for a hidden select, the label or
   * row of a styled checkbox or radio, the holder of aria-hidden text, or a same-name overlay. Each is scored after the
   * candidates, so the guard picks whichever a person would actually click.
   * @param candidate - the element a selector matched or an accessibility id named.
   * @param candidateFacts - its probed facts.
   * @param ref - the selector or accessibility id, for the log.
   * @param index - the candidate's index, for the log.
   * @returns a click point inside the candidate itself, when not its centre, and the stand-ins to score.
   */
  async #standInsOf(
    candidate: Actionable, candidateFacts: ElementFacts, ref: string, index: number,
  ): Promise<{ readonly aim?: ClickPoint; readonly covers: StandIn[] }> {
    const covers: StandIn[] = []
    const aim = candidateFacts.labelAim
    const done = (): { readonly aim?: ClickPoint; readonly covers: StandIn[] } => (aim === undefined ? { covers } : { aim, covers })
    if (candidateFacts.tag === 'select' && scoreVisibility(candidateFacts).score < VISIBILITY_THRESHOLD) {
      // A select the page hides behind the dropdown it draws (select2) is chosen through that dropdown.
      const trigger = (await candidate.evaluateHandle(findSelectStandIn)).asElement()
      if (trigger !== null) {
        const triggerFacts = readElementFacts(await trigger.evaluate(probeElement))
        this.#log.info('headless-browser: %s match %d is a hidden select; scoring the %s named %s the page draws for it',
          ref, index, triggerFacts.role ?? triggerFacts.tag, JSON.stringify(triggerFacts.name))
        covers.push({ facts: triggerFacts, element: trigger, select: candidate })
        return done()
      }
    }
    if (aim !== undefined) {
      // Label text partly under its own transparent input is clicked where the text is on top.
      this.#log.info('headless-browser: %s match %d: its label\'s own input covers its centre; clicking the text beside it', ref, index)
    }
    if ((candidateFacts.tag === 'input' || candidateFacts.tag === 'label') && scoreVisibility(candidateFacts).score < VISIBILITY_THRESHOLD) {
      // A checkbox or radio the page draws itself hides the native input; its label or same-name box is what a person clicks.
      const standIn = (await candidate.evaluateHandle(findToggleStandIn)).asElement()
      if (standIn !== null) {
        const standInFacts = readElementFacts(await standIn.evaluate(probeElement))
        // A part of a click-through label is clicked where the box is, clear of any link inside it.
        const toggleAim = await candidate.evaluate(findToggleAim) ?? undefined
        this.#log.info('headless-browser: %s match %d is a hidden %s; scoring the %s named %s that stands in for it',
          ref, index, candidateFacts.role ?? 'toggle', standInFacts.tag, JSON.stringify(standInFacts.name))
        if (toggleAim !== undefined) this.#log.info('headless-browser: %s match %d: its stand-in is clicked over the native box', ref, index)
        covers.push({ facts: standInFacts, element: standIn, ...toggleAim === undefined ? {} : { aim: toggleAim } })
        return done()
      }
    }
    const paintedText = scoreVisibility({ ...candidateFacts, ariaHidden: false, occlusion: 1 }).score >= VISIBILITY_THRESHOLD
    if (candidateFacts.ariaHidden && paintedText) {
      // Painted text marked aria-hidden (LinkedIn's card titles) is clicked through the element that reads exactly like it;
      // a same-name overlay found below competes with it on score, so Workday's covered buttons still reach theirs.
      const holder = (await candidate.evaluateHandle(findHiddenTextHolder)).asElement()
      if (holder !== null) {
        const holderFacts = readElementFacts(await holder.evaluate(probeElement))
        this.#log.info('headless-browser: %s match %d is aria-hidden text; scoring the %s named %s that holds it',
          ref, index, holderFacts.role ?? holderFacts.tag, JSON.stringify(holderFacts.name))
        covers.push({ facts: holderFacts, element: holder })
      }
    }
    if (!candidateFacts.ariaHidden && candidateFacts.occlusion >= 1) return done()
    // A same-name overlay on top is what a person's click reaches; it is scored after the matches.
    const cover = (await candidate.evaluateHandle(findSameNameCover)).asElement()
    if (cover === null) return done()
    const coverFacts = readElementFacts(await cover.evaluate(probeElement))
    this.#log.info('headless-browser: %s match %d is covered by a %s named %s; scoring the cover too',
      ref, index, coverFacts.role ?? coverFacts.tag, JSON.stringify(coverFacts.name))
    covers.push({ facts: coverFacts, element: cover })
    return done()
  }

  /**
   * Report the guard's refusal, or return the element it chose.
   * @param decision - the guard's answer.
   * @returns the chosen element.
   */
  #authorizeTarget(url: string, facts?: ElementFacts): void {
    if (this.#job.getStore() === undefined) return
    this.#assertJobUrl(url)
    // A javascript: link runs the page's own script, as a button does (Tenet's Oracle "Application Questions" link);
    // whatever it then loads meets the network deny list.
    if (facts?.href != null && URL.parse(facts.href)?.protocol !== 'javascript:') this.#assertJobUrl(facts.href)
    // A javascript: form action runs page script the same way: AAIM's contact modal (geco.aaimtrack.com) saves through one.
    if (facts?.formAction != null && URL.parse(facts.formAction)?.protocol !== 'javascript:') {
      this.#assertJobUrl(facts.formAction)
      const decision = this.#activeGuard().decideNavigation({ action: 'open', url, target: facts.formAction, allowOrigin: false })
      if (!decision.allowed) throw new ActionRefusedError(blockedAction(refusalOf(decision)))
    }
  }

  /**
   * Resolve a request, waiting up to {@link BUSY_SETTLE_MS} while every candidate fails because the page has switched
   * pointer events off everywhere (one is click-through with only the document behind it) or has not drawn the target
   * yet (one has no box that no style hides). Any other refusal is judged at once.
   * @param page - the page the action runs in.
   * @param request - the target the model named.
   * @returns the last resolution.
   */
  async #resolveSettled(page: Page, request: TargetRequest): Promise<Resolution> {
    let resolution = await this.#resolve(page, request)
    let waited = 0
    let awaited: string | undefined
    for (let state = unsettled(resolution.facts); waited < BUSY_SETTLE_MS && state !== undefined; state = unsettled(resolution.facts)) {
      awaited = state
      await page.waitForTimeout(COMBOBOX_POLL_MS)
      waited += COMBOBOX_POLL_MS
      resolution = await this.#resolve(page, request)
    }
    if (awaited !== undefined) {
      this.#log.info('headless-browser: %s waited %d ms for %s to %s%s', resolution.ref, waited,
        pageOrigin(page.url()), awaited, unsettled(resolution.facts) === undefined ? '' : '; it still has not')
    }
    return resolution
  }

  /** Let the guard choose one of a resolved selector's candidates for an action, or refuse. */
  #decideOn(action: TargetDecisionInput['action'], resolution: Resolution, allowOrigin: boolean): TargetChoice {
    return this.#accept(this.#activeGuard().decideTarget({
      action,
      url: resolution.url,
      ref: resolution.ref,
      candidates: resolution.facts,
      allowOrigin,
      ...resolution.staleAxId === undefined ? {} : { staleAxId: resolution.staleAxId },
    }))
  }

  #accept(decision: Decision): TargetChoice {
    if (!decision.allowed || decision.target === undefined) throw new ActionRefusedError(blockedAction(refusalOf(decision)))
    return decision.target
  }

  /**
   * Hit-test a viewport point and let the guard decide an action there.
   * @param page - the page the point is on.
   * @param at - the viewport point the caller named.
   * @param action - the action that would land on it.
   * @param allowOrigin - whether the caller allowed acting outside the page's origin.
   * @param tabId - tab id, or nothing for the active tab.
   * @returns the accepted point.
   * @throws ActionRefusedError - when the guard refuses the point.
   */
  async #decideAtPoint(
    page: Page,
    at: { readonly x: number; readonly y: number },
    action: PointDecisionInput['action'],
    allowOrigin: boolean,
    tabId: string | undefined,
  ): Promise<PointChoice> {
    const { facts: hit, frame } = await this.#hitAt(page, at)
    const url = frame?.url() ?? page.url()
    if (this.#job.getStore() !== undefined) {
      if (hit?.tag === 'iframe' || hit?.tag === 'frame') {
        throw new Error('the point is over an embedded page this browser cannot reach into. Act on its fields by selector instead:'
          + ' a selector the page itself does not match is looked up in its embedded application pages (field=<words of the label>'
          + ' or the field\'s id); read the whole page to see their text after a [frame <url>] line.')
      }
      this.#authorizeTarget(url, hit)
    }
    return this.#acceptPoint(this.#activeGuard().decidePoint({
      action,
      url,
      x: at.x,
      y: at.y,
      ...tabId === undefined ? {} : { tabId },
      ...hit === undefined ? {} : { hit },
      allowOrigin,
    }))
  }

  async #guardJobFocus(page: Page): Promise<void> {
    if (this.#job.getStore() === undefined) return
    this.#assertJobUrl(page.url())
    await this.#onFocused(page, async (scope, element) => { await this.#guardFocused(scope, element, 'The viewport point did not focus an editable field') })
  }

  /**
   * Run a check on the element that has the focus. The focus is inside an embedded page when the page's own focus is
   * that page's frame element, so it is followed down as far as a point is.
   * @param page - the page whose focus is followed.
   * @param check - the check, given the document that holds the focus and the focused element, if any.
   */
  async #onFocused(page: Page, check: (scope: Page | Frame, element: ElementHandle<Element> | null) => Promise<void>): Promise<void> {
    let scope: Page | Frame = page
    for (let depth = 0; ; depth += 1) {
      const handle: JSHandle = await scope.evaluateHandle(focusedElement)
      const element: ElementHandle<Element> | null = handle.asElement()
      const embedded = element !== null && depth < MAX_POINT_FRAMES && await element.evaluate(isFrameElement)
      const inner: Frame | null = embedded ? await element.contentFrame() : null
      if (inner === null) {
        try {
          await check(scope, element)
        } finally { await handle.dispose() }
        return
      }
      await handle.dispose()
      scope = inner
    }
  }

  /**
   * Refuse a key press the guard would refuse as a click or a type on the element that has the focus. Keys pressed at
   * the page itself reach no element, and a character typed outside an editable field is a page shortcut, not text.
   * @param page - the page the key goes to.
   * @param role - `activate` for an Enter or Space press, judged as a click; `type` for a typed character.
   * @param allowOrigin - whether the caller allowed a move to another registrable domain.
   * @throws ActionRefusedError - when the guard refuses the focused element.
   */
  async #guardKeyFocus(page: Page, role: 'activate' | 'type', allowOrigin: boolean): Promise<void> {
    await this.#onFocused(page, async (scope, element) => {
      if (element === null || await element.evaluate(isDocumentRoot)) return
      if (role === 'type' && !await element.evaluate(isEditableField)) return
      const url = scope.url()
      this.#assertJobUrl(url)
      const hit = readElementFacts(await element.evaluate(probeElement))
      this.#authorizeTarget(url, hit)
      const action = role === 'activate' ? 'click' : 'type'
      this.#accept(this.#activeGuard().decideTarget({ action, url, ref: 'focused element', candidates: [hit], allowOrigin }))
    })
  }

  /**
   * Refuse to type unless the element a point focused is an editable field the guard clears in its own document.
   * @param scope - the page or embedded page that holds the focus.
   * @param element - the focused element, if any.
   */
  async #guardFocused(scope: Page | Frame, element: ElementHandle<Element> | null, lead: string): Promise<void> {
    const url = scope.url()
    this.#assertJobUrl(url)
    if (element === null || !await element.evaluate(isEditableField)) {
      throw new Error(`${lead}; it focused ${await focusedDescription(scope)}.`
        + ' Type by the field\'s selector, or name it with field=<words of its label or question>; a select or combobox takes its option text that way too.')
    }
    const hit = readElementFacts(await element.evaluate(probeElement))
    this.#authorizeTarget(url, hit)
    this.#accept(this.#activeGuard().decideTarget({ action: 'type', url, ref: 'focused field', candidates: [hit], allowOrigin: false }))
  }

  /**
   * Report the guard's refusal, or return the point it allowed.
   * @param decision - the guard's answer.
   * @returns the point the action hit.
   */
  #acceptPoint(decision: Decision): PointChoice {
    if (!decision.allowed || decision.point === undefined) throw new ActionRefusedError(blockedAction(refusalOf(decision)))
    return decision.point
  }

  /**
   * The context's cookies, filtered to one domain, with the Cookie header a
   * plain HTTP fetch would send. Values are credentials: the log line names the
   * cookies and their value lengths, never a value.
   * @param domain - domain suffix to keep, or nothing for every cookie in the context.
   * @returns the matching cookies and their Cookie header.
   */
  async cookies(domain?: string): Promise<CookieResult> {
    return await this.#guarded('reading cookies', async () => {
      const context = await this.ensure()
      const result = cookieSnapshot(await context.cookies(), domain)
      this.#log.debug('headless-browser: %s', cookieSummary(result.cookies, domain))
      return result
    })
  }

  /**
   * An offscreen page for a keepalive check or another read-only offscreen read:
   * created in this context, so it carries the same profile, cookies, and stealth
   * identity, and kept out of the tab model so it never counts against the tab
   * cap or moves the active tab.
   * @returns the page, which the caller closes.
   */
  async keepalivePage(): Promise<KeepalivePage> {
    return await this.#guarded('opening a keepalive page', async () => {
      const context = await this.ensure()
      const active = this.#tabs?.state().find(tab => tab.active)?.id
      const page = await this.tabs().createReserved(context, (page) => { this.#background.add(page) })
      if (active !== undefined) {
        // Opening a page activates it in Chromium; put the agent's tab back in
        // front so a keepalive never moves the page a person is looking at.
        try {
          await (await this.tabs().page(active)).bringToFront()
        } catch (error: unknown) {
          void firstLine(error)
        }
      }
      return {
        url: () => page.url(),
        isClosed: () => page.isClosed(),
        goto: async (url, options) => (await page.goto(url, options))?.status(),
        challenge: async (): Promise<ChallengeFacts> => readChallengeFacts(await page.evaluate(probeChallenge)),
        text: async () => await page.evaluate(() => document.querySelector('body')?.innerText ?? ''),
        evaluate: async (expression: string): Promise<unknown> => await page.evaluate(expression),
        close: async () => {
          await page.close()
        },
      }
    })
  }

  /**
   * What the browser is doing now, without launching it.
   * @returns whether a context is open, its session id, and the active tab's URL.
   */
  status(): BrowserStatus {
    // A launch sets the context and its session id together.
    if (this.#context === undefined || this.#sessionId === undefined) return { launched: false, evictedTabs: this.#evictedTabs }
    const tabs = this.#tabs?.state() ?? []
    const active = tabs.find(tab => tab.active)
    return {
      launched: true,
      sessionId: this.#sessionId,
      ...active === undefined || active.url === '' ? {} : { url: active.url },
      tabs: tabs.length,
      evictedTabs: this.#evictedTabs,
    }
  }

  /**
   * Close the context and wait for Chromium to exit; later calls stay closed.
   * Shutdown is graceful on purpose: a browser left running holds the profile
   * against the next start, which is why a restart could not open a tab.
   */
  async close(): Promise<void> {
    this.#jobSnapshots.clear()
    this.#closed = true
    const launching = this.#launching
    if (launching !== undefined) {
      try {
        await launching
      } catch (error: unknown) {
        // Shutdown raced the launch: the launcher already released its context.
        void error
      }
    }
    const context = this.#context
    const pid = this.#browserPid
    this.#context = undefined
    this.#browserPid = undefined
    this.#stopWatchdog()
    this.#stopStealth?.()
    this.#stopStealth = undefined
    this.#tabs?.dispose()
    this.#tabs = undefined
    this.#detachExit?.()
    this.#detachExit = undefined
    if (context !== undefined) {
      try {
        await withDeadline(context.close(), SHUTDOWN_TIMEOUT_MS)
      } catch (error: unknown) {
        this.#log.warn('headless-browser: closing the context failed (%s); killing chromium %s', firstLine(error), String(pid ?? 'unknown'))
        // A browser that outlived its context would hold the profile against the next start.
        if (pid !== undefined) this.#kill(pid)
      }
    }
    this.#display?.stop()
    this.#display = undefined
    await this.#deps.tabStore?.flush()
    await removeBrowserOwner(this.#config.profileDir).catch((error: unknown) => {
      this.#log.warn('headless-browser: forgetting the browser owner failed: %s', firstLine(error))
    })
  }

  /**
   * Run one page operation, and put the browser back once when the context under
   * it is gone. A second failure is reported with the profile path, because by
   * then something outside this process holds it.
   * @param what - the operation, for the log and for the error.
   * @param run - the operation itself.
   * @returns the operation's result.
   * @throws BrowserUnavailableError - when the operation still fails after one relaunch.
   */
  async #guarded<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error: unknown) {
      if (this.#closed || !isLostContextError(error)) throw error
      await this.#recover(`${what} failed: ${firstLine(error)}`)
      try {
        return await run()
      } catch (again: unknown) {
        if (!isLostContextError(again)) throw again
        throw new BrowserUnavailableError(`the headless browser was relaunched once and ${what} still failed (${firstLine(again)}); profile ${this.#config.profileDir} may be held by another process`)
      }
    }
  }

  /**
   * Relaunch the browser once, sharing a relaunch already in flight so two
   * tools racing each other do not start two browsers.
   * @param reason - what went wrong, for the log.
   */
  async #recover(reason: string): Promise<void> {
    this.#recovering ??= this.#relaunch(reason).finally(() => { this.#recovering = undefined })
    await this.#recovering
  }

  /**
   * Close the context that died, wait for Chromium to let go of the profile, and
   * launch again; then tell everyone whose timers point at the old context.
   * @param reason - what went wrong, for the log.
   */
  async #relaunch(reason: string): Promise<void> {
    // `#guarded` checked `#closed` in the same tick, and the relaunch's own
    // `ensure()` refuses once a shutdown began during the wait.
    const previous = this.#context
    const previousPid = this.#browserPid
    this.#log.warn('headless-browser: recovering the browser after %s; profile %s', reason, this.#config.profileDir)
    this.#context = undefined
    this.#launching = undefined
    this.#browserPid = undefined
    this.#stopWatchdog()
    this.#stopStealth?.()
    this.#stopStealth = undefined
    this.#tabs?.dispose()
    this.#tabs = undefined
    if (previous !== undefined) {
      try {
        await withDeadline(previous.close(), SHUTDOWN_TIMEOUT_MS)
      } catch (error: unknown) {
        void firstLine(error)
      }
    }
    if (previousPid !== undefined) this.#kill(previousPid)
    await (this.#deps.sleep ?? sleepMs)(RELAUNCH_SETTLE_MS)
    await this.ensure()
    for (const listener of [...this.#relaunchListeners]) {
      try {
        listener()
      } catch (error: unknown) {
        this.#log.warn('headless-browser: a relaunch listener failed: %s', firstLine(error))
      }
    }
    this.#log.info('headless-browser: the browser is back as session %s', this.#sessionId)
  }

  /**
   * Launch one context and record which browser it is, so shutdown and the next
   * start can reach it.
   * @returns the open context.
   */
  async #launch(): Promise<BrowserContext> {
    await mkdir(this.#config.profileDir, { recursive: true })
    // A previous process may have died while its Chromium still held this
    // profile; clearing that first is what a launch after a restart needs.
    const stale = await recoverStaleProfile(this.#config.profileDir, this.#deps.probe, this.#log)
    if (stale !== undefined) {
      this.#log.warn('headless-browser: cleared a stale profile before launch: %s', stale.reasons.join('; '))
    }
    await ensureDownloadPrefs(this.#config.profileDir, this.#config.downloadPdfs, this.#log).catch((error: unknown) => {
      this.#log.warn('headless-browser: setting the profile download preferences failed: %s', firstLine(error))
    })
    const context = await this.#launchContext()
    if (this.#closed) {
      await context.close()
      throw new BrowserUnavailableError('the browser plugin is shutting down')
    }
    if (this.#config.stealth && this.#config.gpu === 'angle-egl') await checkGpu(context, this.#log)
    this.#context = context
    this.#sessionId = randomUUID()
    this.#browserPid = await this.#findBrowserPid()
    this.#installExitHook()
    this.#watchdog?.stop()
    this.#watchdog = new RendererWatchdog({ profileDir: this.#config.profileDir, log: this.#log }, this.#deps.renderers)
    this.#watchdog.start()
    this.#reaper?.stop()
    this.#reaper = new ServiceWorkerReaper({ log: this.#log }, {
      session: async () => {
        const page = context.pages().find(open => !open.isClosed())
        return page === undefined ? undefined : await context.newCDPSession(page)
      },
      ...this.#deps.serviceWorkers,
    })
    this.#reaper.start()
    if (this.#browserPid !== undefined) {
      await writeBrowserOwner(this.#config.profileDir, {
        pid: this.#browserPid,
        ownerPid: process.pid,
        startedAt: new Date().toISOString(),
      }).catch((error: unknown) => {
        this.#log.warn('headless-browser: recording the browser owner failed: %s', firstLine(error))
      })
    }
    context.on('close', () => {
      if (this.#context !== context) return
      this.#stopWatchdog()
      this.#stopStealth?.()
      this.#stopStealth = undefined
      this.#context = undefined
      this.#launching = undefined
      this.#tabs?.dispose()
      this.#tabs = undefined
    })
    this.#log.info('headless-browser: launched session %s with profile %s', this.#sessionId, this.#config.profileDir)
    if (this.#identityApplies()) {
      this.#stopStealth = await applyStealth<Page>(context, this.#log, stealthIdentity())
    }
    if (this.#deps.tabStore !== undefined) {
      const tabs = this.tabs()
      context.on('page', (page) => { tabs.observePage(page) })
      await tabs.reconcile(context)
    }
    return context
  }

  /**
   * One persistent launch with the configured viewport and identity.
   * @returns the open context.
   * @throws BrowserUnavailableError - when Chromium does not start.
   */
  async #launchContext(): Promise<BrowserContext> {
    const display = this.#config.headless ? undefined : await this.#ensureDisplay()
    const timeZone = this.#config.timezone
    const zone = timeZone === undefined ? {} : { timeZone }
    // Playwright adds `--no-sandbox` unless `chromiumSandbox` is true.
    const options: Record<string, unknown> = {
      headless: this.#config.headless,
      chromiumSandbox: this.#config.chromiumSandbox === true,
      viewport: { width: this.#config.viewportWidth, height: this.#config.viewportHeight },
      // A page reads the screen it is on: the virtual display's, not one the size of the page.
      ...display === undefined
        ? {}
        : { env: { ...process.env, DISPLAY: display.display }, screen: this.#displaySize() },
      ...timeZone === undefined ? {} : { timezoneId: timeZone },
      // One identity for the whole context: the launch settings, and later the
      // per-page overrides that keep the client hints in step with it.
      ...this.#config.stealth ? stealthLaunch(this.#stealthOptions(zone)) : {},
    }
    // `field=<words>` must exist before the context does; the tools advertise it, so a registry that refuses it fails the launch.
    await registerFieldEngine(selectors)
    // The patched Playwright reads this switch while it runs, so it is set before the first page exists.
    try {
      await setCdpStealth(this.#config.cdpStealth === true, this.#deps.cdpStealth)
    } catch (error: unknown) {
      throw new BrowserUnavailableError(`the headless browser could not start: ${firstLine(error)}`)
    }
    if (this.#config.cdpStealth === true) this.#log.info('headless-browser: cdpStealth is on: Playwright runs without Runtime.enable, so page console and error events are not captured')
    try {
      return this.#deps.launch === undefined
        ? await chromium.launchPersistentContext(this.#config.profileDir, options)
        : await this.#deps.launch(this.#config.profileDir, options)
    } catch (error: unknown) {
      throw new BrowserUnavailableError(`the headless browser could not start: ${firstLine(error)}`)
    }
  }

  /**
   * What the identity's launch settings take from this session's configuration.
   * @param zone - the configured time zone, as an object that is empty when none is set.
   * @returns the options of {@link stealthLaunch}.
   */
  #stealthOptions(zone: { timeZone?: string }): StealthLaunchOptions {
    return {
      identity: this.#identityApplies(),
      ...zone,
      ...this.#config.channel === undefined ? {} : { channel: this.#config.channel },
      ...this.#config.gpu === undefined ? {} : { gpu: this.#config.gpu },
    }
  }

  /**
   * Whether this launch reports the macOS identity: stealth on, headless, on a macOS host.
   * @returns true when the context gets the identity's user agent, script, and per-page override.
   */
  #identityApplies(): boolean {
    return this.#config.stealth && identityApplies(this.#config.headless, this.#deps.platform ?? process.platform)
  }

  /**
   * The size of the virtual display and of the screen its pages read.
   * @returns width and height in pixels.
   */
  #displaySize(): { width: number; height: number } {
    return {
      width: this.#config.displayWidth ?? DEFAULT_DISPLAY_SIZE.width,
      height: this.#config.displayHeight ?? DEFAULT_DISPLAY_SIZE.height,
    }
  }

  /**
   * The display a windowed browser draws into: none when the host has its own screen, otherwise the virtual
   * display this session started, started again when it is gone.
   * @returns the virtual display, or nothing when the host has a screen.
   * @throws BrowserUnavailableError - when the host has no screen and Xvfb cannot start.
   */
  async #ensureDisplay(): Promise<VirtualDisplay | undefined> {
    const platform = this.#deps.platform ?? this.#deps.display?.platform ?? process.platform
    const deps: DisplayDeps = { ...this.#deps.display, platform }
    if (!needsVirtualDisplay(deps)) return undefined
    if (this.#display?.alive() === true) return this.#display
    try {
      this.#display = await startVirtualDisplay(this.#displaySize(), this.#log, deps)
    } catch (error: unknown) {
      throw new BrowserUnavailableError(`headless: false needs a display, and this host has none and could not start Xvfb (${firstLine(error)}); install Xvfb or set headless: true`)
    }
    return this.#display
  }

  /**
   * The Chromium this process just started for this profile.
   * @returns its pid, or nothing when the listing does not name it.
   */
  async #findBrowserPid(): Promise<number | undefined> {
    try {
      const rows = await browserProcesses(this.#config.profileDir, this.#deps.probe)
      const mine = rows.find(row => row.ppid === process.pid)
      return (mine ?? rows[0])?.pid
    } catch (error: unknown) {
      this.#log.warn('headless-browser: finding the chromium pid failed: %s', firstLine(error))
      return undefined
    }
  }

  /** Stop the renderer watchdog and the service-worker reaper of the context that is going away. */
  #stopWatchdog(): void {
    this.#watchdog?.stop()
    this.#watchdog = undefined
    this.#reaper?.stop()
    this.#reaper = undefined
  }

  /**
   * Kill one pid of this profile's browser: the last resort when a context could
   * not be closed, and the exit hook's only move.
   * @param pid - the browser process.
   * @returns whether the signal was sent.
   */
  #kill(pid: number): boolean {
    return (this.#deps.kill ?? killBrowserSync)(pid)
  }

  /**
   * Register the best-effort kill of this process's browser for the moment the
   * process exits without a plugin dispose: only synchronous work is allowed
   * there, which is why this one path is not awaited.
   */
  #installExitHook(): void {
    if (this.#detachExit !== undefined) return
    const run = (): void => {
      this.#display?.stop()
      const pid = this.#browserPid
      if (pid === undefined) return
      this.#kill(pid)
    }
    const register = this.#deps.onExit ?? ((listener: () => void) => {
      process.once('exit', listener)
      return () => { process.off('exit', listener) }
    })
    this.#detachExit = register(run)
  }
}

/**
 * Wait for one promise, or give up on it.
 * @param work - the work to bound.
 * @param ms - how long it may take.
 * @returns the work's result.
 */
async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => { reject(new Error(`timed out after ${String(ms)}ms`)) }, ms)
        timer.unref()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The wait between closing a lost context and relaunching. It is a plain timer
 * on purpose: a recovery is work the caller is waiting for, so it must keep the
 * event loop alive rather than let a short-lived process exit in the middle.
 * @param ms - how long to wait.
 */
async function sleepMs(ms: number): Promise<void> {
  await new Promise<void>((resolve) => { setTimeout(resolve, ms) })
}


/**
 * Remove the boxes {@link coverSentences} added, from every frame of a page.
 * @param page - the captured page.
 */
async function uncoverFrames(page: Page): Promise<void> {
  // A frame that went away took its boxes with it.
  await Promise.all(page.frames().map(async frame => await frame.evaluate(uncover).catch(() => 0)))
}

/**
 * A read over one Playwright page: the whole page, or the first match of a selector.
 * {@link visibleText} keeps only what a person can see, and a selector that
 * matches nothing reports nothing rather than waiting out the locator timeout.
 * @param page - the tab's page.
 * @param whole - what a read without a selector takes: the page's main content
 * element when a person can read one, as the read tool answers, or the body,
 * which a screenshot's cover needs because it shows the whole page.
 * @returns the page operations one read needs.
 */
function readable(page: Page, whole: 'main' | 'body'): ReadPage {
  let withheld = 0
  let source: MainFacts | undefined
  return {
    url: () => page.url(),
    withheld: () => withheld,
    source: () => source,
    innerText: async (selector) => {
      withheld = 0
      source = undefined
      const seen = async (target: Locator, timeout?: number): Promise<SeenText> => {
        const result = await target.evaluate(visibleText, undefined, timeout === undefined ? undefined : { timeout })
        withheld += result.withheld
        return result
      }
      if (selector !== undefined) {
        const found = await selectedText(page, selector, seen)
        if (found !== undefined || !await settle(page, selector)) return found
        return await selectedText(page, selector, seen)
      }
      const main = whole === 'main' ? await mainText(page) : undefined
      let own: string | undefined
      if (main === undefined) {
        const target = page.locator('body').first()
        own = await target.count() === 0 ? undefined : (await seen(target)).text
      } else {
        withheld += main.withheld
        source = main.facts
        own = main.text
      }
      const frames = await formFrames(page)
      // A person reads an embedded form as part of the page, so its text follows the page's own.
      const parts = [own ?? '']
      for (const { frame, ref } of frames) {
        try {
          const body = frame.locator('body').first()
          if (await body.count() === 0) continue
          // A frame a person cannot see (faded out, moved off the page) adds nothing, nor does a page inside one.
          if (await frameUnseen(frame)) {
            withheld += (await body.evaluate(visibleText, undefined, { timeout: FRAME_READ_TIMEOUT_MS })).text.replace(/\s+/gu, '').length
            continue
          }
          const { text } = await seen(body, FRAME_READ_TIMEOUT_MS)
          if (text.trim() !== '') parts.push(`[frame ${ref.url}]\n${text}`)
        } catch (error: unknown) {
          // A frame that navigated or detached while it was read adds nothing.
          void firstLine(error)
        }
      }
      return parts.join('\n\n')
    },
    frames: async () => (await childFrames(page)).map(entry => entry.ref),
  }
}

/**
 * Whether a person cannot see an embedded page: the {@link visibleText} rule applied to its own frame element, then to
 * the frame element of each page that embeds it, up to the main page's child.
 * @param frame - an embedded page.
 * @returns true when any of those elements is unseen.
 */
async function frameUnseen(frame: Frame): Promise<boolean> {
  // The page inside a hidden frame is as hidden as the frame, once reads reach nested frames (#65): the rule that reads leave
  // out text a person cannot see applies up the chain.
  for (let held: Frame | null = frame; held !== null && held.parentFrame() !== null; held = held.parentFrame()) {
    if ((await (await held.frameElement()).evaluate(visibleText)).unseen) return true
  }
  return false
}

/** How long reading one embedded page's text may take before the read goes on without it. */
const FRAME_READ_TIMEOUT_MS = 5000

/** The visible text of a page's main content element, and what names it. */
interface MainText extends SeenText {
  readonly facts: MainFacts
}

/**
 * Read the page's main content element, as {@link mainContent} picks it.
 * @param page - the tab's page.
 * @returns its visible text and facts; nothing when the page has none, or when a
 * person sees fewer than {@link MIN_MAIN_TEXT} non-blank characters in it.
 */
async function mainText(page: Page): Promise<MainText | undefined> {
  const handle = await page.evaluateHandle(mainContent, MAIN_CONTENT_SELECTORS)
  try {
    const element = handle.asElement()
    if (element === null) return undefined
    const seen = await element.evaluate(visibleText)
    if (seen.text.replace(/\s+/gu, '').length < MIN_MAIN_TEXT) return undefined
    return { ...seen, facts: parseMainFacts(await element.evaluate(mainPlace, MAIN_CONTENT_SELECTORS)) }
  } finally {
    await handle.dispose()
  }
}

/** A selector's matches, and the embedded page they are in when the page itself had none. */
interface Located {
  readonly locator: Locator
  readonly count: number
  readonly frame?: Frame
  /** Whether the match appeared only during the settle wait. */
  readonly waited?: boolean
}

/**
 * The text of a selector's first match on the page, or else in the first
 * embedded form page that has one.
 * @param page - the tab's page.
 * @param selector - the model's selector.
 * @returns the text, or nothing when no document matches.
 */
async function selectedText(
  page: Page,
  modelSelector: string,
  seen: (target: Locator, timeout?: number) => Promise<SeenText>,
): Promise<string | undefined> {
  const selector = quoteFieldSelector(modelSelector)
  const target = page.locator(selector).first()
  if (await target.count() > 0) return (await seen(target)).text
  // A selector the page does not match may name a field of an embedded form.
  for (const { frame } of await formFrames(page)) {
    const inner = frame.locator(selector).first()
    if (await inner.count().catch(() => 0) > 0) return (await seen(inner, FRAME_READ_TIMEOUT_MS)).text
  }
  return undefined
}

/**
 * Wait up to {@link MISS_SETTLE_MS} for a selector that matched nothing to
 * attach on the page; it returns as soon as one match does.
 * @param page - the tab's page.
 * @param selector - the selector that matched nothing.
 * @returns whether a match attached in time.
 */
async function settle(page: Page, selector: string): Promise<boolean> {
  try {
    await page.locator(selector).first().waitFor({ state: 'attached', timeout: MISS_SETTLE_MS })
    return true
  } catch {
    // Nothing attached in time, or the page cannot wait: the caller reports the miss.
    return false
  }
}

/**
 * Find a selector's matches on the page, or else in the first embedded form page
 * that has any: iCIMS renders its whole application inside a same-site iframe,
 * and opening that iframe's address on its own redirects back to the outer page.
 * A selector that matches nothing anywhere gets {@link MISS_SETTLE_MS} to appear
 * on the page first. A `field=` selector's words are quoted first ({@link quoteFieldSelector}).
 * @param page - the tab's page.
 * @param modelSelector - the model's selector.
 * @returns the matches and the frame they are in, or nothing when no document matches.
 */
async function locate(page: Page, modelSelector: string): Promise<Located | undefined> {
  const selector = quoteFieldSelector(modelSelector)
  const found = await locateNow(page, selector)
  if (found !== undefined || !await settle(page, selector)) return found
  const late = await locateNow(page, selector)
  return late === undefined ? undefined : { ...late, waited: true }
}

/**
 * One look for a selector's matches on the page, then in its embedded form pages; a `field=` selector looks in the
 * embedded form pages first.
 * @param page - the tab's page.
 * @param selector - the model's selector.
 * @returns the matches and the frame they are in, or nothing when no document matches.
 */
async function locateNow(page: Page, selector: string): Promise<Located | undefined> {
  // A field named by its words belongs to the application form, so an embedded one is asked first: Lucid's and
  // Zipline's careers pages embed Greenhouse's form under their own newsletter form, whose Email took field=Email.
  const fieldFirst = /^\s*field\s*=/u.test(selector)
  const inFrames = async (): Promise<Located | undefined> => {
    for (const { frame } of await formFrames(page)) {
      const inner = frame.locator(selector)
      const innerCount = await inner.count().catch(() => 0)
      if (innerCount > 0) return { locator: inner, count: innerCount, frame }
    }
    return undefined
  }
  const embedded = fieldFirst ? await inFrames() : undefined
  if (embedded !== undefined) return embedded
  const locator = page.locator(selector)
  const count = await locator.count()
  if (count > 0) return { locator, count }
  return fieldFirst ? undefined : await inFrames()
}

/**
 * The row of one-character boxes a field starts, as a security-code form draws
 * one: the inputs that hold one character each under the nearest ancestor (four
 * levels at most) holding more than one input, when every input there is such a
 * box. A box either holds one character (maxlength 1) or names itself a digit of
 * a code: Oracle Recruiting's verification code sets no maxlength, labels each
 * box "Enter verification code digit 2 of six." and gives it the id pin-code-2,
 * and Workday labels its boxes "Please enter OTP character 2"; clearing such a
 * box with Backspace moves its focus back a box, and the whole code written into
 * the first keeps only its first character, so it has to be typed as a code. Optionally focuses one box and selects its contents, so the
 * keystroke sent next replaces it. Playwright serialises this function.
 * @param element - the field about to be typed into.
 * @param focus - the box to focus, counted from this one; -1 focuses none.
 * @returns how many boxes there are from this one on (0 when it is in no row, 1 for the last box of one) and their values joined.
 */
function codeSlots(element: Element, focus: number): { readonly count: number; readonly value: string } {
  const box = (node: Element): node is HTMLInputElement => node instanceof HTMLInputElement
    && !node.readOnly && !node.disabled && /^(?:text|tel|number|password|search)$/u.test(node.type)
    && (node.maxLength === 1 || /\bdigit\b|\bcharacter \d/iu.test(node.getAttribute('aria-label') ?? '')
      || /(?:pin|otp|code)[-_]?(?:code[-_]?)?\d$/iu.test(node.id))
  if (!box(element)) return { count: 0, value: '' }
  let row: HTMLInputElement[] = [element]
  let node = element.parentElement
  for (let depth = 0; node !== null && depth < 4; depth += 1, node = node.parentElement) {
    const inputs = Array.from(node.querySelectorAll('input:not([type=hidden])'))
    if (inputs.length < 2) continue
    if (inputs.every(box)) row = inputs
    break
  }
  if (row.length < 2) return { count: 0, value: '' }
  const from = row.slice(row.indexOf(element))
  const target = from[focus]
  if (target !== undefined) {
    target.focus()
    try {
      target.select()
    } catch (_noSelection) {
      // A number input has no selection; its one character is replaced by the keystroke's input anyway.
    }
  }
  return { count: from.length, value: from.map(input => input.value).join('') }
}

/**
 * Whether an element is an explicit ARIA spin button, such as one segment of
 * Workday's date input. Playwright serialises this function.
 * @param element - the field about to be typed into.
 * @returns true for `role="spinbutton"`.
 */
function isSpinButton(element: Element): boolean {
  return element.getAttribute('role') === 'spinbutton'
}

function isDateMenu(field: Element): boolean {
  const name = field.getAttribute('aria-label') ?? field.getAttribute('data-automation-id') ?? ''
  return (field.getAttribute('role') === 'combobox' || field.matches('button[aria-haspopup="listbox"]'))
    && !field.matches('button:not([type="button"])')
    && (/^(?:month|year)$/iu.test(name.trim()) || field.closest('[data-automation-id="dateInputWrapper"]') !== null)
}

/**
 * Whether a date segment shows digits to clear before typing; its placeholder ("YYYY", "MM") is none.
 * Playwright serialises this function.
 * @param field - a spin-button segment.
 * @returns true when the segment's accessible value or own value holds a digit.
 */
function segmentHoldsDigits(field: Element): boolean {
  const value = field.getAttribute('aria-valuetext') ?? (field instanceof HTMLInputElement ? field.value : '')
  return /[0-9]/u.test(value)
}

function hasFieldFocus(field: Element): boolean {
  return field.isConnected && field.matches(':focus')
}

function dateMatches(field: Element, text: string): boolean {
  if (!(field instanceof HTMLInputElement) || !field.isConnected) return false
  // The accessible value follows the displayed segment, not the input's transient edit buffer.
  const value = field.getAttribute('aria-valuetext') ?? field.value
  return /^[0-9]+$/u.test(value) && value.replace(/^0+(?=\d)/u, '') === text.replace(/^0+(?=\d)/u, '')
}

function isExperienceTitleInput(field: Element): boolean {
  if (!(field instanceof HTMLInputElement) || !field.isConnected || field.type !== 'text' || field.readOnly || field.matches(':disabled')) return false
  if (!field.id.startsWith('spl-form-element_') || !field.classList.contains('c-spl-input')
    || field.closest('.c-spl-input-wrapper') === null || field.getAttribute('aria-autocomplete') !== 'both' || field.labels === null) return false
  const root = field.getRootNode()
  const scope = root instanceof ShadowRoot ? root : field.ownerDocument
  const labels = field.getAttribute('aria-labelledby')?.split(/\s+/u).flatMap((id) => {
    const label = scope.getElementById(id)
    return label === null ? [] : [label.textContent]
  }) ?? []
  return [field.getAttribute('aria-label'), ...labels, ...Array.from(field.labels, label => label.textContent)]
    .some(label => /^(?:experience\s+)?title\s*\*?$/iu.test(label?.trim() ?? ''))
}

function titleMatches(field: Element, title: string): boolean {
  return field.isConnected && field instanceof HTMLInputElement && field.getAttribute('aria-invalid') !== 'true' && field.value === title
}

function writeTitleEvents(field: Element, text: string): void {
  if (!(field instanceof HTMLInputElement) || !field.isConnected || !field.matches(':focus')
    || field.type !== 'text' || field.readOnly || field.matches(':disabled')) {
    throw new Error('the experience title is no longer focused and editable')
  }
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  if (value?.set === undefined) throw new Error('the page has no native text input setter')
  value.set.call(field, text)
  field.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  field.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
}

/** A structural probe: selectors test for controls but never inspect or return their values. */
async function probeResume(page: Page, method?: string, httpErrorUrl?: string): Promise<ResumeProbe> {
  const chromiumError = page.url().startsWith('chrome-error:') || (await page.evaluate<string>('document.documentURI')).startsWith('chrome-error:')
  // Chromium's error UI has its own buttons; those are not site form controls.
  // A reload can re-submit a POST. Only retry navigation observed to be a GET.
  if (chromiumError) return { hasForm: false, errorPage: method === 'GET' }
  const counts = await Promise.all(page.frames().map(async (frame) => {
    try {
      return await frame.locator('input:not([type=hidden]), textarea, button, select').count()
    } catch (error: unknown) {
      if (frame.isDetached() && !page.isClosed()) return 0
      throw error
    }
  }))
  const hasForm = counts.some(count => count > 0)
  return { hasForm, errorPage: !hasForm && method === 'GET' && httpErrorUrl === page.url().split('#', 1)[0] }
}
