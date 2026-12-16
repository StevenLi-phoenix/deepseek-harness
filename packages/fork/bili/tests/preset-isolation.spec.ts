import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { forkPatchFiles } from '../../../../scripts/fork-bundle-layers.ts'

/**
 * Memory and PII stay per channel: what the agent knows from WeChat (the owner memory, the chat Session,
 * the owner's accounts, people) is not visible to the Bilibili and QQ personas. Only a personality and style
 * layer may be shared between channels. These tests read the event bundle's composition, so a new plugin in
 * one of the other presets fails here until someone decides it is safe.
 */

/** One loader patch row; a `cordis:group` carries its rows as an array in `config`. */
interface Row {
  id: string
  name?: string
  config?: Record<string, unknown> | Row[]
  insert?: Row[]
  isolate?: { compaction?: boolean }
}

const ROOT = join(import.meta.dirname, '../../../..')
const bundle = forkPatchFiles().flatMap(file => parse(readFileSync(join(ROOT, file), 'utf8'), { logLevel: 'error' }) as Row[])
const rootRows = bundle.flatMap(row => row.insert ?? [])
const presets = new Map(rootRows.filter(row => row.id.startsWith('preset-')).map(row => [row.id.slice('preset-'.length), row]))

/** Every plugin row of a preset, groups flattened. */
function pluginsOf(preset: Row): Row[] {
  const config = preset.config as { plugins?: Row[] }
  const rows: Row[] = []
  const walk = (list: Row[]): void => {
    for (const row of list) {
      rows.push(row)
      if (Array.isArray(row.config)) walk(row.config)
    }
  }
  walk(config.plugins ?? [])
  return rows
}

const names = (preset: string): string[] => pluginsOf(presets.get(preset)!).map(row => row.name ?? '')
const fieldsOf = (row: Row): Record<string, unknown> => (Array.isArray(row.config) ? {} : row.config ?? {})

/** The only preset that faces the owner on WeChat: the chat Session, watches, reminders, and the owner memory. */
const WECHAT_PRESET = 'unattended'
/**
 * The owner's desktop companion on their Mac: an interactive Web Session's rows plus computer use on the windows the
 * owner bound in Nyx (packages/fork/nyx-device/tests/bundle.spec.ts owns its composition). Only the owner talks to it.
 */
const DESKTOP_PRESET = 'nyx'
/** Presets that face Bilibili or QQ: strangers' text goes in, the persona's answer comes out. */
const OUTSIDE_PRESETS = ['bili', 'up', 'qqbot', 'qq-digest'] as const
/**
 * Every preset that must carry no owner memory and no WeChat-side tool: the outside presets, `notify`, the notification
 * desk (host and autocut events in, one short note to the owner out, no tools, and no speaking-style layer),
 * `wechat-guest`, the family member's own WeChat chat (their words in, the answer back to them, and web search), and
 * `voice-call`, a phone call's Session (the owner's speech in, spoken answers out, no tools; the main Session acts on
 * its transcript).
 */
const NO_MEMORY_PRESETS = [...OUTSIDE_PRESETS, 'notify', 'qq-main', 'wechat-guest', 'voice-call'] as const
/**
 * The job pipeline reads postings and recruiter mail, which can carry prompt injection. Its presets carry no owner
 * memory and reach the owner only through their final answer; Gmail and WeChat appear only in narrowed modes.
 */
const JOB_PRESETS = ['job-apply', 'job-inbox', 'job-lead'] as const
/** The narrowed mode each job preset may mount a WeChat-side package in; any other WeChat-side row fails. */
const JOB_NARROWED: Record<string, (config: Record<string, unknown>) => boolean> = {
  '@deepseek-ai/dsh-tool-gmail': config => config['mode'] === 'verification-only' || config['mode'] === 'inbox-only' || config['mode'] === 'inbox-draft' || config['mode'] === 'inbox-triage',
  '@deepseek-ai/dsh-tool-wechat': config => config['deferOnly'] === true,
}

/** Plugins that carry the owner's memory or reach the WeChat side, and why none may run in an outside preset. */
const WECHAT_SIDE: Record<string, string> = {
  '@deepseek-ai/dsh-owner-memory': 'injects the owner memory block and registers memory_search/save/forget (feedbackScope mode is the one exception, below)',
  '@deepseek-ai/dsh-tool-wechat': 'sends files to the owner on WeChat',
  '@deepseek-ai/dsh-tool-push': 'pushes to the owner\'s phone through the API platform\'s message bus',
  '@deepseek-ai/dsh-cc-bridge': 'talks to Claude Code sessions and the WeChat chat Session on the owner\'s behalf',
  '@deepseek-ai/dsh-tool-watch': 'creates watches that report into the WeChat chat Session',
  '@deepseek-ai/dsh-tool-monitor': 'monitors whose output returns to a Session with the owner\'s context',
  '@deepseek-ai/dsh-tool-voice': 'speaks to the owner through the WeChat notifier',
  '@deepseek-ai/dsh-tool-courses': 'reads and writes the owner\'s course records (deadlines, progress, memos)',
  '@deepseek-ai/dsh-tool-gmail': 'reads the owner\'s mail and sends as the owner',
  '@deepseek-ai/dsh-turn-taint': 'only meaningful beside the memory and bridge tools',
  '@deepseek-ai/dsh-tool-schedule': 'reminders that start turns in the owner\'s Sessions',
  '@deepseek-ai/dsh-agent-instructions': 'reads the workspace instruction files, which hold what the owner told the main agent',
}

/** DSH's speaking style (persona card, memes, tone): the one layer every channel shares. */
const STYLE = '@deepseek-ai/dsh-speaking-style'

/** Everything an outside preset may mount today. A new row must be added here on purpose. */
const ALLOWED: Record<(typeof NO_MEMORY_PRESETS)[number], string[]> = {
  'bili': [
    '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-bili', STYLE,
    'cordis:group', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ],
  // `owner-memory-feedback` below is the one memory-package row an outside preset may have: see the dedicated test.
  // The group rows and compaction plugins are the persistent Session's compaction mount, as in `qqbot`.
  'up': [
    '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-up', '@deepseek-ai/dsh-owner-memory', STYLE,
    'cordis:group', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ],
  'qqbot': [
    '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-time-context', STYLE,
    'cordis:group', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ],
  // tool-qq reads only what the QQ observer recorded; it carries no owner memory and reaches no WeChat side.
  'qq-digest': ['@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-tool-qq', STYLE, 'cordis:group', '@deepseek-ai/dsh-compaction-basic'],
  // The notification desk: a persona, the time, and compaction. Nothing that acts, nothing of the owner's memory.
  'notify': [
    '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-time-context',
    'cordis:group', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ],
  'qq-main': [
    '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-time-context',
    'cordis:group', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ],
  // Family WeChat: web search and fetch read public pages and reach nothing of the owner's; no speaking-style layer,
  // since the style is learned from strangers and this chat is a family member's.
  'wechat-guest': [
    '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-web',
    'cordis:group', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ],
  // A call Session: what the owner says on the phone, spoken back. Nothing that acts, nothing of the owner's memory.
  'voice-call': [
    '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-time-context',
    'cordis:group', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ],
}

describe('channel isolation of the event bundle\'s presets', () => {
  it('composes the presets this test knows, so a new one is looked at', () => {
    expect([...presets.keys()].toSorted()).toEqual([WECHAT_PRESET, DESKTOP_PRESET, ...NO_MEMORY_PRESETS, ...JOB_PRESETS].toSorted())
  })

  it.each(JOB_PRESETS)('the %s preset carries no owner memory and reaches WeChat or Gmail only in a narrowed mode', (preset) => {
    const wide = pluginsOf(presets.get(preset)!).filter(row => row.name !== undefined && row.name in WECHAT_SIDE)
      .filter(row => JOB_NARROWED[row.name!]?.(fieldsOf(row)) !== true)
      .map(row => `${row.id}: ${row.name}`)
    expect(wide).toEqual([])
  })

  it.each(NO_MEMORY_PRESETS)('the %s preset mounts nothing that carries the owner memory or reaches the WeChat side', (preset) => {
    const mounted = pluginsOf(presets.get(preset)!).filter(row => row.name !== undefined && row.name in WECHAT_SIDE)
    // `up` mounts the memory package once, in feedback mode; every other row here is a failure with its reason.
    const offenders = mounted
      .filter(row => !(preset === 'up' && row.id === 'owner-memory-feedback'))
      .map(row => `${row.name!}: ${WECHAT_SIDE[row.name!]!}`)
    expect(offenders).toEqual([])
  })

  it.each(NO_MEMORY_PRESETS)('the %s preset mounts only the plugins reviewed for it', (preset) => {
    const unreviewed = names(preset).filter(name => !ALLOWED[preset].includes(name))
    // No shell, file, job, or subagent tool, and web fetch only in `wechat-guest` (below, public addresses only), means no
    // way to call the Host's own HTTP routes from the model.
    expect(unreviewed).toEqual([])
  })

  // The family member (or a page they ask about) names the URL; without `publicOnly` the host would read its loopback,
  // LAN, and tailnet pages (#66, audit of #67).
  it('lets the wechat-guest preset fetch pages only from public addresses, since a family member chooses the URL', () => {
    const web = pluginsOf(presets.get('wechat-guest')!).filter(row => row.name === '@deepseek-ai/dsh-tool-web')
    expect(web).toHaveLength(1)
    expect(fieldsOf(web[0]!)).toMatchObject({ fetch: true, publicOnly: true })
  })

  it('mounts the owner memory in the WeChat preset only, with its tools and taint rules beside it', () => {
    const wechat = pluginsOf(presets.get(WECHAT_PRESET)!)
    const memory = wechat.filter(row => row.name === '@deepseek-ai/dsh-owner-memory')
    expect(memory.map(row => row.id)).toEqual(['owner-memory'])
    expect(fieldsOf(memory[0]!)).not.toHaveProperty('feedbackScope')
    for (const name of ['@deepseek-ai/dsh-turn-taint', '@deepseek-ai/dsh-tool-wechat']) {
      expect(wechat.map(row => row.name)).toContain(name)
    }
  })

  it('lets the up preset read only the owner\'s keep/delete verdicts on its own replies, and nothing of the memory', () => {
    // Why this exception exists: the verdicts are a style layer (tone to match or avoid), written by the owner's own
    // service through `memory-admin feedback add`, scoped to `up`. `feedbackScope` mode registers no memory tool and
    // does not read memory.jsonl (owner-memory's feedback spec asserts both), so no WeChat-side fact reaches the persona.
    const memory = pluginsOf(presets.get('up')!).filter(row => row.name === '@deepseek-ai/dsh-owner-memory')
    expect(memory.map(row => row.id)).toEqual(['owner-memory-feedback'])
    expect(fieldsOf(memory[0]!)).toEqual({ feedbackScope: 'up' })
    // No other outside preset reads even the verdicts.
    for (const preset of ['bili', 'qqbot', 'qq-digest'] as const) expect(names(preset)).not.toContain('@deepseek-ai/dsh-owner-memory')
  })

  it('lets the time check reach every preset from the root because it carries only times and fixed wording', () => {
    expect(rootRows.map(row => row.name)).toContain('@deepseek-ai/dsh-time-gap')
    for (const preset of [WECHAT_PRESET, ...NO_MEMORY_PRESETS]) expect(names(preset)).not.toContain('@deepseek-ai/dsh-time-gap')
    // It reads Session times and message sources, never the owner memory or the WeChat side. turn-taint is a dependency
    // only for its request-id prefix (a message another Session passed on); the taint plugin itself is not mounted.
    const manifest = JSON.parse(readFileSync(join(ROOT, 'packages/fork/time-gap/package.json'), 'utf8')) as { peerDependencies: Record<string, string>; dependencies: Record<string, string> }
    const dependencies = [...Object.keys(manifest.peerDependencies), ...Object.keys(manifest.dependencies)]
    expect(dependencies.filter(name => name !== '@deepseek-ai/dsh-turn-taint' && (name in WECHAT_SIDE || name === '@deepseek-ai/dsh-wechat'))).toEqual([])
  })

  it('mounts the course tools in the WeChat preset only; the root course service registers no tool', () => {
    expect(names(WECHAT_PRESET).filter(name => name === '@deepseek-ai/dsh-tool-courses')).toHaveLength(1)
    expect(rootRows.map(row => row.name)).not.toContain('@deepseek-ai/dsh-tool-courses')
    expect(rootRows.map(row => row.name)).toEqual(expect.arrayContaining(['@deepseek-ai/dsh-courses', '@deepseek-ai/dsh-courses-settings']))
    const source = readFileSync(join(ROOT, 'packages/fork/courses/src/index.ts'), 'utf8')
    expect(source).not.toContain('tools.register')
  })

  it('mounts the Gmail tools in the WeChat preset only; the root Gmail service registers no tool', () => {
    expect(names(WECHAT_PRESET).filter(name => name === '@deepseek-ai/dsh-tool-gmail')).toHaveLength(1)
    expect(rootRows.map(row => row.name)).not.toContain('@deepseek-ai/dsh-tool-gmail')
    expect(rootRows.map(row => row.name)).toEqual(expect.arrayContaining(['@deepseek-ai/dsh-gmail', '@deepseek-ai/dsh-gmail-settings']))
    for (const file of ['packages/fork/gmail/src/index.ts', 'packages/fork/gmail-settings/src/index.ts']) {
      expect(readFileSync(join(ROOT, file), 'utf8')).not.toContain('tools.register')
    }
  })

  it('keeps the owner memory out of every root row, since root rows reach every preset', () => {
    expect(rootRows.filter(row => !row.id.startsWith('preset-')).map(row => row.name)).not.toContain('@deepseek-ai/dsh-owner-memory')
    expect(rootRows.filter(row => !row.id.startsWith('preset-')).map(row => row.name)).not.toContain('@deepseek-ai/dsh-tool-wechat')
  })
})

describe('the qq-digest preset\'s tools', () => {
  const toolQq = readFileSync(join(ROOT, 'packages/fork/tool-qq/src/index.ts'), 'utf8')
  const digestRows = (): Row[] => pluginsOf(presets.get('qq-digest')!)

  it('runs tool-qq in digest mode, whose only tools are qq_digest_write and qq_group_note', () => {
    const rows = digestRows().filter(row => row.name === '@deepseek-ai/dsh-tool-qq')
    expect(rows.map(row => fieldsOf(row))).toEqual([{ mode: 'digest' }])
    // The digest-mode registration function names exactly the two write tools (no read, search, or forget tool).
    const digestBody = toolQq.slice(toolQq.indexOf('function registerDigestTools'), toolQq.indexOf('/** Folder in the Session\'s workspace'))
    expect([...digestBody.matchAll(/name: '(\w+)'/gu)].map(match => match[1])).toEqual(['qq_digest_write', 'qq_group_note'])
  })

  it('mounts the read tools, qq_image among them, only in the unattended preset, and registers qq_image only in read mode', () => {
    const readers = [...presets].filter(([, preset]) => pluginsOf(preset).some(row => row.name === '@deepseek-ai/dsh-tool-qq' && fieldsOf(row)['mode'] !== 'digest'))
    expect(readers.map(([id]) => id)).toEqual(['unattended'])
    // The picture tool is registered after the digest branch has returned, so a digest-mode mount never gets it.
    const apply = toolQq.slice(toolQq.indexOf('export function apply'), toolQq.indexOf('/** A model-supplied argument as text'))
    expect(apply.indexOf("config.mode === 'digest'")).toBeGreaterThan(-1)
    expect(apply.indexOf('registerImageTool(scoped, observer)')).toBeGreaterThan(apply.indexOf('registerDigestTools(scoped, observer)'))
    expect(toolQq).toContain("name: 'qq_image'")
    expect(toolQq.match(/name: 'qq_image'/g)).toHaveLength(1)
  })

  it('may add style_note only through speaking-style, and only that row', () => {
    // The row's exact tools are pinned in "the speaking-style tools by preset" below.
    expect(digestRows().filter(row => row.name === '@deepseek-ai/dsh-speaking-style').map(row => row.id)).toEqual(['speaking-style-prompt'])
  })

  it('puts the long-lived Session\'s compaction in an isolated group of compaction rows only', () => {
    const group = digestRows().find(row => row.name === 'cordis:group')
    expect(group).toBeDefined()
    expect(Array.isArray(group!.config)).toBe(true)
    const inner = (group!.config as Row[]).map(row => row.name)
    expect(inner.every(name => name?.startsWith('@deepseek-ai/dsh-compaction'))).toBe(true)
    expect(group!.isolate).toEqual({ compaction: true })
  })

  it.each(['qqbot', 'qq-digest'] as const)('never gives the %s preset the owner memory or its tools, in any row or group', (preset) => {
    const mounted = names(preset)
    for (const forbidden of ['@deepseek-ai/dsh-owner-memory', '@deepseek-ai/dsh-turn-taint', '@deepseek-ai/dsh-tool-wechat']) {
      expect(mounted).not.toContain(forbidden)
    }
  })
})

describe('the speaking-style tools by preset', () => {
  /** The tools a preset's `speaking-style-prompt` row mounts (the plugin's default is `meme_lookup` alone). */
  const styleTools = (preset: string): string[] => {
    const rows = pluginsOf(presets.get(preset)!).filter(row => row.name === STYLE)
    expect(rows.map(row => row.id)).toEqual(['speaking-style-prompt'])
    expect(fieldsOf(rows[0]!)['mode']).toBe('prompt')
    return (fieldsOf(rows[0]!)['tools'] as string[] | undefined) ?? ['meme_lookup']
  }
  const MEMORY_TOOLS = ['memory_search', 'memory_save', 'memory_forget']

  it('gives the unattended preset meme_lookup, style_note, and persona_update, beside the owner memory', () => {
    expect(styleTools(WECHAT_PRESET)).toEqual(['meme_lookup', 'style_note', 'persona_update'])
  })

  it('gives the outside presets the style tools they need and never an owner-memory tool', () => {
    expect(Object.fromEntries(OUTSIDE_PRESETS.map(preset => [preset, styleTools(preset)]))).toEqual({
      'bili': ['meme_lookup'],
      'up': ['meme_lookup', 'style_note', 'persona_update'],
      'qqbot': ['meme_lookup'],
      'qq-digest': ['style_note', 'persona_update'],
    })
    for (const preset of OUTSIDE_PRESETS) expect(styleTools(preset).filter(tool => MEMORY_TOOLS.includes(tool))).toEqual([])
  })

  it('mounts persona_update in qq-digest, up, and unattended only', () => {
    const withCard = [WECHAT_PRESET, ...OUTSIDE_PRESETS].filter(preset => styleTools(preset).includes('persona_update'))
    expect(withCard.toSorted()).toEqual(['qq-digest', 'unattended', 'up'])
  })

  it('collects at the root once, so the stores and the guard check have one owner', () => {
    const roots = rootRows.filter(row => row.name === STYLE)
    expect(roots.map(row => row.id)).toEqual(['speaking-style'])
    expect(fieldsOf(roots[0]!)['mode']).toBeUndefined()
  })
})

describe('/api/owner-memory is not reachable from any preset\'s tools', () => {
  const settings = readFileSync(join(ROOT, 'packages/fork/owner-memory/src/settings.ts'), 'utf8')

  it('is a root row beside the page, not part of any preset', () => {
    const row = rootRows.find(entry => entry.name === '@deepseek-ai/dsh-owner-memory/settings')
    expect(row?.id).toBe('owner-memory-settings')
    for (const preset of presets.keys()) expect(names(preset)).not.toContain('@deepseek-ai/dsh-owner-memory/settings')
  })

  it('needs only the connection service and registers no tool, so no model can call it', () => {
    expect(settings).toMatch(/export const inject = \['connection'\]/u)
    expect(settings).not.toMatch(/defineTool|\.tools\b|tools\.register/u)
  })

  it('is answered only to the owner\'s signed-in Web UI (the connection refuses every other principal)', () => {
    // The contract is the connection's: "Only owner Peers reach an exact route; the shared handler answers 403 for
    // every other principal" (ConnectionFetchRoute in packages/client/connection/src/rpc.ts). The outside presets also
    // have no shell, file, web, or job tool to send a request with (see the reviewed lists above).
    const contract = readFileSync(join(ROOT, 'packages/client/connection/src/rpc.ts'), 'utf8')
    expect(contract).toContain('Only owner Peers reach an exact route')
  })
})
