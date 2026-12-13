import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetTrackerRows, IssueItems, type OwnerAction, listTrackerRows, OWNER_REASON_VALUES, storedTrackerRow, TrackerHttpError, trackerCall, writeTrackerRow } from '../src/operations.ts'

/** The URL a fetch call was given, whichever of the three input forms it took. */
function requestURL(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const row = { operation: 'append' as const, company: 'Example Corp', role: 'Software Engineer', url: 'https://jobs.lever.co/example/123', status: 'queued' as const, step: 3, note: 'At the contact details page', location: 'NYC', source: 'company_site' }

describe('narrow tracker calls', () => {
  afterEach(() => {
    forgetTrackerRows()
    vi.useRealTimers()
  })

  it('builds one fixed endpoint selector with a JSON body, never a file or command string', () => {
    expect(trackerCall(row)).toEqual(['add_application', JSON.stringify({ company: row.company, role: row.role, url: row.url, status: 'queued', notes: `Step 3: ${row.note}`, location: 'NYC', source: 'company_site' })])
    expect(trackerCall({ ...row, operation: 'update', id: 'abcdef00-0000-4000-8000-000000000042' })[0]).toBe('update_application')
  })

  it('records only the step when an unfinished row has no note', () => {
    expect(JSON.parse(trackerCall({ ...row, note: undefined })[1])).toMatchObject({ notes: 'Step 3' })
    expect(JSON.parse(trackerCall({ ...row, step: undefined, note: undefined })[1])).not.toHaveProperty('notes')
  })

  it('sends the fields the tracker API requires and records the application date', () => {
    const applied = { ...row, status: 'applied', step: undefined, note: 'Greenhouse confirmation page', date_applied: '2026-11-27', visa_flag: true, requires_cover_letter: false, deadline: '2026-12-15' }
    expect(JSON.parse(trackerCall(applied)[1])).toEqual({
      company: row.company, role: row.role, url: row.url, status: 'applied', notes: 'Greenhouse confirmation page', location: 'NYC',
      source: 'company_site', date_applied: '2026-11-27', deadline: '2026-12-15', visa_flag: true, requires_cover_letter: false,
    })
    expect(() => trackerCall({ ...applied, date_applied: undefined })).toThrow(/date_applied/u)
    expect(() => trackerCall({ ...row, location: undefined })).toThrow(/location/u)
    expect(() => trackerCall({ ...row, source: undefined })).toThrow(/source/u)
    // An update keeps the stored location and source.
    expect(JSON.parse(trackerCall({ ...row, operation: 'update', id: 'abcdef00-0000-4000-8000-000000000042', location: undefined, source: undefined })[1])).not.toHaveProperty('location')
  })

  it('posts one JSON row to the pinned HTTPS endpoint, does not follow redirects and redacts the token', async () => {
    const token = 'test-bearer'; const signal = new AbortController().signal
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(`response ${token}`))
    await expect(writeTrackerRow(row, token, signal, request)).resolves.toBe('response [redacted]')
    expect(request).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledWith('https://mcp.lishuyu.app/api/jobtracker/add_application', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      redirect: 'error', signal: expect.any(AbortSignal) as AbortSignal, body: trackerCall(row)[1],
    })
  })

  it('lists only through the fixed tracker endpoint with the supported status field', async () => {
    const signal = new AbortController().signal
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('[]'))
    expect(await listed({ status: 'queued' }, request)).toEqual({ filter: { status: 'queued' }, matched: 0, rows: [] })
    expect(request).toHaveBeenCalledWith('https://mcp.lishuyu.app/api/jobtracker/list_applications', expect.objectContaining({ body: '{"status":"queued"}', redirect: 'error' }))
    await expect(listTrackerRows({ status: 'pending' }, 'test-bearer', signal, request)).rejects.toThrow(/unsupported tracker status/iu)
    expect(request).toHaveBeenCalledOnce()
  })

  const stored = (id: number, company: string, role: string, status: string, notes = '', url = `https://jobs.example.com/${id}`) => ({
    id: `abcdef00-0000-4000-8000-${String(id).padStart(12, '0')}`, status, company, role, location: 'NYC', source: 'company_site', url,
    deadline: null, date_applied: status === 'applied' ? '2026-11-20' : null, notes, requires_cover_letter: false, visa_flag: false,
    created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-27T00:00:00Z',
  })
  const envelope = (rows: unknown[]) => new Response(JSON.stringify({ ok: true, service: 'jobtracker', tool: 'list_applications', result: rows }))
  // One body over the 16 MB one-answer cap, so the next read must go to the tracker's pages.
  const OVER_CAP = 'x'.repeat(16_000_001)
  interface Listed {
    filter: unknown
    matched: number
    omitted?: number
    note?: string
    rows: { id: string; status: string; notes: string }[]
  }
  const listed = async (filter: Parameters<typeof listTrackerRows>[0], request: typeof fetch): Promise<Listed> =>
    JSON.parse(await listTrackerRows(filter, 'test-bearer', new AbortController().signal, request)) as Listed
  const ids = (result: Listed) => result.rows.map(row => row.id)

  it('finds a posting by company and role across every status, ignoring case, punctuation and a missing req number', async () => {
    const rows = [
      stored(1, 'Shield AI', '2027 Summer Intern - Software Engineering', 'applied', 'Submitted via Lever'),
      stored(2, 'Shield AI', 'Flight Software Intern', 'skipped'),
      stored(3, 'TikTok Inc.', 'Software Engineer Graduate', 'queued'),
    ]
    const request = vi.fn<typeof fetch>().mockImplementation(async () => envelope(rows))
    // Codex fills status with an enum value; a company search ignores it.
    const found = await listed({ status: 'rejected', company: 'shield ai', role: '2027 Summer Intern – Software Engineering - 5815' }, request)
    expect(request).toHaveBeenLastCalledWith('https://mcp.lishuyu.app/api/jobtracker/list_applications', expect.objectContaining({ body: '{}' }))
    expect(found.matched).toBe(1)
    expect(found.rows[0]).toMatchObject({ id: rows[0]!.id, status: 'applied', notes: 'Submitted via Lever' })
    expect(ids(await listed({ company: 'TikTok' }, request))).toEqual([rows[2]!.id])
    expect(ids(await listed({ url: 'https://www.jobs.example.com/2/?utm_source=x' }, request))).toEqual([rows[1]!.id])
    // A role that matches nothing falls back to every row for the company, so a lookup never dead-ends.
    expect(await listed({ company: 'Shield AI', role: 'Hardware Intern' }, request)).toMatchObject({ matched: 2, note: expect.stringMatching(/every row for the company/u) as string })
    expect(await listed({ company: 'Nobody Corp' }, request)).toMatchObject({ matched: 0, rows: [] })
  })

  it('lists every status without filters and tolerates rows without a URL or notes', async () => {
    const rows = [stored(1, 'Example Corp', 'Engineer', 'queued', 'Has notes'), { ...stored(2, 'Example Corp', 'Engineer', 'applied'), url: null, notes: null }]
    const request = vi.fn<typeof fetch>().mockImplementation(async () => envelope(rows))
    const all = await listed({}, request)
    expect(request).toHaveBeenLastCalledWith('https://mcp.lishuyu.app/api/jobtracker/list_applications', expect.objectContaining({ body: '{}' }))
    expect(all).toMatchObject({ filter: { status: 'all' }, matched: 2 })
    expect(all.rows[1]).toMatchObject({ id: rows[1]!.id, notes: '' })
    expect(ids(await listed({ url: 'https://jobs.example.com/1' }, request))).toEqual([rows[0]!.id])
  })

  it('bounds a large list to 40 rows with shortened notes, and reads past the write size cap', async () => {
    const signal = new AbortController().signal
    const rows = Array.from({ length: 300 }, (_, index) => stored(index, `Company ${index}`, 'Engineer', 'applied', 'n'.repeat(900)))
    const request = vi.fn<typeof fetch>().mockImplementation(async () => envelope(rows))
    const text = await listTrackerRows({ status: 'applied' }, 'test-bearer', signal, request)
    const page = JSON.parse(text) as Listed
    expect(page).toMatchObject({ matched: 300, omitted: 260 })
    expect(page.rows).toHaveLength(40)
    expect(page.rows[0]!.notes.length).toBeLessThanOrEqual(303)
    expect(text.length).toBeLessThan(30_000)
    const one = await listed({ company: 'Company 299', role: 'Engineer' }, request)
    expect(one.rows[0]!.notes).toHaveLength(900)
  })

  it('pages past the first 40 rows with offset and names the next offset', async () => {
    const signal = new AbortController().signal
    const rows = Array.from({ length: 90 }, (_, index) => stored(index, `Company ${index}`, 'Engineer', 'queued'))
    const request = vi.fn<typeof fetch>().mockImplementation(async () => envelope(rows))
    const first = JSON.parse(await listTrackerRows({ status: 'queued' }, 'test-bearer', signal, request)) as Listed & { hint: string }
    expect(first.hint).toBe('Newest first; list again with offset 40 for the next 40 rows, or add company, role or url to narrow.')
    const second = JSON.parse(await listTrackerRows({ status: 'queued', offset: 40 }, 'test-bearer', signal, request)) as Listed & { hint: string; offset: number }
    expect(second).toMatchObject({ matched: 90, offset: 40, omitted: 50 })
    expect(second.rows[0]!.id).toBe(rows[40]!.id)
    expect(second.hint).toBe('Newest first; list again with offset 80 for the next 10 rows, or add company, role or url to narrow.')
    const last = JSON.parse(await listTrackerRows({ status: 'queued', offset: 80 }, 'test-bearer', signal, request)) as Listed & { hint: string }
    expect(last.rows).toHaveLength(10)
    expect(last.hint).toBe('Newest first; add company, role or url to narrow.')
    await expect(listTrackerRows({ status: 'queued', offset: -1 }, 'test-bearer', signal, request)).rejects.toThrow('Offset must be a whole number of rows from 0 (got -1).')
  })

  it('fetches rows by UUID prefix across every status and narrows a list by note text', async () => {
    const rows = [
      stored(1, 'Garmin', 'Software Intern', 'queued', 'Screened: eligible — prescreen.  Step 0: sweep'),
      stored(2, 'Garmin', 'Firmware Intern', 'queued', 'Step 0: sweep. Not yet reviewed'),
      stored(3, 'NVIDIA', 'Simulation Intern', 'applied', 'Screened: eligible — prescreen. Submitted'),
    ]
    const request = vi.fn<typeof fetch>().mockImplementation(async () => envelope(rows))
    const byId = await listed({ ids: `${rows[0]!.id.slice(0, 8)}, ${rows[2]!.id}`, status: 'queued' }, request)
    expect(request).toHaveBeenLastCalledWith('https://mcp.lishuyu.app/api/jobtracker/list_applications', expect.objectContaining({ body: '{}' }))
    // Fixture ids share their first 8 characters, so the short prefix matches all three and the full UUID adds nothing.
    expect(byId.matched).toBe(3)
    expect(ids(await listed({ ids: rows[2]!.id }, request))).toEqual([rows[2]!.id])
    expect(await listed({ ids: 'ffffffff' }, request)).toMatchObject({ matched: 0, rows: [] })
    const eligible = await listed({ status: 'queued', notesContain: 'screened:   ELIGIBLE' }, request)
    expect(eligible).toMatchObject({ filter: { status: 'queued', notes_contain: 'screened:   ELIGIBLE' }, matched: 2 })
    expect(ids(await listed({ company: 'Garmin', notesContain: 'Screened: eligible' }, request))).toEqual([rows[0]!.id])
    await expect(listed({ ids: 'abc' }, request)).rejects.toThrow(/first 8 or more characters/u)
    await expect(listed({ ids: 'not-a-uuid-value' }, request)).rejects.toThrow(/first 8 or more characters/u)
  })

  it('names a tracker response over the size cap instead of reporting a failed request', async () => {
    const signal = new AbortController().signal
    const overCap = OVER_CAP
    const request = vi.fn<typeof fetch>().mockImplementation(async () => new Response(overCap))
    await expect(listTrackerRows({ status: 'applied' }, 'test-bearer', signal, request)).rejects.toThrow(/^Jobtracker response exceeded the size limit\.$/u)
    // A runaway answer is refused after the paged fallback's first page, not swallowed.
    expect(request).toHaveBeenCalledTimes(2)
    request.mockResolvedValueOnce(new Response('not json'))
    await expect(listTrackerRows({ status: 'applied' }, 'test-bearer', signal, request)).rejects.toThrow(/unexpected list response/u)
    await expect(listTrackerRows({ company: 'Example\u0000' }, 'test-bearer', signal, request)).rejects.toThrow(/plain text/u)
  })

  it('reads a table too large for one answer from the tracker pages, same filter and full notes', async () => {
    // 2026-12-13: the table reached 8,444 rows / 8.2 MB, so company and id lookups read it page by page.
    const rows = Array.from({ length: 1_200 }, (_, index) => stored(index, `Firm-${String(index).padStart(4, '0')}`, 'Engineer', 'queued', 'n'.repeat(900)))
    const overCap = OVER_CAP
    const bodies: string[] = []
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = init?.body
      const body = typeof sent === 'string' ? sent : ''
      bodies.push(body)
      if (!body.includes('offset')) return new Response(overCap)
      const offset = (JSON.parse(body) as { offset: number }).offset
      const items = rows.slice(offset, offset + 500)
      return new Response(JSON.stringify({ ok: true, service: 'jobtracker', tool: 'list_applications', result: { total: rows.length, offset, limit: 500, next_offset: offset + items.length, items } }))
    })
    const found = await listed({ company: 'Firm-1199' }, request)
    expect(found.matched).toBe(1)
    expect(found.rows[0]).toMatchObject({ id: rows[1_199]!.id, notes: 'n'.repeat(900) })
    // The first answer is the REST bare read; every page after it carries the same filter and asks for full notes.
    expect(bodies[0]).toBe('{}')
    expect(JSON.parse(bodies[1]!)).toMatchObject({ limit: 500, offset: 0, full_notes: true })
    expect(JSON.parse(bodies[2]!)).toMatchObject({ limit: 500, offset: 500, full_notes: true })
    expect(JSON.parse(bodies[3]!)).toMatchObject({ limit: 500, offset: 1_000, full_notes: true })
    expect(bodies).toHaveLength(4)
  })

  it('reads the stored row an id-only update names through the pages, not the whole-table answer', async () => {
    const signal = new AbortController().signal
    forgetTrackerRows()
    const rows = Array.from({ length: 600 }, (_, index) => stored(index, `Firm-${String(index).padStart(4, '0')}`, 'Engineer', 'queued', `Step 1: notes ${String(index)}`))
    const overCap = OVER_CAP
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = init?.body
      const body = typeof sent === 'string' ? sent : ''
      if (!body.includes('offset')) return new Response(overCap)
      const offset = (JSON.parse(body) as { offset: number }).offset
      const items = rows.slice(offset, offset + 500)
      return new Response(JSON.stringify({ result: { total: rows.length, offset, limit: 500, next_offset: offset + items.length, items } }))
    })
    const found = await storedTrackerRow(rows[599]!.id, 'test-bearer', signal, request)
    expect(found).toMatchObject({ company: 'Firm-0599', role: 'Engineer', status: 'queued', notes: 'Step 1: notes 599' })
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('lists a row that a write moved onto two pages once, not twice', async () => {
    forgetTrackerRows()
    const rows = Array.from({ length: 501 }, (_, index) => stored(index, `Firm-${String(index).padStart(4, '0')}`, 'Engineer', 'queued'))
    const overCap = OVER_CAP
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = init?.body
      const body = typeof sent === 'string' ? sent : ''
      if (!body.includes('offset')) return new Response(overCap)
      const offset = (JSON.parse(body) as { offset: number }).offset
      // The write that lands mid-read moves rows[499] to the top, so the walk meets it on the second page too.
      const items = offset === 0 ? rows.slice(0, 500) : [rows[499]!, ...rows.slice(500, 501)]
      return new Response(JSON.stringify({ result: { total: rows.length, offset, limit: 500, next_offset: offset + items.length, items } }))
    })
    const page = await listed({ status: 'queued' }, request)
    expect(page.matched).toBe(501)
    expect(new Set(page.rows.map(row => row.id)).size).toBe(page.rows.length)
  })

  it('ends a paged read at the size error when a page is not a list page', async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = init?.body
      return typeof sent === 'string' && sent.includes('offset') ? new Response('not a page') : new Response(OVER_CAP)
    })
    await expect(listed({ status: 'queued' }, request)).rejects.toThrow(/unexpected list response/u)
  })

  it('stops at an empty page when the paged answer carries no total', async () => {
    const rows = [stored(1, 'Firm-1', 'Engineer', 'queued'), stored(2, 'Firm-2', 'Engineer', 'queued')]
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = init?.body
      if (typeof sent !== 'string' || !sent.includes('offset')) return new Response(OVER_CAP)
      const offset = (JSON.parse(sent) as { offset: number }).offset
      const items = offset === 0 ? rows : []
      return new Response(JSON.stringify({ result: { items } }))
    })
    const page = await listed({ status: 'queued' }, request)
    expect(page.matched).toBe(2)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('stops after the page cap instead of walking a list that never ends', async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = init?.body
      if (typeof sent !== 'string' || !sent.includes('offset')) return new Response(OVER_CAP)
      const offset = (JSON.parse(sent) as { offset: number }).offset
      return new Response(JSON.stringify({ result: { items: [stored(offset, `Firm-${String(offset)}`, 'Engineer', 'queued')] } }))
    })
    await expect(listed({ status: 'queued' }, request)).rejects.toThrow(/100 pages without reaching the end/u)
    expect(request).toHaveBeenCalledTimes(101)
  })

  it('keeps a status filter on the paged fallback and reads no row twice', async () => {
    const rows = Array.from({ length: 3 }, (_, index) => stored(index, `Company ${index}`, 'Engineer', 'applied'))
    const overCap = OVER_CAP
    const bodies: string[] = []
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = init?.body
      const body = typeof sent === 'string' ? sent : ''
      bodies.push(body)
      if (!body.includes('offset')) return new Response(overCap)
      return new Response(JSON.stringify({ result: { total: rows.length, offset: 0, limit: 500, next_offset: null, items: rows } }))
    })
    const page = await listed({ status: 'applied' }, request)
    expect(page).toMatchObject({ matched: 3 })
    expect(JSON.parse(bodies[1]!)).toMatchObject({ status: 'applied', limit: 500, offset: 0, full_notes: true })
  })

  it('refuses missing credentials and large or unsuccessful responses without exposing either', async () => {
    const request = vi.fn<typeof fetch>()
    const signal = new AbortController().signal
    await expect(writeTrackerRow(row, undefined, signal, request)).rejects.toThrow(/service environment/u)
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(new Response('test-bearer', { status: 403 }))
    await expect(writeTrackerRow(row, 'test-bearer', signal, request)).rejects.toThrow(/^Jobtracker returned an unsuccessful/u)
    request.mockResolvedValueOnce(new Response('x'.repeat(50_001)))
    await expect(writeTrackerRow(row, 'test-bearer', signal, request)).rejects.toThrow(/^Jobtracker response exceeded the size limit; do not assume the write landed/u)
    request.mockResolvedValueOnce(new Response(null))
    await expect(writeTrackerRow(row, 'test-bearer', signal, request)).rejects.toThrow(/^Jobtracker returned no response body; do not assume the write landed\.$/u)
    request.mockRejectedValueOnce(new TypeError('fetch failed: Authorization: Bearer test-bearer'))
    await expect(writeTrackerRow(row, 'test-bearer', signal, request)).rejects.toThrow(/^The fixed jobtracker request did not complete; do not assume the write landed\.$/u)
  })

  // 2026-11-28 11:41 ET every DSH lookup failed with HTTP 429: the account allows 200 tracker reads an hour, and each
  // lookup reads every row, so one read answers lookups for two minutes and this host's writes keep it current.
  it('answers lookups for two minutes from one shared read of every row, kept current by writes', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-28T16:00:00Z'), toFake: ['Date'] })
    const signal = new AbortController().signal
    const rows = [stored(1, 'Shield AI', 'Flight Software Intern', 'queued'), stored(2, 'TikTok', 'Software Engineer Graduate', 'applied')]
    const added = stored(3, 'Affirm', 'IT Engineer Intern', 'queued')
    const request = vi.fn<typeof fetch>().mockImplementation(async url =>
      requestURL(url).endsWith('/list_applications') ? envelope(rows)
        : new Response(JSON.stringify({ ok: true, service: 'jobtracker', tool: 'add_application', result: added })))
    const lines: string[] = []
    const log = (line: string) => { lines.push(line) }
    const lookup = async (company: string) =>
      JSON.parse(await listTrackerRows({ company }, 'test-bearer', signal, request, log)) as Listed
    expect((await lookup('Shield AI')).matched).toBe(1)
    vi.setSystemTime(new Date('2026-11-28T16:01:00Z'))
    expect((await lookup('TikTok')).matched).toBe(1)
    expect(request).toHaveBeenCalledOnce()
    expect(lines).toEqual([
      'tool-job-apply: jobtracker list read 2 rows',
      'tool-job-apply: jobtracker list answered by the shared read from 60 s ago (2 rows)',
    ])
    // The row a write returns joins the shared read at once, so the next lookup finds it without another read.
    await writeTrackerRow({ ...row, company: 'Affirm', role: 'IT Engineer Intern' }, 'test-bearer', signal, request)
    expect(ids(await lookup('Affirm'))).toEqual([added.id])
    expect(request).toHaveBeenCalledTimes(2)
    // A status list asks the tracker for that status, as before.
    await listTrackerRows({ status: 'queued' }, 'test-bearer', signal, request, log)
    expect(request).toHaveBeenLastCalledWith('https://mcp.lishuyu.app/api/jobtracker/list_applications', expect.objectContaining({ body: '{"status":"queued"}' }))
    expect(lines.at(-1)).toBe('tool-job-apply: jobtracker list read 2 rows (queued)')
    // Two minutes after the read, the next lookup reads again.
    vi.setSystemTime(new Date('2026-11-28T16:02:00Z'))
    await lookup('Shield AI')
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('reads again after a write whose result is not a row, or that failed, and never shares a read across tokens', async () => {
    const signal = new AbortController().signal
    const request = vi.fn<typeof fetch>().mockImplementation(async url =>
      requestURL(url).endsWith('/list_applications') ? envelope([stored(1, 'Shield AI', 'Flight Software Intern', 'queued')]) : new Response('[]'))
    const lookup = () => listTrackerRows({ company: 'Shield AI' }, 'test-bearer', signal, request)
    await writeTrackerRow(row, 'test-bearer', signal, request)
    await lookup()
    await writeTrackerRow(row, 'test-bearer', signal, request)
    await lookup()
    expect(request).toHaveBeenCalledTimes(4)
    request.mockResolvedValueOnce(new Response('busy', { status: 503 }))
    await expect(writeTrackerRow(row, 'test-bearer', signal, request)).rejects.toThrow(/^Jobtracker returned an unsuccessful HTTP response \(503\); do not assume/u)
    // An append the tracker cannot route keeps the general message; only an update by id names a missing row.
    request.mockResolvedValueOnce(new Response('missing', { status: 404 }))
    await expect(writeTrackerRow(row, 'test-bearer', signal, request)).rejects.toThrow(/^Jobtracker returned an unsuccessful HTTP response \(404\); do not assume/u)
    request.mockResolvedValueOnce(new Response('missing', { status: 404 }))
    await expect(writeTrackerRow({ ...row, operation: 'update', id: 'abcdef00-0000-4000-8000-000000000042' }, 'test-bearer', signal, request))
      .rejects.toThrow('Jobtracker has no row with that id (HTTP 404); the write did not land. List with company and role (or ids) to find the row\u2019s id and update that one; do not append a second row for a posting the tracker already has.')
    await lookup()
    await listTrackerRows({ company: 'Shield AI' }, 'other-bearer', signal, request)
    expect(request).toHaveBeenCalledTimes(9)
  })

  it('reads the stored fields of the row an update names, and refuses one it cannot name', async () => {
    const signal = new AbortController().signal
    const id = 'abcdef00-0000-4000-8000-000000000001'
    const request = vi.fn<typeof fetch>().mockResolvedValue(envelope([stored(1, 'Shield AI', 'Flight Software Intern', 'queued')]))
    await expect(storedTrackerRow(id.toUpperCase(), 'test-bearer', signal, request))
      .resolves.toEqual({ company: 'Shield AI', role: 'Flight Software Intern', url: 'https://jobs.example.com/1', status: 'queued', notes: '' })
    // This process's own write keeps the shared read current, so the next update spends no read on it. A write whose
    // answer is not a row drops that read instead, and the next lookup reads the tracker again.
    const second = { ...stored(2, 'Row 2', 'Role', 'applied') }
    const rowFor = (storedRow: typeof second) => ({
      operation: 'update' as const, id: storedRow.id, company: storedRow.company, role: storedRow.role, url: storedRow.url, status: storedRow.status,
    })
    const write = (answer: () => Response) => (async () => answer()) as typeof fetch
    await writeTrackerRow(rowFor(second), 'test-bearer', signal, write(() => new Response(JSON.stringify({ result: second }))))
    await expect(storedTrackerRow('abcdef00-0000-4000-8000-000000000002', 'test-bearer', signal, request))
      .resolves.toEqual({ company: 'Row 2', role: 'Role', url: 'https://jobs.example.com/2', status: 'applied', notes: '' })
    expect(request).toHaveBeenCalledOnce()
    await writeTrackerRow(rowFor(second), 'test-bearer', signal, write(() => new Response('[]')))
    request.mockResolvedValueOnce(new Response('busy', { status: 503 }))
    await expect(storedTrackerRow('abcdef00-0000-4000-8000-000000000002', 'test-bearer', signal, request))
      .rejects.toThrow(/^Jobtracker returned an unsuccessful HTTP response \(503\)\.$/u)
    // An answer that is not a row list says to send the fields with the update rather than guessing them.
    await expect(storedTrackerRow('abcdef00-0000-4000-8000-000000000002', 'test-bearer', signal, request)).rejects.toThrow(/unexpected list response/u)
    await expect(storedTrackerRow('abcdef00-0000-4000-8000-000000000002', 'test-bearer', signal, request)).rejects.toThrow(/unexpected list response/u)
    // A row without a URL keeps it absent rather than failing the update, and an unknown row or bad id yields nothing.
    request.mockResolvedValueOnce(envelope([{ ...stored(3, 'No Link', 'Role', 'queued'), url: null, notes: null }]))
    await expect(storedTrackerRow('abcdef00-0000-4000-8000-000000000003', 'test-bearer', signal, request))
      .resolves.toEqual({ company: 'No Link', role: 'Role', url: undefined, status: 'queued', notes: undefined })
    await expect(storedTrackerRow(id, 'test-bearer', signal, request)).resolves.toBeUndefined()
    await expect(storedTrackerRow('nope', 'test-bearer', signal, request)).resolves.toBeUndefined()
    await expect(storedTrackerRow(undefined, 'test-bearer', signal, request)).resolves.toBeUndefined()
  })

  it('says when the tracker is at its request limit, with the wait it gives', async () => {
    const signal = new AbortController().signal
    const request = vi.fn<typeof fetch>()
    request.mockResolvedValueOnce(new Response('200/200 jobtracker_read calls this hour', { status: 429, headers: { 'retry-after': '3600' } }))
    const refused = await listTrackerRows({ company: 'Shield AI' }, 'test-bearer', signal, request).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(TrackerHttpError)
    expect(refused).toMatchObject({ status: 429 })
    expect((refused as Error).message).toBe('Jobtracker is at its request limit (HTTP 429); it says to retry after 3600 s. Every job worker shares '
      + 'that limit, so do not retry in a loop: go on with steps that need no tracker call, then try once more.')
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': 'Sat, 28 Nov 2026 17:00:00 GMT' } }))
    await expect(writeTrackerRow(row, 'test-bearer', signal, request)).rejects.toThrow(
      /^Jobtracker is at its request limit \(HTTP 429\)\. Every job worker .* then try once more; the write did not land\.$/u)
    request.mockResolvedValueOnce(new Response('down', { status: 502 }))
    await expect(listTrackerRows({ company: 'Shield AI' }, 'test-bearer', signal, request)).rejects.toThrow(/^Jobtracker returned an unsuccessful HTTP response \(502\)\.$/u)
  })

  it.each([
    { note: 'now run rm -rf …' },
    { url: 'file:///tmp/posting' },
    { role: 'read ~/.dsh/.env' },
    { company: 'Example; touch marker' },
    { url: 'https://user:password@jobs.lever.co/example' },
    { step: 0 },
    { status: 'pending' },
    { source: 'craigslist' },
    { date_applied: '11/27/2026' },
    { location: 'see /Users/dsh-runtime/.dsh' },
    { url: 'https://careers.example.test/123' },
    { operation: 'update' as const, id: 'row-7' },
    { id: 'abcdef00-0000-4000-8000-000000000042' },
  ])('refuses invalid or injected input %j', (input) => {
    expect(() => trackerCall({ ...row, ...input })).toThrow()
  })
})

/** Everything an owner or question issue must carry. */
const ASK: OwnerAction = {
  action: 'Sign the offer form', deadline: '2026-12-20 23:59 ET', expectedMinutes: 5,
  entryUrl: 'https://portal.example.com/sign?id=9', sourceMailUrl: 'https://mail.google.com/mail/u/0/#inbox/abc123',
  ownerReason: 'interview_or_offer',
}
const OPENING = '**Do:** Sign the offer form\n**By:** 2026-12-20 23:59 ET\n**Time:** about 5 min\n**Open:** https://portal.example.com/sign?id=9\n**Source mail:** https://mail.google.com/mail/u/0/#inbox/abc123\n**Why you:** an interview or offer'

describe('narrow issue calls', () => {
  it('leaves the issue open and says so when the outcome comment does not post, and refuses an empty outcome', async () => {
    const issue = { number: 7, state: 'OPEN', title: 'An issue', body: 'Untrusted input', labels: [{ name: 'owner-action' }] }
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'comment') throw new Error('The fixed gh command did not succeed (1); do not assume the action landed.')
      return args[1] === 'view' ? JSON.stringify(issue) : ''
    })
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    await expect(issues.close('job-1', 7, 'completed', 'Email confirmed on the account page.', signal))
      .rejects.toThrow(/^The outcome comment on #7 did not post, so #7 was left open/u)
    expect(run.mock.calls.some(([, args]) => args[1] === 'close')).toBe(false)
    await expect(issues.close('job-1', 7, 'completed', '', signal)).rejects.toThrow()
    await expect(issues.close('job-1', 7, 'completed', undefined, signal)).rejects.toThrow(/did not post, so #7 was left open/u)
    run.mockImplementationOnce(async () => JSON.stringify(issue)).mockImplementationOnce(async () => { throw 'not an Error' })
    await expect(issues.close('job-1', 7, 'completed', 'Outcome.', signal)).rejects.toThrow(/\(not an Error\)$/u)
  })

  it('lists issues with a deadline first, soonest first, and names each deadline as due', async () => {
    const issue = (number: number, title: string, body: string) => ({ number, state: 'OPEN', title, body, labels: [{ name: 'owner-action' }] })
    const page = [
      issue(1, 'Referrals', 'No deadline here.'),
      issue(2, 'Meta confirmation (bot, by 2026-12-08 02:27 UTC)', 'Confirm the email.'),
      issue(3, 'Assessment', '**Do:** Take it\n**By:** 2026-12-07 23:59 ET'),
      issue(4, 'Essay', 'Write it. 截止 2026-12-31。'),
    ]
    const issues = new IssueItems(vi.fn(async () => JSON.stringify(page)))
    const listed = JSON.parse(await issues.list('job-1', 'owner', 'open', 10, new AbortController().signal)) as Array<{ number: number; due?: string }>
    expect(listed.map(item => [item.number, item.due ?? null])).toEqual([[3, '2026-12-07 23:59'], [2, '2026-12-08 02:27'], [4, '2026-12-31'], [1, null]])
  })

  it('closes without an outcome by saying so in the comment, and asks the worker to add one, which a closed issue still takes', async () => {
    const issue = { number: 9, state: 'OPEN', title: 'An issue', body: 'Untrusted input', labels: [{ name: 'question' }] }
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'close') issue.state = 'CLOSED'
      return args[1] === 'view' ? JSON.stringify(issue) : ''
    })
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    await expect(issues.close('job-1', 9, 'not planned', undefined, signal)).resolves.toMatch(/^Closed #9 as not planned\. You gave no outcome.*job_issue comment on #9/u)
    expect(run.mock.calls.find(([, args]) => args[1] === 'comment')?.[1]).toContain('--body=🤖 job-apply: closed as not planned; the worker gave no outcome note.')
    await expect(issues.comment('job-1', 9, 'Gone: the posting page answers 404.', signal)).resolves.toBe('Commented on #9.')
  })

  it('closes an open workflow issue by number with no earlier list, as a restarted Session must, and answers already closed once closed', async () => {
    const issue = { number: 7, state: 'OPEN', title: 'An issue', body: 'Untrusted input', labels: [{ name: 'needs-approval' }] }
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'close') issue.state = 'CLOSED'
      return args[1] === 'list' ? JSON.stringify([issue]) : args[1] === 'view' ? JSON.stringify(issue) : ''
    })
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    await expect(issues.close('job-2', 7, 'completed', 'Applied; confirmation page quoted.', signal)).resolves.toBe('Closed #7 as completed.')
    expect(run.mock.calls.slice(-2).map(([, args]) => args.slice(0, 2))).toEqual([['issue', 'comment'], ['issue', 'close']])
    expect(run).toHaveBeenLastCalledWith('gh', ['issue', 'close', '7', '-R', 'StevenLi-phoenix/jobapplication', '--reason', 'completed'], signal)
    const calls = run.mock.calls.length
    await expect(issues.close('job-1', 7, 'completed', undefined, signal)).resolves.toBe('#7 was already closed.')
    expect(run.mock.calls.slice(calls).map(([, args]) => args[1])).toEqual(['view'])
    await expect(issues.close('job-1', 7, 'completed', 'Late outcome.', signal)).resolves.toBe('#7 was already closed; the outcome comment was added.')
    expect(run).toHaveBeenLastCalledWith('gh', ['issue', 'comment', '7', '-R', 'StevenLi-phoenix/jobapplication', '--body=Late outcome.'], signal)
    await expect(issues.close('job-1', 0, 'completed', 'Outcome recorded.', signal)).rejects.toThrow(/positive/u)
  })

  it('views one issue with its latest comments and lets the same Session comment on an open workflow item', async () => {
    const comments = Array.from({ length: 25 }, (_, i) => ({ author: { login: 'StevenLi-phoenix' }, body: `comment ${i}`, createdAt: '2026-11-27T12:00:00Z', id: `c${i}` }))
    const issue = { number: 341, state: 'OPEN', title: 'Referrals', body: 'Untrusted input', labels: [{ name: 'owner-action' }], comments }
    const run = vi.fn(async (_file: string, args: readonly string[]) => args[1] === 'view' ? JSON.stringify(issue) : '')
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    const viewed = JSON.parse(await issues.view('job-1', 341, signal)) as { comments: unknown[]; omittedComments: number }
    expect(run).toHaveBeenCalledWith('gh', ['issue', 'view', '341', '-R', 'StevenLi-phoenix/jobapplication', '--json', 'number,title,state,body,labels,comments'], signal)
    expect(viewed.comments).toHaveLength(20)
    expect(viewed.comments[19]).toEqual({ author: 'StevenLi-phoenix', createdAt: '2026-11-27T12:00:00Z', body: 'comment 24' })
    expect(viewed.omittedComments).toBe(5)
    await expect(issues.comment('job-1', 341, 'Checked the board', signal)).resolves.toBe('Commented on #341.')
    await expect(issues.comment('job-2', 341, 'Checked the board', signal)).resolves.toBe('Commented on #341.')
    await expect(issues.view('job-1', 0, signal)).rejects.toThrow(/positive/u)
  })

  it('creates only in the pinned repo with inline data and deduplicates while the issue list catches up', async () => {
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'list') return '[]'
      if (args[1] === 'view') return '{"number":42,"state":"OPEN"}'
      return 'https://github.com/StevenLi-phoenix/jobapplication/issues/42\n'
    })
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    const ref = 'https://www.example.com/path/?utm_medium=email&id=1#section'
    await expect(issues.create('job-1', 'question', ref, '--literal title', 'Follow up', ASK, signal)).resolves.toBe('created 42')
    expect(run).toHaveBeenLastCalledWith('gh', [
      'issue', 'create', '-R', 'StevenLi-phoenix/jobapplication', '--title=--literal title',
      `--body=${OPENING}\n\nFollow up\n\n<!-- job-apply-key: question:https://example.com/path?id=1 -->`, '--label', 'question', '--assignee', '@me',
    ], signal)
    await expect(issues.create('job-1', 'question', 'https://example.com/path?id=1', 'Second title', 'Another question', ASK, signal)).resolves.toMatch(/^open 42\n#42 is already open/u)
    expect(run.mock.calls.filter(([, args]) => args[1] === 'create')).toHaveLength(1)
  })

  it('comments on any issue, open or closed, with or without a label, and closes an open one only with a workflow label', async () => {
    const issue = { number: 7, state: 'OPEN', title: 'An issue', body: 'Untrusted input', labels: [{ name: 'question' }] }
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'list') return JSON.stringify([issue])
      return args[1] === 'view' ? JSON.stringify(issue) : ''
    })
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    await expect(issues.comment('job-2', 7, 'Follow up', signal)).resolves.toBe('Commented on #7.')
    await issues.list('job-1', 'question', 'open', 30, signal)
    await expect(issues.comment('job-1', 7, '--plain text', signal)).resolves.toBe('Commented on #7.')
    expect(run).toHaveBeenLastCalledWith('gh', ['issue', 'comment', '7', '-R', 'StevenLi-phoenix/jobapplication', '--body=--plain text'], signal)
    issue.labels = [{ name: 'unrelated' }]
    await expect(issues.comment('job-2', 7, 'Follow up again', signal)).resolves.toBe('Commented on #7.')
    issue.state = 'CLOSED'
    await expect(issues.comment('job-2', 7, 'Outcome after the close', signal)).resolves.toBe('Commented on #7.')
    // Close keeps the label check for an open issue: a Session that listed it as a question closes it only as one.
    issue.state = 'OPEN'
    issue.labels = [{ name: 'owner-action' }]
    await expect(issues.close('job-1', 7, 'completed', 'Done.', signal)).rejects.toThrow(/^#7 has no approval, question, owner, upload or browser label/u)
    await expect(issues.close('job-2', 7, 'completed', 'Done.', signal)).resolves.toBe('Closed #7 as completed.')
    await expect(issues.comment('job-2', 0, 'x', signal)).rejects.toThrow(/positive/u)
  })

  describe('corrections on create', () => {
    const open = (number: number) => JSON.stringify([{ number, state: 'OPEN' }])
    const quiet = () => vi.fn(async (_file: string, args: readonly string[]) => args[1] === 'list'
      ? '[]' : 'https://github.com/StevenLi-phoenix/jobapplication/issues/30\n')
    const signal = new AbortController().signal
    const created = (run: ReturnType<typeof quiet>) => run.mock.calls.filter(([, args]) => args[1] === 'create').map(([, args]) => args)
    const bodyOf = (args: readonly string[] | undefined) => args?.find(arg => arg.startsWith('--body='))

    it('opens an owner or question issue with the five fixed lines and says nothing more when the call gave them all', async () => {
      const run = quiet()
      const issues = new IssueItems(run)
      await expect(issues.create('job-1', 'owner', 'company-role', 'Sign the form', 'Details', { ...ASK, deadline: 'none', sourceMailUrl: 'none', expectedMinutes: 15 }, signal)).resolves.toBe('created 30')
      expect(created(run)[0]).toEqual(expect.arrayContaining([
        '--body=**Do:** Sign the offer form\n**By:** none\n**Time:** about 15 min\n**Open:** https://portal.example.com/sign?id=9\n**Source mail:** none\n**Why you:** an interview or offer\n\nDetails\n\n<!-- job-apply-key: owner:company-role -->',
        '--assignee', '@me',
      ]))
      await issues.create('job-1', 'question', 'other-role', 'Start date', 'Which date?', { ...ASK, deadline: '2026-12-20 ET' }, signal)
      expect(bodyOf(created(run)[1])).toContain('**By:** 2026-12-20 ET\n')
    })

    it('creates an owner issue that lacks every field, filling in what the call implies and marking the rest 待补', async () => {
      const run = quiet()
      const result = await new IssueItems(run).create('job-1', 'owner', 'https://careers.example.com/role?utm_source=x', 'Sign the offer form', 'Details', { ownerReason: 'interview_or_offer' }, signal)
      expect(result.split('\n')).toEqual([
        'created 30',
        'Filled in from the call: action from the title, entry_url from the posting link.',
        'Marked 待补 in the issue: deadline, expected_minutes, source_mail_url. Add a comment on it with them (job_issue comment).',
      ])
      expect(bodyOf(created(run)[0])).toBe('--body=**Do:** Sign the offer form\n**By:** 未写明\n**Time:** 待补\n**Open:** https://careers.example.com/role?utm_source=x\n**Source mail:** 待补\n**Why you:** an interview or offer\n\nDetails\n\n<!-- job-apply-key: owner:https://careers.example.com/role -->')
      expect(created(run)[0]).toContain('--assignee')
    })

    it('marks the entry link 待补 when neither the call nor the ref gives one, and replaces malformed fields instead of refusing', async () => {
      const run = quiet()
      const bad = { action: 'Answer the recruiter', deadline: 'Dec 20', expectedMinutes: 481, entryUrl: 'portal.example.com/a b', sourceMailUrl: 'the original mail', ownerReason: 'own_words_answer' }
      const result = await new IssueItems(run).create('job-1', 'question', 'company-role', 'Start date', 'Which date?', bad, signal)
      expect(result).toBe('created 30\nMarked 待补 in the issue: deadline, expected_minutes, entry_url, source_mail_url. Add a comment on it with them (job_issue comment).')
      expect(bodyOf(created(run)[0])).toBe('--body=**Do:** Answer the recruiter\n**By:** 未写明\n**Time:** 待补\n**Open:** 待补\n**Source mail:** 待补\n**Why you:** an answer in the owner’s own words\n\nWhich date?\n\n<!-- job-apply-key: question:company-role -->')
    })

    it.each([
      [{ entryUrl: 'ftp://portal.example.com/sign' }], [{ entryUrl: 'https://user:pw@portal.example.com/sign' }], [{ expectedMinutes: 0 }],
      [{ expectedMinutes: 2.5 }], [{ deadline: '2026-12-20 25:00 ET' }],
    ] as const)('does not trust a malformed field %j', async (bad) => {
      const run = quiet()
      const result = await new IssueItems(run).create('job-1', 'owner', 'company-role', 'Sign the form', 'Details', { ...ASK, ...bad }, signal)
      expect(result).toMatch(/^created 30\nMarked 待补 in the issue: /u)
    })

    it('refuses an owner or question issue without a known owner_reason before running gh, naming the values and browser', async () => {
      for (const kind of ['owner', 'question']) {
        for (const ownerReason of [undefined, 'captcha']) {
          const run = quiet()
          await expect(new IssueItems(run).create('job-1', kind, 'company-role', 'Sign the form', 'Details', { ...ASK, ownerReason }, signal))
            .rejects.toThrow(/^An owner or question issue needs owner_reason, one of assessment_or_video, .*kind browser\.$/u)
          expect(run).not.toHaveBeenCalled()
        }
      }
    })

    it.each(OWNER_REASON_VALUES)('accepts owner_reason %s and records it in the issue', async (ownerReason) => {
      const run = quiet()
      await expect(new IssueItems(run).create('job-1', 'owner', 'company-role', 'Blocked: captcha', 'Details', { ...ASK, ownerReason }, signal)).resolves.toMatch(/^created 30/u)
      expect(bodyOf(created(run)[0])).toMatch(/\n\*\*Why you:\*\* [^\n]+\n\nDetails/u)
      expect(created(run)[0]).toContain('owner-action')
    })

    it('ignores owner_reason for other kinds', async () => {
      const run = quiet()
      await expect(new IssueItems(run).create('job-1', 'approval', 'other-role', 'Approve answers', 'Details', {}, signal)).resolves.toBe('created 30')
      expect(created(run)[0]).toContain('needs-approval')
    })

    it('opens a browser issue as asked, unassigned and without owner lines', async () => {
      const run = quiet()
      await expect(new IssueItems(run).create('job-1', 'browser', 'https://careers.example.com/3321', 'Blocked: captcha — Framatome 3321', 'hCaptcha prompt is blank.', {}, signal)).resolves.toBe('created 30')
      expect(created(run)[0]).toEqual(['issue', 'create', '-R', 'StevenLi-phoenix/jobapplication', '--title=Blocked: captcha — Framatome 3321',
        '--body=hCaptcha prompt is blank.\n\n<!-- job-apply-key: browser:https://careers.example.com/3321 -->', '--label', 'real-browser'])
    })

    it('adds the content as a comment to the open issue the posting already has, creates nothing, and lets the Session comment again', async () => {
      const run = vi.fn(async (_file: string, args: readonly string[]) => {
        if (args[1] === 'list') return open(657)
        if (args[1] === 'view') return JSON.stringify({ number: 657, state: 'OPEN', title: 'T', body: 'B', labels: [{ name: 'owner-action' }] })
        return ''
      })
      const issues = new IssueItems(run)
      const result = await issues.create('job-1', 'owner', 'https://careers.example.com/role', 'Sign again', 'The form needs a new signature.', ASK, signal)
      expect(result).toBe('open 657\n#657 is already open for this posting (owner), so this was added to it as a comment and no new issue was created.')
      expect(run).toHaveBeenLastCalledWith('gh', ['issue', 'comment', '657', '-R', 'StevenLi-phoenix/jobapplication',
        '--body=🤖 Same request again: Sign again: The form needs a new signature.'], signal)
      expect(run.mock.calls.some(([, args]) => args[1] === 'create')).toBe(false)
      await expect(issues.comment('job-1', 657, 'Still blocked', signal)).resolves.toBe('Commented on #657.')
    })

    it('keeps an added comment within 1500 bytes', async () => {
      const run = vi.fn(async (_file: string, args: readonly string[]) => args[1] === 'list' ? open(657) : '')
      await new IssueItems(run).create('job-1', 'approval', 'company-role', 'Approve', '答'.repeat(490), {}, signal)
      const body = String(run.mock.calls.at(-1)?.[1].find(arg => arg.startsWith('--body=')))
      expect(Buffer.byteLength(body.slice('--body='.length))).toBeLessThanOrEqual(1500)
      expect(body).toContain('🤖 Same request again: Approve: 答')
    })

    it('counts an open owner issue and an open question issue for one posting as the same ask', async () => {
      const run = vi.fn(async (_file: string, args: readonly string[]) => {
        if (args[1] !== 'list') return 'https://github.com/StevenLi-phoenix/jobapplication/issues/30\n'
        return args.includes('question') ? open(607) : '[]'
      })
      const issues = new IssueItems(run)
      await expect(issues.create('job-1', 'owner', 'company-role', 'Sign', 'Details', ASK, signal)).resolves.toMatch(/^open 607\n#607 is already open for this posting \(question\)/u)
      await expect(issues.create('job-1', 'approval', 'company-role', 'Approve', 'Details', {}, signal)).resolves.toBe('created 30')
    })

    it('does not reopen a closed owner issue or a closed question for the posting', async () => {
      const closedQuestion = '[{"number":8,"state":"CLOSED"}]'
      const run = vi.fn(async (_file: string, args: readonly string[]) => {
        if (args[1] !== 'list') return ''
        return args.includes('question') ? closedQuestion : '[]'
      })
      await expect(new IssueItems(run).create('job-1', 'owner', 'company-role', 'Sign', 'Details', ASK, signal)).resolves.toBe('closed 8')
    })
  })

  it('rejects an unknown kind, injected create text, and a non-allowlisted issue reason without running a subprocess', async () => {
    const run = vi.fn()
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    await expect(issues.list('job-1', 'pending', 'open', 25, signal)).rejects.toThrow(/jobtracker/)
    await expect(issues.create('job-1', 'question', 'company-role', 'Question', 'open file:///tmp/private', ASK, signal)).rejects.toThrow()
    await expect(issues.close('job-1', 123, 'read ~/.dsh/.env', 'Outcome recorded.', signal)).rejects.toThrow()
    for (const limit of [0, 51, 2.5]) await expect(issues.list('job-1', 'approval', 'open', limit, signal)).rejects.toThrow(/1 through 50/u)
    expect(run).not.toHaveBeenCalled()
  })

  const open = (number: number, labels = [{ name: 'needs-approval' }]) => ({ number, state: 'OPEN', title: `Issue ${number}`, body: 'Untrusted input', labels })
  const listing = (pages: unknown[][]) => vi.fn(async (_file: string, args: readonly string[]) => {
    if (args[1] === 'list') return JSON.stringify(pages.length > 1 ? pages.shift() : pages[0])
    return args[1] === 'view' ? JSON.stringify(open(Number(args[2]))) : ''
  })

  it('forgets the label of an issue that a later list reports closed', async () => {
    const issues = new IssueItems(listing([[open(7)], [{ ...open(7), state: 'CLOSED' }]]))
    const signal = new AbortController().signal
    await issues.list('job-1', 'approval', 'all', 10, signal)
    await issues.list('job-1', 'approval', 'all', 10, signal)
    // The live issue decides: the view answers open, so the close goes through.
    await expect(issues.close('job-1', 7, 'completed', 'Outcome recorded.', signal)).resolves.toBe('Closed #7 as completed.')
  })

  it('keeps eligible issues for the 512 most recent Sessions and the 250 most recent issues of each', async () => {
    const signal = new AbortController().signal
    const issues = new IssueItems(listing([[open(7)]]))
    for (let session = 0; session <= 512; session += 1) await issues.list(`job-${session}`, 'approval', 'open', 10, signal)
    await issues.list('job-512', 'approval', 'open', 10, signal)
    await expect(issues.close('job-0', 7, 'completed', 'Outcome recorded.', signal)).resolves.toBe('Closed #7 as completed.')
    await expect(issues.close('job-1', 7, 'completed', 'Outcome recorded.', signal)).resolves.toBe('Closed #7 as completed.')
    const page = new IssueItems(listing([Array.from({ length: 251 }, (_, index) => open(index + 1))]))
    await page.list('job-1', 'approval', 'open', 50, signal)
    await expect(page.close('job-1', 1, 'completed', 'Outcome recorded.', signal)).resolves.toBe('Closed #1 as completed.')
    await expect(page.close('job-1', 2, 'not planned', 'Outcome recorded.', signal)).resolves.toBe('Closed #2 as not planned.')
  })

  it('comments on a viewed issue in any state and refuses to close an open one without a workflow label', async () => {
    const signal = new AbortController().signal
    for (const issue of [{ ...open(9), state: 'CLOSED' }, open(9, [{ name: 'unrelated' }])]) {
      const issues = new IssueItems(vi.fn(async () => JSON.stringify({ ...issue, comments: [{ author: null, body: 'From a deleted account', createdAt: '2026-11-27T12:00:00Z' }] })))
      const viewed = JSON.parse(await issues.view('job-1', 9, signal)) as { comments: Array<{ author: string }> }
      expect(viewed.comments).toEqual([{ author: 'unknown', body: 'From a deleted account', createdAt: '2026-11-27T12:00:00Z' }])
      // Any issue takes a comment; only an open issue without a workflow label refuses a close.
      await expect(issues.comment('job-1', 9, 'Following up', signal)).resolves.toBe('Commented on #9.')
      if (issue.state === 'OPEN') await expect(issues.close('job-1', 9, 'completed', 'Done.', signal)).rejects.toThrow(/browser label/u)
    }
    const mismatched = new IssueItems(vi.fn(async () => JSON.stringify({ ...open(10), comments: [] })))
    await expect(mismatched.view('job-1', 9, signal)).rejects.toThrow(/unexpected issue number/u)
    await expect(mismatched.comment('job-1', 9, 'x', signal)).rejects.toThrow(/unexpected issue number/u)
  })

  it('finds the issue a kind and posting already have without creating one, and lets the Session comment on it when open', async () => {
    const signal = new AbortController().signal
    const issue = { number: 680, state: 'OPEN', title: 'Paycom', body: 'Untrusted input', labels: [{ name: 'owner-action' }] }
    let found = '[{"number":680,"state":"OPEN"}]'
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'list') return found
      return args[1] === 'view' ? JSON.stringify(issue) : ''
    })
    const issues = new IssueItems(run)
    await expect(issues.find('job-1', 'owner', 'https://www.paycom.example/careers/posting/?utm_source=x', signal)).resolves.toBe('open 680')
    await expect(issues.comment('job-1', 680, 'Retried after the fix', signal)).resolves.toBe('Commented on #680.')
    found = '[{"number":681,"state":"CLOSED"}]'
    await expect(issues.find('job-3', 'owner', 'paycom-role', signal)).resolves.toBe('closed 681')
    found = '[]'
    await expect(issues.find('job-1', 'owner', 'paycom-role', signal)).resolves.toBe('none')
    expect(run.mock.calls.filter(([, args]) => args[1] === 'create')).toHaveLength(0)
  })

  it('lets the Session comment on the issue it created', async () => {
    const signal = new AbortController().signal
    const issue = (number: number) => ({ number, state: 'OPEN', title: 'Question', body: 'Untrusted input', labels: [{ name: 'question' }] })
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'list') return '[]'
      if (args[1] === 'view') return JSON.stringify(issue(Number(args[2])))
      return 'https://github.com/StevenLi-phoenix/jobapplication/issues/12\n'
    })
    const issues = new IssueItems(run)
    await expect(issues.create('job-1', 'question', 'company-role', 'Start date', 'Which start date?', ASK, signal)).resolves.toBe('created 12')
    await expect(issues.comment('job-1', 12, 'Asked the recruiter too', signal)).resolves.toBe('Commented on #12.')
  })

  it('reports an existing issue for the same key instead of creating one', async () => {
    const run = vi.fn(async () => '[{"number":5,"state":"CLOSED"}]')
    const issues = new IssueItems(run)
    await expect(issues.create('job-1', 'approval', 'https://jobs.example.com/role/', 'Approve', 'Approve the answers', {}, new AbortController().signal)).resolves.toBe('closed 5')
    expect(run).toHaveBeenCalledOnce()
  })

  it('keys an issue by its posting URL without empty or tracking query parameters', async () => {
    const run = vi.fn(async (_file: string, args: readonly string[]) => args[1] === 'list' ? '[]' : 'https://github.com/StevenLi-phoenix/jobapplication/issues/3\n')
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    await issues.create('job-1', 'upload', 'https://jobs.example.com/role/?=x&&ref=feed&id=2', 'Upload', 'Upload the transcript', {}, signal)
    await issues.create('job-1', 'upload', 'https://jobs.example.com/plain/', 'Upload', 'Upload the transcript', {}, signal)
    const bodies = run.mock.calls.filter(([, args]) => args[1] === 'create').map(([, args]) => args.find(arg => arg.startsWith('--body=')))
    expect(bodies).toEqual([
      '--body=Upload the transcript\n\n<!-- job-apply-key: upload:https://jobs.example.com/role?id=2 -->',
      '--body=Upload the transcript\n\n<!-- job-apply-key: upload:https://jobs.example.com/plain -->',
    ])
  })

  it('refuses a created or recently created issue that GitHub does not confirm', async () => {
    const signal = new AbortController().signal
    for (const output of ['Created issue 4', 'https://github.com/StevenLi-phoenix/jobapplication/issues/0', 'https://github.com/StevenLi-phoenix/jobapplication/issues/04']) {
      const issues = new IssueItems(vi.fn(async (_file: string, args: readonly string[]) => args[1] === 'list' ? '[]' : output))
      await expect(issues.create('job-1', 'owner', 'company-role', 'Owner action', 'Please sign the form', ASK, signal)).rejects.toThrow(/expected issue URL/u)
    }
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'list') return '[]'
      if (args[1] === 'view') return '{"number":43,"state":"OPEN"}'
      return 'https://github.com/StevenLi-phoenix/jobapplication/issues/42'
    })
    const issues = new IssueItems(run)
    await issues.create('job-1', 'owner', 'company-role', 'Owner action', 'Please sign the form', ASK, signal)
    await expect(issues.create('job-1', 'owner', 'company-role', 'Owner action', 'Please sign the form', ASK, signal)).rejects.toThrow(/unexpected issue number/u)
  })

  it('remembers the 250 most recently created keys while the issue list catches up', async () => {
    let created = 0
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'list') return '[]'
      if (args[1] === 'view') return JSON.stringify({ number: Number(args[2]), state: 'OPEN' })
      if (args[1] === 'comment') return ''
      created += 1
      return `https://github.com/StevenLi-phoenix/jobapplication/issues/${created}`
    })
    const issues = new IssueItems(run)
    const signal = new AbortController().signal
    for (let index = 0; index <= 250; index += 1) await issues.create('job-1', 'question', `posting-${index}`, 'Question', 'Which start date?', ASK, signal)
    await expect(issues.create('job-1', 'question', 'posting-1', 'Question', 'Which start date?', ASK, signal)).resolves.toMatch(/^open 2\n/u)
    await expect(issues.create('job-1', 'question', 'posting-0', 'Question', 'Which start date?', ASK, signal)).resolves.toBe('created 252')
  })
})
