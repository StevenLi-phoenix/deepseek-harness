/**
 * Driving the browser without `Runtime.enable`. Playwright sends `Runtime.enable` on every page, frame, and worker
 * session so that it hears about execution contexts; a page can tell (a console argument it serializes is read by the
 * Runtime agent), and Lever's hCaptcha verification refuses a session that shows it. The repo's `playwright-core` carries
 * the rebrowser-patches change for this (`patches/playwright-core@<version>.patch`, pinned by `pnpm-workspace.yaml`): with
 * `REBROWSER_PATCHES_RUNTIME_FIX_MODE=addBinding` Playwright asks Chromium for a context's id when it needs one, and
 * leaves the domain off. The patch is inert while that variable is unset, so a launch without the `cdpStealth` setting
 * runs stock Playwright.
 *
 * What changes while it is on: Playwright hears no `console` or `pageerror` events (they ride on the Runtime domain), so
 * the console tool reports nothing from the page; every other Playwright call, the main world, frames, workers, file
 * input, routing, and CDP sessions work as before. DSH's own CDP sessions leave the Runtime domain off too
 * (`cdpWorldChannel` in `src/audit.ts`).
 *
 * @module @deepseek-ai/dsh-headless-browser/cdp-stealth
 */

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

/** The variable the patch reads: `addBinding` turns it on, anything else leaves Playwright stock. */
export const CDP_STEALTH_ENV = 'REBROWSER_PATCHES_RUNTIME_FIX_MODE'

/** The patch's mode that keeps the page's main world and never enables the Runtime domain. */
export const CDP_STEALTH_MODE = 'addBinding'

/** A string only the patched `playwright-core` bundle holds. */
export const CDP_STEALTH_MARKER = 'function rebrowserMode()'

/** How the switch reads the installed Playwright and the environment; a test replaces both. */
export interface CdpStealthDeps {
  /** The text of the installed `playwright-core` bundle; read from `node_modules` by default. */
  readonly readBundle?: () => Promise<string>
  /** The environment the patch reads; `process.env` by default. */
  readonly env?: Record<string, string | undefined>
}

/** The installed bundle's text, read once: it is several megabytes and does not change while the process runs. */
let installed: Promise<string> | undefined

async function readInstalledBundle(): Promise<string> {
  installed ??= readFile(createRequire(import.meta.url).resolve('playwright-core/lib/coreBundle'), 'utf8')
  return await installed
}

/**
 * Put the patch's switch where the configuration says, before Playwright launches. The configuration is the only control:
 * on sets the variable, off removes it.
 * @param enabled - the `cdpStealth` setting.
 * @param deps - the installed bundle and the environment.
 * @throws Error - when it is on and the installed `playwright-core` does not carry the patch, since the launch would
 *   silently keep `Runtime.enable`.
 */
export async function setCdpStealth(enabled: boolean, deps: CdpStealthDeps = {}): Promise<void> {
  const env = deps.env ?? process.env
  if (!enabled) {
    Reflect.deleteProperty(env, CDP_STEALTH_ENV)
    return
  }
  const bundle = await (deps.readBundle ?? readInstalledBundle)()
  if (!bundle.includes(CDP_STEALTH_MARKER)) {
    throw new Error('cdpStealth is on, but the installed playwright-core is not the patched build (patches/playwright-core@*.patch); run pnpm install, or turn cdpStealth off')
  }
  env[CDP_STEALTH_ENV] = CDP_STEALTH_MODE
}
