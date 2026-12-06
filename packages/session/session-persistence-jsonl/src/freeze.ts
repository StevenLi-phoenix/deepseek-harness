/**
 * Deep freezing of one decoded Session log, which keeps one instance of each long string the log repeats.
 * @module dsh-session-persistence-jsonl/freeze
 */

import type { SessionEvent } from '@deepseek-ai/dsh-session'

/**
 * Strings at least this many UTF-16 code units long are kept once per decoded log. `JSON.parse` gives every occurrence
 * its own copy, while the process that wrote the log held one value in each place it repeats (a reply's text in its
 * message and its stream record, its replay state in the message source and the final stream chunk, a tool call's
 * arguments in the reply and the `tool/call` event); a long-lived Session's restored log is otherwise up to about twice
 * the size of the one it wrote. Shorter strings cost more to look up than they save.
 */
export const SHARED_STRING_MIN_LENGTH = 256

/** Keep one instance of each long string of one decoded log. */
type SharedStrings = Map<string, string>

/** @returns the instance of `value` this log already keeps, keeping `value` when it is the first. */
function sharedString(shared: SharedStrings, value: string): string {
  const kept = shared.get(value)
  if (kept !== undefined) return kept
  shared.set(value, value)
  return value
}

/**
 * Visit each object of one acyclic JSON graph (its arrays contain only indexed JSON values), depth first.
 * @param root - the graph's root object.
 * @param share - called with each long string and the object holding it; a string it returns is stored in that place.
 *   Equal strings compare equal whatever their instance, so the place is written whenever `share` returns one.
 * @param done - called with each object after its own strings.
 */
function walk(root: object, share: (value: string, holder: object) => string | undefined, done: (current: object) => void): void {
  const pending: object[] = [root]
  while (pending.length > 0) {
    // The non-empty check proves an object remains to visit.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const current = pending.pop()!
    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index += 1) {
        const child: unknown = current[index]
        if (child !== null && typeof child === 'object') pending.push(child)
        else if (typeof child === 'string' && child.length >= SHARED_STRING_MIN_LENGTH) {
          const kept = share(child, current)
          if (kept !== undefined) current[index] = kept
        }
      }
    } else {
      const record = current as Record<string, unknown>
      for (const key in record) {
        const child = record[key]
        if (child !== null && typeof child === 'object') pending.push(child)
        else if (typeof child === 'string' && child.length >= SHARED_STRING_MIN_LENGTH) {
          const kept = share(child, record)
          if (kept !== undefined) record[key] = kept
        }
      }
    }
    done(current)
  }
}

/**
 * Deep-freeze one decoded log's events and the array holding them, keeping one instance of each string of at least
 * {@link SHARED_STRING_MIN_LENGTH} code units. An object the decoder already froze keeps its strings, so those are the
 * instances every other occurrence takes.
 * @param events - the decoded events, acyclic JSON values; frozen in place.
 */
export function freezeEventGraph(events: SessionEvent[]): void {
  const shared: SharedStrings = new Map()
  const keepFrozen = (value: string, holder: object): undefined => {
    if (Object.isFrozen(holder) && !shared.has(value)) shared.set(value, value)
  }
  const share = (value: string, holder: object): string | undefined => Object.isFrozen(holder) ? undefined : sharedString(shared, value)
  for (const event of events) walk(event, keepFrozen, () => undefined)
  for (const event of events) walk(event, share, current => Object.freeze(current))
  Object.freeze(events)
}
