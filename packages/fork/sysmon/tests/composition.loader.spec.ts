/**
 * Real Loader composition: a test-only cordis.yml mounts the shipped `@deepseek-ai/dsh-sysmon` beside a fixture
 * connection, and the route answers from this machine's own sources. The macOS case runs on macOS and the Linux case on
 * Linux (CI), each checked against the files that platform reads; a config save reloads the plugin and disabling the
 * row removes its route.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import * as Sysmon from '../src/index.ts'
import type { SysmonSnapshot } from '../src/snapshot.ts'

type Route = (request: Request) => Promise<Response>

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Boot the Loader over a cordis.yml with the fixture connection and the sysmon row. */
async function boot() {
  root = await mkdtemp(join(tmpdir(), 'dsh-sysmon-composition-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- name: fixture-connection',
    '- id: sysmon',
    "  name: '@deepseek-ai/dsh-sysmon'",
    '  config:',
    '    cacheMs: 0',
    '    mounts:',
    `      - { mount: ${JSON.stringify(root)}, label: Scratch }`,
    '      - { mount: /nonexistent/dsh-sysmon-composition, label: Gone }',
    '',
  ].join('\n'))
  const routes = new Map<string, Route>()
  const connection = {
    name: 'fixture-connection',
    apply(ctx: Context) {
      ctx.provide('connection', {
        fetch: {
          register: (route: { path: string; fetch: Route }) => {
            routes.set(route.path, route.fetch)
            return () => { routes.delete(route.path); return Promise.resolve() }
          },
        },
      } as never)
    },
  }
  const modules = new Map<string, unknown>([['fixture-connection', connection], ['@deepseek-ai/dsh-sysmon', Sysmon]])
  context = new Context()
  const logs: string[] = []
  context.logger.exporter({ levels: { default: 3 }, export: (message) => { logs.push(String(message.args[0])) } })
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  Reflect.set(context.loader, 'internal', {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  })
  for (const row of parse(await readFile(configPath, 'utf8')) as Array<Record<string, unknown>>) await context.loader.create(row as never)
  await context.loader.await()
  expect([...context.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  const get = async (): Promise<SysmonSnapshot> => {
    const route = routes.get('/api/sysmon')
    if (route === undefined) throw new Error('the system status route is not registered')
    return await (await route(new Request('http://127.0.0.1/api/sysmon?fresh=1'))).json() as SysmonSnapshot
  }
  return { context, routes, logs, get, scratch: root }
}

/** What every platform answers alike: CPU, uptimes, and the configured volumes. */
function expectCommon(snapshot: SysmonSnapshot, scratch: string): void {
  expect(snapshot.cpu.cores).toBeGreaterThan(0)
  expect(snapshot.uptime.service).toBeGreaterThanOrEqual(0)
  expect(snapshot.uptime.service).toBeLessThanOrEqual(process.uptime() + 1)
  expect(snapshot.uptime.host).toBeGreaterThanOrEqual(snapshot.uptime.service)
  expect(snapshot.disks.map(disk => [disk.mount, disk.label])).toEqual([[scratch, 'Scratch']])
  expect(snapshot.skippedMounts).toEqual([{ mount: '/nonexistent/dsh-sysmon-composition', label: 'Gone', reason: 'not found' }])
  expect(snapshot.memory.total).toBeGreaterThan(0)
  expect(snapshot.memory.used).toBeGreaterThanOrEqual(0)
  expect(snapshot.memory.used).toBeLessThanOrEqual(snapshot.memory.total)
}

describe('sysmon through the real Loader', () => {
  it.runIf(process.platform === 'darwin')('answers from macmon or Node on macOS, without a cgroup limit', { timeout: 30_000 }, async () => {
    const app = await boot()
    const snapshot = await app.get()
    expectCommon(snapshot, app.scratch)
    if (snapshot.sources.platform !== 'macos') throw new Error(`expected the macOS sampler, got ${snapshot.sources.platform}`)
    expect(snapshot.memory.limit).toBeNull()
    expect(snapshot.memory.estimate).toBe(snapshot.sources.macmon === 'ok' ? null : 'no-macmon')
    expect(app.logs).toContain(`sysmon: macos sampler, volumes ${app.scratch}, /nonexistent/dsh-sysmon-composition, snapshots cached 0 ms`)
  })

  it.runIf(process.platform === 'linux')('answers from /proc and /sys on Linux, exactly, with whatever limit and sensors the kernel shows', { timeout: 30_000 }, async () => {
    const app = await boot()
    const snapshot = await app.get()
    expectCommon(snapshot, app.scratch)
    if (snapshot.sources.platform !== 'linux') throw new Error(`expected the Linux sampler, got ${snapshot.sources.platform}`)
    const meminfo = await readFile('/proc/meminfo', 'utf8')
    const total = Number(/^MemTotal:\s+(\d+) kB$/m.exec(meminfo)?.[1]) * 1024
    expect(snapshot.memory.total).toBe(total)
    expect(snapshot.memory.estimate).toBe(/^MemAvailable:/m.test(meminfo) ? null : 'no-mem-available')
    const limit = snapshot.memory.limit
    if (limit !== null) {
      expect(snapshot.sources.cgroup).not.toBe('none')
      expect(limit.max).toBeGreaterThan(0)
      expect(limit.used).toBeGreaterThan(0)
    }
    expect(snapshot.temperature.length === 0).toBe(snapshot.sources.temperature === 'none')
    for (const sensor of snapshot.temperature) expect(sensor.celsius > 0 && sensor.celsius < 200 && sensor.name !== '').toBe(true)
    expect(snapshot.power === null).toBe(snapshot.sources.power === 'none')
    expect(app.logs.some(line => line.startsWith('sysmon: Linux sources: memory '))).toBe(true)
  })

  it('reloads on a config save and removes its route when the row is disabled', { timeout: 30_000 }, async () => {
    const app = await boot()
    expect([...app.routes.keys()]).toEqual(['/api/sysmon'])
    const entry = [...app.context.loader.entries()].find(item => item.options.name === '@deepseek-ai/dsh-sysmon')!
    await app.context.loader.update(entry.id, { config: { cacheMs: 0, mounts: [{ mount: app.scratch, label: 'Renamed' }] } })
    await app.context.loader.await()
    expect((await app.get()).disks.map(disk => disk.label)).toEqual(['Renamed'])
    await app.context.loader.update(entry.id, { disabled: true })
    await app.context.loader.await()
    expect([...app.routes.keys()]).toEqual([])
  })
})
