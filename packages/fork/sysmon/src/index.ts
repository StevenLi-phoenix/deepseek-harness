/**
 * System status plugin, node half: `GET /api/sysmon` answers the Host
 * machine's CPU, memory, power, temperature, and disk usage per volume for the
 * browser half's Settings section. The route sits under `/api`, so the
 * connection's sign-in check guards it. The resolve step picks the sampler for
 * the platform: macmon (run with fixed arguments) on macOS, `/proc` and `/sys`
 * on Linux; nothing from a request reaches a command or a path. Snapshots are
 * cached and shared while in flight, so open pages cost at most one sample per
 * `cacheMs`. The service's own heap goes to the log every five minutes.
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: the connection service's Context merge (ctx.connection).
import type {} from '@deepseek-ai/dsh-client-connection'
import { NO_STORE } from '@deepseek-ai/dsh-service-kit'
import z from '@deepseek-ai/schemastery'
import { startHeapLog } from './heap-log.ts'
import { createSampler, resolve } from './resolve.ts'
import type { SysmonMount } from './sampler.ts'
import { SYSMON_PATH } from './snapshot.ts'

export type { SysmonMount } from './sampler.ts'

/** Plugin configuration. */
export interface Config {
  /**
   * macOS only: absolute path of the macmon binary (power, temperature, memory); unset tries `<home>/bin/macmon`, then
   * `/opt/homebrew/bin/macmon`. Ignored with a warning on Linux.
   */
  macmonPath?: string
  /**
   * Volumes to show, in order; a mount that cannot be read is skipped and reported, and mounts on one filesystem are
   * shown once. Unset: `/System/Volumes/Data` and `/Volumes/MiniSSD` on macOS, `/` on Linux.
   */
  mounts?: SysmonMount[] | undefined
  /** How long a snapshot is served from cache, in milliseconds. */
  cacheMs: number
}

/** Configuration schema. */
export const Config: z<Config> = z.object({
  macmonPath: z.string().description('macOS only: absolute path of the macmon binary; unset tries <home>/bin/macmon, then /opt/homebrew/bin/macmon.'),
  mounts: z.union([z.array(z.object({
    mount: z.string(),
    label: z.string(),
  })), z.const(undefined)]).description('Volumes to show, in order: [{ mount: absolute path, label }]. Unset: /System/Volumes/Data and /Volumes/MiniSSD on macOS, / on Linux.'),
  cacheMs: z.natural().default(2000).description('How long a snapshot is served from cache, in milliseconds.'),
})

/** Required Host services. */
export const inject = ['connection']

/**
 * Register the system status route.
 * @param ctx - Host context with the connection service.
 * @param config - resolved configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const sampler = createSampler(resolve(config, process.platform), ctx.logger)
  const connection = ctx.connection
  ctx.effect(() => connection.fetch.register({
    path: SYSMON_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const fresh = new URL(request.url).searchParams.get('fresh') === '1'
      return Response.json(await sampler.read(fresh), { headers: NO_STORE })
    },
  }), 'sysmon: /api/sysmon')
  ctx.effect(() => startHeapLog(ctx.logger), 'sysmon: heap log')
}
