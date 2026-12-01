/**
 * REAL browser coverage for the read filter: each way a page hides text from a
 * person while leaving it in `innerText`, the look-alikes that must stay
 * readable, and the document being restored afterwards. Skips when Playwright
 * cannot resolve a Chromium binary.
 */

import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { stripInvisible, visibleText } from '../src/visible-text.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const HIDDEN = {
  opacity: '<p style="opacity:0">x</p>',
  fadedAncestor: '<div style="opacity:0.01"><span>x</span></div>',
  tiny: '<p style="font-size:1px">x</p>',
  zeroFont: '<p style="font-size:0">x</p>',
  offLeft: '<p style="position:absolute;left:-9999px">x</p>',
  indented: '<p style="text-indent:-9999px">x</p>',
  fixedAway: '<p style="position:fixed;top:5000px">x</p>',
  clipped: '<div style="width:1px;height:1px;overflow:hidden">x</div>',
  clipPath: '<p style="clip-path:inset(50%)">x</p>',
  whiteOnWhite: '<p style="color:#fff">x</p>',
  sameAsPaper: '<div style="background:#123456"><p style="color:#123456">x</p></div>',
  transparent: '<p style="color:transparent">x</p>',
  display: '<p style="display:none">x</p>',
  visibility: '<p style="visibility:hidden">x</p>',
}

const SHOWN = {
  plain: '<p>x</p>',
  faint: '<p style="opacity:0.4">x</p>',
  small: '<p style="font-size:9px">x</p>',
  belowFold: '<p style="margin-top:3000px">x</p>',
  scrolledBox: '<div id="box" style="height:30px;overflow:auto"><p>x</p><p style="height:500px">tail</p></div>',
  whiteOnDark: '<div style="background:#000"><p style="color:#fff">x</p></div>',
  whiteOverImage: '<div style="background-image:linear-gradient(#000,#000)"><p style="color:#fff">x</p></div>',
  whiteOverlay: '<p style="position:absolute;color:#fff">x</p>',
  gradientText: '<p style="background:linear-gradient(red,blue);-webkit-background-clip:text;color:transparent">x</p>',
  visibleChild: '<div style="visibility:hidden"><span style="visibility:visible">x</span></div>',
}

describe.skipIf(!AVAILABLE)('visibleText in Chromium', () => {
  let browser: Browser
  let page: Page
  beforeAll(async () => {
    browser = await chromium.launch()
    page = await browser.newPage()
  })
  afterAll(async () => { await browser.close() })

  const read = async (html: string): Promise<{ text: string; withheld: number }> => {
    await page.setContent(`<body><p>anchor</p>${html.replace(/\bx\b(?=<)/u, 'SECRET')}</body>`)
    await page.evaluate(() => { const box = document.getElementById('box'); if (box !== null) box.scrollTop = 200 })
    return await page.locator('body').evaluate(visibleText)
  }

  it.each(Object.entries(HIDDEN))('withholds %s text', async (_, html) => {
    const seen = await read(html)
    expect(seen.text).toContain('anchor')
    expect(seen.text).not.toContain('SECRET')
  })

  it.each(Object.entries(SHOWN))('keeps %s text', async (_, html) => {
    expect((await read(html)).text).toContain('SECRET')
  })

  it('counts what it left out and restores the document', async () => {
    expect((await read(HIDDEN.opacity)).withheld).toBe(6)
    expect(await page.locator('body').textContent()).toContain('SECRET')
  })

  it('reads nothing from a selected element that is not rendered', async () => {
    await page.setContent('<div id="h" style="display:none">SECRET</div>')
    expect(await page.locator('#h').evaluate(visibleText)).toMatchObject({ text: '', withheld: 6 })
  })
})

describe('stripInvisible', () => {
  it('removes tag characters and zero-width characters but keeps emoji joiners', () => {
    const family = '\u{1F468}‍\u{1F469}'
    expect(stripInvisible(`a​b\u{E0041}‮c ${family}`)).toBe(`abc ${family}`)
  })
})
