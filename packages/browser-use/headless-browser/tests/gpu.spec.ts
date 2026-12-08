/**
 * The GPU check after a launch: which renderers count as software, what the log says for a GPU, for software, for no WebGL,
 * and for a context that fails, and that the check never throws and closes the page it opened.
 */

import { describe, expect, it, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { checkGpu, SOFTWARE_RENDERER } from '../src/gpu.ts'

const log = () => ({ info: vi.fn(), warn: vi.fn() })
const page = (answer: () => Promise<string>, close: () => Promise<void> = async () => {}): Page => {
  return { evaluate: answer, close } as Partial<Page> as Page
}

describe('SOFTWARE_RENDERER', () => {
  it('matches the software renderers and not a GPU', () => {
    for (const name of ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 'ANGLE (Mesa, llvmpipe (LLVM 19.1.7 256 bits), OpenGL ES 3.2)', 'Google SwiftShader', 'softpipe', 'Microsoft Basic Render Software']) {
      expect(SOFTWARE_RENDERER.test(name)).toBe(true)
    }
    expect(SOFTWARE_RENDERER.test('ANGLE (Intel, Mesa Intel(R) HD Graphics 530 (SKL GT2), OpenGL ES 3.2)')).toBe(false)
  })
})

describe('checkGpu', () => {
  it('logs the renderer of a GPU, in the context\'s first page', async () => {
    const out = log()
    const newPage = vi.fn()
    const renderer = await checkGpu({ pages: () => [page(async () => 'ANGLE (Intel, HD Graphics 530)')], newPage }, out)
    expect(renderer).toBe('ANGLE (Intel, HD Graphics 530)')
    expect(out.info).toHaveBeenCalledWith('headless-browser: WebGL runs on the GPU: %s', 'ANGLE (Intel, HD Graphics 530)')
    expect(out.warn).not.toHaveBeenCalled()
    expect(newPage).not.toHaveBeenCalled()
  })

  it('warns once for a software renderer and for no WebGL, and still returns', async () => {
    const out = log()
    expect(await checkGpu({ pages: () => [page(async () => 'SwiftShader driver')], newPage: vi.fn() }, out)).toBe('SwiftShader driver')
    expect(out.warn).toHaveBeenCalledWith(expect.stringContaining('WebGL runs in software'), 'SwiftShader driver')
    expect(await checkGpu({ pages: () => [page(async () => '')], newPage: vi.fn() }, out)).toBe('')
    expect(out.warn).toHaveBeenLastCalledWith('headless-browser: gpu is angle-egl, but the browser has no WebGL; pages see no GPU')
    expect(out.info).not.toHaveBeenCalled()
  })

  it('opens a blank page when there is none and closes it, even when reading fails', async () => {
    const out = log()
    const close = vi.fn().mockResolvedValue(undefined)
    const newPage = vi.fn().mockResolvedValue(page(async () => { throw new Error('Target closed\nat somewhere') }, close))
    expect(await checkGpu({ pages: () => [], newPage }, out)).toBe('')
    expect(newPage).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(out.warn).toHaveBeenCalledWith('headless-browser: reading the WebGL renderer failed: %s', 'Target closed')
  })

  it('does not fail on a page that cannot be closed', async () => {
    const out = log()
    const newPage = vi.fn().mockResolvedValue(page(async () => 'ANGLE (Intel, HD Graphics 530)', async () => { throw new Error('gone') }))
    expect(await checkGpu({ pages: () => [], newPage }, out)).toBe('ANGLE (Intel, HD Graphics 530)')
  })
})
