/** Validation of the device's uplink items; the Gateway's generated codec checks them too when the package is built. */
import { z } from 'zod'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { NyxUplink } from './types.ts'

/** Most bound Sessions one device may declare. */
export const MAX_SESSIONS = 64
/** Most bound windows one device may publish. */
export const MAX_TARGETS = 256

const text = (max: number) => z.string().min(1).max(max)
const sessionId = text(256).transform(value => value as SessionId)
const channel = text(128)
const finite = z.number()

const Target = z.object({
  deviceId: text(128),
  bundleId: z.string().max(512),
  appName: z.string().max(256),
  pid: z.number().int().positive(),
  pidStartedAt: finite,
  windowId: z.string().regex(/^[1-9][0-9]{0,9}$/u),
  title: z.string().max(1024),
  bounds: z.object({ x: finite, y: finite, width: finite.nonnegative(), height: finite.nonnegative() }).strict(),
  scale: finite.positive(),
  availability: z.enum(['available', 'minimized', 'hidden', 'offscreen', 'closed', 'protected']),
  sessionId: sessionId.optional(),
}).strict()

const Uplink = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocol: z.literal(1),
    device: z.object({ id: text(128), name: z.string().max(256), os: z.string().max(256), app: z.string().max(64) }).strict(),
    capabilities: z.object({
      cua: z.object({ runtime: z.literal('dsh-cua-native'), protocol: z.literal(1) }).strict().optional(),
      record: z.boolean().optional(),
    }).strict(),
  }).strict(),
  z.object({ type: z.literal('sessions'), sessionIds: z.array(sessionId).max(MAX_SESSIONS) }).strict(),
  z.object({ type: z.literal('targets'), targets: z.array(Target).max(MAX_TARGETS) }).strict(),
  z.object({ type: z.literal('heartbeat'), seq: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('channel-ready'), channel }).strict(),
  z.object({ type: z.literal('channel-data'), channel, line: z.string(), more: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('channel-closed'), channel, reason: z.string().max(1024).optional() }).strict(),
])

/**
 * Parse one uplink item.
 * @param value - the item as the Gateway delivered it.
 * @returns the typed item, or the first problem in one line.
 */
export function parseUplink(value: unknown): { ok: true; frame: NyxUplink } | { ok: false; reason: string } {
  const parsed = Uplink.safeParse(value)
  if (parsed.success) return { ok: true, frame: parsed.data }
  const reason = parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.') || 'item'}: ${issue.message}`).join('; ')
  return { ok: false, reason }
}
