/**
 * Gmail tools for the owner's main agent, over `ctx.gmail`: the accounts, a search, a read, an attachment, a
 * draft, a send, and label changes. Received mail is wrapped as untrusted data, and the read tools count as
 * strangers' words for `turn-taint`, so a send after reading mail waits for the owner. The send gate itself lives in
 * `gmail`, which decides with the turn's facts this package reads from the Session log.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Gmail } from '@deepseek-ai/dsh-gmail'
import { assertTimeZone } from '@deepseek-ai/dsh-service-kit'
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
  /** Owner tools, job-address verification only, triage reads only, reads plus drafts, or those plus surfacing a thread to the owner. */
  mode?: 'full' | 'verification-only' | 'inbox-only' | 'inbox-draft' | 'inbox-triage'
  /** In `verification-only`, the job address whose mail `gmail_verification_code` reads; required there. */
  recipient?: string
}

/** Configuration schema. */
export const Config: z<Config> = z.object({
  timeZone: z.string().default('America/New_York').description('IANA zone dates are shown in.'),
  mode: z.union([z.const('full'), z.const('verification-only'), z.const('inbox-only'), z.const('inbox-draft'), z.const('inbox-triage')]).default('full')
    .description('Expose owner tools, job-address verification, inbox triage reads, triage reads plus unsent reply drafts, or those plus putting a thread back in the inbox, starring it, or labeling it.'),
  recipient: z.string().description('In verification-only mode, the job address whose mail gmail_verification_code reads; required there.'),
})

/**
 * @param recipient - the configured job address.
 * @returns it trimmed and lowercased.
 * @throws Error - when it is missing or not one plain address: the lookup would otherwise read the whole mailbox, codes of the
 * owner's own accounts included.
 */
function jobAddress(recipient: string | undefined): string {
  const address = recipient?.trim().toLowerCase() ?? ''
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/u.test(address)) {
    throw new Error('tool-gmail: verification-only mode needs recipient, the one job address whose mail it reads')
  }
  return address
}

/**
 * Register the Gmail tools once `ctx.gmail` is mounted.
 * @param ctx - the preset scope's context.
 * @param config - the time zone, the mode and, in verification-only mode, the job address.
 * @throws Error - when verification-only mode has no single job address to read.
 */
export function apply(ctx: Context, config: Config): void {
  assertTimeZone('tool-gmail: timeZone', config.timeZone)
  const recipient = config.mode === 'verification-only' ? jobAddress(config.recipient) : undefined
  ctx.inject(['gmail'], (scoped) => {
    const gmail: Gmail = scoped.gmail
    if (recipient !== undefined) {
      registerVerificationTools(scoped, gmail, recipient)
      return
    }
    const triage = config.mode === 'inbox-triage'
    const drafts = triage || config.mode === 'inbox-draft'
    const specs = gmailTools({ ctx: scoped, gmail, timeZone: config.timeZone, inboxOnly: drafts || config.mode === 'inbox-only', inboxDrafts: drafts, inboxTriage: triage })
    for (const spec of specs) registerTool(scoped, spec)
  })
}
