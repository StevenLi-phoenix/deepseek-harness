/**
 * What the account's scouting keeps for the daily share: the videos `bili_video` opened (the seen
 * list, so it does not watch or recommend one twice), the graded candidates (`bili_candidate`, only
 * for a video whose subtitles were read), and notes on the owner's taste (`bili_taste`). Each store
 * is bounded and expiring; the prompts read them back as untrusted data.
 */
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { seqKey, type biliDomain, type CandidateRecord, type TasteRecord } from './storage.ts'
import { clean, codePoints } from './text.ts'

/** Bounds of the stores: rows kept and days a row lives. */
export const POOL_LIMITS = {
  seen: 400, seenDays: 30,
  candidates: 60, candidateDays: 10,
  taste: 40, tasteDays: 120,
  /** Code points of `why`, `evidence`, and a taste note. */
  why: 160, evidence: 400, note: 200,
} as const

const DAY_MS = 86_400_000

/** A candidate as the prompts list it. */
export interface CandidateLine {
  bvid: string
  title: string
  grade: number
  why: string
  evidence: string
}

/** A taste note as the prompts list it. */
export interface TasteLine {
  seq: number
  kind: TasteRecord['kind']
  text: string
}

/** A video recently opened, as the scouting prompt lists it. */
export interface SeenLine {
  bvid: string
  title: string
}

/** What a candidate write asks for. */
export interface CandidateInput {
  bvid: string
  title: string
  why: string
  evidence: string
  grade: number
}

/** What the pool needs of the account. */
export interface PoolHost {
  readonly ready: Promise<Domain<typeof biliDomain>>
  /** Storage work, one piece at a time. */
  serialize<T>(work: () => Promise<T>): Promise<T>
  now(): number
  info(message: string): void
}

/** The seen list, the candidates, and the taste notes. */
export class ScoutPool {
  /** @param host - storage, time, and the logger. */
  constructor(private readonly host: PoolHost) {}

  /**
   * Record that `bili_video` opened a video.
   * @param bvid - BV id.
   * @param title - its title, bounded.
   * @param subtitles - whether a subtitle page was read; once true it stays true.
   */
  async noteSeen(bvid: string, title: string, subtitles: boolean): Promise<void> {
    await this.host.serialize(async () => {
      const domain = await this.host.ready
      const table = domain.table('seen_videos')
      const before = table.get(bvid)
      await table.put(bvid, { title, at: this.host.now(), subtitles: subtitles || before?.subtitles === true })
      await this.prune(domain)
    })
  }

  /**
   * Keep a graded video for a later share. Refused unless `bili_video` read its subtitles, and
   * once it was shared.
   * @param input - bvid, title, why, evidence, and the 1–5 grade.
   * @returns `saved` with the pool's size, or why it was refused.
   */
  async addCandidate(input: CandidateInput): Promise<{ saved: true; pool: number } | { refused: string }> {
    const why = input.why.trim()
    const evidence = input.evidence.trim()
    if (!Number.isInteger(input.grade) || input.grade < 1 || input.grade > 5) return { refused: 'grade must be an integer from 1 to 5' }
    if (why === '' || evidence === '') return { refused: 'why and evidence must both be non-empty' }
    if (codePoints(why) > POOL_LIMITS.why) return { refused: `why is ${codePoints(why)} characters; the limit is ${POOL_LIMITS.why}` }
    if (codePoints(evidence) > POOL_LIMITS.evidence) return { refused: `evidence is ${codePoints(evidence)} characters; the limit is ${POOL_LIMITS.evidence}` }
    return this.host.serialize(async () => {
      const domain = await this.host.ready
      const seen = domain.table('seen_videos').get(input.bvid)
      if (seen?.subtitles !== true || seen.at < this.host.now() - POOL_LIMITS.seenDays * DAY_MS) return { refused: `read ${input.bvid}'s subtitles with bili_video first; a video is graded only on what you read of it` }
      const before = domain.table('candidates').get(input.bvid)
      if (before?.closed === 'shared') return { refused: `${input.bvid} was already shared with the owner` }
      const title = clean(input.title, 120) || seen.title
      await domain.table('candidates').put(input.bvid, { title, why, evidence, grade: input.grade, at: this.host.now() })
      await this.prune(domain)
      const pool = this.open(domain).length
      this.host.info(`bili: candidate ${input.bvid} graded ${input.grade} (${pool} in the pool)`)
      return { saved: true as const, pool }
    })
  }

  /**
   * Take a candidate out of the pool: the share recommended it, or the account changed its mind.
   * @param bvid - BV id.
   * @param closed - `shared` or `dropped`.
   * @returns `saved`, or why it was refused.
   */
  async closeCandidate(bvid: string, closed: 'shared' | 'dropped'): Promise<{ saved: true } | { refused: string }> {
    return this.host.serialize(async () => {
      const domain = await this.host.ready
      const row = domain.table('candidates').get(bvid)
      if (row === undefined) return { refused: `${bvid} is not in the pool` }
      await domain.table('candidates').put(bvid, { ...row, closed, closedAt: this.host.now() })
      this.host.info(`bili: candidate ${bvid} ${closed}`)
      return { saved: true as const }
    })
  }

  /**
   * Keep one note on the owner's taste, or replace one by its number.
   * @param kind - `likes` or `dislikes`.
   * @param text - at most {@link POOL_LIMITS}`.note` characters.
   * @param replace - number of the note to replace.
   * @returns the note's number, or why it was refused.
   */
  async addTaste(kind: TasteRecord['kind'], text: string, replace?: number): Promise<{ saved: true; seq: number } | { refused: string }> {
    const note = text.trim()
    if (note === '') return { refused: 'the note is empty' }
    if (codePoints(note) > POOL_LIMITS.note) return { refused: `the note is ${codePoints(note)} characters; the limit is ${POOL_LIMITS.note}` }
    return this.host.serialize(async () => {
      const domain = await this.host.ready
      const table = domain.table('taste_notes')
      if (replace !== undefined && table.get(seqKey(replace)) === undefined) return { refused: `there is no taste note ${replace}` }
      const seq = replace ?? Math.max(0, ...[...table.entries()].map(([, row]) => row.seq)) + 1
      await table.put(seqKey(seq), { seq, kind, text: note, at: this.host.now() })
      await this.prune(domain)
      this.host.info(`bili: taste note ${seq} (${kind}, ${codePoints(note)} chars)`)
      return { saved: true as const, seq }
    })
  }

  /**
   * The open candidates, best grade first, then newest.
   * @param limit - rows returned.
   * @returns candidate lines.
   */
  async candidates(limit: number): Promise<CandidateLine[]> {
    return this.open(await this.host.ready).slice(0, limit)
      .map(([bvid, row]) => ({ bvid, title: row.title, grade: row.grade, why: row.why, evidence: row.evidence }))
  }

  /**
   * The taste notes, oldest first.
   * @returns every live note.
   */
  async taste(): Promise<TasteLine[]> {
    const domain = await this.host.ready
    return this.live([...domain.table('taste_notes').entries()], POOL_LIMITS.tasteDays).sort(([, a], [, b]) => a.seq - b.seq).map(([, row]) => ({ seq: row.seq, kind: row.kind, text: row.text }))
  }

  /**
   * The videos opened lately, newest first.
   * @param limit - rows returned.
   * @returns bvid and title.
   */
  async seen(limit: number): Promise<SeenLine[]> {
    const domain = await this.host.ready
    return this.live([...domain.table('seen_videos').entries()], POOL_LIMITS.seenDays).sort(([, a], [, b]) => b.at - a.at).slice(0, limit).map(([bvid, row]) => ({ bvid, title: row.title }))
  }

  /** Open candidates within their days, best grade first, then newest. */
  private open(domain: Domain<typeof biliDomain>): [string, CandidateRecord][] {
    return this.live([...domain.table('candidates').entries()], POOL_LIMITS.candidateDays)
      .filter(([, row]) => row.closed === undefined)
      .sort(([, a], [, b]) => b.grade - a.grade || b.at - a.at)
  }

  /** Rows younger than `days`. */
  private live<V extends { at: number }>(rows: [string, V][], days: number): [string, V][] {
    const since = this.host.now() - days * DAY_MS
    return rows.filter(([, row]) => row.at >= since)
  }

  /** Delete expired rows and all but the newest of each store. */
  private async prune(domain: Domain<typeof biliDomain>): Promise<void> {
    const stores = [
      ['seen_videos', POOL_LIMITS.seen, POOL_LIMITS.seenDays],
      ['candidates', POOL_LIMITS.candidates, POOL_LIMITS.candidateDays],
      ['taste_notes', POOL_LIMITS.taste, POOL_LIMITS.tasteDays],
    ] as const
    for (const [name, kept, days] of stores) {
      const table = domain.table(name)
      const rows: [string, { at: number }][] = [...table.entries()]
      const live = new Set(this.live(rows, days).sort(([, a], [, b]) => b.at - a.at).slice(0, kept).map(([key]) => key))
      for (const [key] of rows) if (!live.has(key)) await table.delete(key)
    }
  }
}
