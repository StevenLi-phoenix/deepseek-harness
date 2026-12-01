/**
 * The find ranking on fixed element records: which words name a kind of
 * element, how near a word may be, what each field weighs, how twins are told
 * apart, and what an answer says it may have missed.
 */

import { describe, expect, it } from 'vitest'
import type { AxNode } from '../src/ax-tree.ts'
import { MAX_FIND_RESULTS, nearly, parseQuery, quoted, rankElements, stem, wordsOf } from '../src/find.ts'

const FULL = { capped: false, partial: false }

/** A visible, on-screen element with the given fields. */
function node(ref: string, role: string, name: string, extra: Partial<AxNode> = {}): AxNode {
  return { ref, role, name, visible: true, inViewport: true, disabled: false, ...extra }
}

describe('words and stems', () => {
  it('stems plural and verb endings but leaves short words', () => {
    expect(stem('cities')).toBe('city')
    expect(stem('uploading')).toBe('upload')
    expect(stem('saved')).toBe('sav')
    expect(stem('buttons')).toBe('button')
    expect(stem('bus')).toBe('bus')
    expect(stem('ings')).toBe('ing')
  })

  it('splits camelCase, drops marks, and lower-cases', () => {
    expect(wordsOf('submitButton Résumé')).toEqual(['submit', 'button', 'resume'])
    expect(wordsOf('')).toEqual([])
  })

  it('counts a prefix, one edit, and a CJK word inside a longer one as nearly the same', () => {
    expect(nearly('cont', 'continue')).toBe(true)
    expect(nearly('continue', 'cont')).toBe(true)
    expect(nearly('adress', 'address')).toBe(true)
    expect(nearly('address', 'adress')).toBe(true)
    expect(nearly('countr', 'country')).toBe(true)
    expect(nearly('apply', 'apply')).toBe(true)
    expect(nearly('applx', 'apply')).toBe(true)
    expect(nearly('abcde', 'xyzzy')).toBe(false)
    expect(nearly('abcdef', 'abcdxf')).toBe(true)
    expect(nearly('abcdef', 'abcdxx')).toBe(false)
    expect(nearly('abcdef', 'xbcdey')).toBe(false)
    expect(nearly('short', 'shxrtened')).toBe(false)
    expect(nearly('登录', '登录页面')).toBe(true)
    expect(nearly('ログイン', 'ログインする')).toBe(true)
    expect(nearly('す', 'すす')).toBe(false)
    expect(nearly('cat', 'dog')).toBe(false)
  })
})

describe('reading a query', () => {
  it('separates the kinds asked for from the words that name the element', () => {
    const query = parseQuery('Click the Apply Now buttons please')
    expect([...query.roles]).toEqual(['button', 'file-input'])
    expect(query.terms).toEqual(['apply', 'now'])
    expect(query.phrase).toBe('apply now')
    expect(query.kindOnly).toBe(false)
  })

  it('treats a query of kinds alone as asking for every element of that kind', () => {
    const query = parseQuery('the dropdown')
    expect([...query.roles]).toEqual(['combobox', 'listbox'])
    expect(query.kindOnly).toBe(true)
    expect(query.terms).toEqual(['the', 'dropdown'])
  })

  it('splits a CJK role word off the name it follows', () => {
    const query = parseQuery('登录按钮')
    expect([...query.roles]).toEqual(['button', 'file-input'])
    expect(query.terms).toEqual(['登录'])
  })

  it('keeps stop words when they are all the query says', () => {
    expect(parseQuery('the one').terms).toEqual(['the', 'one'])
  })
})

describe('ranking', () => {
  it('puts the named element first, then other controls of the kind asked for and on screen', () => {
    const nodes = [
      node('ref_1', 'heading', 'Senior Engineer'),
      node('ref_2', 'button', 'Continue'),
      node('ref_3', 'textbox', 'Email address', { label: 'Work email' }),
      node('ref_4', 'link', 'Help', { inViewport: false }),
      node('ref_5', 'button', 'Save draft', { visible: false }),
    ]
    const answer = rankElements(nodes, 'email field', FULL)
    expect(answer?.text).toBe([
      '1 element shares words with the query, then other controls of the kind asked for or on screen:',
      'ref_3 textbox "Email address" label "Work email"',
      'ref_2 button "Continue"',
    ].join('\n'))
    expect(answer?.refs).toEqual(['ref_3', 'ref_2'])
    expect(answer?.total).toBe(1)
    expect(answer?.notes).toEqual([])
    expect(rankElements(nodes, 'help', FULL)?.text.split('\n')[1]).toBe('ref_4 link "Help" (off-screen)')
  })

  it('weighs a field by where the word is: name, then ids and address, then the record around it', () => {
    const nodes = [
      node('ref_1', 'button', 'Go', { container: 'Shipping options' }),
      node('ref_2', 'button', 'Next', { ids: 'shipping-next' }),
      node('ref_3', 'button', 'Shipping'),
    ]
    expect(rankElements(nodes, 'shipping', FULL)?.refs).toEqual(['ref_3', 'ref_2', 'ref_1'])
  })

  it('counts a near word for less than an exact one, and a hidden element for less than a shown one', () => {
    const nodes = [
      node('ref_1', 'button', 'Countries'),
      node('ref_2', 'button', 'Country', { visible: false }),
      node('ref_3', 'button', 'Countrx'),
    ]
    const answer = rankElements(nodes, 'country', FULL)
    expect(answer?.refs).toEqual(['ref_2', 'ref_1', 'ref_3'])
    expect(answer?.text).toContain('ref_2 button "Country" (hidden)')
  })

  it('adds the whole phrase in a camelCase name and reads options, files, and every other text field', () => {
    const nodes = [
      node('ref_1', 'button', 'submitApplication'),
      node('ref_2', 'button', 'Submit later'),
      node('ref_3', 'combobox', '', { options: ['Canada', 'France'] }),
      node('ref_4', 'file-input', ''),
      node('ref_5', 'image', '', { alt: 'Company logo' }),
      node('ref_6', 'textbox', '', { placeholder: 'Your city' }),
      node('ref_7', 'button', '', { aria: 'Close dialog', text: 'x' }),
      node('ref_8', 'link', '', { title: 'Terms', href: '/terms' }),
      node('ref_9', 'button', '', { value: 'Send it' }),
      node('ref_10', 'generic', '', { describedby: 'France only' }),
    ]
    expect(rankElements(nodes, 'submit application', FULL)?.refs[0]).toBe('ref_1')
    expect(rankElements(nodes, 'france', FULL)?.refs.slice(0, 2)).toEqual(['ref_3', 'ref_10'])
    expect(rankElements(nodes, 'upload', FULL)?.text.split('\n')[1]).toBe('ref_4 file-input')
    expect(rankElements(nodes, 'logo', FULL)?.text.split('\n')[1]).toBe('ref_5 image "Company logo"')
    expect(rankElements(nodes, 'city', FULL)?.text.split('\n')[1]).toBe('ref_6 textbox "Your city"')
    expect(rankElements(nodes, 'close', FULL)?.text.split('\n')[1]).toBe('ref_7 button "Close dialog"')
    expect(rankElements(nodes, 'terms', FULL)?.text.split('\n')[1]).toBe('ref_8 link "Terms"')
    expect(rankElements(nodes, 'send', FULL)?.text.split('\n')[1]).toBe('ref_9 button "Send it"')
  })

  it('lists every element of a kind for a query that names only the kind', () => {
    const nodes = [node('ref_1', 'checkbox', 'Terms'), node('ref_2', 'button', 'Go'), node('ref_3', 'checkbox', 'News', { disabled: true })]
    const answer = rankElements(nodes, 'checkbox', FULL)
    expect(answer?.text).toBe([
      '0 elements share words with the query, then other controls of the kind asked for or on screen:',
      'ref_1 checkbox "Terms"',
      'ref_3 checkbox "News" (disabled)',
      'ref_2 button "Go"',
    ].join('\n'))
  })

  it('tells twins apart by the part of their record they do not share', () => {
    const nodes = [
      node('ref_1', 'button', 'Apply', { container: 'Role: Backend in Berlin Apply' }),
      node('ref_2', 'button', 'Apply', { container: 'Role: Frontend in Tokyo Apply' }),
      node('ref_4', 'button', 'Apply', { container: 'Role: Backend in Berlin Apply' }),
      node('ref_5', 'button', 'Apply'),
    ]
    expect(rankElements(nodes, 'apply', FULL)?.text.split('\n').slice(1)).toEqual([
      'ref_1 button "Apply" in "Backend in Berlin"',
      'ref_2 button "Apply" in "Frontend in Tokyo"',
      'ref_4 button "Apply" in "Backend in Berlin"',
      'ref_5 button "Apply"',
    ])
    const leading = [
      node('ref_6', 'button', 'Apply', { container: 'Apply Role: QA team' }),
      node('ref_7', 'button', 'Apply', { container: 'Join Apply now' }),
    ]
    expect(rankElements(leading, 'apply', FULL)?.text.split('\n').slice(1)).toEqual([
      'ref_6 button "Apply" in "Role: QA team"',
      'ref_7 button "Apply" in "Join Apply now"',
    ])
  })

  it('leaves out a record text that differs from its twins by less than a word', () => {
    const nodes = [
      node('ref_1', 'button', 'Apply', { container: 'Job 1' }),
      node('ref_2', 'button', 'Apply', { container: 'Job 2' }),
      node('ref_3', 'button', 'Save', { container: 'Job 3' }),
    ]
    expect(rankElements(nodes, 'apply', FULL)?.text.split('\n').slice(1, 3)).toEqual(['ref_1 button "Apply"', 'ref_2 button "Apply"'])
  })

  it('says when it listed only the closest, when more tie, and what the walk left out', () => {
    const nodes = Array.from({ length: MAX_FIND_RESULTS + 5 }, (_, index) => node(`ref_${String(index + 1)}`, 'button', 'Delete row'))
    const answer = rankElements(nodes, 'delete', { capped: true, partial: true })
    expect(answer?.text.split('\n')[0]).toBe(`${String(MAX_FIND_RESULTS + 5)} elements share words with the query; the ${String(MAX_FIND_RESULTS)} closest:`)
    expect(answer?.refs).toHaveLength(MAX_FIND_RESULTS)
    expect(answer?.notes).toEqual([
      'More elements match as well as these; use a more specific query.',
      'Only the first part of the page was searched, so an element further down may be missing.',
      'Elements late in the page were searched by their names only, and their lines do not say whether they are hidden, off-screen or disabled.',
    ])
  })

  it('reads a query or a field with no words in it as matching nothing', () => {
    const nodes = [node('ref_1', 'button', '***', { label: '---' }), node('ref_2', 'heading', 'Title')]
    expect(rankElements(nodes, '!!!', FULL)?.text).toBe('0 elements share words with the query, then other controls of the kind asked for or on screen:\nref_1 button "***" label "---"')
  })

  it('answers nothing when no word matches and nothing of the kind is on screen', () => {
    expect(rankElements([node('ref_1', 'heading', 'Welcome', { inViewport: false })], 'payment', FULL)).toBeUndefined()
    expect(rankElements([], 'payment', FULL)).toBeUndefined()
  })

  it('lists an element whose details ran out of budget by its name alone', () => {
    const answer = rankElements([{ ref: 'ref_1', role: 'button', name: 'Pay later' }], 'pay', FULL)
    expect(answer?.text.split('\n')[1]).toBe('ref_1 button "Pay later"')
  })
})

describe('quoting page words', () => {
  it('collapses space, cuts long text on a whole character, and escapes quotes a page drew', () => {
    expect(quoted('  a\n\tb  ', 10)).toBe('"a b"')
    expect(quoted('“Fake” « end »', 40)).toBe('"\\"Fake\\" \\" end \\""')
    expect(quoted('back\\slash', 40)).toBe('"back\\\\slash"')
    expect(quoted('abcdefghij', 5)).toBe('"abcd…"')
    expect(quoted('abc😀def', 5)).toBe('"abc…"')
  })
})
