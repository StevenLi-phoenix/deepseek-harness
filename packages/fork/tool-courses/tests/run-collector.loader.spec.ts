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
const rows = forkPatchFiles().flatMap(file => rowsWithId(parse(readFileSync(join(root, file), 'utf8'), { logLevel: 'error' }), 'tool-courses'))
const COOKIE = 'brightspace-session-cookie-value'

/** Test-only host services: the prompt slot, the course records, and the shared browser with one signed-in site. */
const host = {
  name: 'test-host',
  apply(ctx: Context): void {
    ctx.provide('systemPrompt', { tools: () => () => {} } as never)
    ctx.provide('courses', { api: { call: () => Promise.resolve({}) }, timeZone: 'America/New_York' } as never)
    ctx.provide('headlessBrowserJobBridge', {
      browser: {
        keepalivePage: () => Promise.reject(new Error('no page in this test')),
        cookies: (domain: string) => Promise.resolve(domain === 'brightspace.nyu.edu'
          ? { cookies: [{ value: COOKIE }], toHeader: `d2lSessionVal=${COOKIE}` }
          : { cookies: [], toHeader: '' }),
      },
    } as never)
  },
}

let dir: string | undefined
let context: CordisContext | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (dir !== undefined) await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  dir = undefined
})

async function boot(): Promise<{ ctx: CordisContext; dir: string }> {
  dir = await mkdtemp(join(tmpdir(), 'run-collector-loader-'))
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
  const entries = [
    { name: 'test-host' },
    { name: '@deepseek-ai/dsh-tools' },
    { name: '@deepseek-ai/dsh-tool-registry-native' },
    { name: row.name, config: { ...row.config, collectorDir: collector, reportsDir: join(dir, 'reports'), capturesDir: join(dir, 'captures') } },
  ]
  const configPath = join(dir, 'cordis.yml')
  await writeFile(configPath, stringify(entries))
  context = new CordisContext()
  context.baseUrl = `${pathToFileURL(dir).href}/`
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['test-host', host],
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
