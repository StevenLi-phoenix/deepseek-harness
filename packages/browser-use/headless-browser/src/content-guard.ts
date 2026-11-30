/**
 * Screened reads and checked writes over `ctx.contentGuard`, a fork service this package does not import: the guard
 * is looked up on every call, so a guard that reloads is picked up, and a missing guard fails the read or the type.
 *
 * @module @deepseek-ai/dsh-headless-browser/content-guard
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Config } from './config.ts'
import type { PageScreen } from './read.ts'
import type { PageWriteCheck, SessionDeps } from './session.ts'

/** The slice of `ctx.contentGuard` screened reads and checked writes use; the guard is a fork service this package does not import. */
interface ScreenGuard {
  screen(text: string, options: { readonly origin: string }): Promise<
    | { readonly ok: true; readonly text: string; readonly removedSentences: readonly string[] }
    | { readonly ok: false; readonly publicReason: string }
  >
  checkWrite(text: string, options: { readonly purpose: string; readonly origin: string }): Promise<
    { readonly ok: true } | { readonly ok: false; readonly publicReason: string }
  >
}

/**
 * The read screen over `ctx.contentGuard`, looked up per read so a guard that reloads is picked up.
 * @param ctx - the plugin's context.
 * @returns a screen that rejects with a reason the model may read when the guard is missing or refuses the text.
 */
export function guardScreen(ctx: Context): PageScreen {
  return async (text, url) => {
    const guard = ctx.get('contentGuard') as ScreenGuard | undefined
    if (guard === undefined) throw new Error('The page text could not be screened, so it is held back: the content guard is not running.')
    const verdict = await guard.screen(text, { origin: url })
    if (!verdict.ok) throw new Error(verdict.publicReason)
    return { text: verdict.text, removed: verdict.removedSentences }
  }
}

/**
 * The write check over `ctx.contentGuard`, looked up per type so a guard that reloads is picked up.
 * @param ctx - the plugin's context.
 * @returns a check that rejects with a reason the model may read when the guard is missing or refuses the text.
 */
export function guardWriteCheck(ctx: Context): PageWriteCheck {
  return async (text, url) => {
    const guard = ctx.get('contentGuard') as ScreenGuard | undefined
    if (guard === undefined) throw new Error('The text could not be checked, so it was not typed: the content guard is not running.')
    const verdict = await guard.checkWrite(text, { purpose: 'browser_type', origin: url })
    if (!verdict.ok) throw new Error(verdict.publicReason)
  }
}

/**
 * The browser's screen and write check for the switches the config turns on.
 * @param ctx - the plugin's context.
 * @param config - the plugin's config; `screenReads` and `screenWrites` select the parts.
 * @returns the session dependencies to add; empty when both switches are off.
 */
export function guardDeps(ctx: Context, config: Pick<Config, 'screenReads' | 'screenWrites'>): Pick<SessionDeps, 'screen' | 'checkWrite'> {
  return {
    ...config.screenReads === true ? { screen: guardScreen(ctx) } : {},
    ...config.screenWrites === true ? { checkWrite: guardWriteCheck(ctx) } : {},
  }
}
