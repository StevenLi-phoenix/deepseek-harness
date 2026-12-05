/**
 * What the System status section shows, as pure functions over a snapshot:
 * the CPU, Memory, Power, and Storage cards, the status line, and the unit
 * formatting they share. Sizes use binary units with GB/TB labels, as
 * Activity Monitor and `df -h` count them.
 */

import { formatDuration, statusLine as kitStatusLine, type ResourceState, type StatusLine } from '@deepseek-ai/dsh-settings-kit/client'
import type { SysmonSnapshot, TemperatureSensor } from '../snapshot.ts'
import type { SysmonKey } from './locales.ts'


/** The translate seat this module formats with. */
export type Translate = (key: SysmonKey, params?: Record<string, string | number>) => string

/** Bar colour: amber from {@link WARN_RATIO}, red from {@link CRITICAL_RATIO}. */
export type Level = 'normal' | 'warn' | 'critical'

/** Share used at which a bar turns amber. */
export const WARN_RATIO = 0.85
/** Share used at which a bar turns red. */
export const CRITICAL_RATIO = 0.95

/** One bar: share filled, 0-1, and its colour. */
export interface Meter {
  readonly ratio: number
  readonly level: Level
}

/** The CPU card. */
export interface CpuCard {
  readonly value: string
  readonly meter: Meter | null
  readonly cores: string
  readonly details: readonly string[]
}

/** The service's control group limit row of the Memory card. */
export interface MemoryLimitRow {
  readonly label: string
  readonly percent: string
  readonly meter: Meter
  readonly detail: string
}

/** The Memory card. */
export interface MemoryCard {
  readonly value: string
  readonly total: string
  readonly meter: Meter | null
  readonly details: readonly string[]
  /** Null without a control group limit. */
  readonly limit: MemoryLimitRow | null
}

/** Why the Power card has no reading: `missing` (macOS only) comes with the install command; `none` is a host without sensors. */
export interface PowerNotice {
  readonly kind: 'missing' | 'failed' | 'none'
  readonly text: string
}

/** The Power card, or the Temperature card on a host with temperature sensors and no power reading. */
export interface PowerCard {
  readonly title: string
  /** What the value measures (whole machine, CPU packages) or the hottest sensor's name; null without a value. */
  readonly meta: string | null
  /** Watts, or the hottest temperature on the Temperature card; null when there is neither. */
  readonly value: string | null
  readonly details: readonly string[]
  readonly notice: PowerNotice | null
}

/** The header's uptimes. */
export interface UptimeLines {
  readonly service: string
  readonly host: string
}

/** One volume row of the Storage card. */
export interface StorageRow {
  /** The first configured mount point of the volume. */
  readonly key: string
  readonly label: string
  /** Every configured mount point on the volume, joined. */
  readonly mount: string
  /** Share used as text; empty for a skipped mount. */
  readonly percent: string
  readonly meter: Meter | null
  readonly details: readonly string[]
}

export type { StatusLine } from '@deepseek-ai/dsh-settings-kit/client'

/** The Homebrew command the Power card offers when macmon is missing. */
export const INSTALL_MACMON = 'brew install macmon'

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

/** Fixed digits without a trailing `.0`. */
function trimmed(value: number, digits: number): string {
  const text = value.toFixed(digits)
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

function clamp(ratio: number): number {
  return Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0
}

/**
 * Pick the severity level for a usage share, using the warn and critical thresholds.
 * @param ratio - share used, 0-1.
 * @returns the bar colour for that share.
 */
export function usageLevel(ratio: number): Level {
  if (ratio >= CRITICAL_RATIO) return 'critical'
  if (ratio >= WARN_RATIO) return 'warn'
  return 'normal'
}

/**
 * Format a byte count with binary units.
 * @param bytes - a size; negative values are treated as 0.
 * @returns the size in binary units, one decimal below 100: `10.8 GB`, `245 GB`, `3.6 TB`.
 */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes)
  let unit = 0
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024
    unit++
  }
  return `${trimmed(value, unit === 0 || value >= 100 ? 0 : 1)} ${BYTE_UNITS[unit]}`
}

/**
 * Format a share as a percentage.
 * @param ratio - a share, 0-1; clamped, and non-finite values count as 0.
 * @returns whole percent.
 */
export function formatPercent(ratio: number): string {
  return `${Math.round(clamp(ratio) * 100)}%`
}

/**
 * Format a power reading in watts.
 * @param watts - a power reading, or null when unknown.
 * @param t - translate seat.
 * @returns one decimal below 10 W, whole watts above; the unknown mark for null.
 */
export function formatWatts(watts: number | null, t: Translate): string {
  return watts === null ? t('value.unknown') : `${trimmed(watts, watts < 10 ? 1 : 0)} W`
}

/**
 * Format a temperature in degrees Celsius.
 * @param celsius - a temperature reading, or null when unknown.
 * @param t - translate seat.
 * @returns whole degrees; the unknown mark for null.
 */
export function formatCelsius(celsius: number | null, t: Translate): string {
  return celsius === null ? t('value.unknown') : `${Math.round(celsius)} °C`
}

/**
 * Format a timestamp as a wall-clock time in the local zone.
 * @param at - epoch milliseconds.
 * @returns local `HH:MM:SS`.
 */
export function clock(at: number): string {
  const date = new Date(at)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':')
}

/**
 * Build the CPU card.
 * @param snapshot - the Host's answer.
 * @param t - translate seat.
 * @returns usage, core count, and load averages.
 */
export function cpuCard(snapshot: SysmonSnapshot, t: Translate): CpuCard {
  const { usage, cores, load } = snapshot.cpu
  const loadLine = t('cpu.load', { load: load.map(value => value.toFixed(2)).join(' / ') })
  return {
    value: usage === null ? t('value.unknown') : formatPercent(usage),
    meter: usage === null ? null : { ratio: clamp(usage), level: 'normal' },
    cores: t('cpu.cores', { cores }),
    details: usage === null ? [t('cpu.measuring'), loadLine] : [loadLine],
  }
}

/**
 * How long the service and, separately, the host have been up.
 * @param snapshot - the Host's answer.
 * @param t - translate seat.
 * @returns both lines.
 */
export function uptimeLines(snapshot: SysmonSnapshot, t: Translate): UptimeLines {
  return {
    service: t('uptime.service', { duration: formatDuration(snapshot.uptime.service, t) }),
    host: t('uptime.host', { duration: formatDuration(snapshot.uptime.host, t) }),
  }
}

/**
 * Memory used against total, with swap, how an estimate was made, and the
 * service's control group limit. An estimate may count cached pages as used,
 * so its bar keeps the normal colour.
 * @param snapshot - the Host's answer.
 * @param t - translate seat.
 * @returns the card.
 */
export function memoryCard(snapshot: SysmonSnapshot, t: Translate): MemoryCard {
  const { total, used, swapTotal, swapUsed, estimate, limit } = snapshot.memory
  const ratio = total > 0 ? clamp(used / total) : null
  const details: string[] = []
  if (swapTotal !== null && swapUsed !== null && swapTotal > 0) {
    details.push(t('memory.swap', { used: formatBytes(swapUsed), total: formatBytes(swapTotal) }))
  }
  if (estimate !== null) details.push(t(`memory.estimate.${estimate}`))
  const limitRatio = limit === null ? 0 : clamp(limit.used / limit.max)
  return {
    value: formatBytes(used),
    total: t('memory.of', { total: formatBytes(total) }),
    meter: ratio === null ? null : { ratio, level: estimate === null ? usageLevel(ratio) : 'normal' },
    details,
    limit: limit === null
      ? null
      : {
        label: t('memory.limit'),
        percent: formatPercent(limitRatio),
        meter: { ratio: limitRatio, level: usageLevel(limitRatio) },
        detail: t('memory.limitUsed', { used: formatBytes(limit.used), total: formatBytes(limit.max) }),
      },
  }
}

function sensorLine(sensors: readonly TemperatureSensor[], t: Translate): string[] {
  return sensors.length === 0 ? [] : [sensors.map(sensor => t('reading', { name: sensor.name, value: formatCelsius(sensor.celsius, t) })).join(' · ')]
}

/**
 * Power with its parts and the temperatures; the hottest temperature with the
 * others on a host with temperature sensors and no power reading; or why
 * there is neither. Only macOS names macmon.
 * @param snapshot - the Host's answer.
 * @param t - translate seat.
 * @returns the card.
 */
export function powerCard(snapshot: SysmonSnapshot, t: Translate): PowerCard {
  const { power, temperature, sources } = snapshot
  const notice = (kind: PowerNotice['kind'], text: string): PowerCard => ({ title: t('power.title'), meta: null, value: null, details: [], notice: { kind, text } })
  if (sources.platform === 'macos' && sources.macmon === 'missing') return notice('missing', t('power.missing'))
  if (sources.platform === 'macos' && sources.macmon === 'failed') return notice('failed', t('power.failed'))
  if (power !== null) {
    const parts = power.parts.map(part => t('reading', { name: part.name, value: formatWatts(part.watts, t) }))
    return {
      title: t('power.title'),
      meta: t(power.scope === 'system' ? 'power.system' : 'power.package'),
      value: formatWatts(power.total, t),
      details: [...parts.length === 0 ? [] : [parts.join(' · ')], ...sensorLine(temperature, t)],
      notice: null,
    }
  }
  const hottest = temperature.reduce<TemperatureSensor | undefined>(
    (top, sensor) => top === undefined || sensor.celsius > top.celsius ? sensor : top,
    undefined,
  )
  if (hottest === undefined) return notice('none', t('sensors.none'))
  return {
    title: t('temperature.title'),
    meta: hottest.name,
    value: formatCelsius(hottest.celsius, t),
    details: sensorLine(temperature.filter(sensor => sensor !== hottest), t),
    notice: null,
  }
}

/**
 * One row per configured volume: readable ones in configuration order, then
 * the skipped ones with why.
 * @param snapshot - the Host's answer.
 * @param t - translate seat.
 * @returns the rows.
 */
export function storageRows(snapshot: SysmonSnapshot, t: Translate): StorageRow[] {
  const read = snapshot.disks.map((disk): StorageRow => {
    const ratio = disk.total > 0 ? clamp(disk.used / disk.total) : 0
    return {
      key: disk.mount,
      label: disk.label,
      mount: [disk.mount, ...disk.otherMounts].join(' · '),
      percent: formatPercent(ratio),
      meter: { ratio, level: usageLevel(ratio) },
      details: [
        t('storage.used', { used: formatBytes(disk.used), total: formatBytes(disk.total) }),
        t('storage.free', { free: formatBytes(disk.free) }),
      ],
    }
  })
  const skipped = snapshot.skippedMounts.map((mount): StorageRow => ({
    key: mount.mount,
    label: mount.label,
    mount: mount.mount,
    percent: '',
    meter: null,
    details: [t('storage.skipped', { reason: t(`reason.${mount.reason}`) })],
  }))
  return [...read, ...skipped]
}

/**
 * Build the status line under the cards.
 * @param state - the store state.
 * @param t - translate seat.
 * @returns when the shown reading was taken, and whether it is current.
 */
export function statusLine(state: ResourceState<SysmonSnapshot>, t: Translate): StatusLine {
  return kitStatusLine(state.data === null ? null : state.data.sampledAt, state.stale, t, { time: clock, waiting: 'loading' })
}
