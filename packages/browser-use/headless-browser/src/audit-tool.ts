/**
 * The wrapper that notes each browser tool call in the audit, as Claude in
 * Chrome notes every tool call while its audit mode is on: before the call
 * runs, the tab it acts on starts recording (so the replay holds the call's own
 * effect), and the call is noted with its tool and label under the DSH Session
 * that made it. A call that opens a new tab is noted on that tab once it is
 * open. A tab whose `audit_mode` is `off` is neither recorded nor noted.
 *
 * @module @deepseek-ai/dsh-headless-browser/audit-tool
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { BROWSER_OWNER, type AuditLog } from './audit.ts'
import { firstLine } from './error.ts'
import { actionLabel } from './gif-tool.ts'
import type { TabInfo } from './input.ts'
import type { BrowserSettings } from './settings.ts'

/** The browser operations the audit wrapper calls; the session class satisfies them. */
export interface AuditBrowser {
  tabsState(): TabInfo[]
  auditTab(tabId: string, audit: AuditLog): Promise<void>
}

/** What the audit wrapper uses. */
export interface AuditToolDeps {
  readonly audit: AuditLog
  readonly browser: AuditBrowser
  readonly settings: BrowserSettings
  readonly log: Pick<Context['logger'], 'warn'>
  /** Label a typed action with the text it typed. */
  readonly typed?: boolean
}

/**
 * A string field of an object.
 * @param value - the object, or anything else.
 * @param key - the field.
 * @returns the field's value when it is a string.
 */
function stringField(value: unknown, key: string): string | undefined {
  const field: unknown = value instanceof Object ? Reflect.get(value, key) : undefined
  return typeof field === 'string' ? field : undefined
}

/**
 * Record and note one call on one tab, when that tab is audited.
 * @param name - the tool.
 * @param args - the call's arguments.
 * @param exec - the call's run context, which names its Session.
 * @param deps - the audit, browser, settings, and logger.
 * @param tab - the tab the call acts on, or nothing for the one it names or the active tab.
 * @returns the tab noted, or nothing when none was.
 */
async function noteCall(name: string, args: unknown, exec: ToolRunContext, deps: AuditToolDeps, tab?: string): Promise<string | undefined> {
  if (!deps.settings.auditing()) return undefined
  const target = tab ?? stringField(args, 'tab') ?? deps.browser.tabsState().find(open => open.active)?.id
  if (target === undefined || deps.settings.effective(target).audit_mode !== 'audit') return undefined
  try {
    await deps.browser.auditTab(target, deps.audit)
  } catch (error: unknown) {
    // The call still runs and is still noted; its replay misses the page it could not record.
    deps.log.warn('headless-browser: recording tab %s for the audit failed: %s', target, firstLine(error))
  }
  const label = actionLabel(name, args, deps.typed === true)
  deps.audit.note({ owner: exec.agent?.session.id ?? BROWSER_OWNER, tool: name, label, tab: target })
  return target
}

/**
 * Make one browser tool note its calls in the audit.
 * @param definition - the tool.
 * @param deps - the audit, browser, settings, and logger.
 * @returns the tool, noting each call.
 */
export function auditedTool(definition: ToolDefinition, deps: AuditToolDeps): ToolDefinition {
  return {
    ...definition,
    execute: async (args, exec) => {
      const noted = await noteCall(definition.name, args, exec, deps)
      const result = await definition.execute(args, exec)
      const opened = stringField(result, 'tab')
      if (opened !== undefined && opened !== noted) await noteCall(definition.name, args, exec, deps, opened)
      return result
    },
  }
}
