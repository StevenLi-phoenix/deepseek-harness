/**
 * Rank a page's elements against a query in plain words, the way
 * `headless_browser_find` answers "the Apply button" or "email field".
 *
 * The query's words split into the kinds of element asked for (button, link,
 * field, dropdown) and the words that name it. Each element's words are
 * compared stem to stem in three weights: its own names (accessible name,
 * label, placeholder, title, alt, text, options) count fully, ids and the link
 * address half, and the record it sits in or its description a third. A word
 * that only nearly matches (a prefix, one edit, or a CJK word inside a longer
 * one) counts 0.7 of that. The asked-for kind and the whole phrase in the name
 * each add 0.3, and a hidden element keeps 0.8 of its score. After the matches
 * come elements of the asked-for kind and visible controls on screen, so a
 * query that names nothing the page says still shows what can be acted on.
 *
 * @module @deepseek-ai/dsh-headless-browser/find
 */

import type { AxNode } from './ax-tree.ts'

/** Most elements one answer lists. */
export const MAX_FIND_RESULTS = 20

/** Kinds of element a person acts on, offered when the query's words name none. */
const CONTROL_ROLES = new Set('button file-input link textbox searchbox combobox listbox checkbox radio switch tab menuitem option slider spinbutton'.split(' '))

/** Words that say nothing about which element is meant. */
const STOPWORDS = new Set([
  ...'the a an of for to in on at with and or this that these is are be it its please me my your our i you we find locate get show click press tap hit select choose open go enter type fill use called named labeled labelled titled says which where element thing page one can want need from by near about into under above below inside within next there here'.split(' '),
  '的', '请', '点击', '找到', '那个', '这个', '一个',
])

/** Words that name a kind of element, and the roles each stands for. */
const ROLE_WORDS: ReadonlyMap<string, readonly string[]> = new Map(([
  ['button btn 按钮', 'button file-input'],
  ['link hyperlink 链接', 'link'],
  ['field input box textbox textfield textarea 输入框 文本框', 'textbox searchbox combobox'],
  ['checkbox tickbox 复选框', 'checkbox'],
  ['radio 单选框', 'radio'],
  ['dropdown select selector picker combobox 下拉框 下拉菜单', 'combobox listbox'],
  ['tab 标签页 选项卡', 'tab'],
  ['heading headline title 标题', 'heading'],
  ['image img picture photo icon logo thumbnail 图片 图标', 'image'],
  ['toggle switch 开关', 'switch checkbox'],
  ['slider 滑块', 'slider'],
  ['option 选项', 'option'],
  ['menuitem 菜单项', 'menuitem'],
] as const).flatMap(([words, roles]) => words.split(' ').map((word): [string, readonly string[]] => [word, roles.split(' ')])))

/** CJK role words a query writes onto the name they follow ("登录按钮"). */
const CJK_ROLE_SUFFIXES = [...ROLE_WORDS.keys()].filter(word => /\p{Script=Han}/u.test(word)).sort((a, b) => b.length - a.length)

const WORD = /[\p{L}\p{N}]+/gu
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u
const HAN = /\p{Script=Han}/u

/** Quote marks a page can write to look like the end of a quoted name. */
const QUOTE_LIKE = /[«»ʺ˝ˮ˵˶״“-‟″‶❝-❠⹂〃〝-〟＂]/gu

const stripMarks = (text: string): string => text.normalize('NFKD').replace(/\p{M}+/gu, '')
const splitCamel = (text: string): string => text.replace(/([a-z0-9])([A-Z])/gu, '$1 $2')

/**
 * Reduce a word to the stem two spellings of it share.
 * @param word - one lower-case word.
 * @returns the stem.
 */
export function stem(word: string): string {
  if (word.length <= 3) return word
  // Four letters or more keep at least one after the cut.
  return word.replace(/ies$/u, 'y').replace(/(?:ing|ed|es|s)$/u, '')
}

/**
 * The lower-case words of a text, camelCase split and marks removed.
 * @param text - any text.
 * @returns its words.
 */
export function wordsOf(text: string): string[] {
  return splitCamel(stripMarks(text)).toLowerCase().match(WORD) ?? []
}

/** Every stem a set of texts holds, with camelCase both split and whole. */
function stemsOf(texts: readonly (string | undefined)[]): Set<string> {
  const stems = new Set<string>()
  for (const text of texts) {
    if (text === undefined || text === '') continue
    const bare = stripMarks(text)
    for (const word of splitCamel(bare).toLowerCase().match(WORD) ?? []) stems.add(stem(word))
    for (const word of bare.toLowerCase().match(WORD) ?? []) stems.add(stem(word))
  }
  return stems
}

/** Whether two words differ by at most one insertion, deletion, or substitution. */
function oneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1
      j += 1
      continue
    }
    edits += 1
    if (edits > 1) return false
    if (a.length > b.length) i += 1
    else if (b.length > a.length) j += 1
    else {
      i += 1
      j += 1
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

/**
 * Whether a query term nearly names a word of the page: a shared prefix of four
 * letters or more, one edit in a word of five or more, or a CJK term inside a
 * longer CJK word.
 * @param term - the query's stem.
 * @param word - the page's stem.
 * @returns whether the term nearly matches.
 */
export function nearly(term: string, word: string): boolean {
  if (term.length >= 4 && word.startsWith(term) || word.length >= 4 && term.startsWith(word)) return true
  if (term.length >= 5 && oneEdit(term, word)) return true
  return CJK.test(term) && (term.length >= 3 || term.length === 2 && HAN.test(term)) && word.includes(term)
}

/** The query split into the kinds of element asked for and the words that name it. */
interface Query {
  readonly roles: ReadonlySet<string>
  readonly terms: readonly string[]
  readonly phrase: string
  /** Whether the query names only kinds of element ("the button"). */
  readonly kindOnly: boolean
}

/**
 * Read a query.
 * @param text - the query as the model wrote it.
 * @returns its kinds and terms.
 */
export function parseQuery(text: string): Query {
  const roles = new Set<string>()
  const words: string[] = []
  const all: string[] = []
  for (const raw of wordsOf(text)) {
    // "登录按钮" names a button called 登录.
    const suffix = CJK_ROLE_SUFFIXES.find(role => raw.length > role.length && raw.endsWith(role))
    const parts = suffix === undefined ? [raw] : [raw.slice(0, -suffix.length), suffix]
    for (const word of parts) {
      all.push(word)
      const kinds = ROLE_WORDS.get(word) ?? ROLE_WORDS.get(stem(word))
      if (kinds !== undefined) for (const kind of kinds) roles.add(kind)
      else if (!STOPWORDS.has(word)) words.push(word)
    }
  }
  const kindOnly = words.length === 0 && roles.size > 0
  const named = words.length === 0 ? all.slice(0, 16) : words
  return { roles, terms: [...new Set(named.map(stem))].slice(0, 16), phrase: named.join(' '), kindOnly }
}

/** One element and how well it matched. */
interface Scored {
  readonly node: AxNode
  readonly index: number
  readonly score: number
  /** Whether any of its words matched, rather than only its kind. */
  readonly matched: boolean
}

/**
 * Score one element against a query.
 * @param node - the element.
 * @param query - the parsed query.
 * @returns the score and whether a word matched, or `undefined` when the element does not take part.
 */
function scoreNode(node: AxNode, query: Query): { readonly score: number; readonly matched: boolean } | undefined {
  const wanted = query.roles.has(node.role)
  if (query.kindOnly && !wanted) return undefined
  const fields: [Set<string>, number][] = [
    [stemsOf([node.name, node.label, node.aria, node.placeholder, node.title, node.alt, node.value, node.text,
      node.role === 'file-input' ? 'file files upload attach' : undefined, ...(node.options ?? []).slice(0, 30)]), 1],
    [stemsOf([node.ids, node.href]), 0.5],
    [stemsOf([node.container, node.describedby]), 0.3],
  ]
  let sum = 0
  for (const term of query.terms) {
    let best = 0
    for (const [stems, weight] of fields) {
      if (stems.has(term)) best = Math.max(best, weight)
      else if (best < weight && [...stems].some(word => nearly(term, word))) best = Math.max(best, weight * 0.7)
    }
    sum += best
  }
  let score = query.terms.length === 0 ? 0 : sum / query.terms.length
  const matched = score > 0
  if (!matched && !query.kindOnly) return undefined
  if (wanted) score += 0.3
  const name = stripMarks(node.name).toLowerCase()
  const spaced = splitCamel(stripMarks(node.name)).toLowerCase()
  if (query.phrase !== '' && (name.includes(query.phrase) || spaced.includes(query.phrase))) score += 0.3
  if (node.visible === false) score *= 0.8
  return { score, matched }
}

/**
 * The words that name an element in an answer line.
 * @param node - the element.
 * @returns its most telling name.
 */
function shownName(node: AxNode): string {
  return [node.name, node.aria, node.text, node.placeholder, node.title, node.alt, node.value].find(text => text !== undefined && text !== '') ?? ''
}

/**
 * Quote a page's words for an answer line, so a quote mark the page drew cannot end the quote early.
 * @param text - the page's words.
 * @param max - most characters kept.
 * @returns the quoted text.
 */
export function quoted(text: string, max: number): string {
  const folded = text.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  const cut = folded.length <= max ? folded : `${folded.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/u, '')}…`
  return `"${cut.replace(QUOTE_LIKE, '"').replace(/[\\"]/gu, '\\$&')}"`
}

/**
 * Format the answer lines: ref, kind, name, a label the name does not already
 * say, and for elements that share a kind and a name, the part of their
 * record's text that tells them apart.
 * @param picked - the elements shown, best first.
 * @returns one line per element.
 */
function answerLines(picked: readonly Scored[]): string[] {
  const keyOf = (node: AxNode): string => `${node.role}\0${shownName(node).toLowerCase()}`
  const counts = new Map<string, number>()
  const containers = new Map<string, string[]>()
  for (const { node } of picked) {
    const key = keyOf(node)
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (node.container !== undefined) containers.set(key, [...containers.get(key) ?? [], node.container])
  }
  // The text all twins' records share ("Senior Engineer · Remote · Apply") says nothing about which is which.
  const shared = new Map<string, string>()
  for (const [key, texts] of containers) {
    const common = (a: string, b: string): string => {
      let length = 0
      while (length < a.length && length < b.length && a[length] === b[length]) length += 1
      return a.slice(0, length)
    }
    shared.set(key, texts.length > 1 ? texts.reduce(common) : '')
  }
  return picked.map(({ node }) => {
    const name = shownName(node)
    let line = `${node.ref} ${node.role.replace(/[^A-Za-z-]+/gu, '')}`
    if (name !== '') line += ` ${quoted(name, 60)}`
    if (node.label !== undefined && !name.toLowerCase().includes(node.label.toLowerCase())) line += ` label ${quoted(node.label, 40)}`
    const key = keyOf(node)
    const common = shared.get(key) ?? ''
    if ((counts.get(key) ?? 0) > 1 && node.container !== undefined && node.container !== common) {
      let distinct = node.container.slice(common.replace(/\S*$/u, '').length)
      // The record's text holds the element's own name too, which tells nothing apart.
      if (name !== '' && distinct.toLowerCase().startsWith(name.toLowerCase())) distinct = distinct.slice(name.length)
      if (name !== '' && distinct.toLowerCase().endsWith(name.toLowerCase())) distinct = distinct.slice(0, -name.length)
      if (distinct.trim().length >= 4) line += ` in ${quoted(distinct.trim(), 50)}`
    }
    const flags: string[] = []
    if (node.visible === false) flags.push('hidden')
    else if (node.inViewport === false) flags.push('off-screen')
    if (node.disabled === true) flags.push('disabled')
    return flags.length === 0 ? line : `${line} (${flags.join(', ')})`
  })
}

/** What a find answers. */
export interface FindAnswer {
  /** Header line and one line per element, best first. */
  readonly text: string
  /** The refs listed, in the same order. */
  readonly refs: readonly string[]
  /** Elements whose words matched the query, of which at most {@link MAX_FIND_RESULTS} are listed. */
  readonly total: number
  /** What the answer may have missed, one sentence each. */
  readonly notes: readonly string[]
}

/**
 * Rank a page's elements against a query.
 * @param nodes - the page's elements in document order.
 * @param text - the query.
 * @param coverage - whether the walk stopped at its element cap, and whether later nodes carry only their names.
 * @returns the answer, or `undefined` when nothing matches and nothing of the asked-for kind is on the page.
 */
export function rankElements(
  nodes: readonly AxNode[],
  text: string,
  coverage: { readonly capped: boolean; readonly partial: boolean },
): FindAnswer | undefined {
  const query = parseQuery(text)
  const ranked: Scored[] = []
  nodes.forEach((node, index) => {
    const scored = scoreNode(node, query)
    if (scored !== undefined) ranked.push({ node, index, ...scored })
  })
  ranked.sort((a, b) => b.score - a.score || a.index - b.index)
  const total = ranked.filter(entry => entry.matched).length
  const seen = new Set(ranked.map(entry => entry.index))
  const append = (keep: (node: AxNode) => boolean): void => {
    nodes.forEach((node, index) => {
      if (seen.has(index) || !keep(node)) return
      seen.add(index)
      ranked.push({ node, index, score: 0, matched: false })
    })
  }
  if (query.roles.size > 0) append(node => query.roles.has(node.role))
  append(node => CONTROL_ROLES.has(node.role) && node.visible === true && node.inViewport === true)
  const picked = ranked.slice(0, MAX_FIND_RESULTS)
  const notes = [
    ranked[MAX_FIND_RESULTS]?.matched === true && ranked[MAX_FIND_RESULTS].score === ranked[0]?.score
      ? 'More elements match as well as these; use a more specific query.' : '',
    coverage.capped ? 'Only the first part of the page was searched, so an element further down may be missing.' : '',
    coverage.partial ? 'Elements late in the page were searched by their names only, and their lines do not say whether they are hidden, off-screen or disabled.' : '',
  ].filter(note => note !== '')
  if (picked.length === 0) return undefined
  const header = `${String(total)} ${total === 1 ? 'element shares' : 'elements share'} words with the query`
    + (total > picked.length ? `; the ${String(picked.length)} closest` : '')
    + (picked.length > total ? ', then other controls of the kind asked for or on screen' : '')
  return { text: `${header}:\n${answerLines(picked).join('\n')}`, refs: picked.map(entry => entry.node.ref), total, notes }
}
