/**
 * Speaking style plugin, browser half: a Settings section ("说话风格", id `speaking-style`) over this package's Host routes
 * (`api/speaking-style`, `api/speaking-style.edit`, `api/speaking-style.collect`). The owner sees DSH's persona card and its history,
 * the traits, memes, and tone samples the agents share, edits the card, rolls it back, deletes bad items with one tap,
 * keeps pending ones when review is required, reads the meme miner's last run, watches the stock-line trend, and edits
 * the plugin's configuration in the All settings card at the foot. The section registers into `settings.section` like
 * the upstream pages.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the settings shell's SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { ActionFailure, ResourceLoader, createResourceStore, requestJson } from '@deepseek-ai/dsh-settings-kit/client'
import { STYLE_COLLECT_ROUTE, STYLE_EDIT_ROUTE, STYLE_ROUTE } from '../view.ts'
import { applyEdit, editKey, parseEditAnswer, parsePanel, type StyleEdit, type StylePanel } from './style.ts'
import { StyleSection, type StyleSectionInjected } from './StyleSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'

export type { StyleSectionInjected, StyleSectionProps } from './StyleSection.tsx'
export type { StyleKey } from './locales.ts'

/** Dictionary namespace owned by this plugin. */
const NS = 'speaking-style'

/** Settings navigation position: after QQ. */
const SECTION_ORDER = 47

/** Required services: the slot registry and locale. */
export const inject = ['slots', 'locale']

/**
 * Register the dictionaries and the Settings section over one shared store.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'speaking-style: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = createResourceStore<StylePanel>()
  // Document-relative routes, so a served mount keeps working; the sign-in cookie rides along.
  const loader = new ResourceLoader('[speaking-style] panel', store, () => requestJson<unknown>(STYLE_ROUTE).then(parsePanel))
  const sendEdit = async (change: StyleEdit): Promise<StylePanel> => {
    const response = await fetch(STYLE_EDIT_ROUTE, {
      credentials: 'same-origin', cache: 'no-store', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
    })
    // An edit the Host refused still answers JSON with the panel; only a body that is not JSON is a transport failure.
    const answer = parseEditAnswer(await response.json())
    if (!answer.ok) throw new ActionFailure(answer.error)
    return answer.panel
  }
  // Functions stable for the registration's lifetime, so the section's polling effect never restarts on re-render.
  const refresh = (): void => { void loader.refresh() }
  const edit = (change: StyleEdit): Promise<boolean> => (
    loader.act(editKey(change), () => sendEdit(change), panel => applyEdit(panel, change, Date.now()))
  )
  const collect = (): void => { void loader.act('collect', () => requestJson<unknown>(STYLE_COLLECT_ROUTE, { body: {} }).then(parsePanel)) }
  const injected = (): StyleSectionInjected => ({ hooks: { style: store }, refresh, edit, collect })
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'speaking-style', order: SECTION_ORDER, label: () => t('nav'), locale: NS, inject: injected,
  }, StyleSection))
}
