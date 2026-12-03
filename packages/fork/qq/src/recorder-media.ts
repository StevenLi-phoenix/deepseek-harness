/**
 * The recorder's media downloads: a queue that runs two at a time, the size budget, and the fetching of images and voice
 * notes into the data directory. A failed download is noted on its media row and never stops the recorder.
 */

import { detectExtension, fetchCapped, isAllowedMediaUrl, saveMedia } from './media.ts'
import type { OneBotClient } from './onebot.ts'
import type { RecorderConfig } from './protocol.ts'
import { errorText, type RecorderLogger } from './recorder-env.ts'
import type { QqStore } from './store.ts'

const MEDIA_CONCURRENCY = 2

/** What a media download needs to know about its message. */
export interface MediaJob {
  rowId: number
  groupId: string
  at: number
  mediaId: number
  kind: string
  url: string | undefined
  file: string | undefined
  name: string | undefined
}

/** What the downloads need from the recorder. */
export interface MediaEnv {
  readonly store: QqStore
  /** Directory the files are saved under. */
  readonly dataDir: string
  /** Replaced by tests; undefined uses the global `fetch`. */
  readonly fetch: typeof fetch | undefined
  readonly logger: RecorderLogger
  now(): number
  /** The configuration in force. @throws when none has arrived. */
  settings(): RecorderConfig
  /** The current protocol connection, for voice notes the protocol end decodes. */
  client(): OneBotClient | undefined
  /** Count one saved file: an image (`media`) or a voice note (`voices`). */
  saved(kind: 'media' | 'voices'): void
  /** Run a download as background work that `stop()` waits for. */
  track(work: Promise<void>): void
}

/** The download queue. */
export class MediaDownloads {
  private running = 0
  private readonly queue: Array<() => Promise<void>> = []
  private budgetWarnedAt = 0

  /** @param env - the store, the settings, the connection, and the counters. */
  constructor(private readonly env: MediaEnv) {}

  /**
   * Queue the download of one media item.
   * @param item - what the message said about the file.
   */
  enqueue(item: MediaJob): void {
    this.queue.push(() => this.fetchMedia(item))
    this.pump()
  }

  private pump(): void {
    while (this.running < MEDIA_CONCURRENCY && this.queue.length > 0) {
      const job = this.queue.shift()
      /* v8 ignore next -- the loop condition has just checked that the queue is not empty, so `shift()` returns a job */
      if (job === undefined) break
      this.running += 1
      this.env.track(job().finally(() => { this.running -= 1; this.pump() }))
    }
  }

  private overBudget(): boolean {
    const maxTotal = this.env.settings().media.maxTotalBytes
    if (this.env.store.mediaBytes() < maxTotal) return false
    if (this.env.now() - this.budgetWarnedAt > 3_600_000) {
      this.budgetWarnedAt = this.env.now()
      this.env.logger.info(`qq-recorder: downloads reached media.maxTotalBytes (${maxTotal}); new media is not downloaded`)
    }
    return true
  }

  private async fetchMedia(item: MediaJob): Promise<void> {
    const { rowId, groupId, at, mediaId, kind, url, name } = item
    const media = this.env.settings().media
    try {
      if (kind === 'image') {
        if (!media.images || url === undefined || this.overBudget()) return
        if (!isAllowedMediaUrl(url, media.hostSuffixes)) {
          this.env.store.setMediaError(mediaId, 'the address is not on media.hostSuffixes')
          return
        }
        const bytes = await fetchCapped(url, media.maxImageBytes, media.timeoutMs, this.env.fetch)
        const saved = await saveMedia(this.env.dataDir, groupId, at, bytes, detectExtension(bytes, 'image', name))
        this.env.store.setMediaFile(mediaId, { localPath: saved.path, sha256: saved.sha256, bytes: saved.bytes })
        this.env.saved('media')
      } else if (kind === 'voice') {
        await this.fetchVoice(item)
      }
    } catch (error: unknown) {
      this.env.store.setMediaError(mediaId, errorText(error))
      this.env.logger.debug(`qq-recorder: could not fetch ${kind} of message row ${rowId}: ${errorText(error)}`)
    }
  }

  /** Fetch a voice message as MP3 through the protocol end (which decodes QQ's SILK) and keep it. */
  private async fetchVoice(item: MediaJob): Promise<void> {
    const { rowId, groupId, at, mediaId, url, file, name } = item
    const live = this.env.settings()
    if (!live.voice.download || this.overBudget()) return
    let bytes: Buffer | undefined
    const client = this.env.client()
    if (client !== undefined && file !== undefined) {
      try {
        const data = await client.call<{ base64?: string; file?: string }>('get_record', { file, out_format: 'mp3' })
        if (typeof data.base64 === 'string' && data.base64 !== '') bytes = Buffer.from(data.base64, 'base64')
      } catch (error: unknown) {
        this.env.logger.debug(`qq-recorder: get_record failed for message row ${rowId}: ${errorText(error)}`)
      }
    }
    if (bytes === undefined && url !== undefined && isAllowedMediaUrl(url, live.media.hostSuffixes)) {
      bytes = await fetchCapped(url, live.voice.maxBytes, live.media.timeoutMs, this.env.fetch)
    }
    if (bytes === undefined) {
      this.env.store.setMediaError(mediaId, 'the protocol end gave no audio')
      return
    }
    if (bytes.length > live.voice.maxBytes) {
      this.env.store.setMediaError(mediaId, `audio exceeds ${live.voice.maxBytes} bytes`)
      return
    }
    const saved = await saveMedia(this.env.dataDir, groupId, at, bytes, detectExtension(bytes, 'voice', name))
    this.env.store.setMediaFile(mediaId, { localPath: saved.path, sha256: saved.sha256, bytes: saved.bytes })
    this.env.saved('voices')
  }
}
