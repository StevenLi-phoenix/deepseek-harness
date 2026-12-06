/**
 * The `courses_observe` call that resolves one collector report item, built from the report itself: the record's id and
 * version, the platform's value of each differing field, and the item's identity. A held run's continuation hands these
 * over so a Round sends them instead of re-reading the report and the records for each item.
 */

/** A report item's proposed write. */
export interface ProposedWrite {
  /** What to do before sending (`courses_get` for a link, `courses_find` for a create), or that it is sent as given. */
  readonly step: string
  /** The `courses_observe` arguments. */
  readonly args: Readonly<Record<string, unknown>>
  /** Differences the arguments do not carry, each with what to do about it. */
  readonly byHand: readonly string[]
}

type Json = Record<string, unknown>

/** Fields `courses_observe` clears with "none" and otherwise takes the platform's value of. */
const CLEARABLE = new Set(['due_at', 'late_at', 'opens_at', 'closes_at', 'requirements', 'date_warning', 'deadline_certainty'])
/** Platform text longer than this is pointed to in the report instead of copied into the continuation. */
export const MAX_COPIED_TEXT = 4000

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function present(value: unknown): boolean {
  return value !== null && value !== undefined && value !== ''
}

/** The argument that writes the platform's value: "none" for a value the platform no longer shows. */
function cleared(value: unknown): unknown {
  return present(value) ? value : 'none'
}

/** `fields.attachments.added` as `courses_observe` materials. */
function addedMaterials(diff: Json): Json[] {
  const added = Array.isArray(diff['added']) ? diff['added'].filter(isRecord) : []
  return added.flatMap(file => (str(file['name']) === '' ? [] : [{ title: str(file['name']), ...str(file['url']) === '' ? {} : { url: str(file['url']) } }]))
}

/**
 * The write that resolves one report item.
 * @param course - the course key the report files the item under (a `courses_observe` course).
 * @param item - the report item.
 * @param readAt - the report's collector run time, named in `observed`.
 * @param reportPath - the report file, named for text too long to copy.
 * @returns the write, or undefined for an outcome no single write resolves (unchanged, ambiguous, or one without a record).
 */
export function proposedWrite(course: string, item: Json, readAt: string, reportPath: string): ProposedWrite | undefined {
  const outcome = str(item['outcome'])
  const key = str(item['key'])
  const url = str(item['url'])
  const title = str(item['title']).trim()
  const observed = `Collector report of ${readAt}: "${title}" as the platform shows it`
  const byHand: string[] = []
  const text = (field: string, value: unknown): unknown => {
    if (typeof value !== 'string' || value.length <= MAX_COPIED_TEXT) return value
    byHand.push(`${field}: the platform text is ${value.length} characters; send it from the report's fields.${field}.after (or evidence.${field}) of ${key} in ${reportPath}`)
    return undefined
  }
  if (outcome === 'create') {
    const evidence = isRecord(item['evidence']) ? item['evidence'] : {}
    const requirements = text('requirements', evidence['requirements'])
    const args: Json = {
      expected_version: 0,
      course,
      title: str(evidence['title']).trim() || title,
      ...str(item['kind']) === 'quiz' ? { category: 'quiz' } : {},
      url,
      observed,
      due_at: cleared(evidence['due_at']),
      ...present(evidence['opens_at']) ? { opens_at: evidence['opens_at'] } : {},
      ...present(evidence['closes_at']) ? { closes_at: evidence['closes_at'] } : {},
      ...typeof requirements === 'string' && requirements !== '' ? { requirements } : {},
      ...isRecord(item['identity']) ? { platform_identity: item['identity'] } : {},
    }
    return { step: 'search with courses_find by a short title word; when no record is this item, send', args, byHand }
  }
  if (outcome !== 'changed' && outcome !== 'backfill' && outcome !== 'link') return undefined
  const record = isRecord(item['record']) ? item['record'] : undefined
  if (record === undefined || str(record['id']) === '' || typeof record['version'] !== 'number') return undefined
  const args: Json = { id: str(record['id']), expected_version: record['version'], url, observed }
  for (const [field, diff] of Object.entries(isRecord(item['fields']) ? item['fields'] : {})) {
    if (!isRecord(diff)) continue
    const after = diff['after']
    if (field === 'attachments') {
      const materials = addedMaterials(diff)
      if (materials.length > 0) args['materials'] = materials
      if (Array.isArray(diff['removed']) && diff['removed'].length > 0) byHand.push('attachments removed on the platform stay among the saved materials; no write removes them')
    } else if (field === 'title') {
      args['title'] = after
    } else if (field === 'submission_status') {
      args['submission_status'] = after
      args['submission_url'] = url
    } else if (CLEARABLE.has(field)) {
      const value = text(field, cleared(after))
      if (value !== undefined) args[field] = value
    } else {
      byHand.push(`${field}: no courses_observe argument writes it`)
    }
  }
  if (isRecord(item['write'])) Object.assign(args, item['write'])
  const step = outcome === 'link'
    ? `read ${str(record['id'])} with courses_get; when it is the same work as this item, send`
    : 'send'
  return { step, args, byHand }
}
