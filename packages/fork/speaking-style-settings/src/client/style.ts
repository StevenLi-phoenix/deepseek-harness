/**
 * The 说话风格 section's reading: the poll period, the owner's edits as the page shows them before the Host answers
 * (a deleted sample, note, or meme title disappears at once, and the Host's panel replaces it or undoes a refused edit),
 * and the checks of the Host's answers. The store, the loader (one panel read at a time, kept through failures; edits
 * and a collection run as actions), and the poller are `@deepseek-ai/dsh-settings-kit`'s.
 */

import type { ResourceState } from '@deepseek-ai/dsh-settings-kit/client'
import type { StyleEdit, StyleEditAnswer, StylePanel } from '../view.ts'

export type { StyleEdit, StyleEditAnswer, StylePanel } from '../view.ts'

/** How often the open section refreshes. */
export const POLL_INTERVAL_MS = 5000

/**
 * What the section renders. An edit or a run request on its way is a busy mark; the notice's code says why the last one
 * did not go through (`not_found`, `invalid_input`, `network`), until the next one starts.
 */
export type StyleState = ResourceState<StylePanel>

/**
 * Check a panel's outer fields. The Host half of this package wrote the body.
 * @param body - the parsed JSON body.
 * @returns the panel.
 */
export function parsePanel(body: unknown): StylePanel {
  const fields = typeof body === 'object' && body !== null ? body as Partial<Record<keyof StylePanel, unknown>> : {}
  if (typeof fields.enabled !== 'boolean' || !Array.isArray(fields.samples) || !Array.isArray(fields.trend)) throw new Error('unexpected style answer')
  return body as StylePanel
}

/**
 * Check an edit answer.
 * @param body - the parsed JSON body.
 * @returns the answer.
 */
export function parseEditAnswer(body: unknown): StyleEditAnswer {
  const fields = typeof body === 'object' && body !== null ? body as { ok?: unknown; panel?: unknown; error?: unknown } : {}
  const panel = parsePanel(fields.panel)
  return fields.ok === true ? { ok: true, panel } : { ok: false, panel, error: typeof fields.error === 'string' ? fields.error : 'invalid_input' }
}

/**
 * The page's panel with an edit applied before the Host answers.
 * @param panel - the panel on the page.
 * @param edit - the owner's edit.
 * @param now - the time to stamp a new card version with.
 * @returns the panel as the Host will report it, or the same panel when the edit changes nothing the page shows.
 */
export function applyEdit(panel: StylePanel, edit: StyleEdit, now: number): StylePanel {
  switch (edit.op) {
    case 'remove':
      return {
        ...panel, samples: panel.samples.filter(sample => sample.id !== edit.id), notes: panel.notes.filter(note => note.id !== edit.id),
      }
    case 'keep':
      return { ...panel, samples: panel.samples.map(sample => (sample.id === edit.id ? { ...sample, status: 'active' as const } : sample)) }
    case 'block':
      return { ...panel, hot: panel.hot.filter(item => item.title !== edit.term) }
    case 'card':
      return withOwnerCard(panel, edit.card, 'edited on the Settings page', now)
    case 'rollback': {
      const target = panel.cards.find(card => card.version === edit.version)
      return target === undefined ? panel : withOwnerCard(panel, target.card, `rolled back to version ${String(target.version)}`, now)
    }
    case 'deleteVersion':
      return { ...panel, cards: panel.cards.filter(card => card.version !== edit.version || card.version === panel.cards.at(-1)?.version) }
  }
}

/**
 * What an edit is acted on, for the busy mark: the sample, note, term, or version it names, or the card.
 * @param edit - the owner's edit.
 * @returns the key.
 */
export function editKey(edit: StyleEdit): string {
  switch (edit.op) {
    case 'remove':
    case 'keep':
      return `${edit.op}:${edit.id}`
    case 'block':
      return `block:${edit.term}`
    case 'card':
      return 'card'
    case 'rollback':
    case 'deleteVersion':
      return `${edit.op}:${String(edit.version)}`
  }
}

/** The panel with the owner's new card version on top, as the Host will record it. */
function withOwnerCard(panel: StylePanel, card: string, reason: string, now: number): StylePanel {
  const version = (panel.cards.at(-1)?.version ?? 0) + 1
  return { ...panel, cards: [...panel.cards, { version, card, author: 'owner' as const, reason, at: now }] }
}
