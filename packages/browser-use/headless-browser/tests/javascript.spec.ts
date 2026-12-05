/**
 * The pieces of a script run that need no browser: the expression that pins a
 * run to the page it was judged on, the retry for a top-level return, the
 * screening of what comes back, and how each answer reads.
 */

import { describe, expect, it } from 'vitest'
import { isEmptyResult, isIllegalReturn, pinnedExpression, screenValue, scriptOutcome } from '../src/javascript.ts'

describe('pinning a run to its page', () => {
  it('checks the origin of a web page and the whole address of any other, then runs the script in a labelled block', () => {
    expect(pinnedExpression('https://shop.example.com/cart?x=1', '_n1', 'document.title'))
      .toBe('if(location.origin!=="https://shop.example.com")throw"_n1";_n1:{document.title;break _n1}')
    expect(pinnedExpression('about:blank', '_n2', '1')).toBe('if(location.href!=="about:blank")throw"_n2";_n2:{1;break _n2}')
  })
})

describe('telling an empty result from something', () => {
  it('counts undefined, null, false, zero, not-a-number, blank text, [] and {} as empty, and anything else as something', () => {
    const empties = [
      undefined, { type: 'undefined' }, { type: 'object', subtype: 'null', value: null }, { type: 'boolean', value: false },
      { type: 'number', value: 0 }, { type: 'number', unserializableValue: 'NaN' }, { type: 'number', unserializableValue: '-0' },
      { type: 'bigint', unserializableValue: '0n' }, { type: 'string', value: '' }, { type: 'string', value: ' \n' },
      { type: 'object', subtype: 'array', value: [] }, { type: 'object', value: {} },
    ]
    for (const result of empties) expect(isEmptyResult(result)).toBe(true)
    const somethings = [
      { type: 'boolean', value: true }, { type: 'number', value: 3 }, { type: 'number', unserializableValue: 'Infinity' },
      { type: 'string', value: 'new message' }, { type: 'object', subtype: 'array', value: [0] }, { type: 'object', value: { a: 1 } },
      { type: 'object', subtype: 'node', value: {} }, { type: 'function', description: 'f()' }, { type: 'object', description: 'Window' },
    ]
    for (const result of somethings) expect(isEmptyResult(result)).toBe(false)
    expect(scriptOutcome({ result: { type: 'object', subtype: 'array', value: [] } }, '_n')).toEqual({ kind: 'value', text: '[]', empty: true })
    expect(scriptOutcome({ result: { type: 'string', value: 'hi' } }, '_n')).toEqual({ kind: 'value', text: 'hi', empty: false })
  })
})

describe('retrying a top-level return', () => {
  it('retries only the compile error a top-level return raises', () => {
    const compile = { exception: { type: 'object', className: 'SyntaxError', description: 'SyntaxError: Illegal return statement' }, scriptId: '7' }
    expect(isIllegalReturn({ exceptionDetails: compile })).toBe(true)
    expect(isIllegalReturn({ exceptionDetails: { ...compile, stackTrace: {} } })).toBe(false)
    expect(isIllegalReturn({ exceptionDetails: { exception: compile.exception } })).toBe(false)
    expect(isIllegalReturn({ exceptionDetails: { ...compile, exception: { type: 'object', className: 'SyntaxError' } } })).toBe(false)
    expect(isIllegalReturn({ exceptionDetails: { ...compile, exception: { type: 'object', className: 'TypeError' } } })).toBe(false)
    expect(isIllegalReturn({ exceptionDetails: {} })).toBe(false)
    expect(isIllegalReturn({ result: { type: 'number', value: 1 } })).toBe(false)
  })
})

describe('screening what a script returns', () => {
  it('blocks credentials by key, cookie and query strings, tokens, and blobs, and cuts long strings, arrays, and nesting', () => {
    expect(screenValue({
      user: 'ada', password: 'x', apiKey: 'y', cookie: 'z', cookies: [], nested: { session_id: 's', depth: 1 },
    })).toEqual({
      user: 'ada', password: '[BLOCKED: Sensitive key]', apiKey: '[BLOCKED: Sensitive key]', cookie: '[BLOCKED: Cookie access]',
      cookies: '[BLOCKED: Cookie access]', nested: { session_id: '[BLOCKED: Sensitive key]', depth: 1 },
    })
    expect(screenValue('a=1; b=2')).toBe('[BLOCKED: Cookie/query string data]')
    expect(screenValue('a=1&b=2')).toBe('[BLOCKED: Cookie/query string data]')
    expect(screenValue('x=1')).toBe('x=1')
    expect(screenValue('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln')).toBe('[BLOCKED: JWT token]')
    expect(screenValue('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=')).toBe('[BLOCKED: Base64 encoded data]')
    expect(screenValue('0123456789abcdef0123456789abcdef-')).toBe('0123456789abcdef0123456789abcdef-')
    expect(screenValue('0123456789abcdef0123456789abcdef0')).toBe('[BLOCKED: Base64 encoded data]')
    expect(screenValue('0123456789ABCDEF0123456789abcdef.')).toBe('0123456789ABCDEF0123456789abcdef.')
    // A hex credential is base64 text too.
    expect(screenValue('deadbeefdeadbeefdeadbeefdeadbeef')).toBe('[BLOCKED: Base64 encoded data]')
    expect(screenValue('é'.repeat(1_001))).toBe(`${'é'.repeat(1_000)}[TRUNCATED]`)
    const many = screenValue(Array.from({ length: 102 }, (_, index) => index))
    expect(many).toHaveLength(101)
    expect(Array.isArray(many) ? many.at(-1) : undefined).toBe('[TRUNCATED: 2 more items]')
    expect(screenValue([[[[[[['deep']]]]]]])).toEqual([[[[[['[TRUNCATED: Max depth exceeded]']]]]]])
    expect(screenValue(null)).toBeNull()
    expect(screenValue(7)).toBe(7)
  })
})

describe('reading how a run ended', () => {
  it('reads values of every kind as text', () => {
    const value = (result: Parameters<typeof scriptOutcome>[0]['result']): string | undefined => {
      const outcome = scriptOutcome({ ...result === undefined ? {} : { result } }, '_n')
      return outcome.kind === 'value' ? outcome.text : undefined
    }
    expect(value(undefined)).toBe('undefined')
    expect(value({ type: 'undefined' })).toBe('undefined')
    expect(value({ type: 'object', subtype: 'null', value: null })).toBe('null')
    expect(value({ type: 'function', description: 'function f() {}' })).toBe('function f() {}')
    expect(value({ type: 'function' })).toBe('[Function]')
    expect(value({ type: 'object', subtype: 'node', description: 'div#main' })).toBe('div#main')
    expect(value({ type: 'object', subtype: 'node' })).toBe('[DOM Node]')
    expect(value({ type: 'number', unserializableValue: 'NaN', description: 'NaN' })).toBe('NaN')
    expect(value({ type: 'object', description: 'Window' })).toBe('Window')
    expect(value({ type: 'object' })).toBe('[Object]')
    expect(value({ type: 'string', value: 'Cart (2)' })).toBe('Cart (2)')
    expect(value({ type: 'object', value: { items: 2, token: 't' } })).toBe('{"items":2,"token":"[BLOCKED: Sensitive key]"}')
    expect(value({ type: 'string', value: 'x '.repeat(600) })).toBe(`${'x '.repeat(500)}[TRUNCATED]`)
    expect(value({ type: 'object', value: Array.from({ length: 100 }, () => 'y '.repeat(150)) })?.endsWith('[OUTPUT TRUNCATED: past 20000 characters]')).toBe(true)
  })

  it('tells a moved page, a timeout, an unbalanced brace, and a thrown error apart', () => {
    const thrown = (exception: Parameters<typeof scriptOutcome>[0] extends { exceptionDetails?: infer D } ? D : never) => scriptOutcome({ exceptionDetails: exception }, '_n')
    expect(thrown({ exception: { type: 'string', value: '_n' } })).toEqual({ kind: 'moved' })
    expect(thrown({ exception: { type: 'object', description: 'Error: execution was terminated' } })).toEqual({ kind: 'timeout' })
    expect(thrown({ exception: { type: 'object', description: "SyntaxError: Undefined label '_n'" } })).toEqual({ kind: 'threw', text: 'SyntaxError: unbalanced { or }' })
    expect(thrown({ exception: { type: 'object', description: 'TypeError: x is not a function' } })).toEqual({ kind: 'threw', text: 'TypeError: x is not a function' })
    expect(thrown({ exception: { type: 'string', value: 'plain' } })).toEqual({ kind: 'threw', text: 'plain' })
    expect(thrown({ exception: { type: 'object', value: { code: 1 } } })).toEqual({ kind: 'threw', text: '{"code":1}' })
    expect(thrown({})).toEqual({ kind: 'threw', text: 'Unknown error' })
  })
})
