/**
 * What the agents write and read through tools: `style_note`, `meme_lookup`, and `persona_update`. Every write is
 * checked here (the note filter, the verbatim check, the guard) before it reaches the notes store.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { StyleGate } from './guard.ts'
import { normalizeLine, screenNote } from './filter.ts'
import type { HotWatch } from './hotwatch.ts'
import { MAX_RELATED, type NotesStore, termKey } from './notes.ts'
import { recentPublicText, WEB_TOOLS } from './session-text.ts'
import type { LookupAnswer, StyleNoteInput, WriteAnswer } from './tools.ts'
import type { NoteSource } from './view.ts'
import type { Config } from './index.ts'

/** What the agent-write path reads from the service. */
export interface AgentWritesDeps {
  /** The root context: logger, `ctx.qq`, `ctx.ownerNotifier`. */
  readonly ctx: Context
  readonly config: Config
  readonly notes: NotesStore
  readonly gate: StyleGate
  /** Absent when HotWatch or memes are off. */
  readonly hotwatch: HotWatch | undefined
  /** Recompute the service's counts after a write that changed the notes. */
  readonly refresh: () => Promise<unknown>
}

/** The agents' write path; `StyleService` delegates `note`, `lookup`, and `updateCard` to it. */
export class AgentWrites {
  constructor(private readonly deps: AgentWritesDeps) {}

  /**
   * A `style_note` call: the platform comes from the calling Session's preset, the example must appear verbatim in what
   * that Session just read (QQ messages shown to a digest Session, or the results of the public-text tools in its log),
   * every field passes the note filter, and the guard allows the whole note.
   * @param input - the calling Session (and its log) and preset, the kind, the term, the meaning, the example, and related memes.
   * @returns `recorded`, `refreshed`, or `rejected` with a reason code.
   */
  async note(input: StyleNoteInput): Promise<WriteAnswer> {
    const answer = await this.admitNote(input)
    this.deps.ctx.logger.info('speaking-style: style_note %s from session %s (%s): %s', input.kind, input.sessionId, input.preset, answer.status === 'rejected' ? `rejected (${answer.reason})` : answer.status)
    this.deps.ctx.logger.debug('speaking-style: style_note %s', JSON.stringify({ term: input.term, meaning: input.meaning, example: input.example }))
    return answer
  }

  /** What a Session just read on `source`, for the verbatim check; undefined when the platform cannot be read. */
  private readOf(source: NoteSource, input: StyleNoteInput): string[] | undefined {
    const session = input.session === undefined ? [] : recentPublicText(input.session, source === 'web' ? { tools: WEB_TOOLS } : {})
    if (source !== 'qq') return input.session === undefined ? undefined : session
    const shown = this.deps.ctx.get('qq')?.recentTextOf(input.sessionId)
    return shown === undefined && input.session === undefined ? undefined : [...shown ?? [], ...session]
  }

  private async admitNote(input: StyleNoteInput): Promise<WriteAnswer> {
    const reject = (reason: string): WriteAnswer => ({ status: 'rejected', reason })
    const on = input.kind === 'meme' ? this.deps.config.memes.enabled : this.deps.config.traits.enabled
    if (!this.deps.config.enabled || !on) return reject('off')
    const source = this.deps.config.notes.sources[input.preset]
    if (source === undefined) return reject('not_a_reader')
    // A trait describes a group's talk; a web page has no group.
    if (source === 'web' && input.kind === 'trait') return reject('not_a_reader')
    const texts = this.readOf(source, input)
    if (texts === undefined) return reject('unavailable')
    const term = normalizeLine(input.term)
    const meaning = input.kind === 'meme' && input.meaning !== undefined ? normalizeLine(input.meaning) : undefined
    const example = normalizeLine(input.example)
    if (input.kind === 'meme' && (meaning === undefined || meaning === '')) return reject('meaning_missing')
    const { termChars, textChars } = this.deps.config.notes
    const related = input.kind === 'meme'
      ? (input.related ?? []).map(normalizeLine).filter((other, index, all) => termKey(other) !== '' && termKey(other) !== termKey(term)
        && all.findIndex(candidate => termKey(candidate) === termKey(other)) === index
        && screenNote(other, termChars, this.deps.config.blocklist) === undefined).slice(0, MAX_RELATED)
      : []
    const refused = screenNote(term, termChars, this.deps.config.blocklist) ?? screenNote(example, textChars, this.deps.config.blocklist)
      ?? (meaning === undefined ? undefined : screenNote(meaning, textChars, this.deps.config.blocklist))
    if (refused !== undefined) return reject(refused)
    if (!texts.some(text => normalizeLine(text).includes(example))) return reject('not_verbatim')
    const refusal = await this.deps.gate.check([term, meaning ?? '', example, ...related].join('\n'), 'style_note', input.sessionId)
    if (refusal !== undefined) return reject(refusal)
    const outcome = await this.deps.notes.note({
      kind: input.kind, term, ...meaning === undefined ? {} : { meaning }, example, source,
      ...related.length === 0 ? {} : { related }, ...input.kind === 'meme' ? { meaningSource: 'agent' as const } : {},
    })
    if (outcome === 'blocked') return reject('removed')
    await this.deps.refresh()
    return { status: outcome === 'added' ? 'recorded' : 'refreshed' }
  }

  /**
   * A `meme_lookup` call: the groups' own memes first, then HotWatch.
   * @param term - the meme as the index lists it (or one of its `related` terms).
   * @returns the meaning and where it came from, or `found: false`.
   */
  async lookup(term: string): Promise<LookupAnswer> {
    if (!this.deps.config.enabled || !this.deps.config.memes.enabled) return { found: false }
    const key = termKey(term)
    const memes = (await this.deps.notes.notes()).filter(candidate => candidate.kind === 'meme')
    const note = memes.find(candidate => termKey(candidate.term) === key)
      ?? memes.find(candidate => candidate.related?.some(other => termKey(other) === key) ?? false)
    if (note !== undefined) {
      return {
        found: true, from: 'groups', term: note.term, meaning: note.meaning ?? '', example: note.example,
        ...note.related === undefined ? {} : { related: [...note.related] }, source: note.source,
        ...note.meaningSource === undefined ? {} : { meaningSource: note.meaningSource },
      }
    }
    if ((await this.deps.notes.blocked()).has(key)) return { found: false }
    const hot = await this.deps.hotwatch?.lookup(term)
    return hot === undefined ? { found: false } : { found: true, from: 'hotwatch', term: hot.title, meaning: hot.summary }
  }

  /**
   * A `persona_update` call: at most `persona.maxChars` characters, the note filter, the guard, and at least
   * `persona.minIntervalHours` since the last version (the agent's or the owner's; an owner edit on the Settings page
   * is never limited). The owner is told which version it became and how much changed, never the text, through
   * `ctx.ownerNotifier`, whose channel holds the notice while the owner sleeps.
   * @param input - the whole card, a one-line reason, and the writing Session.
   * @returns `recorded`, or `rejected` with a reason code.
   */
  async updateCard(input: { readonly card: string; readonly reason: string; readonly sessionId?: string }): Promise<WriteAnswer> {
    const reject = (reason: string): WriteAnswer => {
      this.deps.ctx.logger.info('speaking-style: persona_update rejected (%s)', reason)
      return { status: 'rejected', reason }
    }
    if (!this.deps.config.enabled || !this.deps.config.persona.enabled) return reject('off')
    const card = normalizeCard(input.card)
    const refused = screenNote(card.replace(/\s+/gu, ' '), this.deps.config.persona.maxChars, this.deps.config.blocklist)
    if (refused !== undefined) return reject(refused)
    const last = (await this.deps.notes.cards()).at(-1)
    if (last !== undefined && Date.now() - last.at < this.deps.config.persona.minIntervalHours * 3_600_000) return reject('too_soon')
    const reason = Array.from(normalizeLine(input.reason)).slice(0, 120).join('')
    const refusal = await this.deps.gate.check(`${card}\n${reason}`, 'persona', input.sessionId)
    if (refusal !== undefined) return reject(refusal)
    const version = await this.deps.notes.setCard({ card, author: 'agent', reason })
    const before = Array.from(last?.card ?? '').length
    const after = Array.from(card).length
    this.deps.ctx.logger.info('speaking-style: persona card version %d by the agent (%d → %d chars)', version.version, before, after)
    const notifier = this.deps.ctx.get('ownerNotifier')
    if (notifier !== undefined) {
      await notifier.send({
        title: `人设卡更新到第 ${String(version.version)} 版`, body: `${String(before)} → ${String(after)} 字（设置 → 说话风格 可回滚）`,
        safety: true, origin: 'speaking-style (the persona card; size only)',
      }).catch((error: unknown) => { this.deps.ctx.logger.warn('speaking-style: card notice failed: %s', error instanceof Error ? error.message : String(error)) })
    }
    return { status: 'recorded' }
  }
}

/**
 * A card with its lines trimmed and empty lines collapsed.
 * @param text - the card as written.
 * @returns the normalized card.
 */
export function normalizeCard(text: string): string {
  return text.split('\n').map(line => line.trim()).filter((line, index, lines) => line !== '' || (index > 0 && lines[index - 1] !== '')).join('\n').trim()
}
