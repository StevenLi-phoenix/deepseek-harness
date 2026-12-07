/** The job-apply preset can read codes from the active site's sender domain, never messages. */
import { domainToASCII } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { Gmail, VerificationProof } from '@deepseek-ai/dsh-gmail'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Structural consumer of the preset-scoped browser service; the Gmail plugin does not depend on the browser package. */
interface JobApplyBrowser {
  currentHost(sessionId: string, signal?: AbortSignal): Promise<string | null>
  /** Link hostnames of the caller's current job page. */
  linkedHosts?(sessionId: string, signal?: AbortSignal): Promise<readonly string[]>
  /** Hostnames of the pages the caller's current job page embeds. */
  frameHosts?(sessionId: string, signal?: AbortSignal): Promise<readonly string[]>
  registrableDomain(host: string): string | null
}

const ATS_ALIASES: readonly (readonly string[])[] = [
  // Workday sends one-time codes from otp.workday.com and account verification links from <tenant>@myworkday.com.
  ['workday.com', 'myworkday.com', 'myworkdayjobs.com'],
  // Greenhouse's documented US and EU sender subdomains share this registrable domain.
  ['greenhouse.io', 'greenhouse-mail.io'],
]

/**
 * Enterprise ATS sites whose tenants mail candidates from the employer's own domain: Tenet's Oracle Cloud HCM page at
 * eodr.fa.us2.oraclecloud.com sent its code from tenethealth.com (2026-11-27). There the sender may be a domain the
 * caller's open pages on that host link to: the posting page links www.tenethealth.com, the application step does not.
 * Salesforce Sites hosts (my.salesforce-sites.com, my.site.com, force.com) are the same: Sage's fRecruit form at
 * sagehr.my.salesforce-sites.com mails from careers@careers.sage.com and links www.sage.com.
 */
const EMPLOYER_MAIL_ATS = new Set(['oraclecloud.com', 'taleo.net', 'salesforce-sites.com', 'site.com', 'force.com'])

/**
 * ATS vendors that run a careers site on the employer's own domain and mail candidates from the vendor's: Qualcomm's
 * Eightfold site at careers.qualcomm.com sent its account code from confirm@eightfold.ai (2026-11-27) and links
 * "Powered by eightfold.ai" in its footer. Such a sender is accepted when an open page of that site links to it.
 */
const VENDOR_MAIL_ATS = new Set(['eightfold.ai'])

/**
 * ATS vendors whose application form an employer embeds in its own careers page: Esri's posting at www.esri.com embeds
 * Greenhouse's job_app form, and Greenhouse mailed its security code from us.greenhouse-mail.io (2026-11-28). Such a
 * vendor's sender is accepted while the caller's current page embeds a frame on one of that vendor's domains.
 */
const EMBEDDED_ATS = new Set(['greenhouse.io', 'greenhouse-mail.io'])

/**
 * Exact sender addresses an enterprise ATS tenant mails candidates from on a shared mail domain that no page may vouch
 * for: Goldman Sachs' Oracle Recruiting site at hdpc.fa.us2.oraclecloud.com sent its "Confirm Your Identity" code from
 * gsrecruiting@oracle.com (2026-11-28; every Goldman mail since 2026-08 came from that address). oracle.com also mails
 * Oracle's own account codes, so the pin names one address on one tenant host, never the domain.
 */
const TENANT_SENDERS: ReadonlyMap<string, readonly string[]> = new Map([
  ['hdpc.fa.us2.oraclecloud.com', ['gsrecruiting@oracle.com']],
  // First Solar's Oracle site mails "Confirm your identity" from no-reply@firstsolar.com, and neither its posting nor its
  // application step links firstsolar.com, so the employer-domain lookup was refused (2026-12-06, both Data Science rows).
  ['fa-esbv-saasfaprod1.fa.ocs.oraclecloud.com', ['no-reply@firstsolar.com']],
])

/**
 * Exact sender hosts a careers site's vendor mails candidates from, each candidate from an address of its own, on a domain no
 * page of the site vouches for: Waymo's Clinch Talent site at careers.withwaymo.com sent its identity code from
 * user-<id>@waymo.mail.clinchtalent.com (2026-11-28 14:28 ET), and the worker's lookups for greenhouse.io and withwaymo.com
 * found nothing. The pin names one mail host on one careers host, never the vendor's whole domain.
 */
const TENANT_SENDER_HOSTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['careers.withwaymo.com', ['waymo.mail.clinchtalent.com']],
  // Amazon's candidate sign-in at atozpublic.idprism-auth.amazon.com (reached from passport.amazon.jobs) mailed its A to Z
  // code from noreply@portal-na.idprism-auth.amazon.dev (2026-12-02 13:12 ET); lookups for amazon.com found nothing all day.
  ['atozpublic.idprism-auth.amazon.com', ['portal-na.idprism-auth.amazon.dev']],
  ['passport.amazon.jobs', ['portal-na.idprism-auth.amazon.dev']],
])

/**
 * Oracle Cloud HCM mails a tenant's identity codes from addresses that start with the tenant's code and `.fa.sender`, on
 * Oracle's shared workflow mail hosts: NOV's site egay.fa.us6.oraclecloud.com from
 * egay.fa.sender@workflow.email.us-ashburn-1.ocs.oraclecloud.com, Legrand's etgw tenant from
 * etgw.fa.sender.cnstag.1818504615@workflow.mail.us2.cloud.oracle.com (2026-12-05). The workers asked for nov.com (nothing)
 * and oracle.com (refused), and First Solar's fa-esbv-saasfaprod1.fa.ocs.oraclecloud.com stayed blocked the same way
 * (2026-12-06). Mail on these two domains counts for the live tenant only when its local part starts with that prefix: an
 * oraclecloud.com lookup without it read every tenant's mail, and Pella's took another tenant's code (2026-12-06).
 */
const ORACLE_TENANT_MAIL = new Set(['oracle.com', 'oraclecloud.com'])

/**
 * @param live - the caller's live host.
 * @returns the Oracle Cloud HCM tenant code the host names (egay for egay.fa.us6.oraclecloud.com, esbv for
 * fa-esbv-saasfaprod1.fa.ocs.oraclecloud.com), if it is such a host.
 */
function oracleTenant(live: string): string | undefined {
  return /^([a-z0-9]{4})\.fa\.[a-z0-9-]+\.oraclecloud\.com$/u.exec(live)?.[1]
    ?? /^fa-([a-z0-9]{4})-[a-z0-9-]+\.fa\.ocs\.oraclecloud\.com$/u.exec(live)?.[1]
}

/**
 * Multi-tenant ATS domains whose first host label names the employer (priceline.wd1.myworkdayjobs.com). Workday mails
 * every tenant from the same domains, so a link on another tenant's host belongs to another employer's account: Bracco's
 * account link answered the Priceline worker's lookup (2026-11-28).
 */
const TENANT_LABEL_DOMAINS = new Set(['myworkdayjobs.com'])

/**
 * Forwarders the owner's job address relays through, by envelope domain, with the authserv-id of their own verdict.
 * cv@lishuyu.app reaches the NYU mailbox through Cloudflare Email Routing and then NYU's Proofpoint gateway, which can alter
 * a message it flags and so break every DKIM signature: Gmail saw all four of Draper's Workday account email neutral and
 * filed it as spam (2026-11-28). Gmail's SPF pass for the routing envelope (cfbounces+…@lishuyu.app) shows Cloudflare
 * relayed it, and Cloudflare's own stamp, the topmost under mx.cloudflare.net, authenticated the sender before the gateway.
 */
const FORWARDERS: ReadonlyMap<string, string> = new Map([['lishuyu.app', 'mx.cloudflare.net']])

/** Longest employer name taken; a longer one is ignored, which weighs every candidate as before. */
const MAX_EMPLOYER_CHARS = 120

/** What a worker does when another proof from the sender competes with the newest one. */
const AMBIGUOUS_HINT = 'Another code or link from this sender arrived in the window, so this one may be for another application. '
  + 'Call again with employer set to the employer\'s name as the application page shows it, and lookback_minutes covering only '
  + 'your own request; if it is still ambiguous, do not type it.'
const NAMED_AMBIGUOUS_HINT = 'Two different codes or links that name this employer arrived in the window. Call again with '
  + 'lookback_minutes covering only your latest request (1 or 2); if it is still ambiguous, do not type it.'

/** At most this many refused link hosts are logged when no proof was found. */
const LOGGED_HOSTS = 10

/** Account platforms an ATS page never vouches for, so a hostile tenant cannot relay their sign-in codes. */
const UNVOUCHED_DOMAINS = new Set([
  'linkedin.com', 'joinhandshake.com', 'indeed.com', 'glassdoor.com', 'amazon.com', 'amazon.dev', 'facebook.com', 'meta.com',
  'instagram.com', 'x.com', 'twitter.com', 'okta.com', 'auth0.com', 'duosecurity.com', 'dropbox.com', 'slack.com', 'zoom.us',
  'workday.com', 'myworkday.com', 'myworkdayjobs.com', 'greenhouse.io', 'lever.co', 'ashbyhq.com', 'icims.com',
  'salesforce.com', 'salesforce-sites.com', 'site.com', 'force.com', 'oracle.com', 'oraclecloud.com', 'taleo.net',
])

// This is a finite private-service denylist, not a classification of every bank or identity provider.
const SENSITIVE_DOMAINS = new Set([
  'google.com', 'gmail.com', 'googlemail.com', 'github.com', 'apple.com', 'icloud.com', 'me.com',
  'microsoft.com', 'live.com', 'outlook.com', 'hotmail.com', 'office.com', 'microsoftonline.com',
  'nyu.edu', 'lishuyu.app', 'claude.ai', 'anthropic.com', 'chatgpt.com', 'openai.com',
  'paypal.com', 'venmo.com', 'stripe.com', 'cash.app', 'plaid.com', 'chase.com', 'bankofamerica.com',
  'wellsfargo.com', 'citi.com', 'citibank.com', 'capitalone.com', 'americanexpress.com', 'discover.com',
  'usbank.com', 'td.com', 'pnc.com', 'fidelity.com', 'schwab.com', 'vanguard.com', 'robinhood.com',
])

const MINUTE_MS = 60_000
const DEFAULT_LOOKBACK_MINUTES = 30
const MAX_LOOKBACK_MINUTES = 24 * 60
const NO_CODE = { found: false, code: null, link: null, from_domain: null, received_at: null, ambiguous: false } as const

/** Normalize only a DNS hostname, never a URL, userinfo, or an IP literal. */
function normalizeHost(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const candidate = value.trim().toLowerCase().replace(/\.$/u, '')
  if (!/^[\p{L}\p{N}\p{M}.-]+$/u.test(candidate)) return null
  const host = domainToASCII(candidate)
  if (host.length > 253 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u.test(host)) return null
  if (!/[a-z]/u.test(host.slice(host.lastIndexOf('.') + 1))) return null
  return host
}

function sensitive(host: unknown): boolean {
  let suffix = normalizeHost(host)
  while (suffix !== null && suffix.includes('.')) {
    if (SENSITIVE_DOMAINS.has(suffix)) return true
    suffix = suffix.slice(suffix.indexOf('.') + 1)
  }
  return false
}

function sameSite(site: string, sender: string): boolean {
  return site === sender || ATS_ALIASES.some(domains => domains.includes(site) && domains.includes(sender))
}

/**
 * Gmail matches the sender's exact registrable domain, and a vendor mails from several: Piper Sandler's Workday account
 * code came from otp.workday.com while the worker asked for myworkday.com (2026-11-27).
 * @param sender - the approved sender's registrable domain.
 * @returns the sender first, then the other domains of its pinned alias group.
 */
function senderDomains(sender: string): readonly string[] {
  const group = ATS_ALIASES.find(domains => domains.includes(sender))
  return group === undefined ? [sender] : [sender, ...group.filter(domain => domain !== sender)]
}

async function liveHost(browser: JobApplyBrowser | undefined, sessionId: string | undefined, signal: AbortSignal): Promise<string | null> {
  if (browser === undefined || sessionId === undefined || signal.aborted) return null
  try {
    const host = await browser.currentHost(sessionId, signal)
    signal.throwIfAborted()
    return normalizeHost(host)
  } catch {
    // The runner may have lost or disposed the browser; no browser errors leave the boundary.
    return null
  }
}

/**
 * @param browser - the preset's browser bridge.
 * @param sessionId - the trusted calling Session.
 * @param site - the registrable domain of the caller's tab.
 * @param sender - the requested sender's registrable domain.
 * @param signal - cancellation of the request.
 * @returns whether a page the caller has open on an enterprise ATS, or on a site an ATS vendor runs, links to the sender's domain.
 */
async function vouchedEmployer(
  browser: JobApplyBrowser, sessionId: string, site: string, sender: string, signal: AbortSignal,
): Promise<boolean> {
  if (!vouchingSite(browser, site, sender) || signal.aborted) return false
  try {
    const hosts = await browser.linkedHosts(sessionId, signal)
    return hosts.some((host) => {
      const linked = registrable(browser, host)
      return linked === sender || (linked !== null && mailVariant(linked, sender))
    })
  } catch {
    // A page that cannot be read vouches for nothing.
    return false
  }
}

/**
 * @param browser - the preset's browser bridge.
 * @param site - the registrable domain of the caller's tab.
 * @param sender - the requested sender's registrable domain.
 * @returns whether an open page of that site could vouch for that sender, which needs a bridge that reads page links.
 */
function vouchingSite(browser: JobApplyBrowser, site: string, sender: string): browser is JobApplyBrowser & Required<Pick<JobApplyBrowser, 'linkedHosts'>> {
  return (EMPLOYER_MAIL_ATS.has(site) || VENDOR_MAIL_ATS.has(sender)) && !UNVOUCHED_DOMAINS.has(sender) && browser.linkedHosts !== undefined
}

/**
 * @param browser - the preset's browser bridge.
 * @param sessionId - the trusted calling Session.
 * @param sender - the requested sender's registrable domain.
 * @param signal - cancellation of the request.
 * @returns the host of the frame on the sender's ATS that the caller's current page embeds, or null.
 */
async function embeddingFrame(browser: JobApplyBrowser, sessionId: string, sender: string, signal: AbortSignal): Promise<string | null> {
  if (!EMBEDDED_ATS.has(sender) || browser.frameHosts === undefined || signal.aborted) return null
  try {
    const hosts = await browser.frameHosts(sessionId, signal)
    return hosts.map(normalizeHost).find((host): host is string => {
      const domain = registrable(browser, host)
      return host !== null && domain !== null && sameSite(domain, sender)
    }) ?? null
  } catch {
    // A page whose frames cannot be listed embeds nothing.
    return null
  }
}

/**
 * @param browser - the preset's browser bridge.
 * @param live - the caller's live host.
 * @param host - a link's host.
 * @returns whether the link is on another employer's tenant of the live host's multi-tenant ATS.
 */
function otherTenant(browser: JobApplyBrowser, live: string, host: string): boolean {
  const domain = registrable(browser, host)
  if (domain === null || !TENANT_LABEL_DOMAINS.has(domain) || registrable(browser, live) !== domain) return false
  return normalizeHost(host)?.split('.')[0] !== live.split('.')[0]
}

/**
 * @param browser - the preset's browser bridge.
 * @param live - the caller's live host.
 * @param sender - the requested sender's registrable domain.
 * @returns the exact address pinned to that tenant host within the sender's domain, if any.
 */
function pinnedSender(browser: JobApplyBrowser, live: string, sender: string): string | undefined {
  return TENANT_SENDERS.get(live)?.find(address => registrable(browser, address.slice(address.lastIndexOf('@') + 1)) === sender)
}

/**
 * @param browser - the preset's browser bridge.
 * @param live - the caller's live host.
 * @param sender - the requested sender's registrable domain.
 * @returns the exact mail host pinned to that careers host within the sender's domain, if any.
 */
function pinnedHost(browser: JobApplyBrowser, live: string, sender: string): string | undefined {
  return TENANT_SENDER_HOSTS.get(live)?.find(host => registrable(browser, host) === sender)
}

// Suffixes an employer adds to its name for a recruiting mail domain (transunionapps.com).
const TENANT_MAIL_SUFFIXES = ['', 'apps', 'careers', 'jobs', 'hr', 'recruiting', 'talent'] as const

/**
 * Nabors' Oracle Cloud HCM site mailed its identity code from no-reply@naborscloud.com (2026-12-03 08:50 ET) while its pages
 * link nabors.com, and the worker's oraclecloud.com lookup found nothing.
 * @param linked - the registrable domain a page of the site links to.
 * @param sender - the requested sender's registrable domain.
 * @returns whether the sender is that employer domain with a recruiting or cloud suffix on its first label, same public suffix.
 */
function mailVariant(linked: string, sender: string): boolean {
  if (UNVOUCHED_DOMAINS.has(linked)) return false
  const dot = linked.indexOf('.')
  if (dot < 3) return false
  const label = linked.slice(0, dot)
  const rest = linked.slice(dot)
  return sender.endsWith(rest) && [...TENANT_MAIL_SUFFIXES, 'cloud', 'mail'].some(suffix => suffix !== '' && sender === `${label}${suffix}${rest}`)
}

/** What a worker does when a lookup on an Oracle, Taleo or Salesforce host's own domain found nothing. */
const EMPLOYER_MAIL_HINT = 'This ATS mails candidates from the employer\'s own domain, not its own: call again with sender_domain set to the '
  + 'employer\'s domain or its recruiting variant as the sender shows it (nabors.com mails from naborscloud.com), keeping the job\'s '
  + 'posting page open in a second tab, and do not request another code.'

/**
 * A Workday tenant may mail from the employer's own domain, named as the tenant is: Colliers' account email for
 * colliers.wd3.myworkdayjobs.com came from myworkday@colliers.com (2026-11-30), and the worker's colliers.com lookup was
 * refused as another site. TransUnion's tenant mails from workday@transunionapps.com, the tenant name plus a fixed
 * recruiting suffix. Mail it admits may link only to that tenant host.
 * @param browser - the preset's browser bridge.
 * @param live - the caller's live host.
 * @param sender - the requested sender's registrable domain.
 * @returns whether the sender is the employer domain the tenant host names.
 */
function tenantDomain(browser: JobApplyBrowser, live: string, sender: string): boolean {
  const site = registrable(browser, live)
  if (site === null || !TENANT_LABEL_DOMAINS.has(site) || UNVOUCHED_DOMAINS.has(sender)) return false
  const tenant = live.split('.')[0]
  const label = sender.split('.')[0]
  return tenant !== undefined && tenant.length >= 3 && label !== undefined
    && TENANT_MAIL_SUFFIXES.some(suffix => label === `${tenant}${suffix}`)
}

/**
 * @param browser - the preset's browser bridge.
 * @param live - the caller's live host.
 * @returns a hint naming the sender domains pinned to that host, for a lookup that asked for another domain.
 */
function pinHint(browser: JobApplyBrowser, live: string): { hint: string } | Record<string, never> {
  const pins = [...TENANT_SENDERS.get(live) ?? [], ...TENANT_SENDER_HOSTS.get(live) ?? []]
  const tenant = oracleTenant(live)
  if (pins.length === 0 && tenant !== undefined) {
    return { hint: `Oracle Cloud HCM mails this tenant's codes from ${tenant}.fa.sender@ on oracle.com or oraclecloud.com, or from `
      + 'the employer\'s own domain: call again with sender_domain oracle.com, then oraclecloud.com, then the employer\'s domain, '
      + 'keeping the job\'s posting page open in a second tab, and do not request another code.' }
  }
  if (pins.length === 0) return {}
  const domains = [...new Set(pins.map(pin => registrable(browser, pin.slice(pin.lastIndexOf('@') + 1))))].filter((domain): domain is string => domain !== null)
  return { hint: `This site mails its codes from ${pins.join(', ')}: call again with sender_domain ${domains.join(' or ')}.` }
}

/** What a worker does when the application step of an Oracle, Taleo or Eightfold site links nowhere. */
const NO_TAB_HINT = 'This Session has no job application tab open on a public site, so no sender can be checked. Open the application page '
  + '(the sign-in or activation step) with headless_browser_open in this Session, then ask again with the same sender_domain.'
const VOUCH_HINT = 'No page of this site open in your tabs links to that sender domain. Open the job\'s posting page on '
  + 'this same site in a second tab with headless_browser_open (it links to the employer\'s own website and its ATS vendor), keep the '
  + 'application tab open, then call gmail_verification_code again without requesting another code.'

function registrable(browser: JobApplyBrowser, value: unknown): string | null {
  const host = normalizeHost(value)
  if (host === null) return null
  try {
    return normalizeHost(browser.registrableDomain(host))
  } catch {
    // A failing suffix lookup cannot authorize a mailbox read.
    return null
  }
}

/**
 * Register the verification-only tool set in the preset tool registry.
 * @param ctx - the preset's scope, which can see its own browser bridge.
 * @param gmail - the Gmail service.
 */
/**
 * Across alias domains the newest proof wins, except that a proof from mail naming the employer outranks one from mail that
 * does not, and a link on the live host outranks a link elsewhere: Workday mails each tenant's account verification from its
 * alias domains, so a newer link may belong to another employer's tenant.
 */
function outranks(found: VerificationProof, answer: VerificationProof, live: string): boolean {
  if (found.named !== undefined && answer.named !== undefined && found.named !== answer.named) return found.named
  if (found.link !== null && answer.link !== null) {
    // The reader returns parsed absolute URLs' hrefs.
    const foundLive = new URL(found.link).hostname === live
    if (foundLive !== (new URL(answer.link).hostname === live)) return foundLive
  }
  return found.receivedAt > answer.receivedAt
}

/**
 * Register the Gmail verification tools.
 * @param ctx - the context whose tool registry receives them.
 * @param gmail - the Gmail reader the tools search with.
 */
export function registerVerificationTools(ctx: Context, gmail: Gmail): void {
  ctx.tools.register(defineTool({
    name: 'gmail_accounts',
    description: 'List connected Gmail account ids and email addresses for gmail_verification_code.',
    parameters: {},
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute() {
      return Promise.resolve({ accounts: gmail.accounts().map(({ id, email }) => ({ id, email })) })
    },
    presentCall: () => ({ card: 'generic', title: 'Gmail accounts', kind: 'read' }),
  }))
  ctx.tools.register(defineTool({
    name: 'gmail_verification_code',
    description: 'Find a recent sign-in or verification code (4–8 digits, 6–8 capital letters and digits, or the one 5–8 character token of letters and digits near the word code under a verification subject), or a verification or password reset link if there is no code, for the active job application tab. The sender domain must belong to that live site or a pinned ATS-owned alias; for Workday or Greenhouse every alias domain is searched (a link for another Workday tenant is never returned; a tenant may also mail from the employer domain it is named for, colliers.wd3.myworkdayjobs.com from colliers.com, or that name plus apps, careers, jobs, hr, recruiting or talent, transunion.wd5 from transunionapps.com), mail Gmail filed as spam counts only when Gmail, or the mail forwarder Gmail saw relay it, authenticated its sender (DKIM or DMARC pass), and a Greenhouse form embedded in the employer page counts as live; a few Oracle tenants mail from one pinned address (Goldman Sachs: ask for oracle.com; First Solar: ask for firstsolar.com), and any Oracle Cloud HCM tenant may mail from <tenant>.fa.sender addresses on oracle.com or oraclecloud.com (ask for oracle.com, then oraclecloud.com), the Waymo careers site mails from waymo.mail.clinchtalent.com (ask for clinchtalent.com), and Amazon\'s A to Z sign-in mails from portal-na.idprism-auth.amazon.dev (ask for amazon.dev); on Oracle Cloud HCM, Taleo or a Salesforce Site it may also be the employer domain that one of your open pages on that host links to, or that domain\'s name plus cloud, mail, apps, careers, jobs, hr, recruiting or talent (nabors.com mails from naborscloud.com), and on a careers site Eightfold runs it may be eightfold.ai when an open page there links to it (open the posting page in a second tab if the application step links nowhere). Sensitive sender domains are refused. Pass employer, the employer name as the application page shows it, so a code another employer sent through the same ATS (every Greenhouse employer mails from greenhouse-mail.io) does not make the answer ambiguous. Only the code or link, sender domain, receipt time and ambiguity flag are returned, with a hint when ambiguous; never type an ambiguous code. Do not share the code or link; use them only to complete verification on the matching job application site.',
    parameters: {
      account: { type: 'string', required: true, description: 'Account id from gmail_accounts.' },
      sender_domain: { type: 'string', required: true, description: 'Expected sender domain, not a URL or email address.' },
      lookback_minutes: { type: 'integer', description: 'Look back 30 minutes by default; clamped to 1–1440 minutes.' },
      employer: { type: 'string', description: 'The employer whose application asked for the code, as its page names it (AppLovin). Mail that names it is weighed first.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(input, exec) {
      const sessionId = exec.agent?.session.id
      const browser = ctx.get('jobApplyBrowser') as JobApplyBrowser | undefined
      const mismatch = () => {
        ctx.logger.warn('tool-gmail: gmail_verification_code domain_mismatch')
        return { ...NO_CODE, error: 'domain_mismatch' }
      }
      const before = await liveHost(browser, sessionId, exec.signal)
      if (browser === undefined || sessionId === undefined || before === null) {
        // TransUnion's retries failed here with no open application tab and read it as a sender problem.
        ctx.logger.warn('tool-gmail: gmail_verification_code domain_mismatch: no live job application tab in this Session')
        return { ...NO_CODE, error: 'domain_mismatch', hint: NO_TAB_HINT }
      }
      const site = registrable(browser, before)
      const sender = registrable(browser, input.sender_domain)
      if (site === null || sender === null) return mismatch()
      const ownSite = sameSite(site, sender)
      const frame = ownSite ? null : await embeddingFrame(browser, sessionId, sender, exec.signal)
      const pinned = ownSite || frame !== null ? undefined : pinnedSender(browser, before, sender)
      const pinnedMail = ownSite || frame !== null || pinned !== undefined ? undefined : pinnedHost(browser, before, sender)
      const tenant = oracleTenant(before)
      // On the tenant's own oraclecloud.com too: Pella's lookup there returned another tenant's code, which Pella refused (2026-12-06).
      const localPrefix = frame === null && pinned === undefined && pinnedMail === undefined && tenant !== undefined
        && ORACLE_TENANT_MAIL.has(sender) ? `${tenant}.fa.sender` : undefined
      const unpinned = !ownSite && frame === null && pinned === undefined && pinnedMail === undefined && localPrefix === undefined
      const tenantMail = unpinned && tenantDomain(browser, before, sender)
      const admitted = ownSite || frame !== null || pinned !== undefined || pinnedMail !== undefined || localPrefix !== undefined
        || tenantMail
      const vouched = !admitted && await vouchedEmployer(browser, sessionId, site, sender, exec.signal)
      if (!admitted && !vouched) {
        if (!vouchingSite(browser, site, sender)) return { ...mismatch(), ...pinHint(browser, before) }
        ctx.logger.warn('tool-gmail: gmail_verification_code domain_mismatch: no open %s page links to %s', before, sender)
        const oracle = tenant === undefined ? undefined : pinHint(browser, before).hint
        return { ...NO_CODE, error: 'domain_mismatch', hint: oracle === undefined ? VOUCH_HINT : `${VOUCH_HINT} ${oracle}` }
      }
      if (sensitive(before) || sensitive(site) || sensitive(input.sender_domain) || sensitive(sender) || sensitive(frame)) {
        ctx.logger.warn('tool-gmail: gmail_verification_code sensitive_sender')
        return { ...NO_CODE, error: 'sensitive_sender' }
      }

      if (vouched) ctx.logger.info('tool-gmail: gmail_verification_code sender %s vouched by the %s page', sender, site)
      if (pinned !== undefined) ctx.logger.info('tool-gmail: gmail_verification_code sender %s pinned to the %s tenant', pinned, before)
      if (pinnedMail !== undefined) ctx.logger.info('tool-gmail: gmail_verification_code sender host %s pinned to the %s site', pinnedMail, before)
      if (tenantMail) ctx.logger.info('tool-gmail: gmail_verification_code sender %s named by the %s tenant', sender, before)
      if (localPrefix !== undefined) ctx.logger.info('tool-gmail: gmail_verification_code sender %s@ on %s for the %s tenant', localPrefix, sender, before)
      if (frame !== null) ctx.logger.info('tool-gmail: gmail_verification_code sender %s for the %s form the %s page embeds', sender, frame, site)

      // Strict-schema providers fill an unused integer with 0, which means "not set", not "the last minute".
      const requested = input.lookback_minutes
      const since = Number.isSafeInteger(requested) && requested !== undefined && requested !== 0
        ? Math.min(MAX_LOOKBACK_MINUTES, Math.max(1, requested))
        : DEFAULT_LOOKBACK_MINUTES
      // Strict-schema providers fill an unused string with "", which means "not set" as well.
      const named = input.employer?.trim() ?? ''
      const employer = named === '' || named.length > MAX_EMPLOYER_CHARS || /\p{Cc}/u.test(named) ? undefined : named
      if (named !== '' && employer === undefined) ctx.logger.warn('tool-gmail: gmail_verification_code ignored an employer name that is not one short line')
      const now = Date.now()
      const live = frame ?? before
      let answer: VerificationProof | null = null
      let foreign = 0
      const refused = new Set<string>()
      let current = sender
      const allowsLinkHost = (host: string): boolean => {
        const linkDomain = registrable(browser, host)
        // Mail vouched for by a page may link back to that page's site; a pinned tenant's mail only to that tenant.
        if (linkDomain === null || sensitive(host) || sensitive(linkDomain)) return false
        const tenantBound = pinned !== undefined || pinnedMail !== undefined || localPrefix !== undefined || tenantMail
        if (tenantBound) return normalizeHost(host) === before
        if (otherTenant(browser, live, host)) {
          foreign += 1
          return false
        }
        return sameSite(sender, linkDomain) || vouched && linkDomain === site
      }
      try {
        // Each alias domain is its own Gmail search; the newest proof across them wins.
        for (const domain of senderDomains(sender)) {
          if (exec.signal.aborted) break
          current = domain
          const found = await gmail.verificationCode(input.account.trim(), {
            domain,
            ...pinned === undefined ? {} : { address: pinned },
            ...pinnedMail === undefined ? {} : { senderHost: pinnedMail },
            ...localPrefix === undefined ? {} : { localPrefix },
            domainOf: host => sensitive(host) ? null : registrable(browser, host),
            allowsLinkHost: (host) => {
              const allowed = allowsLinkHost(host)
              if (!allowed) refused.add(host)
              return allowed
            },
            liveHost: live,
            forwarders: FORWARDERS,
            ...employer === undefined ? {} : {
              employer,
              onEmployer: (count: number, candidates: number) => {
                ctx.logger.info('tool-gmail: gmail_verification_code %d of %d %s candidates name the employer', count, candidates, domain)
              },
            },
            onNoCode: (shape) => {
              ctx.logger.warn('tool-gmail: gmail_verification_code found no code in a worded %s message: %s', domain, shape)
            },
            onNarrow: (minutes) => {
              ctx.logger.warn('tool-gmail: gmail_verification_code narrowed the %s lookback to %d minutes: too many candidates', domain, minutes)
            },
            onSpam: (authenticated, verdict) => {
              if (authenticated) ctx.logger.info('tool-gmail: gmail_verification_code reads a %s spam message Gmail authenticated: %s', domain, verdict)
              else ctx.logger.warn('tool-gmail: gmail_verification_code skipped a %s spam message Gmail did not authenticate: %s', domain, verdict)
            },
            after: now - since * MINUTE_MS,
            before: now,
            signal: exec.signal,
          })
          // The reader returns a parsed absolute URL's href.
          if (found !== null && found.link !== null && otherTenant(browser, live, new URL(found.link).hostname)) {
            foreign += 1
            continue
          }
          if (found !== null && (answer === null || outranks(found, answer, live))) answer = found
        }
      } catch {
        // API diagnostics may contain message ids or caller data. Only emit the stable failure key.
        if (await liveHost(browser, sessionId, exec.signal) !== before) return mismatch()
        ctx.logger.warn('tool-gmail: gmail_verification_code lookup_failed on %s', current)
        return { ...NO_CODE, error: 'lookup_failed' }
      }
      if (foreign > 0) ctx.logger.warn('tool-gmail: gmail_verification_code dropped a link for another tenant of %s', site)
      if (answer === null && refused.size > 0) {
        // Host names only: a gateway that rewrites links (urldefense.com) would otherwise leave no trace of why nothing matched.
        ctx.logger.warn('tool-gmail: gmail_verification_code found no proof; link hosts it does not take: %s', [...refused].slice(0, LOGGED_HOSTS).join(' '))
      }
      // Compare the whole host, including the ATS tenant, rather than comparing only registrable domains.
      if (await liveHost(browser, sessionId, exec.signal) !== before) return mismatch()
      // A lookup that found nothing on a site with a pinned sender names that sender, unless it already asked for it.
      const pins = (TENANT_SENDERS.get(before)?.length ?? 0) + (TENANT_SENDER_HOSTS.get(before)?.length ?? 0)
      if (answer === null && ownSite && EMPLOYER_MAIL_ATS.has(site) && pins === 0) {
        ctx.logger.info('tool-gmail: gmail_verification_code found nothing from %s itself; pointed the worker at the employer domain', site)
        // An Oracle tenant's hint names its oracle.com sender prefix as well as the employer's own domain.
        const tenantHint = pinHint(browser, before)
        return { ...NO_CODE, hint: 'hint' in tenantHint ? tenantHint.hint : EMPLOYER_MAIL_HINT }
      }
      if (answer === null) return { ...NO_CODE, ...pinned === undefined && pinnedMail === undefined ? pinHint(browser, before) : {} }
      if (answer.ambiguous) ctx.logger.warn('tool-gmail: gmail_verification_code answered ambiguous on %s%s', answer.domain, employer === undefined ? ' without an employer' : '')
      return {
        found: true, code: answer.code, link: answer.link, from_domain: answer.domain,
        received_at: new Date(answer.receivedAt).toISOString(), ambiguous: answer.ambiguous,
        ...answer.ambiguous ? { hint: employer === undefined ? AMBIGUOUS_HINT : NAMED_AMBIGUOUS_HINT } : {},
      }
    },
    presentCall: () => ({ card: 'generic', title: 'Gmail verification code', kind: 'read' }),
  }))
}
