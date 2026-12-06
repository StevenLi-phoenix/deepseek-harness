/**
 * The audit wrapper over a fake browser and audit: which calls it records and
 * notes, the tab each is noted on, the Session it is noted under, a call that
 * opens a new tab, and a tab the recorder could not reach.
 */

import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import type { AuditLog, AuditNote } from '../src/audit.ts'
import { auditedTool, type AuditBrowser } from '../src/audit-tool.ts'
import { actionLabel } from '../src/gif-tool.ts'
import type { TabInfo } from '../src/input.ts'
import { BrowserSettings } from '../src/settings.ts'
import { renderJson } from '../src/tools.ts'

/** A run context; `agent` names the calling Session when given. */
function exec(session?: string): ToolRunContext {
  return {
    callId: 'audit-tool-call' as ToolRunContext['callId'],
    rootCallId: 'audit-tool-call' as ToolRunContext['rootCallId'],
    name: 'audit-tool',
    arguments: {},
    token: Symbol('audit-tool') as ToolRunContext['token'],
    signal: new AbortController().signal,
    deferContext() {},
    concludeTurn() {},
    ...session === undefined ? {} : { agent: { session: { id: session } } as NonNullable<ToolRunContext['agent']> },
  }
}

const tab = (id: string, active: boolean): TabInfo => ({ id, url: 'about:blank', title: '', loading: false, active })

function setup(mode: 'off' | 'audit', result: Readonly<Record<string, string | boolean>> = { ok: true }) {
  const settings = new BrowserSettings({ humanize: false, humanize_speed: 'fast', humanize_seed: null, audit_mode: mode })
  const notes: AuditNote[] = []
  const recorded: string[] = []
  const warnings: unknown[][] = []
  const audit = { note: (note: AuditNote) => { notes.push(note) } } as Pick<AuditLog, 'note'> as AuditLog
  let tabs = [tab('t1', false), tab('t2', true)]
  let failAudit = false
  const browser: AuditBrowser = {
    tabsState: () => tabs,
    auditTab: async (id) => {
      if (failAudit) throw new Error('the tab closed')
      recorded.push(id)
    },
  }
  const order: string[] = []
  const tool: ToolDefinition = defineTool({
    name: 'headless_browser_click',
    description: 'click',
    parameters: { selector: { type: 'string' }, tab: { type: 'string' } },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
    execute: async () => { order.push('ran'); return result },
  })
  const wrapped = auditedTool(tool, { audit, browser, settings, log: { warn: (...args: unknown[]) => { warnings.push(args) } } })
  return {
    settings,
    notes,
    recorded,
    warnings,
    order,
    wrapped,
    setTabs: (next: TabInfo[]) => { tabs = next },
    failAudit: () => { failAudit = true },
  }
}

describe('noting browser calls in the audit', () => {
  it('records nothing and notes nothing while every tab is off', async () => {
    const bench = setup('off')
    expect(await bench.wrapped.execute({ selector: '#go' }, exec())).toEqual({ ok: true })
    const on = setup('audit')
    // A call its tool refuses for its arguments is noted on the active tab before the tool refuses it.
    await expect(on.wrapped.execute(null, exec())).rejects.toThrow('must be an object')
    expect(on.notes.map(note => [note.tab, note.label])).toEqual([['t2', 'click']])
    expect(bench.notes).toEqual([])
    expect(bench.recorded).toEqual([])
  })

  it('records the active tab or the named one before the call runs, under the calling Session', async () => {
    const bench = setup('audit')
    await bench.wrapped.execute({ selector: '#go' }, exec('session-1'))
    await bench.wrapped.execute({ selector: '#go', tab: 't1' }, exec())
    expect(bench.recorded).toEqual(['t2', 't1'])
    expect(bench.notes).toEqual([
      { owner: 'session-1', tool: 'headless_browser_click', label: 'Click #go', tab: 't2' },
      { owner: 'browser', tool: 'headless_browser_click', label: 'Click #go', tab: 't1' },
    ])
  })

  it('notes only a tab whose own setting is on, and nothing before the browser has a tab', async () => {
    const bench = setup('off')
    bench.settings.set('audit_mode', 'audit', 't1')
    await bench.wrapped.execute({ selector: '#go' }, exec())
    await bench.wrapped.execute({ selector: '#go', tab: 't1' }, exec())
    expect(bench.notes.map(note => note.tab)).toEqual(['t1'])
    bench.settings.set('audit_mode', 'audit')
    bench.setTabs([])
    await bench.wrapped.execute({ selector: '#go' }, exec())
    expect(bench.notes).toHaveLength(1)
  })

  it('notes a call that opened a tab on the new tab too', async () => {
    const bench = setup('audit', { tab: 't3', url: 'https://example.com/' })
    await bench.wrapped.execute({ selector: '#go' }, exec())
    expect(bench.notes.map(note => note.tab)).toEqual(['t2', 't3'])
    const same = setup('audit', { tab: 't2' })
    await same.wrapped.execute({ selector: '#go' }, exec())
    expect(same.notes.map(note => note.tab)).toEqual(['t2'])
  })

  it('still notes and runs a call whose tab the recorder could not reach', async () => {
    const bench = setup('audit')
    bench.failAudit()
    await bench.wrapped.execute({ selector: '#go' }, exec())
    expect(bench.order).toEqual(['ran'])
    expect(bench.notes).toHaveLength(1)
    expect(bench.warnings).toEqual([['headless-browser: recording tab %s for the audit failed: %s', 't2', 'the tab closed']])
  })
})

describe('action labels', () => {
  it('names a framed action by its target and any other by its short name', () => {
    expect(actionLabel('headless_browser_type', { selector: '#card', text: '4242 4242' })).toBe('Type into #card')
    expect(actionLabel('headless_browser_read', { selector: 'main' })).toBe('read')
    expect(actionLabel('headless_browser_click', null)).toBe('click')
  })

  it('notes the typed text when the audit records typed text', async () => {
    const settings = new BrowserSettings({ humanize: false, humanize_speed: 'fast', humanize_seed: null, audit_mode: 'audit' })
    const notes: AuditNote[] = []
    const audit = { note: (note: AuditNote) => { notes.push(note) } } as Pick<AuditLog, 'note'> as AuditLog
    const type: ToolDefinition = defineTool({
      name: 'headless_browser_type',
      description: 'type',
      parameters: { selector: { type: 'string' }, text: { type: 'string' }, tab: { type: 'string' } },
      output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
      execute: async () => ({ ok: true }),
    })
    const browser: AuditBrowser = { tabsState: () => [tab('t1', true)], auditTab: async () => {} }
    await auditedTool(type, { audit, browser, settings, log: { warn: () => {} }, typed: true })
      .execute({ selector: '#password', text: 'hunter2' }, { signal: new AbortController().signal } as Parameters<ToolDefinition['execute']>[1])
    expect(notes.map(note => note.label)).toEqual(['Type "hunter2" into #password'])
  })
})
