// @vitest-environment jsdom

/**
 * The field reader and the `field=` engine inside a document: the words a person reads for a field (its label, else
 * the question around it), its kind, whether it is drawn, and a selector for it alone. jsdom has no layout, so a drawn
 * field gets its box from a stub. A real Chromium runs both in `application-controls.browser.spec.ts`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFieldEngine, FIELD_ENGINE, FIELD_SELECTOR, quoteFieldSelector, readField, readFieldFacts, registerFieldEngine, yesNoOption } from '../src/fields.ts'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** The element a selector names; a missing one fails the test. */
function find(selector: string): Element {
  const found = document.querySelector(selector)
  if (found === null) throw new Error(`the fixture has no ${selector}`)
  return found
}

/** Read one field of the current document. */
function read(selector: string): ReturnType<typeof readField> {
  return readField(find(selector), FIELD_SELECTOR)
}

describe('the words a person reads for a field', () => {
  it('takes its own label first: aria-labelledby, aria-label, a <label>, placeholder, title, without repeats', () => {
    document.body.innerHTML = '<span id="q">Country*</span><input id="a" aria-labelledby="q missing" aria-label="Country*">'
      + '<label for="b">Email</label><input id="b" placeholder="you@example.com" title="Email">'
      + '<label>Visa <select id="c"><option>Yes</option><option>No</option></select></label>'
    expect(read('#a').words).toEqual(['Country*'])
    expect(read('#b').words).toEqual(['Email', 'you@example.com'])
    // A select's own option labels are no part of what its label says.
    expect(read('#c').words).toEqual(['Visa'])
  })

  it('reads the question an unlabelled field sits under, as Lever writes its custom questions', () => {
    document.body.innerHTML = '<ul><li><div class="text">Describe a problem you solved.</div><div><textarea name="cards[a][field0]">draft</textarea>'
      + '</div><script>ignored()</script></li><li><div>What interests you?</div><div><textarea name="cards[a][field1]"></textarea></div></li></ul>'
    expect(read('[name="cards[a][field0]"]').words).toEqual(['Describe a problem you solved.'])
    expect(read('[name="cards[a][field1]"]').words).toEqual(['What interests you?'])
  })

  it('gives a radio or checkbox its own label first, then its group\'s question with that label after it', () => {
    document.body.innerHTML = '<fieldset><legend>Are you authorized?</legend><label>Yes <input type="radio" id="yes" name="auth"></label>'
      + '<label>No <input type="radio" id="no" name="auth"></label></fieldset><div>Subscribe<span role="switch" id="toggle"></span></div>'
    expect(read('#yes').words).toEqual(['Yes', 'Are you authorized? Yes'])
    expect(read('#no').words).toEqual(['No', 'Are you authorized? No'])
    expect(read('#toggle').words).toEqual([])
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    // The words of the question and one answer name one choice; the question alone names the whole group.
    expect(engine.queryAll(document, 'authorized? no').map(node => node.id)).toEqual(['no'])
    expect(engine.queryAll(document, 'Are you authorized').map(node => node.id)).toEqual(['yes', 'no'])
    expect(engine.queryAll(document, 'No').map(node => node.id)).toEqual(['no'])
  })

  it('reads a group\'s question from its ARIA name, labelled-by element first, then aria-label, then a legend', () => {
    document.body.innerHTML = '<span id="q">Former employee?</span><div role="radiogroup" aria-labelledby="q missing" aria-label="ignored">'
      + '<input type="radio" id="a" aria-label="Yes"></div>'
      + '<div role="group" aria-label="Relocate?"><input type="checkbox" id="b" aria-label="Maybe"></div>'
      + '<fieldset><legend>Referred?*</legend><input type="radio" id="c"></fieldset>'
      + '<fieldset><input type="radio" id="d" aria-label="Alone"></fieldset>'
    expect(read('#a').words).toEqual(['Yes', 'Former employee? Yes'])
    expect(read('#b').words).toEqual(['Maybe', 'Relocate? Maybe'])
    // A radio with no label of its own is named by the question alone.
    expect(read('#c').words).toEqual(['Referred?*'])
    // A group that is named nowhere adds nothing.
    expect(read('#d').words).toEqual(['Alone'])
  })

  it('reads the text around radios that share a name when no group names them, as Workday draws its Yes/No questions', () => {
    document.body.innerHTML = '<div id="outer"><label id="radio-label4">Have you previously been employed here?<abbr>*</abbr></label>'
      + '<div><input type="radio" id="yes" name="former" value="true"><label for="yes">Yes</label>'
      + '<input type="radio" id="no" name="former" value="false"><label for="no">No</label></div></div>'
    expect(read('#no').words).toEqual(['No', 'Have you previously been employed here? * No'])
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    expect(engine.queryAll(document, 'previously been employed here? no').map(node => node.id)).toEqual(['no'])
  })

  it('adds no question for a lone radio, an unnamed one, a group beside another field, and one the page nests too deep', () => {
    document.body.innerHTML = '<div>Lone<input type="radio" id="lone" name="solo" aria-label="Solo"></div>'
      + '<div>Unnamed<input type="radio" id="unnamed" aria-label="Unnamed"></div>'
      + '<div>Mixed<input type="text"><input type="radio" id="m1" name="mix" aria-label="One"><input type="radio" id="m2" name="mix" aria-label="Two"></div>'
      + '<p>Deep question</p><div><div><div><div><div><input type="radio" id="d1" name="deep" aria-label="D1"><input type="radio" id="d2" name="deep" aria-label="D2"></div></div></div></div></div>'
      + '<input type="radio" id="s1" name="spread" aria-label="S1"><input type="radio" id="s2" name="spread" aria-label="S2">'
    expect(read('#lone').words).toEqual(['Solo'])
    expect(read('#unnamed').words).toEqual(['Unnamed'])
    expect(read('#m1').words).toEqual(['One'])
    expect(read('#d1').words).toEqual(['D1'])
    expect(read('#s1').words).toEqual(['S1'])
  })

  it('stops below the body and at an ancestor that holds another field', () => {
    document.body.innerHTML = '<p>Page text</p><input id="lone"><div>Pair<input id="one"><input id="two"></div>'
    expect(read('#lone').words).toEqual([])
    expect(read('#one').words).toEqual([])
    // A browser gives a hidden input no labels list at all; a label around it still reads as the question it sits under.
    document.body.innerHTML = '<input type="hidden" id="token" title="Token"><label>Session <input type="hidden" id="session"></label>'
    for (const selector of ['#token', '#session']) Object.defineProperty(find(selector), 'labels', { value: null })
    expect(read('#token').words).toEqual(['Token'])
    expect(read('#session').words).toEqual(['Session'])
  })
})

describe('the kind, the drawing and the selector of a field', () => {
  it('sorts fields into text boxes, dropdowns, checkboxes, radios and others', () => {
    document.body.innerHTML = '<input id="text"><textarea id="area"></textarea><div id="rich" contenteditable="true"></div>'
      + '<div id="box" role="textbox"></div><input id="search" role="searchbox"><input id="spin" role="spinbutton">'
      + '<select id="select"></select><input id="combo" role="combobox"><div id="list" role="listbox"></div><input id="auto" aria-autocomplete="list">'
      + '<input id="check" type="checkbox"><div id="aria-check" role="checkbox"></div><input id="radio" type="radio"><div id="aria-radio" role="radio"></div>'
      + '<div id="other" role="slider"></div>'
    Object.defineProperty(find('#rich'), 'isContentEditable', { value: true })
    const kinds = ['#text', '#area', '#rich', '#box', '#search', '#spin', '#select', '#combo', '#list', '#auto', '#check', '#aria-check',
      '#radio', '#aria-radio', '#other'].map(selector => read(selector).kind)
    expect(kinds).toEqual(['textbox', 'textbox', 'textbox', 'textbox', 'textbox', 'textbox', 'combobox', 'combobox', 'combobox', 'combobox',
      'checkbox', 'checkbox', 'radio', 'radio', 'other'])
  })

  it('calls a field drawn when it has a box, passes the style check where the engine has one, and is outside aria-hidden', () => {
    document.body.innerHTML = '<input id="shown"><input id="faded"><div aria-hidden="true"><input id="hidden"></div><input id="flat">'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element): DOMRect {
      return this.id === 'flat' ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, 200, 30)
    })
    Object.defineProperty(find('#faded'), 'checkVisibility', { value: () => false })
    Object.defineProperty(find('#shown'), 'checkVisibility', { value: () => true })
    expect(['#shown', '#faded', '#hidden', '#flat'].map(selector => read(selector).visible)).toEqual([true, false, false, false])
  })

  it('names a field by its unique id, else its unique name, else not at all', () => {
    document.body.innerHTML = '<input id="email"><input id="dup"><input id="dup"><textarea name="cards[a][field0]"></textarea>'
      + '<input name="twice"><input name="twice"><input id="6823" name="6823"><input id="a b" name="q&quot;1">'
    expect(read('#email').selector).toBe('#email')
    expect(read('[name="cards[a][field0]"]').selector).toBe('textarea[name="cards[a][field0]"]')
    expect(readField(document.querySelectorAll('[name="twice"]')[0] as Element, FIELD_SELECTOR).selector).toBeUndefined()
    expect(readField(document.querySelectorAll('[id="dup"]')[0] as Element, FIELD_SELECTOR).selector).toBeUndefined()
    // An id CSS cannot name as written (it starts with a digit) falls back to the name.
    expect(read('[id="6823"]').selector).toBe('input[name="6823"]')
    expect(read('[id="a b"]').selector).toBe('#a\\ b')
  })

  it('escapes the id with CSS.escape where the engine has it', () => {
    document.body.innerHTML = '<input id="8ca22ac5-x">'
    vi.stubGlobal('CSS', { escape: (value: string) => `\\38 ${value.slice(1)}` })
    try {
      expect(read('[id="8ca22ac5-x"]').selector).toBe('#\\38 ca22ac5-x')
    } finally { vi.unstubAllGlobals() }
  })
})

describe('the field= engine', () => {
  it('finds the fields whose words hold the selector\'s, case and spaces folded, a quoted body without its quotes', () => {
    document.body.innerHTML = '<label for="hear">How did you hear about this role?</label><input id="hear">'
      + '<label for="name">Name</label><input id="name"><label>Escaped "quote" <input id="quote"></label>'
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    expect(engine.queryAll(document, 'how  DID you hear').map(element => element.id)).toEqual(['hear'])
    expect(engine.queryAll(document, '"How did you hear"').map(element => element.id)).toEqual(['hear'])
    expect(engine.queryAll(document, '\'Escaped \\"quote\\"\'').map(element => element.id)).toEqual(['quote'])
    expect(engine.query(document, 'name')?.id).toBe('name')
    expect(engine.query(document, 'Nowhere')).toBeNull()
    expect(engine.queryAll(document, '  ')).toEqual([])
    expect(engine.queryAll(document, '""')).toEqual([])
  })
})

describe('the field= engine and required markers', () => {
  it('matches a label whose asterisk is drawn by CSS, and one whose asterisk is text, with or without it in the selector', () => {
    document.body.innerHTML = '<style>.req::after { content: " *" }</style>'
      + '<label class="req" for="first">First name</label><input id="first">'
      + '<label for="last">Last name *</label><input id="last">'
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    expect(engine.queryAll(document, 'First name *').map(element => element.id)).toEqual(['first'])
    expect(engine.queryAll(document, '"Last name"').map(element => element.id)).toEqual(['last'])
    expect(engine.queryAll(document, 'Last name*').map(element => element.id)).toEqual(['last'])
    expect(engine.queryAll(document, '*')).toEqual([])
  })
})

describe('the field= engine and shadow roots', () => {
  it('finds a field whose input and label sit in an open shadow root, and gives it no id selector', () => {
    document.body.innerHTML = '<spl-input id="first"></spl-input>'
    const root = document.getElementById('first')?.attachShadow({ mode: 'open' })
    if (root === undefined) throw new Error('no host')
    root.innerHTML = '<label for="first">First name</label><input id="first">'
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    const found = engine.queryAll(document, 'First name *')
    expect(found).toEqual([root.querySelector('input')])
    expect(readField(found[0] as Element, FIELD_SELECTOR).selector).toBeUndefined()
    expect(engine.queryAll(document.getElementById('first') as Element, 'First name')).toEqual([root.querySelector('input')])
  })
})

describe('quoting a field= selector for Playwright', () => {
  it('quotes words that hold a quote mark, so a locator\'s appended >> nth=0 stays outside them', () => {
    expect(quoteFieldSelector('field=Please acknowledge Roblox\'s Job Applicant Privacy Notice'))
      .toBe('field="Please acknowledge Roblox\'s Job Applicant Privacy Notice"')
    expect(quoteFieldSelector(' field = He said "yes" \\ no ')).toBe('field="He said \\"yes\\" \\\\ no"')
    expect(quoteFieldSelector('field=`tick')).toBe('field="`tick"')
  })

  it('leaves words without quote marks, words already in one pair of quotes, and other selectors as they are', () => {
    expect(quoteFieldSelector('field=How did you hear')).toBe('field=How did you hear')
    expect(quoteFieldSelector('field="Roblox\'s notice"')).toBe('field="Roblox\'s notice"')
    expect(quoteFieldSelector('field=\'Roblox\\\'s notice\'')).toBe('field=\'Roblox\\\'s notice\'')
    expect(quoteFieldSelector('label:has-text("Roblox\'s notice")')).toBe('label:has-text("Roblox\'s notice")')
    expect(quoteFieldSelector('text=Roblox\'s notice')).toBe('text=Roblox\'s notice')
  })

  it('gives the engine the words the model wrote', () => {
    document.body.innerHTML = '<label for="ack">Please acknowledge Roblox\'s Job Applicant Privacy Notice*</label><input id="ack">'
      + '<label for="said">He said "yes" \\ no</label><input id="said">'
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    const body = (selector: string): string => selector.slice(`${FIELD_ENGINE}=`.length)
    expect(engine.query(document, body(quoteFieldSelector('field=acknowledge Roblox\'s Job')))?.id).toBe('ack')
    expect(engine.query(document, body(quoteFieldSelector('field=said "yes" \\ no')))?.id).toBe('said')
  })
})

describe('a field that crossed the page boundary', () => {
  it('passes a well-formed field and refuses anything else', () => {
    expect(readFieldFacts({ words: ['Email'], kind: 'textbox', visible: true, selector: '#email' }))
      .toEqual({ words: ['Email'], kind: 'textbox', visible: true, selector: '#email' })
    expect(readFieldFacts({ words: [], kind: 'other', visible: false })).toEqual({ words: [], kind: 'other', visible: false })
    expect(() => readFieldFacts(null)).toThrow('no object')
    expect(() => readFieldFacts({ words: [1], kind: 'textbox', visible: true })).toThrow('no words')
    expect(() => readFieldFacts({ words: 'Email', kind: 'textbox', visible: true })).toThrow('no words')
    expect(() => readFieldFacts({ words: [], kind: 'slider', visible: true })).toThrow('no kind')
    expect(() => readFieldFacts({ words: [], kind: 'textbox', visible: 'yes' })).toThrow('no kind')
    expect(() => readFieldFacts({ words: [], kind: 'textbox', visible: true, selector: 1 })).toThrow('no string')
  })
})

describe('registering the engine', () => {
  it('retries after a failure, takes an earlier registration as done, and registers once per process', async () => {
    const register = vi.fn()
      .mockRejectedValueOnce(new Error('the registry is closed'))
      .mockRejectedValueOnce(new Error('selectors.register: "field" selector engine has been already registered'))
    await expect(registerFieldEngine({ register })).rejects.toThrow('the registry is closed')
    await registerFieldEngine({ register })
    await registerFieldEngine({ register })
    expect(register).toHaveBeenCalledTimes(2)
    const [name, script, options] = register.mock.calls[1] as [string, { content: string }, { contentScript: boolean }]
    expect(name).toBe(FIELD_ENGINE)
    expect(options).toEqual({ contentScript: true })
    // The registered source is the engine built from the reader, which the page evaluates on its own.
    const engine = (0, eval)(script.content) as ReturnType<typeof createFieldEngine>
    document.body.innerHTML = '<label for="city">City</label><input id="city">'
    expect(engine.query(document, 'city')?.id).toBe('city')
  })
})

describe('the field= engine and Workday choice buttons', () => {
  it('names the drawn choice button by its label and question, and a hidden value input does not end the question', () => {
    document.body.innerHTML = '<div><div><label for="phoneType">Phone Device Type</label></div>'
      + '<div><button id="phoneType" aria-haspopup="listbox" type="button">Select One</button><input id="phoneValue" type="text" class="css-77hcv"></div></div>'
      + '<div><p>How Did You Hear About Us?</p><div><button id="source" aria-haspopup="listbox" type="button">Select One</button>'
      + '<input id="sourceValue" type="text"></div></div>'
      + '<div><p>Country</p><div><button id="country" aria-haspopup="listbox" type="button">Select One</button><input id="countryText"></div></div>'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element): DOMRect {
      return this.id.endsWith('Value') ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, 200, 30)
    })
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    expect(engine.queryAll(document, 'Phone Device Type').map(element => element.id)).toContain('phoneType')
    expect(engine.queryAll(document, 'How Did You Hear About Us').map(element => element.id)).toContain('source')
    expect(read('#phoneType')).toMatchObject({ kind: 'combobox', visible: true })
    expect(read('#source').words).toEqual(['How Did You Hear About Us?'])
    // A drawn input beside the button is a field of its own, so the question above both names neither.
    expect(read('#country').words).toEqual([])
  })
})

describe('the field= engine and Dojo text boxes', () => {
  it('reads the question above a dijit text box past its read-only validation icon input', () => {
    // dijit.form.ValidationTextBox, as ADP's Workforce Now application draws it.
    document.body.innerHTML = '<div><span>Email Address</span><div id="widget_box" role="presentation">'
      + '<div class="dijitValidationContainer"><input class="dijitValidationIcon" value="&#935; " type="text" tabindex="-1" readonly role="presentation"></div>'
      + '<div class="dijitInputContainer"><input id="dijit_form_ValidationTextBox_0" type="text"></div></div></div>'
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    expect(engine.queryAll(document, 'Email Address').map(element => element.id)).toContain('dijit_form_ValidationTextBox_0')
    expect(read('#dijit_form_ValidationTextBox_0').words).toEqual(['Email Address'])
  })
})

describe('the field= engine and exact words', () => {
  it('names only the field labelled exactly so when another field\'s question mentions the words', () => {
    document.body.innerHTML = '<label for="email">Email</label><input id="email">'
      + '<label for="sms">Would you like to receive communications via SMS and/or WhatsApp to the number and Email you gave?</label><input id="sms">'
      + '<label for="alt">Alternate email address</label><input id="alt">'
    const engine = createFieldEngine(readField, FIELD_SELECTOR)
    expect(engine.queryAll(document, 'Email').map(element => element.id)).toEqual(['email'])
    expect(engine.queryAll(document, 'email address').map(element => element.id)).toEqual(['alt'])
    expect(engine.queryAll(document, 'WhatsApp').map(element => element.id)).toEqual(['sms'])
  })
})

describe('Ashby yes/no questions', () => {
  const GROUP = `<label for="q-auth">Are you authorized to work?</label><label for="elsewhere">Other question</label>
    <div><button aria-pressed="false">Yes</button><button aria-pressed="false">No</button><span>Yes</span>
    <input type="checkbox" name="q-auth"></div>`

  it('names a hidden checkbox by the label that points at its name when no element has that id', () => {
    document.body.innerHTML = GROUP
    expect(read('input[name="q-auth"]').words).toContain('Are you authorized to work?')
  })

  it('keeps that label off a field whose name is an id, a nameless field, a labelled field and a non-input', () => {
    document.body.innerHTML = `<label for="taken">Taken</label><p id="taken"></p><input type="checkbox" name="taken">
      <label for="">Blank</label><input type="checkbox" id="nameless">
      <label for="own">Own label</label><input type="checkbox" id="own" name="other">
      <label for="area">Area</label><div><textarea name="area" id="t"></textarea></div>`
    expect(read('input[name="taken"]').words).not.toContain('Taken')
    expect(read('#nameless').words).not.toContain('Blank')
    expect(read('#own').words).toEqual(['Own label'])
    expect(read('#t').words).not.toContain('Area')
  })

  it('picks the pressed-button answer beside the checkbox, matched without case, and nothing else', () => {
    document.body.innerHTML = GROUP
    const box = find('input[name="q-auth"]')
    expect(yesNoOption(box, ' yes ')).toEqual({
      selector: '*:has(> input[type=checkbox][name="q-auth"]) > button:text-is("Yes")', label: 'Yes',
    })
    expect(yesNoOption(box, 'No')?.label).toBe('No')
    expect(yesNoOption(box, 'Maybe')).toBeNull()
    expect(yesNoOption(find('label'), 'Yes')).toBeNull()
  })
})
