/** The recorder's retention: expired downloads and old raw messages are removed, and the files only they used with them. */

import { removeMedia } from './media.ts'
import type { RecorderConfig } from './protocol.ts'
import type { RecorderLogger } from './recorder-env.ts'
import type { QqStore } from './store.ts'

/**
 * Apply the retention windows: raw messages older than `retention.textDays`, downloads older than `media.retainDays`.
 * @param env - the store, the settings in force, the clock, and the log sink.
 */
export async function prune(env: {
  readonly store: QqStore
  readonly logger: RecorderLogger
  now(): number
  settings(): RecorderConfig
}): Promise<void> {
  const { retainDays } = env.settings().media
  if (retainDays > 0) {
    const expired = env.store.expiredMedia(env.now() - retainDays * 86_400_000)
    for (const item of expired) {
      env.store.clearMediaFile(item.id)
      // Rows with the same bytes share one file; it goes with the last of them.
      if (env.store.unreferenced([item.localPath]).length > 0) await removeMedia(item.localPath)
    }
    if (expired.length > 0) env.logger.info(`qq-recorder: removed ${expired.length} download(s) older than ${retainDays} day(s)`)
  }
  const { textDays } = env.settings().retention
  if (textDays > 0) {
    const gone = env.store.pruneMessages(env.now() - textDays * 86_400_000)
    for (const path of gone.files) await removeMedia(path)
    if (gone.messages > 0) env.logger.info(`qq-recorder: deleted ${gone.messages} message(s) older than ${textDays} day(s) and ${gone.files.length} file(s)`)
  }
}
