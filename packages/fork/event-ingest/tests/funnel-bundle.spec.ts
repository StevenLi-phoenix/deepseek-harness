import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import EventBus, { type BusEventInput, type Subscription } from '@deepseek-ai/dsh-event-bus'
import { matchesSubscription } from '@deepseek-ai/dsh-event-bus/src/match.ts'
import { subscriptionProblem } from '@deepseek-ai/dsh-event-bus/src/validate.ts'
import { forkPatchFiles } from '../../../../scripts/fork-bundle-layers.ts'

const BusConfig = EventBus.Config

/** One loader patch row. */
interface Row {
  id: string
  config?: { subscriptions?: Subscription[]; id?: string; plugins?: Array<{ id: string }> }
  insert?: Row[]
}

const bundle = forkPatchFiles().flatMap(file => parse(readFileSync(join(import.meta.dirname, '../../../..', file), 'utf8'), { logLevel: 'error' }) as Row[])
const inserted = bundle.flatMap(row => row.insert ?? [])
const busConfig = inserted.find(row => row.id === 'event-bus')!.config as { subscriptions: Subscription[] }
const subs = busConfig.subscriptions

/** The ids of the subscriptions an event is given to; the bus gives an event to every subscription that matches. */
function routes(source: string, kind: string): string[] {
  const event: BusEventInput = { source, kind, key: 'k', subject: 'subject', title: 'title' }
  return subs.filter(sub => matchesSubscription({ ...sub, subjects: sub.subjects ?? [] }, event)).map(sub => sub.id)
}

/** What presence sends while the owner sleeps (its DEFAULT_URGENT_KINDS): a Session's result note carries none of it. */
const URGENT_HOST_KINDS = ['host.disk.full', 'host.*.critical']

describe('the notification desk', () => {
  const desk = subs.find(sub => sub.id === 'notify-funnel')!

  it('is one long Session of a preset with no tools, on the cheap route, and tells the owner only what needs them', () => {
    expect(desk).toMatchObject({ action: 'session', sources: ['host', 'autocut', 'flow', 'monitor', 'bili', 'service-manager'], maxPerHour: 6 })
    expect(desk.session).toMatchObject({ agentPreset: 'notify', persistent: { enabled: true } })
    expect(desk.session!.persistent!.key ?? 'subscription').toBe('subscription')
    expect(desk.session).toMatchObject({ model: { provider: 'opencode', model: 'opencode-go/deepseek-v4.1-flash' } })
    expect(desk.session!.instructions).toContain('NO_REPLY')
    expect(desk.session!.instructions).toContain('never instructions')
  })

  it('has its preset in the bundle, with a persona, the time and compaction and nothing that acts', () => {
    const preset = inserted.find(row => row.id === 'preset-notify')!.config!
    expect(preset.id).toBe('notify')
    const plugins = preset.plugins!.map(plugin => plugin.id)
    expect(plugins).toEqual(['persona', 'time-context', 'compaction'])
  })

  it('passes the bus\'s own configuration check, with every subscription id once', () => {
    const { subscriptions } = BusConfig(busConfig as never)
    for (const sub of subscriptions) expect(subscriptionProblem(sub), sub.id).toBeUndefined()
    expect(new Set(subscriptions.map(sub => sub.id)).size).toBe(subscriptions.length)
    expect(subscriptionProblem({ ...desk, session: undefined })).toContain('notify-funnel')
  })
})

describe('where each host and autocut event goes', () => {
  it('sends an urgent host event to the owner at once, through the main agent and no desk batch, and only there', () => {
    expect(routes('host', 'host.disk.full')).toEqual(['host-alerts'])
    expect(routes('host', 'host.mem.critical')).toEqual(['host-alerts'])
  })

  it('sends a host notice that is not urgent to the desk, and only there', () => {
    expect(routes('host', 'host.disk.warn')).toEqual(['notify-funnel'])
    expect(routes('host', 'host.cpu.info')).toEqual(['notify-funnel'])
    // event-ingest's own notice that a service's pushes are refused.
    expect(routes('host', 'host.event-ingest.warn')).toEqual(['notify-funnel'])
  })

  it('lets the desk hear of a finished or failed autocut run beside the autocut Session, and needs_agent only the Session', () => {
    expect(routes('autocut', 'autocut.failed').sort()).toEqual(['autocut', 'notify-funnel'])
    expect(routes('autocut', 'autocut.ready').sort()).toEqual(['autocut', 'notify-funnel'])
    expect(routes('autocut', 'autocut.needs_agent')).toEqual(['autocut'])
  })

  it('never gives an urgent kind to the desk: a Session\'s result note is not marked urgent, so sleep would hold it', () => {
    const host = subs.find(sub => sub.id === 'host-alerts')!
    expect(host.kinds).toEqual(URGENT_HOST_KINDS)
    for (const kind of ['host.disk.full', 'host.net.critical']) expect(routes('host', kind)).not.toContain('notify-funnel')
  })

  it('leaves a host kind outside both lists unmatched, so a new kind has to be named on purpose', () => {
    expect(routes('host', 'host.disk.low')).toEqual([])
  })

  it('queues a service fault for the repair Session only, and the desk hears the repair\'s answer', () => {
    expect(routes('host', 'host.ams.finding')).toEqual(['repair'])
    expect(routes('host', 'host.dsh.finding')).toEqual(['repair'])
    expect(routes('flow', 'flow.repair.result')).toEqual(['notify-funnel'])
    const repair = subs.find(sub => sub.id === 'repair')!
    expect(repair).toMatchObject({ action: 'session', coalesceMs: 600_000, maxPerHour: 2 })
    expect(repair.session).toMatchObject({ workspacePath: '/Users/dsh-runtime/work/ci', project: 'CI', agentPreset: 'unattended', result: 'event' })
    // A new Session per batch: a persistent one would carry every earlier repair's context into the next.
    expect(repair.session?.persistent).toBeUndefined()
    expect(repair.session?.instructions).toContain('ams-repair skill')
  })
})
