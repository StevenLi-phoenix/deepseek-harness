import { describe, expect, it, vi } from 'vitest'
import { OwnerGate, type OwnerAccounts, type OwnerPolicy } from '../src/owners.ts'

const policy: OwnerPolicy = { extra: [], refreshMs: 3_600_000, minRefreshMs: 60_000 }
const from = (login: string, name = 'push') => ({ name, payload: { repository: { full_name: `${login}/r`, owner: { login } } } })

/** A gate over a scripted loader and a manual clock. */
function setup(options: { policy?: Partial<OwnerPolicy>; accounts?: OwnerAccounts } = {}) {
  const clock = { at: 1_000_000 }
  const accounts: { current: OwnerAccounts | Error } = { current: options.accounts ?? { login: 'Octo', adminOrgs: ['Admins'] } }
  const load = vi.fn(async () => {
    if (accounts.current instanceof Error) throw accounts.current
    return accounts.current
  })
  const lines: string[] = []
  const gate = new OwnerGate({ ...policy, ...options.policy }, load, {
    info: (message) => { lines.push(`I ${message}`) },
    warn: (message) => { lines.push(`W ${message}`) },
  }, () => clock.at)
  return { gate, load, lines, clock, accounts }
}

describe('OwnerGate', () => {
  it('admits the token user and administered organizations in any letter case, and ping, which names none', async () => {
    const { gate, load, lines } = setup()
    expect(await gate.admit(from('OCTO'), 'd-1')).toBe(true)
    expect(await gate.admit(from('admins'), 'd-2')).toBe(true)
    expect(await gate.admit({ name: 'ping', payload: { zen: 'x' } }, 'd-3')).toBe(true)
    expect(load).toHaveBeenCalledTimes(1)
    expect(lines).toEqual(['I github-sensor: webhook owners: Octo and 1 admin organization(s) (0 ms)'])
  })

  it('admits extra accounts without a load, even when the load would fail', async () => {
    const { gate, load } = setup({ policy: { extra: ['Extra'] }, accounts: new Error('down') })
    expect(await gate.admit(from('extra'), 'd-1')).toBe(true)
    expect(load).not.toHaveBeenCalled()
  })

  it('drops other owners and a delivery that names none, warning on the first drop and at each power of ten', async () => {
    const { gate, lines } = setup()
    for (let n = 1; n <= 100; n++) expect(await gate.admit(from('Evil', 'issues'), `d-${n}`)).toBe(false)
    expect(await gate.admit(from('Evil', 'star'), 'd-200')).toBe(false)
    expect(await gate.admit({ name: 'organization', payload: { action: 'member_added' } }, 'd-300')).toBe(false)
    expect(await gate.admit({ name: 'push', payload: 7 }, 'd-301')).toBe(false)
    expect(lines.slice(1)).toEqual([
      'W github-sensor: webhook dropped: issues d-1 from unlisted owner Evil',
      'W github-sensor: webhook dropped: issues d-10 from unlisted owner Evil (10 dropped so far)',
      'W github-sensor: webhook dropped: issues d-100 from unlisted owner Evil (100 dropped so far)',
      'W github-sensor: webhook dropped: star d-200 from unlisted owner Evil',
      'W github-sensor: webhook dropped: organization d-300 from a payload without an owner',
      'W github-sensor: webhook dropped: push d-301 from a payload without an owner',
    ])
  })

  it('warns every time an unlisted account installs the App, and judges installation events by the installed account', async () => {
    const { gate, lines } = setup()
    const installation = (login: string, action: string) => ({ name: 'installation', payload: { action, installation: { account: { login } } } })
    expect(await gate.admit(installation('Octo', 'created'), 'd-1')).toBe(true)
    expect(await gate.admit(installation('Stranger', 'created'), 'd-2')).toBe(false)
    expect(await gate.admit(installation('Stranger', 'created'), 'd-3')).toBe(false)
    expect(await gate.admit(installation('Stranger', 'deleted'), 'd-4')).toBe(false)
    expect(await gate.admit({ name: 'installation', payload: { installation: { account: { login: 'Other' } } } }, 'd-5')).toBe(false)
    expect(lines.slice(1)).toEqual([
      'W github-sensor: webhook dropped: unlisted owner Stranger installed the App (delivery d-2)',
      'W github-sensor: webhook dropped: unlisted owner Stranger installed the App (delivery d-3)',
      'W github-sensor: webhook dropped: installation d-5 from unlisted owner Other',
    ])
  })

  it('reloads for an owner outside the set at most once per minRefreshMs, so a new admin organization takes effect', async () => {
    const { gate, load, clock, accounts } = setup()
    expect(await gate.admit(from('Octo'), 'd-1')).toBe(true)
    accounts.current = { login: 'Octo', adminOrgs: ['Admins', 'Fresh'] }
    expect(await gate.admit(from('Fresh'), 'd-2')).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)
    clock.at += 59_999
    expect(await gate.admit(from('Fresh'), 'd-3')).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)
    clock.at += 1
    expect(await gate.admit(from('Fresh'), 'd-4')).toBe(true)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reloads the set when older than refreshMs, so a removed organization stops passing', async () => {
    const { gate, load, clock, accounts } = setup()
    expect(await gate.admit(from('Admins'), 'd-1')).toBe(true)
    accounts.current = { login: 'Octo', adminOrgs: [] }
    clock.at += 3_599_999
    expect(await gate.admit(from('Admins'), 'd-2')).toBe(true)
    expect(load).toHaveBeenCalledTimes(1)
    clock.at += 1
    expect(await gate.admit(from('Admins'), 'd-3')).toBe(false)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('shares one load among concurrent deliveries', async () => {
    const { gate, load } = setup()
    const results = await Promise.all([gate.admit(from('Octo'), 'd-1'), gate.admit(from('Admins'), 'd-2'), gate.admit(from('Evil'), 'd-3')])
    expect(results).toEqual([true, true, false])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('keeps the previous set when a reload fails', async () => {
    const { gate, lines, clock, accounts } = setup()
    expect(await gate.admit(from('Octo'), 'd-1')).toBe(true)
    accounts.current = new Error('HTTP 502')
    clock.at += 3_600_000
    expect(await gate.admit(from('Octo'), 'd-2')).toBe(true)
    expect(await gate.admit(from('Admins'), 'd-3')).toBe(true)
    expect(lines.at(-1)).toBe('W github-sensor: webhook owners could not be loaded: HTTP 502; keeping the previous set')
  })

  it('drops every delivery while no load has succeeded, retrying no more often than minRefreshMs', async () => {
    const { gate, load, lines, clock, accounts } = setup({ accounts: new Error('connection refused') })
    expect(await gate.admit(from('Octo'), 'd-1')).toBe(false)
    expect(await gate.admit(from('Octo'), 'd-2')).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)
    expect(lines[0]).toBe('W github-sensor: webhook owners could not be loaded: connection refused; dropping every delivery of other accounts until a load succeeds')
    clock.at += 60_000
    accounts.current = { login: 'Octo', adminOrgs: [] }
    expect(await gate.admit(from('Octo'), 'd-3')).toBe(true)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reports a non-Error load failure by its text and forgets its drop counts at the tracking limit', async () => {
    const { gate, lines } = setup({ accounts: undefined })
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the non-Error rejection is the case under test.
    const failing = new OwnerGate(policy, () => Promise.reject('boom'), { info: () => {}, warn: (message) => { lines.push(message) } }, () => 0)
    await failing.admit(from('Octo'), 'd-0')
    expect(lines[0]).toContain('could not be loaded: boom;')
    lines.length = 0
    for (let n = 0; n < 1000; n++) await gate.admit(from(`user${n}`), `d-${n}`)
    const warnings = lines.filter(line => line.includes('webhook dropped')).length
    expect(warnings).toBe(1000)
    await gate.admit(from('user1000'), 'd-1000')
    await gate.admit(from('user0'), 'again')
    await gate.admit(from('user0'), 'again')
    expect(lines.filter(line => line.includes('webhook dropped')).length).toBe(1002)
  })
})
