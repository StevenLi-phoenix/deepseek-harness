/**
 * The macOS platform sampler: power, temperature, and exact memory from macmon
 * (run with fixed arguments, without sudo); without a macmon reading, memory is
 * total minus free pages from Node and marked as an estimate.
 */

import { existsSync } from 'node:fs'
import { freemem, homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import { nodeExecFile, runMacmon, type ExecFile, type MacmonReading } from './macmon.ts'
import { attempt, type PlatformReading, type PlatformSampler, type SamplerLogger } from './sampler.ts'
import type { MacmonStatus, MemoryReading, PowerReading, TemperatureSensor } from './snapshot.ts'

/** Where Homebrew installs macmon. */
export const HOMEBREW_MACMON = '/opt/homebrew/bin/macmon'

/** macOS probes; tests replace any of them. */
export interface MacosProbes {
  readonly exec: ExecFile
  readonly exists: (path: string) => boolean
  readonly homedir: () => string
  readonly totalmem: () => number
  readonly freemem: () => number
}

/** The real macOS probes. */
export const NODE_MACOS_PROBES: MacosProbes = { exec: nodeExecFile, exists: existsSync, homedir, totalmem, freemem }

/** macOS sampler settings. */
export interface MacosSamplerOptions {
  /** Explicit macmon path; unset tries `<home>/bin/macmon`, then Homebrew's. */
  readonly macmonPath?: string | undefined
  readonly logger: SamplerLogger
  readonly probes?: Partial<MacosProbes>
}

function power(reading: MacmonReading['power']): PowerReading | null {
  if (reading === null) return null
  return {
    scope: 'system',
    total: reading.system,
    parts: [{ name: 'CPU', watts: reading.cpu }, { name: 'GPU', watts: reading.gpu }, { name: 'ANE', watts: reading.ane }],
  }
}

function temperature(reading: MacmonReading['temperature']): TemperatureSensor[] {
  if (reading === null) return []
  const sensors: TemperatureSensor[] = []
  if (reading.cpu !== null) sensors.push({ name: 'CPU', celsius: reading.cpu })
  if (reading.gpu !== null) sensors.push({ name: 'GPU', celsius: reading.gpu })
  return sensors
}

/** Reads power, temperature, and memory through macmon, logging its state once per change. */
export class MacosSampler implements PlatformSampler {
  private readonly probes: MacosProbes
  private logged: MacmonStatus | undefined

  /** @param options - macmon path, logger, and probe overrides. */
  constructor(private readonly options: MacosSamplerOptions) {
    this.probes = { ...NODE_MACOS_PROBES, ...options.probes }
  }

  /**
   * The macmon binary to run, looked up on every sample so an install takes effect without a reload.
   * @returns the configured path, else `<home>/bin/macmon` when it exists, else Homebrew's.
   */
  macmonPath(): string {
    if (this.options.macmonPath !== undefined) return this.options.macmonPath
    const own = join(attempt(() => this.probes.homedir(), '/'), 'bin', 'macmon')
    return attempt(() => this.probes.exists(own), false) ? own : HOMEBREW_MACMON
  }

  /**
   * Run macmon once (about 600 ms).
   * @returns the reading; never rejects.
   */
  async read(): Promise<PlatformReading> {
    const path = this.macmonPath()
    const macmon = await runMacmon(this.probes.exec, path)
    this.log(macmon.status, path, macmon.status === 'ok' ? '' : macmon.reason)
    const reading = macmon.status === 'ok' ? macmon.reading : undefined
    return {
      memory: this.memory(reading),
      power: power(reading?.power ?? null),
      temperature: temperature(reading?.temperature ?? null),
      sources: { platform: 'macos', macmon: macmon.status },
    }
  }

  private memory(reading: MacmonReading | undefined): MemoryReading {
    if (reading?.memory) return { ...reading.memory, estimate: null, limit: null }
    const total = attempt(() => this.probes.totalmem(), 0)
    const free = attempt(() => this.probes.freemem(), 0)
    return { total, used: Math.max(0, total - free), swapTotal: null, swapUsed: null, estimate: 'no-macmon', limit: null }
  }

  private log(status: MacmonStatus, path: string, reason: string): void {
    if (status === this.logged) return
    const first = this.logged === undefined
    this.logged = status
    const { logger } = this.options
    if (status === 'missing') logger.info(`sysmon: macmon not found at ${path}; power and temperature are not shown (brew install macmon)`)
    else if (status === 'failed') logger.warn(`sysmon: macmon at ${path} gave no reading (${reason}); power and temperature are not shown`)
    else if (!first) logger.info(`sysmon: macmon at ${path} reads again`)
  }
}
