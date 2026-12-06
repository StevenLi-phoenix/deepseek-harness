/**
 * The write guard of a held courses run: an update to a task the run's collector report lists must not contradict
 * what that report shows the platform holds. A model that sends a full template (`opens_at: "none"` over a platform
 * date, a due time the page does not show) would otherwise write new differences into the records the run is
 * there to reconcile.
 */

type Json = Record<string, unknown>

/** Request fields checked against the report's `evidence`, by kind of comparison. */
const DATE_FIELDS = ['due_at', 'opens_at', 'closes_at', 'late_at'] as const
const TEXT_FIELDS = ['requirements', 'title', 'submission_status'] as const

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function blank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

function words(value: string): string {
  return value.split(/\s+/u).filter(part => part !== '').join(' ')
}

/** The report item whose record is `recordId`, or undefined. */
function itemOf(report: Json, recordId: string): Json | undefined {
  for (const area of Object.values(isRecord(report['areas']) ? report['areas'] : {})) {
    if (!isRecord(area) || !isRecord(area['courses'])) continue
    for (const course of Object.values(area['courses'])) {
      if (!isRecord(course) || !Array.isArray(course['items'])) continue
      for (const item of course['items']) {
        if (isRecord(item) && isRecord(item['record']) && item['record']['id'] === recordId) return item
      }
    }
  }
  return undefined
}

/** The platform's value of a field: the report's `fields.<field>.after` where it lists a difference, else `evidence`. */
function platformValue(item: Json, evidence: Json, field: string): unknown {
  const diff = isRecord(item['fields']) ? item['fields'][field] : undefined
  return isRecord(diff) && 'after' in diff ? diff['after'] : evidence[field]
}

function shown(value: unknown): string {
  return blank(value) ? 'none' : JSON.stringify(value)
}

/**
 * The fields of a task update that contradict the platform values a collector report shows for that task.
 * @param body - the `save_task_observation` request body (dates already normalised, `null` to clear).
 * @param report - the parsed collector report.
 * @returns one sentence per contradicting field; none when the report does not list the task or nothing contradicts.
 */
export function contradictions(body: Readonly<Json>, report: unknown): string[] {
  const id = body['id']
  if (typeof id !== 'string' || !isRecord(report)) return []
  const item = itemOf(report, id)
  const evidence = item === undefined ? undefined : item['evidence']
  if (item === undefined || !isRecord(evidence)) return []
  const readAt = typeof report['read_at'] === 'string' ? report['read_at'] : 'the newest run'
  const problems: string[] = []
  const contradicts = (field: string, platform: unknown): void => {
    problems.push(`${field} ${shown(body[field])} is not what the platform shows in the collector report of ${readAt} (${shown(platform)}): `
      + `send that value, or leave ${field} out`)
  }
  for (const field of DATE_FIELDS) {
    if (!(field in body) || !(field in evidence)) continue
    const sent = body[field]
    const platform = platformValue(item, evidence, field)
    const same = blank(sent) || blank(platform) ? blank(sent) && blank(platform) : Date.parse(String(sent)) === Date.parse(String(platform))
    if (!same) contradicts(field, platform)
  }
  for (const field of TEXT_FIELDS) {
    if (!(field in body) || !(field in evidence)) continue
    const sent = body[field]
    const platform = platformValue(item, evidence, field)
    const same = blank(sent) || blank(platform) ? blank(sent) && blank(platform) : words(String(sent)) === words(String(platform))
    if (!same) contradicts(field, platform)
  }
  return problems
}
