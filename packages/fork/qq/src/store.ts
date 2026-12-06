/**
 * The recorder's database: one SQLite file (`node:sqlite`) holding the recorded groups' messages and their media. Only the
 * qq-recorder process opens it (DSH reaches the data through the recorder's API). The digest, note, and Session tables
 * of the schema are frozen: nothing writes them any more, and `legacy*` reads them once for DSH's import. Writes are
 * incremental and idempotent: a message is unique by group and QQ message id, so a reconnect or a backfill never doubles
 * a row. Text search runs on an FTS5 index with the trigram tokenizer, which finds any three-character run of Chinese or English text.
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

/** A group the account is in. */
export interface GroupRow {
  groupId: string
  name: string
  memberCount: number | null
  updatedAt: number
}

/** A message to record. */
export interface NewMessage {
  groupId: string
  messageId: string
  seq?: string | undefined
  /** Epoch milliseconds. */
  at: number
  userId: string
  nickname: string
  card: string
  role: string
  text: string
  replyTo?: string | undefined
  kinds: string[]
  /** Segments as the protocol end sent them, for fidelity; dropped when the message is recalled. */
  raw?: string | undefined
  backfilled?: boolean | undefined
}

/** A stored message. */
export interface MessageRow {
  id: number
  groupId: string
  messageId: string
  at: number
  userId: string
  nickname: string
  card: string
  role: string
  text: string
  replyTo: string | null
  kinds: string
  recalled: boolean
}

/** A media item to record. */
export interface NewMedia {
  kind: string
  url?: string | undefined
  file?: string | undefined
  name?: string | undefined
  bytes?: number | undefined
}

/** A stored media item. */
export interface MediaRow {
  id: number
  messageRow: number
  kind: string
  url: string | null
  file: string | null
  name: string | null
  bytes: number | null
  localPath: string | null
  sha256: string | null
  transcript: string | null
  error: string | null
}

/** A digest the plugin stored before the digest state moved to DSH. */
export interface LegacyDigestRow {
  groupId: string
  fromRow: number
  toRow: number
  messageCount: number
  text: string
  model: string
  usage: string | null
  rawPath: string | null
  createdAt: number
}

/** Per-group counts for the group list. */
export interface GroupStats {
  groupId: string
  messages: number
  firstAt: number | null
  lastAt: number | null
}

const SCHEMA_VERSION = 3

type Row = Record<string, unknown>

/** The store. */
export class QqStore {
  private readonly db: DatabaseSync

  /**
   * @param path - the database file, or `:memory:`; its directory is created (mode 0700).
   */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  private migrate(): void {
    const version = Number((this.db.prepare('PRAGMA user_version').get() as Row)['user_version'])
    if (version >= SCHEMA_VERSION) return
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS groups (
        group_id TEXT PRIMARY KEY, name TEXT NOT NULL, member_count INTEGER, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL, message_id TEXT NOT NULL, seq TEXT,
        at INTEGER NOT NULL,
        user_id TEXT NOT NULL, nickname TEXT NOT NULL DEFAULT '', card TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL, reply_to TEXT, kinds TEXT NOT NULL DEFAULT '', raw TEXT,
        recalled INTEGER NOT NULL DEFAULT 0, backfilled INTEGER NOT NULL DEFAULT 0,
        UNIQUE (group_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS messages_group_at ON messages (group_id, at);
      CREATE INDEX IF NOT EXISTS messages_group_user ON messages (group_id, user_id);
      CREATE TABLE IF NOT EXISTS media (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_row INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
        kind TEXT NOT NULL, url TEXT, file TEXT, name TEXT, bytes INTEGER,
        local_path TEXT, sha256 TEXT, transcript TEXT, error TEXT, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS media_message ON media (message_row);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5 (text, content = 'messages', content_rowid = 'id', tokenize = 'trigram');
      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts (rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF text ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
        INSERT INTO messages_fts (rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TABLE IF NOT EXISTS digests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL, from_row INTEGER NOT NULL, to_row INTEGER NOT NULL, message_count INTEGER NOT NULL,
        text TEXT NOT NULL, model TEXT NOT NULL, usage TEXT, raw_path TEXT, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS digests_group ON digests (group_id, created_at);
      CREATE TABLE IF NOT EXISTS group_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL,
        UNIQUE (group_id, text)
      );
      CREATE TABLE IF NOT EXISTS group_sessions (
        group_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at INTEGER NOT NULL, generation INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = ${SCHEMA_VERSION};
    `)
  }

  /** Close the database; the store is unusable afterwards. */
  close(): void {
    this.db.close()
  }

  /**
   * Run `work` in one transaction.
   * @param work - synchronous; an exception rolls the transaction back and is rethrown.
   * @returns what `work` returned.
   */
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error: unknown) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // ---- groups ----

  /**
   * Insert a group or update its name, member count, and update time.
   * @param group - the group; an undefined `memberCount` is stored as null.
   * @param now - the update time in epoch milliseconds.
   */
  upsertGroup(group: { groupId: string; name: string; memberCount?: number | undefined }, now: number): void {
    this.db.prepare(`
      INSERT INTO groups (group_id, name, member_count, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (group_id) DO UPDATE SET name = excluded.name, member_count = excluded.member_count, updated_at = excluded.updated_at
    `).run(group.groupId, group.name, group.memberCount ?? null, now)
  }

  /**
   * Every group the recorder has seen.
   * @returns the groups, ordered by name.
   */
  groups(): GroupRow[] {
    return (this.db.prepare('SELECT group_id, name, member_count, updated_at FROM groups ORDER BY name').all() as Row[]).map(row => ({
      groupId: String(row['group_id']), name: String(row['name']), memberCount: row['member_count'] === null ? null : Number(row['member_count']), updatedAt: Number(row['updated_at']),
    }))
  }

  /**
   * The stored name of a group.
   * @param groupId - the QQ group number.
   * @returns the name, or undefined when the group is unknown.
   */
  groupName(groupId: string): string | undefined {
    const row = this.db.prepare('SELECT name FROM groups WHERE group_id = ?').get(groupId) as Row | undefined
    return row === undefined ? undefined : String(row['name'])
  }

  // ---- messages ----

  /**
   * Record a message and its media; nothing happens when the group already holds that QQ message id.
   * @param message - the message.
   * @param media - its media items, in segment order.
   * @param now - the media rows' creation time in epoch milliseconds.
   * @returns the new row id, or undefined for a duplicate.
   */
  insertMessage(message: NewMessage, media: NewMedia[], now: number): number | undefined {
    return this.transaction(() => {
      const result = this.db.prepare(`
        INSERT OR IGNORE INTO messages (group_id, message_id, seq, at, user_id, nickname, card, role, text, reply_to, kinds, raw, backfilled)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        message.groupId, message.messageId, message.seq ?? null, message.at, message.userId, message.nickname, message.card, message.role,
        message.text, message.replyTo ?? null, message.kinds.join(','), message.raw ?? null, message.backfilled === true ? 1 : 0,
      )
      if (Number(result.changes) === 0) return undefined
      const id = Number(result.lastInsertRowid)
      const insertMedia = this.db.prepare('INSERT INTO media (message_row, kind, url, file, name, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      for (const item of media) {
        insertMedia.run(id, item.kind, item.url ?? null, item.file ?? null, item.name ?? null, item.bytes ?? null, now)
      }
      return id
    })
  }

  /**
   * Whether the group already holds a QQ message id.
   * @param groupId - the QQ group number.
   * @param messageId - the OneBot message id.
   * @returns true when a row exists, recalled or not.
   */
  hasMessage(groupId: string, messageId: string): boolean {
    return this.db.prepare('SELECT 1 FROM messages WHERE group_id = ? AND message_id = ?').get(groupId, messageId) !== undefined
  }

  /**
   * Add words to a stored message (a voice transcript), keeping the search index current.
   * @param rowId - the message row id.
   * @param extra - the text appended to the end of the stored text.
   */
  appendText(rowId: number, extra: string): void {
    this.db.prepare('UPDATE messages SET text = text || ? WHERE id = ?').run(extra, rowId)
  }

  /**
   * Mark a message recalled and drop what it said: its text, its raw segments, and its media rows.
   * @param groupId - the QQ group number.
   * @param messageId - the OneBot message id.
   * @returns the local files of its media that no other row references, for the caller to delete; undefined when the message is unknown.
   */
  recall(groupId: string, messageId: string): string[] | undefined {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT id FROM messages WHERE group_id = ? AND message_id = ?').get(groupId, messageId) as Row | undefined
      if (row === undefined) return undefined
      const id = Number(row['id'])
      const paths = (this.db.prepare('SELECT local_path FROM media WHERE message_row = ? AND local_path IS NOT NULL').all(id) as Row[]).map(r => String(r['local_path']))
      this.db.prepare('DELETE FROM media WHERE message_row = ?').run(id)
      this.db.prepare("UPDATE messages SET text = '', raw = NULL, recalled = 1 WHERE id = ?").run(id)
      return this.unreferenced(paths)
    })
  }

  /**
   * Which of these files no media row points to. Files are content-addressed per group and month, so rows with the same bytes
   * share one path.
   * @param paths - candidate local paths.
   * @returns each distinct path that no row references.
   */
  unreferenced(paths: readonly string[]): string[] {
    const statement = this.db.prepare('SELECT 1 FROM media WHERE local_path = ? LIMIT 1')
    return [...new Set(paths)].filter(path => statement.get(path) === undefined)
  }

  private messageRow(row: Row): MessageRow {
    return {
      id: Number(row['id']), groupId: String(row['group_id']), messageId: String(row['message_id']), at: Number(row['at']), userId: String(row['user_id']),
      nickname: String(row['nickname']), card: String(row['card']), role: String(row['role']), text: String(row['text']),
      replyTo: row['reply_to'] === null ? null : (row['reply_to'] as string | number).toString(), kinds: String(row['kinds']), recalled: Number(row['recalled']) === 1,
    }
  }

  /**
   * Newest messages of a group since `sinceMs`, oldest first.
   * @param groupId - the QQ group number.
   * @param options - `sinceMs` is an inclusive lower bound on the message time in epoch milliseconds (default 0), `limit` the maximum
   *   count, `userId` restricts to one sender; recalled messages are skipped.
   * @returns the messages in time order.
   */
  recent(groupId: string, options: { sinceMs?: number; limit: number; userId?: string }): MessageRow[] {
    const params: SQLInputValue[] = [groupId, options.sinceMs ?? 0]
    let user = ''
    if (options.userId !== undefined) {
      user = ' AND user_id = ?'
      params.push(options.userId)
    }
    params.push(options.limit)
    const rows = this.db.prepare(`SELECT * FROM messages WHERE group_id = ? AND at >= ? AND recalled = 0${user} ORDER BY at DESC, id DESC LIMIT ?`).all(...params) as Row[]
    return rows.map(row => this.messageRow(row)).reverse()
  }

  /**
   * Messages of a group after a row id, oldest first, for the digest.
   * @param groupId - the QQ group number.
   * @param rowId - the exclusive lower bound on the row id.
   * @param limit - the maximum count.
   * @returns the messages in row order; recalled messages are skipped.
   */
  after(groupId: string, rowId: number, limit: number): MessageRow[] {
    return (this.db.prepare('SELECT * FROM messages WHERE group_id = ? AND id > ? AND recalled = 0 ORDER BY id LIMIT ?').all(groupId, rowId, limit) as Row[]).map(row => this.messageRow(row))
  }

  /**
   * Quoted message of `messageId` in a group, when stored.
   * @param groupId - the QQ group number.
   * @param messageId - the OneBot message id.
   * @returns the message, recalled ones included; undefined when not stored.
   */
  byMessageId(groupId: string, messageId: string): MessageRow | undefined {
    const row = this.db.prepare('SELECT * FROM messages WHERE group_id = ? AND message_id = ?').get(groupId, messageId) as Row | undefined
    return row === undefined ? undefined : this.messageRow(row)
  }

  /**
   * Search message text. Three characters or more use the FTS5 trigram index; shorter queries scan with LIKE.
   * @param query - the text to find; surrounding whitespace is trimmed and an empty query matches nothing.
   * @param options - `groupId` limits to one group, `limit` caps the count.
   * @returns the matches, newest first; recalled messages are skipped.
   */
  search(query: string, options: { groupId?: string; limit: number }): MessageRow[] {
    const trimmed = query.trim()
    if (trimmed === '') return []
    const params: SQLInputValue[] = []
    let sql: string
    const group = options.groupId === undefined ? '' : ' AND m.group_id = ?'
    if (Array.from(trimmed).length >= 3) {
      params.push(`"${trimmed.replace(/"/g, '""')}"`)
      if (options.groupId !== undefined) params.push(options.groupId)
      sql = `SELECT m.* FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH ? AND m.recalled = 0${group} ORDER BY m.at DESC LIMIT ?`
    } else {
      params.push(`%${trimmed.replace(/[\\%_]/g, '\\$&')}%`)
      if (options.groupId !== undefined) params.push(options.groupId)
      sql = `SELECT m.* FROM messages m WHERE m.text LIKE ? ESCAPE '\\' AND m.recalled = 0${group} ORDER BY m.at DESC LIMIT ?`
    }
    params.push(options.limit)
    return (this.db.prepare(sql).all(...params) as Row[]).map(row => this.messageRow(row))
  }

  /**
   * Message counts and time range per group.
   * @returns one entry per group that has messages, recalled ones excluded; times are epoch milliseconds.
   */
  stats(): GroupStats[] {
    const rows = this.db.prepare(`
      SELECT m.group_id AS group_id, COUNT(*) AS messages, MIN(m.at) AS first_at, MAX(m.at) AS last_at
      FROM messages m WHERE m.recalled = 0 GROUP BY m.group_id
    `).all() as Row[]
    /* v8 ignore next 3 -- MIN(at) and MAX(at) of a group's rows are never null. */
    return rows.map(row => ({
      groupId: String(row['group_id']), messages: Number(row['messages']),
      firstAt: row['first_at'] === null ? null : Number(row['first_at']), lastAt: row['last_at'] === null ? null : Number(row['last_at']),
    }))
  }

  /**
   * Highest message row id of a group.
   * @param groupId - the QQ group number.
   * @returns the row id, or 0 when the group has no messages.
   */
  lastRow(groupId: string): number {
    const row = this.db.prepare('SELECT MAX(id) AS id FROM messages WHERE group_id = ?').get(groupId) as Row
    return row['id'] === null ? 0 : Number(row['id'])
  }

  // ---- media ----

  /**
   * Media rows of one message.
   * @param rowId - the message row id.
   * @returns the rows in segment order.
   */
  mediaOf(rowId: number): MediaRow[] {
    return (this.db.prepare('SELECT * FROM media WHERE message_row = ? ORDER BY id').all(rowId) as Row[]).map(row => this.mediaRow(row))
  }

  private mediaRow(row: Row): MediaRow {
    const text = (value: unknown): string | null => (value === null ? null : (value as string | number).toString())
    return {
      id: Number(row['id']), messageRow: Number(row['message_row']), kind: String(row['kind']), url: text(row['url']), file: text(row['file']), name: text(row['name']),
      bytes: row['bytes'] === null ? null : Number(row['bytes']), localPath: text(row['local_path']), sha256: text(row['sha256']), transcript: text(row['transcript']), error: text(row['error']),
    }
  }

  /**
   * Media rows of several messages, by message row, in segment order.
   * @param rowIds - message row ids; a message without media has no entry in the result.
   * @returns a map from message row id to its media rows.
   */
  mediaForMessages(rowIds: readonly number[]): Map<number, MediaRow[]> {
    const found = new Map<number, MediaRow[]>()
    for (let at = 0; at < rowIds.length; at += 500) {
      const part = rowIds.slice(at, at + 500)
      const rows = this.db.prepare(`SELECT * FROM media WHERE message_row IN (${part.map(() => '?').join(',')}) ORDER BY id`).all(...part) as Row[]
      for (const row of rows) {
        const media = this.mediaRow(row)
        found.set(media.messageRow, [...found.get(media.messageRow) ?? [], media])
      }
    }
    return found
  }

  /**
   * One media row with the group of its message.
   * @param mediaId - the media row id.
   * @returns the row, or undefined when it does not exist.
   */
  mediaById(mediaId: number): (MediaRow & { groupId: string }) | undefined {
    const row = this.db.prepare('SELECT media.*, messages.group_id AS group_id FROM media JOIN messages ON messages.id = media.message_row WHERE media.id = ?').get(mediaId) as Row | undefined
    return row === undefined ? undefined : { ...this.mediaRow(row), groupId: String(row['group_id']) }
  }

  /**
   * Record the downloaded file of a media row and clear its error.
   * @param mediaId - the media row id.
   * @param file - the local path, content hash, and size in bytes.
   */
  setMediaFile(mediaId: number, file: { localPath: string; sha256: string; bytes: number }): void {
    this.db.prepare('UPDATE media SET local_path = ?, sha256 = ?, bytes = ?, error = NULL WHERE id = ?').run(file.localPath, file.sha256, file.bytes, mediaId)
  }

  /**
   * Record why a media row could not be downloaded.
   * @param mediaId - the media row id.
   * @param error - the reason; stored cut to 300 characters.
   */
  setMediaError(mediaId: number, error: string): void {
    this.db.prepare('UPDATE media SET error = ? WHERE id = ?').run(error.slice(0, 300), mediaId)
  }

  /**
   * Store the speech transcript of a media row.
   * @param mediaId - the media row id.
   * @param transcript - the transcribed text.
   */
  setTranscript(mediaId: number, transcript: string): void {
    this.db.prepare('UPDATE media SET transcript = ? WHERE id = ?').run(transcript, mediaId)
  }

  /**
   * Bytes of downloaded media on disk, by the rows.
   * @returns the sum of `bytes` over rows that have a local file.
   */
  mediaBytes(): number {
    const row = this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM media WHERE local_path IS NOT NULL').get() as Row
    return Number(row['total'])
  }

  /**
   * Downloaded media older than `beforeMs`, for retention.
   * @param beforeMs - the cutoff in epoch milliseconds, compared with the time of the message.
   * @returns the media row ids and local paths.
   */
  expiredMedia(beforeMs: number): Array<{ id: number; localPath: string }> {
    return (this.db.prepare(`
      SELECT media.id AS id, media.local_path AS local_path FROM media JOIN messages ON messages.id = media.message_row
      WHERE media.local_path IS NOT NULL AND messages.at < ?
    `).all(beforeMs) as Row[]).map(row => ({ id: Number(row['id']), localPath: String(row['local_path']) }))
  }

  /**
   * Forget the local file of a media row (the caller deletes the file).
   * @param mediaId - the media row id.
   */
  clearMediaFile(mediaId: number): void {
    this.db.prepare('UPDATE media SET local_path = NULL WHERE id = ?').run(mediaId)
  }

  /**
   * Delete messages older than `beforeMs` with their media rows (the index follows).
   * @param beforeMs - the cutoff in epoch milliseconds.
   * @returns how many messages went and the local files of their media that no remaining row references, for the caller to delete.
   */
  pruneMessages(beforeMs: number): { messages: number; files: string[] } {
    return this.transaction(() => {
      const files = (this.db.prepare(`
        SELECT media.local_path AS local_path FROM media JOIN messages ON messages.id = media.message_row
        WHERE messages.at < ? AND media.local_path IS NOT NULL
      `).all(beforeMs) as Row[]).map(row => String(row['local_path']))
      const result = this.db.prepare('DELETE FROM messages WHERE at < ?').run(beforeMs)
      return { messages: Number(result.changes), files: this.unreferenced(files) }
    })
  }

  // ---- frozen digest state (read once for DSH's import) ----

  /**
   * Every digest the plugin stored here before the digest state moved to DSH, oldest first.
   * @returns the digest rows, with row-id ranges instead of cursors.
   */
  legacyDigests(): LegacyDigestRow[] {
    return (this.db.prepare('SELECT * FROM digests ORDER BY id').all() as Row[]).map(row => ({
      groupId: String(row['group_id']), fromRow: Number(row['from_row']), toRow: Number(row['to_row']), messageCount: Number(row['message_count']),
      text: String(row['text']), model: String(row['model']), usage: row['usage'] as string | null,
      rawPath: row['raw_path'] as string | null, createdAt: Number(row['created_at']),
    }))
  }

  /**
   * Every group note stored before the move, oldest first.
   * @returns the notes.
   */
  legacyNotes(): Array<{ groupId: string; text: string; createdAt: number }> {
    return (this.db.prepare('SELECT group_id, text, created_at FROM group_notes ORDER BY id').all() as Row[])
      .map(row => ({ groupId: String(row['group_id']), text: String(row['text']), createdAt: Number(row['created_at']) }))
  }

  /**
   * Every resident digest Session stored before the move.
   * @returns one entry per group.
   */
  legacySessions(): Array<{ groupId: string; sessionId: string; createdAt: number; generation: number }> {
    return (this.db.prepare('SELECT group_id, session_id, created_at, generation FROM group_sessions').all() as Row[])
      .map(row => ({ groupId: String(row['group_id']), sessionId: String(row['session_id']), createdAt: Number(row['created_at']), generation: Number(row['generation']) }))
  }

  /**
   * Every distinct (member, nickname, card) combination the group's recorded messages carry.
   * @param groupId - the QQ group number.
   * @returns the combinations; entries where both nickname and card are empty are left out.
   */
  members(groupId: string): Array<{ userId: string; nickname: string; card: string }> {
    const rows = this.db.prepare('SELECT DISTINCT user_id, nickname, card FROM messages WHERE group_id = ? AND (nickname <> \'\' OR card <> \'\')').all(groupId) as Row[]
    return rows.map(row => ({ userId: String(row['user_id']), nickname: String(row['nickname']), card: String(row['card']) }))
  }

  // ---- meta ----

  /**
   * A stored setting.
   * @param key - the setting name.
   * @returns the value, or undefined when it is not set.
   */
  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined
    return row === undefined ? undefined : String(row['value'])
  }

  /**
   * Store a setting.
   * @param key - the setting name.
   * @param value - the value, replacing any previous one.
   */
  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
  }
}
