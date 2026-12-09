/**
 * How this browser presents itself to the pages it opens, so a site's bot check sees the browser a person runs on
 * this host and nothing that contradicts it.
 *
 * Why this exists. A Chromium that Playwright launches differs from that browser in three places a risk check reads:
 * `navigator.webdriver` is true, Playwright's default `--disable-field-trial-config` switch leaves out the field-trial
 * configuration every Chrome runs with, and a headless browser announces `HeadlessChrome`. Measured on a Linux
 * container host (README, "Reading sites that refuse a headless browser"): Cloudflare Turnstile on Workable failed
 * after its checkbox was ticked until that switch was dropped, and passed without a click once the browser also kept
 * the time zone of where it runs; a reported identity that disagrees with the machine underneath (macOS strings over Linux
 * fonts and a software GPU) made Turnstile fail and Tesla's site answer "Access Denied" even with everything else
 * right.
 *
 * What it changes, for every launch:
 *
 * - launch flags and context settings: the full Chromium build rather than the headless shell,
 *   `--disable-blink-features=AutomationControlled`, the `--lang` switch, Playwright's
 *   `--disable-field-trial-config` left out, and the time zone.
 *
 * Only a headless browser on macOS also reports a macOS Chrome identity, which is that host's own: the user-agent
 * string, a document-start script on every page and frame (`navigator.userAgentData` with `getHighEntropyValues`,
 * `navigator.webdriver`, `navigator.plugins`, `navigator.languages`, `window.chrome`, and the WebGL vendor and
 * renderer strings), and a CDP `Emulation.setUserAgentOverride` per page, so the client hints the browser sends at
 * navigation (`Sec-CH-UA`, the full version list, architecture, bitness, platform version) match that identity. A
 * windowed browser reports itself as it is; on another host a headless browser does too, and a site that refuses
 * headless browsers needs `headless: false`, which on a Linux host without a screen draws into a virtual display
 * (`src/display.ts`).
 *
 * What it does not do, deliberately: no invented font list, no identity of another operating system, no certificate
 * or TLS spoofing, no challenge or CAPTCHA handling, and no change to what the page's own content may contain. A site
 * that still refuses the page is the owner's to take over from the take-over view, which keeps working either way.
 *
 * Scope: this is for reading pages the owner has a right to read with the browser the owner already runs.
 *
 * @module @deepseek-ai/dsh-headless-browser/stealth
 */

import type { Context } from '@deepseek-ai/cordis'
import { firstLine } from './error.ts'

/**
 * Version of the Chromium build the pinned `playwright-core` installs. Its
 * revision is fixed by that dependency, so the identity below is a fact about
 * this package's browser rather than a machine setting; revisit it when the
 * dependency moves.
 */
export const STEALTH_FULL_VERSION = '153.0.8010.12'

/** Major version, which is what a user-agent brand and the user-agent string carry. */
const STEALTH_MAJOR_VERSION = STEALTH_FULL_VERSION.slice(0, STEALTH_FULL_VERSION.indexOf('.'))

/** The reduced user-agent string a Chrome of this version sends on macOS. */
const STEALTH_USER_AGENT = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${STEALTH_MAJOR_VERSION}.0.0.0 Safari/537.36`

/**
 * Chromium flags of the identity. The blink switch removes the automation
 * feature that reports `navigator.webdriver`. Whether Chromium's own sandbox
 * runs is the `chromiumSandbox` setting, not part of the identity.
 */
export const STEALTH_LAUNCH_ARGS: readonly string[] = [
  '--disable-blink-features=AutomationControlled',
  '--lang=en-US',
  // Playwright's own `--disable-features` list without ThirdPartyStoragePartitioning, which a person's Chrome keeps
  // on; Chromium takes the last `--disable-features`, so this one replaces Playwright's. With it, the bot-detector
  // page (bot-detector.rebrowser.net) stopped reporting storagePartitioning (measured in the container, 2026-12-08).
  '--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,DialMediaRouteProvider,'
    + 'GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,PaintHolding,BlockOriginHeaderModificationOnRedirect,'
    + 'Translate,AutoDeElevate,OptimizationHints,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion',
]

/**
 * Playwright channel of the identity: the full Chromium build, whose new
 * headless mode is the browser a person runs, not the separate headless shell.
 */
export const STEALTH_CHANNEL = 'chromium'

/**
 * The builds a launch can drive: Playwright's Chromium, or an installed Google Chrome, which reports the `Google Chrome`
 * brand in `navigator.userAgentData` that a Chromium build does not (the bot-detector page's `useragent` row).
 */
export const STEALTH_CHANNELS = ['chromium', 'chrome'] as const

/** One of {@link STEALTH_CHANNELS}. */
export type StealthChannel = (typeof STEALTH_CHANNELS)[number]

/**
 * How WebGL is drawn: `swiftshader` leaves Chromium's own choice, which on a host with no display GPU is software
 * rendering (WebGL reports SwiftShader, which the bot-detector page's `headless` row names); `angle-egl` asks for the host
 * GPU through ANGLE's EGL backend, which needs the GPU's DRM nodes in the container.
 */
export const GPU_MODES = ['swiftshader', 'angle-egl'] as const

/** One of {@link GPU_MODES}. */
export type GpuMode = (typeof GPU_MODES)[number]

/** Chromium flags of each {@link GpuMode}. */
export const GPU_LAUNCH_ARGS: Readonly<Record<GpuMode, readonly string[]>> = {
  swiftshader: [],
  'angle-egl': ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy'],
}

/**
 * Playwright default switches the launch leaves out. `--disable-field-trial-config` runs Chromium without the
 * field-trial configuration every Chrome build ships with; Turnstile failed every ticked checkbox until it was dropped.
 * `--disable-ipc-flooding-protection` turns off a protection a person's Chrome keeps, which the bot-detector page
 * reports as ipcFloodingProtection (measured in the container, 2026-12-08). `--disable-popup-blocking` lets a script open
 * a window with no click, which a person's Chrome refuses and the page reports as popupBlocking; a popup a click opens
 * is allowed either way.
 */
export const STEALTH_IGNORED_DEFAULT_ARGS: readonly string[] = [
  '--disable-field-trial-config',
  '--disable-ipc-flooding-protection',
  '--disable-popup-blocking',
]

/**
 * Whether the reported macOS identity applies: only to a headless browser on macOS, the host whose identity it is. A
 * windowed browser already reports itself, and on another host the macOS strings would contradict the machine.
 * @param headless - whether the browser runs headless.
 * @param platform - the host platform.
 * @returns true when the launch carries the user-agent string and every page gets the script and the override.
 */
export function identityApplies(headless: boolean, platform: NodeJS.Platform): boolean {
  return headless && platform === 'darwin'
}

/** One entry of `navigator.userAgentData.brands`. */
export interface UserAgentBrand {
  /** Brand name, such as `Google Chrome`. */
  readonly brand: string
  /** Brand version, which is the major version, or a GREASE value. */
  readonly version: string
}

/** Everything one page can read about the browser it runs in. */
export interface StealthIdentity {
  /** The `navigator.userAgent` and request `user-agent` value. */
  readonly userAgent: string
  /** `navigator.language`. */
  readonly language: string
  /** `navigator.languages`. */
  readonly languages: readonly string[]
  /** `navigator.userAgentData.platform`, and the `Sec-CH-UA-Platform` value. */
  readonly platform: string
  /** `Sec-CH-UA-Platform-Version`, a high-entropy hint. */
  readonly platformVersion: string
  /** `Sec-CH-UA-Arch`, a high-entropy hint. */
  readonly architecture: string
  /** `Sec-CH-UA-Bitness`, a high-entropy hint. */
  readonly bitness: string
  /** `WEBGL_debug_renderer_info` vendor string of the GPU. */
  readonly vendor: string
  /** `WEBGL_debug_renderer_info` renderer string of the GPU. */
  readonly renderer: string
  /** Brand list the page reads and the low-entropy client hints carry. */
  readonly brands: readonly UserAgentBrand[]
  /** Full brand list of the high-entropy hints, with patch versions. */
  readonly fullVersionList: readonly UserAgentBrand[]
  /** Exact browser version, the `uaFullVersion` hint. */
  readonly fullVersion: string
  /** Time zone the browser reports, which is the host's own. */
  readonly timeZone: string
}

/** The configuration one launch applies to reach that identity. */
export interface StealthLaunch {
  /** Playwright channel: the full Chromium build, or an installed Google Chrome. */
  readonly channel: StealthChannel
  /** Chromium command-line flags. */
  readonly args: string[]
  /** Playwright default switches left out of the command line. */
  readonly ignoreDefaultArgs: string[]
  /** User-agent string of the context, used before any page override lands; only when the identity applies. */
  readonly userAgent?: string
  /** Context time zone (Playwright's `timezoneId`), which sets `Date` and `Intl`. */
  readonly timezoneId: string
}

/** What one launch is, for {@link stealthLaunch}. */
export interface StealthLaunchOptions {
  /** Whether the reported identity applies; see {@link identityApplies}. */
  readonly identity: boolean
  /** IANA time zone the pages report; the host's own when absent. */
  readonly timeZone?: string
  /** The build to drive; {@link STEALTH_CHANNEL} when absent. */
  readonly channel?: StealthChannel
  /** How WebGL is drawn; {@link GpuMode} `swiftshader` when absent. */
  readonly gpu?: GpuMode
}

/** Arguments of one `Emulation.setUserAgentOverride`. */
export interface UserAgentOverride {
  /** Overridden user-agent string. */
  readonly userAgent: string
  /** Overridden `Accept-Language`, without the quality weights. */
  readonly acceptLanguage: string
  /** Overridden `navigator.platform`. */
  readonly platform: string
  /** Client hints the browser sends on the next navigation. */
  readonly userAgentMetadata: {
    readonly brands: UserAgentBrand[]
    readonly fullVersionList: UserAgentBrand[]
    readonly fullVersion: string
    readonly platform: string
    readonly platformVersion: string
    readonly architecture: string
    readonly bitness: string
    readonly model: string
    readonly mobile: boolean
    readonly wow64: boolean
  }
}

let identity: StealthIdentity | undefined

/**
 * The macOS identity a headless browser on a macOS host presents: one coherent
 * macOS arm64 Chrome of the pinned build. The time zone is read from the host,
 * so a page's clock agrees with the machine's.
 * @returns the identity every page and context is given when {@link identityApplies}.
 */
export function stealthIdentity(): StealthIdentity {
  identity ??= Object.freeze({
    userAgent: STEALTH_USER_AGENT,
    language: 'en-US',
    languages: ['en-US', 'en'] as const,
    platform: 'macOS',
    platformVersion: '15.5.0',
    architecture: 'arm64',
    bitness: '64',
    vendor: 'Apple M4',
    renderer: 'Apple GPU',
    brands: Object.freeze([
      { brand: 'Google Chrome', version: STEALTH_MAJOR_VERSION },
      { brand: 'Chromium', version: STEALTH_MAJOR_VERSION },
      // The GREASE brand: a deliberately meaningless name and version every
      // Chromium sends, so a parser cannot assume a fixed brand list.
      { brand: 'Not_A Brand', version: '24' },
    ]),
    fullVersionList: Object.freeze([
      { brand: 'Google Chrome', version: STEALTH_FULL_VERSION },
      { brand: 'Chromium', version: STEALTH_FULL_VERSION },
      { brand: 'Not_A Brand', version: '24.0.0.0' },
    ]),
    fullVersion: STEALTH_FULL_VERSION,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  return identity
}

/**
 * The launch settings of one browser.
 * @param options - whether the identity applies, the time zone to report, the build, and how WebGL is drawn.
 * @param target - identity to launch; defaults to {@link stealthIdentity}.
 * @returns channel, flags, the default switches left out, and the context settings.
 */
export function stealthLaunch(options: StealthLaunchOptions, target: StealthIdentity = stealthIdentity()): StealthLaunch {
  // No context `locale`: Playwright applies it as a CDP override that a Web Worker does not see (the bot-detector page's
  // workerConsistency row) and that narrows `navigator.languages` to one entry; `--lang` sets the browser's own language.
  return {
    channel: options.channel ?? STEALTH_CHANNEL,
    args: [...STEALTH_LAUNCH_ARGS, ...GPU_LAUNCH_ARGS[options.gpu ?? 'swiftshader']],
    ignoreDefaultArgs: [...STEALTH_IGNORED_DEFAULT_ARGS],
    ...options.identity ? { userAgent: target.userAgent } : {},
    timezoneId: options.timeZone ?? target.timeZone,
  }
}

/**
 * The arguments of the per-page CDP override, which is what fixes the client
 * hints sent at navigation.
 * @param target - identity to report; defaults to {@link stealthIdentity}.
 * @returns the exact `Emulation.setUserAgentOverride` parameters.
 */
export function userAgentOverride(target: StealthIdentity = stealthIdentity()): UserAgentOverride {
  return {
    userAgent: target.userAgent,
    acceptLanguage: target.languages.join(','),
    platform: 'MacIntel',
    userAgentMetadata: {
      brands: [...target.brands],
      fullVersionList: [...target.fullVersionList],
      fullVersion: target.fullVersion,
      platform: target.platform,
      platformVersion: target.platformVersion,
      architecture: target.architecture,
      bitness: target.bitness,
      model: '',
      mobile: false,
      wow64: false,
    },
  }
}

/**
 * The script that runs before any page script in every document: it replaces the
 * JavaScript surface a bot check reads. Values come from the identity, so the
 * script and the client hints cannot drift apart.
 * @param target - identity to report; defaults to {@link stealthIdentity}.
 * @returns the source text for `addInitScript`.
 */
export function stealthInitScript(target: StealthIdentity = stealthIdentity()): string {
  const brands = JSON.stringify(target.brands)
  const fullVersionList = JSON.stringify(target.fullVersionList)
  const languages = JSON.stringify(target.languages)
  return `(() => {
  const brands = ${brands}
  const fullVersionList = ${fullVersionList}
  const language = ${JSON.stringify(target.language)}
  const languages = ${languages}
  const platform = ${JSON.stringify(target.platform)}
  // The high-entropy hints, by the names a page may ask for. Chrome resolves
  // only the hints it was asked for, plus the low-entropy fields.
  const highEntropy = {
    fullVersionList,
    platformVersion: ${JSON.stringify(target.platformVersion)},
    architecture: ${JSON.stringify(target.architecture)},
    bitness: ${JSON.stringify(target.bitness)},
    model: '',
    uaFullVersion: ${JSON.stringify(target.fullVersion)},
    wow64: false,
  }
  const userAgentData = {
    brands,
    mobile: false,
    platform,
    getHighEntropyValues(hints) {
      const values = { brands, mobile: false, platform }
      for (const hint of hints === undefined ? [] : hints) {
        if (hint in highEntropy) values[hint] = highEntropy[hint]
      }
      return Promise.resolve(values)
    },
    toJSON() { return { brands, mobile: false, platform } },
  }
  const define = (target, name, value) => {
    try {
      Object.defineProperty(target, name, { configurable: true, get: () => value })
    } catch (error) {
      // A frozen prototype keeps its own value; the other replacements still apply.
      void error
    }
  }
  define(Navigator.prototype, 'userAgentData', userAgentData)
  // Chromium reports undefined here, and a page reads the difference.
  define(Navigator.prototype, 'webdriver', undefined)
  define(Navigator.prototype, 'language', language)
  define(Navigator.prototype, 'languages', languages)
  const plugin = name => {
    const entry = Object.create(typeof Plugin === 'function' ? Plugin.prototype : Object.prototype)
    Object.defineProperties(entry, {
      name: { value: name, enumerable: true },
      filename: { value: 'internal-pdf-viewer', enumerable: true },
      description: { value: 'Portable Document Format', enumerable: true },
      length: { value: 1, enumerable: true },
    })
    return entry
  }
  // A real PluginArray reports itself as one in Object.prototype.toString and
  // in an instanceof check, so the entries live on its prototype rather than on
  // a plain array.
  const plugins = Object.create(typeof PluginArray === 'function' ? PluginArray.prototype : Object.prototype)
  const pluginNames = ['PDF Viewer', 'Chrome PDF Viewer', 'Chromium PDF Viewer']
  pluginNames.forEach((name, index) => {
    Object.defineProperty(plugins, index, { value: plugin(name), enumerable: true })
  })
  Object.defineProperty(plugins, 'length', { value: pluginNames.length })
  plugins.item = index => plugins[index] ?? null
  plugins.namedItem = name => (pluginNames.includes(name) ? plugin(name) : null)
  plugins.refresh = () => undefined
  define(Navigator.prototype, 'plugins', plugins)
  const chrome = window.chrome ?? {}
  chrome.runtime ??= {}
  chrome.app ??= {
    isInstalled: false,
    InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
    RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
  }
  chrome.csi ??= () => ({ onloadT: Date.now(), startE: Date.now(), pageT: performance.now(), tran: 15 })
  chrome.loadTimes ??= () => ({ commitLoadTime: Date.now() / 1000, startLoadTime: Date.now() / 1000 })
  window.chrome = chrome
  for (const constructor of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    const getParameter = constructor?.prototype?.getParameter
    if (typeof getParameter !== 'function') continue
    constructor.prototype.getParameter = function (parameter) {
      if (parameter === 37445) return ${JSON.stringify(target.vendor)}
      if (parameter === 37446) return ${JSON.stringify(target.renderer)}
      return getParameter.call(this, parameter)
    }
  }
})()`
}

/** One page the override can be sent for; a Playwright `Page` satisfies it. */
export interface StealthPage {
  isClosed(): boolean
}

/** One CDP session; the part of a Playwright `CDPSession` this module uses. */
export interface StealthCdp {
  send(method: 'Emulation.setUserAgentOverride', params: UserAgentOverride): Promise<unknown>
  detach(): Promise<void>
}

/** The context operations stealth needs; a Playwright `BrowserContext` satisfies them. */
export interface StealthContext<Page extends StealthPage> {
  addInitScript(script: { content: string }): Promise<unknown>
  pages(): readonly Page[]
  newCDPSession(page: Page): Promise<StealthCdp>
  on(event: 'page', listener: (page: Page) => void): unknown
  off(event: 'page', listener: (page: Page) => void): unknown
}

/**
 * Give every page of one context the identity: the document-start script, plus
 * the CDP override on each page that exists now and on each page the context
 * opens later, which is what covers new tabs, popups, and a page restored from
 * the persistent profile.
 * @param context - the context every page is created in.
 * @param log - plugin logger for a page whose override could not be sent.
 * @param target - identity to report; defaults to {@link stealthIdentity}.
 * @returns the disposer that stops watching for new pages.
 */
export async function applyStealth<Page extends StealthPage>(
  context: StealthContext<Page>,
  log: Pick<Context['logger'], 'warn'>,
  target: StealthIdentity = stealthIdentity(),
): Promise<() => void> {
  try {
    await context.addInitScript({ content: stealthInitScript(target) })
  } catch (error: unknown) {
    // The page overrides below still fix the client hints; a browser that
    // launches is worth more to the caller than a failed launch without them.
    log.warn('headless-browser: the stealth script for the context failed: %s', firstLine(error))
  }
  // The override lives on the page's session, so the session must outlive this
  // call. Holding it weakly keeps it alive for exactly as long as its page.
  const sessions = new WeakMap<Page, StealthCdp>()
  const override = async (page: Page): Promise<void> => {
    if (page.isClosed()) return
    try {
      const cdp = await context.newCDPSession(page)
      await cdp.send('Emulation.setUserAgentOverride', userAgentOverride(target))
      sessions.set(page, cdp)
    } catch (error: unknown) {
      // The document-start script still applies; a page without client hints is
      // closer to the browser's own surface than a failed launch would be.
      log.warn('headless-browser: the user-agent override for a page failed: %s', firstLine(error))
    }
  }
  const onPage = (page: Page): void => { void override(page) }
  context.on('page', onPage)
  await Promise.all(context.pages().filter(page => !page.isClosed()).map(override))
  return () => {
    context.off('page', onPage)
  }
}
