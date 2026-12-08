/**
 * Whether the browser draws WebGL on the host's GPU. The `gpu: angle-egl` setting asks Chromium for it, and Chromium
 * answers a GPU it cannot open (no `/dev/dri` in the container, a missing group, a driver it does not know) by drawing in
 * software, silently: the launch still works and the bot-detector page's `headless` row (WebGL on SwiftShader) is the only
 * sign. This reads the WebGL renderer once after the launch and says so in the log, so a missing device is one line to
 * find, never a browser that does not start.
 *
 * @module @deepseek-ai/dsh-headless-browser/gpu
 */

import type { BrowserContext, Page } from 'playwright-core'
import { firstLine } from './error.ts'

/** Renderer names that mean no GPU: Chromium's software GL (SwiftShader), Mesa's CPU rasterizers, and a generic software name. */
export const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software/iu

/**
 * The WebGL renderer the page sees. Runs inside the page, so it references nothing outside itself.
 * @returns the unmasked renderer string, the plain one when the debug extension is missing, or an empty string without WebGL.
 */
export function webglRenderer(): string {
  const gl = document.createElement('canvas').getContext('webgl')
  if (gl === null) return ''
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  return String(gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL))
}

/** What the log and the test need of the logger. */
export interface GpuLog {
  info(format: string, ...args: unknown[]): void
  warn(format: string, ...args: unknown[]): void
}

/**
 * Read the WebGL renderer in a blank page of the context and log whether it is a GPU. Never throws.
 * @param context - the launched context.
 * @param log - where the one line goes.
 * @returns the renderer the page reported, or an empty string when it could not be read.
 */
export async function checkGpu(context: Pick<BrowserContext, 'pages' | 'newPage'>, log: GpuLog): Promise<string> {
  let opened: Page | undefined
  try {
    const existing = context.pages()[0]
    const page = existing ?? (opened = await context.newPage())
    const renderer = await page.evaluate(webglRenderer)
    if (renderer === '') log.warn('headless-browser: gpu is angle-egl, but the browser has no WebGL; pages see no GPU')
    else if (SOFTWARE_RENDERER.test(renderer)) {
      log.warn('headless-browser: gpu is angle-egl, but WebGL runs in software (%s): the browser has no usable GPU (are the /dev/dri devices and their groups given to the container?); continuing on software rendering', renderer)
    } else log.info('headless-browser: WebGL runs on the GPU: %s', renderer)
    return renderer
  } catch (error: unknown) {
    log.warn('headless-browser: reading the WebGL renderer failed: %s', firstLine(error))
    return ''
  } finally {
    await opened?.close().catch(() => { /* the page is already gone */ })
  }
}
