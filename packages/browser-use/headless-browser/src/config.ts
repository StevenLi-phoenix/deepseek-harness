/**
 * Launch, profile, and live-view settings. Every default path is derived from
 * the Harness home, so a profile directory or snapshot tree never becomes a
 * machine-specific absolute path in a composition.
 *
 * @module @deepseek-ai/dsh-headless-browser/config
 */

import { dshPath } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { HUMAN_SPEEDS, type HumanSpeed } from './humanize.ts'
import { ExpectationList, type KeepaliveExpectation } from './keepalive-expect.ts'
import { AUDIT_MODES, type AuditMode } from './settings.ts'
import { GPU_MODES, STEALTH_CHANNELS, type GpuMode, type StealthChannel } from './stealth.ts'
import { NAVIGATION_TIMEOUT_MS } from './tabs.ts'

/** Minutes a tab can go untouched before an idle sweep may close it. */
export const DEFAULT_TAB_IDLE_MINUTES = 30

/** Size of the virtual display a windowed browser gets when the composition names none: a common desktop monitor. */
export const DEFAULT_DISPLAY_SIZE = { width: 1920, height: 1080 } as const

/** Trusted deployment configuration for the scoped application browser. */
export interface JobApplyConfig {
  /** Exact employer-facing PDF names mapped to trusted paths relative to the job clone. */
  uploadFiles: Record<string, string>
  /** Canonical job clone containing private PDFs and cover_letters/. */
  coverLetterRoot: string
  /**
   * Mount only the tools that look and navigate (open, tabs, resume, snapshot,
   * read, click, scroll, close): an inbox triage worker reads Handshake messages
   * but cannot type, upload, or fill a password. @default false
   */
  readOnly?: boolean
}

const jobApplyConfig = z.object({
  uploadFiles: z.dict(z.string()).required(),
  coverLetterRoot: z.string().required(),
  readOnly: z.boolean().default(false),
})

/** Persistent profile, viewport, live-view, and screenshot settings. */
export interface Config {
  /**
   * Chromium profile directory; cookies, sign-ins, and local storage live here,
   * so they survive a host restart.
   * @default $DSH_HOME/data/headless-browser/profile
   */
  profileDir: string
  /**
   * Run the browser without a window. Off, Chromium runs as the windowed browser a person uses; on a Linux host with
   * no `DISPLAY` the plugin starts its own Xvfb virtual display for it (`src/display.ts`), and fails the launch when
   * Xvfb is missing. A site that refuses headless browsers answers a windowed one normally.
   * @default true
   */
  headless: boolean
  /**
   * Width of the virtual display a windowed browser draws into on a Linux host with no display, and of the screen its
   * pages read. @default 1920
   */
  displayWidth?: number
  /** Height of that virtual display and of the screen its pages read. @default 1080 */
  displayHeight?: number
  /**
   * IANA time zone the pages report, such as `America/New_York`: the zone of where the machine is, for a host whose
   * system clock runs in UTC. A browser whose zone disagrees with the location of its address is asked to prove
   * itself more often. Absent, pages report the host's own zone.
   */
  timezone?: string
  /**
   * Launch the browser as an ordinary browser: the full Chromium build, `navigator.webdriver` off, Playwright's
   * `--disable-field-trial-config`, `--disable-ipc-flooding-protection` and `--disable-popup-blocking` left out,
   * third-party storage partitioning kept, no context locale override, and the time zone set; a headless browser on macOS also
   * reports that host's macOS Chrome identity on every page and every new tab; see `src/stealth.ts`. Turn it off to
   * keep Playwright's launch as it is.
   * @default true
   */
  stealth: boolean
  /**
   * The build `stealth` launches: `chromium`, Playwright's own build, or `chrome`, an installed Google Chrome (Playwright's
   * `chrome` channel, `/opt/google/chrome` on Linux), whose `navigator.userAgentData` carries the `Google Chrome` brand that
   * Chromium's does not. `chrome` fails the launch when Chrome is not installed. Applies with `stealth` on only.
   * @default 'chromium'
   */
  channel?: StealthChannel
  /**
   * How WebGL is drawn: `swiftshader` leaves Chromium's own choice (software rendering on a host with no display GPU, which
   * pages see as a SwiftShader renderer), `angle-egl` asks for the host GPU through ANGLE's EGL backend and logs one warning
   * after the launch when WebGL still runs in software (no `/dev/dri` in the container, or its groups missing); the browser
   * starts either way. Applies with `stealth` on only.
   * @default 'swiftshader'
   */
  gpu?: GpuMode
  /**
   * Drive the browser without `Runtime.enable`, which a page (and a captcha vendor's verification) can detect as a CDP
   * client attached to it. The repo's patched `playwright-core` (rebrowser-patches, `addBinding` mode) fetches execution
   * contexts on demand instead, so evaluate, locators, frames, workers, uploads, routing, and CDP sessions work as
   * before, and the audit and teach recorders leave the Runtime domain off too. The cost: Playwright hears no
   * `console` or `pageerror` events, so the console tool shows nothing from the page. Off, the browser launches as
   * stock Playwright does; on needs the patched build and fails the launch without it. See `src/cdp-stealth.ts`.
   * @default false
   */
  cdpStealth?: boolean
  /**
   * Run Chromium with its own sandbox: the launch passes Playwright's `chromiumSandbox: true`, so `--no-sandbox` is
   * not on the command line. The host must let an unprivileged process create user namespaces (a Linux container
   * needs a seccomp profile that allows `clone`, `unshare`, and `chroot`); otherwise Chromium does not start. Off,
   * Chromium runs without its sandbox, which starts under any service account.
   * @default false
   */
  chromiumSandbox?: boolean
  /**
   * Whether the action guard refuses a click or type whose target's accessible
   * name or value matches the sensitive table: submit, pay, delete, and the rest
   * of `SENSITIVE_ACTIONS`. Off, that action runs and the skip is still recorded
   * as a security event with `rule: 'sensitive-name'` and `skipped: true`, so the
   * audit trail keeps every target the rule would have refused. Turn it off only
   * for a task the owner supervises directly, such as pressing submit on a form
   * the owner read; the visibility and origin rules stay on either way.
   * @default true
   */
  sensitiveActions: boolean
  /**
   * Screen page text through `ctx.contentGuard.screen` before a read returns it, and cover the same sentences in a
   * screenshot: a page's sentences written to an automated reader never reach the agent. A read or screenshot fails
   * when the guard is not mounted or cannot screen the text. Off, reads return the page text as it is.
   * @default false
   */
  screenReads?: boolean
  /**
   * Check text before it is typed into a page through `ctx.contentGuard.checkWrite`: a text that carries out a sentence
   * a screened read removed is not typed, and the refusal tells the agent to write it again. A type fails when the
   * guard is not mounted or cannot check the text. Off, text is typed as given.
   * @default false
   */
  screenWrites?: boolean
  /** Page viewport width in CSS pixels; live-view frames are scaled to it. @default 1280 */
  viewportWidth: number
  /** Page viewport height in CSS pixels. @default 800 */
  viewportHeight: number
  /** JPEG quality of live-view frames, 1 through 100. @default 60 */
  jpegQuality: number
  /** Directory that receives `headless_browser_snapshot` PNG files. @default $DSH_HOME/cache/headless-browser/snapshots */
  snapshotDir: string
  /**
   * JSON file that keeps the registered keepalives across a restart, so their
   * timers are re-armed instead of the owner registering them again.
   * @default $DSH_HOME/data/headless-browser/keepalive.json
   */
  keepalivePath: string
  /**
   * Consecutive interactive sign-in challenges after which a keepalive says a
   * person has to sign in; earlier failures are retried on their own.
   * @default 3
   */
  keepaliveEscalateAfter: number
  /** Landing checks to override on named keepalive ids. */
  keepaliveExpect?: Record<string, KeepaliveExpectation[]>
  /**
   * Directory that receives the files the browser downloads, one owner-only
   * file each; see `src/downloads.ts`.
   * @default $DSH_HOME/cache/headless-browser/downloads
   */
  downloadDir: string
  /** Largest download kept, in megabytes; a bigger file is deleted and reported as failed. @default 256 */
  maxDownloadMB: number
  /** Days a downloaded file is kept before it is deleted; 0 keeps every file. @default 7 */
  downloadRetainDays: number
  /**
   * Download a PDF instead of opening it in the browser's viewer. A headless
   * browser's viewer shows the model nothing, so a PDF page reads as empty.
   * @default true
   */
  downloadPdfs: boolean
  /**
   * JSON file of the site accounts the agent created with
   * `headless_browser_credential`, passwords included; mode `0600`. The owner
   * exports it from `GET /headless-browser/credentials.csv`.
   * @default $DSH_HOME/data/headless-browser/credentials.json
   */
  credentialsPath: string
  /**
   * Directories whose files `headless_browser_upload` may attach; a file
   * anywhere else is refused, so a page cannot talk the agent into uploading a
   * key or a config file. The first directory also resolves bare file names.
   * @default [$DSH_HOME/data/headless-browser/uploads]
   */
  uploadDirs: string[]
  /** Largest file `headless_browser_upload` attaches, in megabytes. @default 25 */
  maxUploadMB: number
  /**
   * Most tabs the browser keeps open, shared by every Session that drives it; opening one more is refused once
   * nothing can be freed. A shared job-application browser serves several apply workers at once. @default 8
   */
  maxTabs?: number
  /**
   * Milliseconds one navigation (open, back, forward, reload) may take before it fails; an open that misses it is
   * tried once more. A slow employer site that loads on a second try needs more; a silent one holds its tab that long.
   * @default 45000
   */
  navigationTimeoutMs?: number
  /** Minutes before automatic idle closure; 0 disables both kinds of eviction. @default 30 */
  tabIdleMinutes?: number
  /**
   * Offer `headless_browser_javascript`, which runs the agent's script in a page as Claude in Chrome's javascript_tool
   * does, and script checks in `headless_browser_wait`. A script runs as the page itself: it can press a control the
   * action guard would refuse by name or visibility, and the guard only holds the site boundary for the URLs written in
   * it. Turn it off to keep every page action behind the guard; the wait then checks by selector only. The
   * job-application browser never offers it.
   * @default true
   */
  javascript?: boolean
  /**
   * Offer `headless_browser_cookies`, whose result holds the context's cookie values, so they reach the model and the
   * Session log. Turn it off when the agent should never see a session credential; in-process consumers read cookies
   * from the browser service either way.
   * @default true
   */
  cookies?: boolean
  /**
   * Move the mouse and type as a person does, as Claude in Chrome's humanize setting does: curved cursor paths,
   * off-centre presses with a real hold, and a key down and up per typed character with human gaps. Outcomes stay the
   * same; actions take longer. This is the default `headless_browser_set_config` starts from and may change while the
   * plugin runs, for every tab or one. @default false
   */
  humanize?: boolean
  /** How much time humanized motion may take: `fastest`, `fast`, `natural` (human cadence), or `relaxed`. @default 'fast' */
  humanizeSpeed?: HumanSpeed
  /** A 32-bit seed that pins the humanize hand so runs repeat; a fresh hand per start when omitted. */
  humanizeSeed?: number
  /**
   * Record agents' actions and the DOM of the pages they touch, replayable on the take-over page's audits view, as Claude
   * in Chrome's audit mode does: `off` or `audit`. This is the default `headless_browser_set_config` starts from. A
   * `jobApply` mount drives the shared browser and follows that browser's setting; its own is not read.
   * @default 'off'
   */
  auditMode?: AuditMode
  /**
   * Save each DSH Session's browser actions as GIFs without a tool call: a frame of the page after every action
   * `headless_browser_gif` frames, with that tool's marks, written to `<auditDir>/gifs` when the Session's turn ends,
   * after five idle minutes, and every 100 frames. Frames are kept on disk until written. A `jobApply` mount follows
   * the shared browser's setting.
   * @default false
   */
  autoGif?: boolean
  /**
   * Record what was typed as it is: every value as it is typed in the audit's DOM recording, password fields
   * included, and the text `headless_browser_type` typed in the audit's action labels and on GIF frames. Off, password
   * fields are masked, a field's value is recorded when the focus leaves it, and labels name only the target.
   * @default false
   */
  recordTypedText?: boolean
  /** Where audits are kept: each Session's actions and each page's DOM recording, and the automatic GIFs under `gifs/`. */
  auditDir?: string
  /**
   * Most megabytes the audits and automatic GIFs take together; past it the oldest are deleted, when an audit starts
   * or a GIF is written, until the rest fit. Recordings still being made are never deleted. Unset, nothing is deleted
   * by size.
   */
  auditMaxMB?: number
  /** Days an audit or automatic GIF is kept after its last action; unset, they are kept at any age. */
  auditMaxDays?: number
  /** Where teach recordings are kept, one bundle per recording. */
  recordingsDir?: string
  /** Base URL of the OpenAI-compatible API that transcribes a teach recording's narration. @default 'https://api.openai.com/v1' */
  transcribeBaseUrl?: string
  /** Transcription model; it must answer `verbose_json` with segment timestamps. @default 'whisper-1' */
  transcribeModel?: string
  /**
   * Name of the environment variable that holds the transcription API key; without it narration stays untranscribed.
   * @default 'OPENAI_API_KEY'
   */
  transcribeKeyEnv?: string
  /** Mount only the isolated, scoped job-application browser when specified. */
  jobApply?: JobApplyConfig
}

/** Validate {@link Config} before the browser is constructed. */
export const Config: z<Config> = z.object({
  profileDir: z.string().default(dshPath('data', 'headless-browser', 'profile')),
  headless: z.boolean().default(true),
  displayWidth: z.natural().min(320).default(DEFAULT_DISPLAY_SIZE.width),
  displayHeight: z.natural().min(240).default(DEFAULT_DISPLAY_SIZE.height),
  timezone: z.string(),
  stealth: z.boolean().default(true),
  cdpStealth: z.boolean().default(false),
  channel: z.union(STEALTH_CHANNELS).default('chromium'),
  gpu: z.union(GPU_MODES).default('swiftshader'),
  chromiumSandbox: z.boolean().default(false),
  sensitiveActions: z.boolean().default(true),
  screenReads: z.boolean().default(false),
  screenWrites: z.boolean().default(false),
  viewportWidth: z.natural().min(320).default(1280),
  viewportHeight: z.natural().min(240).default(800),
  jpegQuality: z.natural().min(1).max(100).default(60),
  snapshotDir: z.string().default(dshPath('cache', 'headless-browser', 'snapshots')),
  keepalivePath: z.string().default(dshPath('data', 'headless-browser', 'keepalive.json')),
  keepaliveEscalateAfter: z.natural().min(1).default(3),
  keepaliveExpect: z.dict(ExpectationList),
  downloadDir: z.string().default(dshPath('cache', 'headless-browser', 'downloads')),
  maxDownloadMB: z.natural().min(1).default(256),
  downloadRetainDays: z.natural().min(0).default(7),
  downloadPdfs: z.boolean().default(true),
  credentialsPath: z.string().default(dshPath('data', 'headless-browser', 'credentials.json')),
  uploadDirs: z.array(z.string()).default([dshPath('data', 'headless-browser', 'uploads')]),
  maxUploadMB: z.natural().min(1).default(25),
  maxTabs: z.natural().min(1).max(32).default(8),
  navigationTimeoutMs: z.natural().min(1000).max(300_000).default(NAVIGATION_TIMEOUT_MS),
  tabIdleMinutes: z.natural().min(0).default(DEFAULT_TAB_IDLE_MINUTES),
  javascript: z.boolean().default(true),
  cookies: z.boolean().default(true),
  humanize: z.boolean().default(false),
  humanizeSpeed: z.union(HUMAN_SPEEDS).default('fast'),
  humanizeSeed: z.natural().max(0xffff_ffff),
  auditMode: z.union(AUDIT_MODES).default('off'),
  autoGif: z.boolean().default(false),
  recordTypedText: z.boolean().default(false),
  auditDir: z.string().default(dshPath('data', 'headless-browser', 'audits')),
  auditMaxMB: z.natural().min(1),
  auditMaxDays: z.natural().min(1),
  recordingsDir: z.string().default(dshPath('data', 'headless-browser', 'recordings')),
  transcribeBaseUrl: z.string().default('https://api.openai.com/v1'),
  transcribeModel: z.string().default('whisper-1'),
  transcribeKeyEnv: z.string().default('OPENAI_API_KEY'),
  jobApply: z.union([jobApplyConfig]),
})
