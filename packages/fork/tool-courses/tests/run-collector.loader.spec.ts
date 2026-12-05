/**
 * `courses_run_collector` booted through the Loader from the event bundle's own `tool-courses` row: the shipped row
 * names the deployment's collector directory, and a model call runs a launcher in place of the collector with the
 * browser's cookies in its environment while the model's answer carries none.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { Context as CordisContext } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { afterEach, describe, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import * as HeadlessBrowser from '@deepseek-ai/dsh-headless-browser'
import * as ToolCourses from '../src/index.ts'
import { COLLECTOR_LAUNCHER } from '../src/run-collector.ts'
import { forkPatchFiles } from '../../../../scripts/fork-bundle-layers.ts'

/** One loader patch row, as far as the search below reads it. */
interface Row {
  id?: string
  name?: string
  config?: Record<string, unknown>
}

/** Every object in a parsed patch that is the row with `id`. */
function rowsWithId(value: unknown, id: string): Row[] {
  if (Array.isArray(value)) return value.flatMap(item => rowsWithId(item, id))
  if (typeof value !== 'object' || value === null) return []
  const own = (value as Row).id === id ? [value as Row] : []
  return [...own, ...Object.values(value).flatMap(item => rowsWithId(item, id))]
}

const root = join(import.meta.dirname, '../../../..')
const patches = forkPatchFiles().map((file): unknown => {
  const patch: unknown = parse(readFileSync(join(root, file), 'utf8'), { logLevel: 'error' })
  return patch
})
const rows = patches.flatMap(patch => rowsWithId(patch, 'tool-courses'))
const browserRows = patches.flatMap(patch => rowsWithId(patch, 'headless-browser')).filter(row => row.config?.['jobApply'] === undefined)
const COOKIE = 'brightspace-session-cookie-value'

/** Test-only host services: the prompt slot, the course records, and, unless the bundle's browser mounts, a fake shared browser. */
const host = (fakeBrowser: boolean) => ({
  name: 'test-host',
  apply(ctx: Context): void {
    ctx.provide('systemPrompt', { tools: () => () => {} } as never)
    ctx.provide('courses', { api: { call: () => Promise.resolve({}) }, timeZone: 'America/New_York' } as never)
    if (fakeBrowser) ctx.provide('headlessBrowserJobBridge', {
      browser: {
        keepalivePage: () => Promise.reject(new Error('no page in this test')),
        cookies: (domain: string) => Promise.resolve(domain === 'brightspace.nyu.edu'
          ? { cookies: [{ value: COOKIE }], toHeader: `d2lSessionVal=${COOKIE}` }
          : { cookies: [], toHeader: '' }),
      },
    } as never)
  },
})

let dir: string | undefined
let context: CordisContext | undefined
const home = process.env['DSH_HOME']

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (home === undefined) delete process.env['DSH_HOME']
  else process.env['DSH_HOME'] = home
  if (dir !== undefined) await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  dir = undefined
})

/**
 * Boot the tool-courses row through the Loader.
 * @param bundleBrowser - mount the event profile's own headless-browser row (its paths under the test directory) instead of a fake bridge.
 */
async function boot(bundleBrowser = false): Promise<{ ctx: CordisContext; dir: string }> {
  dir = await mkdtemp(join(tmpdir(), 'run-collector-loader-'))
  process.env['DSH_HOME'] = join(dir, 'home')
  const collector = join(dir, 'collector')
  await mkdir(collector)
  // Records where the cookie arrived, so the test can see it reached the environment and not the arguments.
  await writeFile(join(collector, COLLECTOR_LAUNCHER), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" > args.txt',
    'printf "%s\\n" "$BS_COOKIE" > env.txt',
    'echo "Courses collector report"',
    'echo "counts: 3 platform items, 3 compared, 0 changed"',
    '',
  ].join('\n'), { mode: 0o755 })
  const row = rows[0]!
  const browserRow = browserRows[0]!
  const browserDir = join(dir, 'browser')
  const entries = [
    { name: 'test-host' },
    { name: '@deepseek-ai/dsh-tools' },
    { name: '@deepseek-ai/dsh-tool-registry-native' },
    ...bundleBrowser ? [{
      name: browserRow.name,
      config: {
        ...browserRow.config,
        profileDir: join(browserDir, 'profile'), snapshotDir: join(browserDir, 'snapshots'), keepalivePath: join(browserDir, 'keepalive.json'),
        downloadDir: join(browserDir, 'downloads'), credentialsPath: join(browserDir, 'credentials.json'), uploadDirs: [],
        auditDir: join(browserDir, 'audits'), recordingsDir: join(browserDir, 'recordings'),
      },
    }] : [],
    { name: row.name, config: { ...row.config, collectorDir: collector, reportsDir: join(dir, 'reports'), capturesDir: join(dir, 'captures') } },
  ]
  const configPath = join(dir, 'cordis.yml')
  await writeFile(configPath, stringify(entries))
  context = new CordisContext()
  context.baseUrl = `${pathToFileURL(dir).href}/`
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['test-host', host(!bundleBrowser)],
    [browserRow.name!, HeadlessBrowser],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    [row.name!, ToolCourses],
  ])
  // The Loader's module resolver, replaced so the entries import the in-repo modules by name.
  Object.assign(context.loader, {
    internal: {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    },
  })
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  return { ctx: context, dir }
}

describe('courses_run_collector in the event composition', () => {
  it('offers the course tools that read the browser\'s sessions inside the service, and no agent headless_browser_cookies', async () => {
    expect(browserRows).toHaveLength(1)
    expect(browserRows[0]?.config).toMatchObject({ cookies: false })
    const { ctx } = await boot(true)
    const names = ctx.tools.getAll().map(tool => tool.name)
    expect(names).toContain('headless_browser_open')
    expect(names).not.toContain('headless_browser_cookies')
    expect(names).toEqual(expect.arrayContaining(['courses_run_collector', 'courses_capture_pages']))
    expect(typeof ctx.headlessBrowserJobBridge.browser.cookies).toBe('function')
  })

  it('ships one tool-courses row that names the deployment\'s collector directory', () => {
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: '@deepseek-ai/dsh-tool-courses', config: { collectorDir: '/Users/dsh-runtime/opt/courses-collector' } })
  })

  it('runs the collector with the cookie in its environment and answers the model without it', async () => {
    const { ctx, dir: home } = await boot()
    const outcome = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: ToolCallId('collector-call'), name: 'courses_run_collector', arguments: JSON.stringify({ areas: ['assignments'] }) }],
    })
    const result = outcome.results[0]!.result
    expect(result).toMatchObject({ value: { exit_code: 0, report: join(home, 'reports', 'collector-report.json'), summary: 'Courses collector report\ncounts: 3 platform items, 3 compared, 0 changed' } })
    expect(JSON.stringify(outcome)).not.toContain(COOKIE)
    expect((await readFile(join(home, 'collector', 'env.txt'), 'utf8')).trim()).toBe(`d2lSessionVal=${COOKIE}`)
    const args = await readFile(join(home, 'collector', 'args.txt'), 'utf8')
    expect(args).not.toContain(COOKIE)
    expect(args.trim()).toBe(`--report ${join(home, 'reports', 'collector-report.json')} --captures ${join(home, 'captures')} --areas assignments`)
  })

  it('removes the tool when its Loader entry is disposed', async () => {
    const { ctx } = await boot()
    expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
    expect(ctx.tools.get('courses_run_collector')).toBeDefined()
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === rows[0]!.name)!
    await ctx.loader.update(entry.id, { disabled: true })
    expect(ctx.tools.get('courses_run_collector')).toBeUndefined()
    expect(ctx.tools.get('courses_capture_pages')).toBeUndefined()
  })
})
