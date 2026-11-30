/**
 * Gmail tools for the owner's main agent, over `ctx.gmail`: the accounts, a search, a read, an attachment, a
 * draft, a send, and label changes. Received mail is wrapped as untrusted data, and the read tools count as
 * strangers' words for `turn-taint`, so a send after reading mail waits for the owner. The send gate itself lives in
 * `gmail`, which decides with the turn's facts this package reads from the Session log.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Gmail } from '@deepseek-ai/dsh-gmail'
import z from '@deepseek-ai/schemastery'
import { gmailTools, registerTool } from './tools.ts'
import { registerVerificationTools } from './verification.ts'

export { ToolProblem, type ToolDeps } from './tools.ts'

/** Plugin name. */
export const name = 'tool-gmail'

/** Mounted inside an agent preset's scope, like other tool plugins. */
export const inject = ['tools']

/** Plugin configuration. */
export interface Config {
  /** IANA zone dates are shown in. */
  timeZone: string
  /** Owner tools, live-tab verification only, mail triage reads only, or triage reads plus reply drafts. */
  mode?: 'full' | 'verification-only' | 'inbox-only' | 'inbox-draft'
}

/** Configuration schema. */
export const Config: z<Config> = z.object({
  timeZone: z.string().default('America/New_York').description('IANA zone dates are shown in.'),
  mode: z.union([z.const('full'), z.const('verification-only'), z.const('inbox-only'), z.const('inbox-draft')]).default('full')
    .description('Expose owner tools, live-tab verification, inbox triage reads, or triage reads plus unsent reply drafts.'),
})

/**
 * Register the Gmail tools once `ctx.gmail` is mounted.
 * @param ctx - the preset scope's context.
 * @param config - the time zone.
 */
export function apply(ctx: Context, config: Config): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: config.timeZone })
  } catch {
    // RangeError: an unknown zone is a configuration error, reported at load.
    throw new Error(`tool-gmail: timeZone "${config.timeZone}" is not a valid IANA time zone`)
  }
  ctx.inject(['gmail'], (scoped) => {
    const gmail: Gmail = scoped.gmail
    if (config.mode === 'verification-only') {
      registerVerificationTools(scoped, gmail)
      return
    }
    const inbox = config.mode === 'inbox-only' || config.mode === 'inbox-draft'
    const specs = gmailTools({ ctx: scoped, gmail, timeZone: config.timeZone, inboxOnly: inbox, inboxDrafts: config.mode === 'inbox-draft' })
    for (const spec of specs) registerTool(scoped, spec)
  })
}
