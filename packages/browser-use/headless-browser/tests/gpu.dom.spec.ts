// @vitest-environment jsdom

/**
 * The WebGL probe inside a page: the unmasked renderer when the debug extension is there, the plain one when it is not, and
 * nothing without WebGL. jsdom has no canvas, so the test supplies the context.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { webglRenderer } from '../src/gpu.ts'

afterEach(() => { vi.restoreAllMocks() })

/** A WebGL context stub with a debug extension or none. */
function context(extension: boolean): unknown {
  return {
    RENDERER: 7937,
    getExtension: (name: string) => name === 'WEBGL_debug_renderer_info' && extension ? { UNMASKED_RENDERER_WEBGL: 37446 } : null,
    getParameter: (parameter: number) => parameter === 37446 ? 'ANGLE (Intel, HD Graphics 530)' : 'WebKit WebGL',
  }
}

describe('webglRenderer', () => {
  it('reads the unmasked renderer, the plain one without the extension, and nothing without WebGL', () => {
    const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    get.mockReturnValueOnce(context(true) as never)
    expect(webglRenderer()).toBe('ANGLE (Intel, HD Graphics 530)')
    get.mockReturnValueOnce(context(false) as never)
    expect(webglRenderer()).toBe('WebKit WebGL')
    get.mockReturnValueOnce(null)
    expect(webglRenderer()).toBe('')
  })
})
