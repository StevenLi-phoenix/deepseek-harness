/** The shipped composition: computer use reaches the `nyx` preset and nothing else. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { forkPatchFiles } from '../../../../scripts/fork-bundle-layers.ts'

interface Row {
  id: string
  name?: string
  group?: boolean
  isolate?: Record<string, unknown>
  config?: unknown
  insert?: Row[]
}

const ROOT = join(import.meta.dirname, '../../../..')
const read = (path: string): Row[] => parse(readFileSync(join(ROOT, path), 'utf8'), { logLevel: 'error' }) as Row[]
/** Every row of the event profile's fork layers and the Web bundle's presets, root rows first. */
const files = [...forkPatchFiles(), 'packages/bundle/web-app/presets/standard.patch.yml', 'packages/bundle/web-app/presets/ptc.patch.yml']
const roots = files.flatMap(read).flatMap(entry => [entry, ...entry.insert ?? []])

/** Plugin names a row mounts, through presets and groups. */
function names(row: Row): string[] {
  const nested = Array.isArray(row.config) ? row.config as Row[]
    : (row.config as { plugins?: Row[] } | undefined)?.plugins ?? []
  return [row.name ?? '', ...nested.flatMap(names)]
}

const COMPUTER_USE = /dsh-(computer-use|cua|cua-[a-z]+|nyx-device\/cua)$/u
const presetOf = (row: Row) => (row.config as { id?: string } | undefined)?.id

describe('the nyx bundle', () => {
  it('mounts computer use only inside the nyx preset, isolated in its group', () => {
    const owners = roots.filter(row => names(row).some(name => COMPUTER_USE.test(name)))
    expect(owners.map(row => row.id)).toEqual(['preset-nyx'])
    const preset = owners[0]!
    expect(presetOf(preset)).toBe('nyx')
    const plugins = (preset.config as { plugins: Row[] }).plugins
    const group = plugins.find(row => row.id === 'computer-use')!
    expect(group).toMatchObject({ name: 'cordis:group', group: true, isolate: { computerUse: true, cuaAccess: true, cuaTools: true } })
    expect((group.config as Row[]).map(row => row.name)).toEqual([
      '@deepseek-ai/dsh-computer-use', '@deepseek-ai/dsh-nyx-device/cua', '@deepseek-ai/dsh-tool-cua',
    ])
    // Nothing else in the preset touches computer use.
    expect(plugins.filter(row => row !== group).flatMap(names).filter(name => COMPUTER_USE.test(name))).toEqual([])
  })

  it('keeps the interactive Web Session\'s rows, with Nyx\'s persona in place of the coding persona', () => {
    const standard = read('packages/bundle/web-app/presets/standard.patch.yml').flatMap(entry => entry.insert ?? [])
      .find(row => presetOf(row) === 'standard')!
    const nyx = roots.find(row => row.id === 'preset-nyx')!
    const ids = (row: Row) => (row.config as { plugins: Row[] }).plugins.map(plugin => plugin.id)
    // The nyx preset mounts the standard rows, with tool-cua moved into the isolated computer-use group (the cua tool
    // speaks to the Nyx-provided cuaTools realm).
    expect(ids(nyx)).toEqual([...ids(standard).filter(id => id !== 'tool-cua'), 'computer-use'])
    const persona = (nyx.config as { plugins: Row[] }).plugins.find(row => row.id === 'persona')
    expect((persona?.config as { prefix: string }).prefix).toMatch(/^You are Nyx, the owner's desktop companion/u)
  })

  it('mounts the device hub once, at the root', () => {
    expect(roots.filter(row => row.name === '@deepseek-ai/dsh-nyx-device').map(row => row.id)).toEqual(['nyx-device'])
  })
})
