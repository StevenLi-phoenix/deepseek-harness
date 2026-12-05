/**
 * The package's resolve step: the platform the Host runs on picks the sampler
 * (macmon on macOS, `/proc` and `/sys` on Linux) and that platform's default
 * volumes, and the configuration is checked against it. Other platforms fail
 * at load.
 */

import { isAbsolute } from 'node:path'
import { LinuxSampler } from './linux.ts'
import { MacosSampler } from './macos.ts'
import { SystemSampler, type PlatformSampler, type SamplerLogger, type SysmonMount } from './sampler.ts'
import type { SysmonPlatform } from './snapshot.ts'

/** Volumes shown when `mounts` is unset: the Mac mini's internal data volume and external SSD, or a Linux host's root filesystem. */
export const PLATFORM_MOUNTS: { readonly [P in SysmonPlatform]: readonly SysmonMount[] } = {
  macos: [
    { mount: '/System/Volumes/Data', label: 'Internal' },
    { mount: '/Volumes/MiniSSD', label: 'MiniSSD' },
  ],
  linux: [{ mount: '/', label: 'System disk' }],
}

/** What the resolve step reads from the plugin configuration. */
export interface SysmonRequest {
  readonly macmonPath?: string | undefined
  readonly mounts?: readonly SysmonMount[] | undefined
  readonly cacheMs: number
}

/** A resolved sampler specification, tagged by platform. */
export type SysmonSpec =
  | {
    readonly platform: 'macos'
    /** The configured macmon path; undefined looks it up on every sample. */
    readonly macmonPath: string | undefined
    readonly mounts: readonly SysmonMount[]
    readonly cacheMs: number
  }
  | {
    readonly platform: 'linux'
    /** A `macmonPath` carried over from a macOS configuration, logged as ignored. */
    readonly ignoredMacmonPath: string | undefined
    readonly mounts: readonly SysmonMount[]
    readonly cacheMs: number
  }

/**
 * The sampler platform of a Node platform.
 * @param nodePlatform - `process.platform`.
 * @returns `macos` for `darwin`, `linux` for `linux`.
 * @throws Error for any other platform, which has no sampler.
 */
export function samplerPlatform(nodePlatform: string): SysmonPlatform {
  if (nodePlatform === 'darwin') return 'macos'
  if (nodePlatform === 'linux') return 'linux'
  throw new Error(`sysmon: no system sampler for platform ${nodePlatform}; this package reads macOS and Linux`)
}

/**
 * Resolve the configuration for the platform the Host runs on.
 * @param request - the plugin configuration.
 * @param nodePlatform - `process.platform`.
 * @returns the sampler specification.
 * @throws Error on a relative path, which would be looked up on PATH or the working directory, or an unsupported platform.
 */
export function resolve(request: SysmonRequest, nodePlatform: string): SysmonSpec {
  if (request.macmonPath !== undefined && !isAbsolute(request.macmonPath)) throw new Error('sysmon: macmonPath must be an absolute path')
  for (const { mount } of request.mounts ?? []) {
    if (!isAbsolute(mount)) throw new Error(`sysmon: mount ${JSON.stringify(mount)} must be an absolute path`)
  }
  const platform = samplerPlatform(nodePlatform)
  const mounts = request.mounts ?? PLATFORM_MOUNTS[platform]
  return platform === 'macos'
    ? { platform, macmonPath: request.macmonPath, mounts, cacheMs: request.cacheMs }
    : { platform, ignoredMacmonPath: request.macmonPath, mounts, cacheMs: request.cacheMs }
}

/**
 * Build the sampler a specification names.
 * @param spec - the resolved specification.
 * @param logger - where state changes are logged.
 * @returns the cached sampler over the platform's sampler.
 */
export function createSampler(spec: SysmonSpec, logger: SamplerLogger): SystemSampler {
  if (spec.platform === 'linux' && spec.ignoredMacmonPath !== undefined) {
    logger.warn(`sysmon: macmonPath ${spec.ignoredMacmonPath} is ignored on Linux; remove it from the sysmon row`)
  }
  const platform: PlatformSampler = spec.platform === 'macos' ? new MacosSampler({ macmonPath: spec.macmonPath, logger }) : new LinuxSampler({ logger })
  logger.info(`sysmon: ${spec.platform} sampler, volumes ${spec.mounts.map(({ mount }) => mount).join(', ') || 'none'}, snapshots cached ${spec.cacheMs} ms`)
  return new SystemSampler({ platform, mounts: spec.mounts, cacheMs: spec.cacheMs, logger })
}
