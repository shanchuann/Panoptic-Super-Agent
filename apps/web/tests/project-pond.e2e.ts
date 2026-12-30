/** Local graph decoration and interaction checks through the shipped client. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { observeProjectView } from './release-view-evidence.ts'
import { launchWebScaffold } from './scaffold.ts'

async function openPond() {
  const host = await launchWebScaffold({ panoptic: true,
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)) })
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Harbor notes')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const command = { actor: 'graph-owner', commandId: 'plan', correlationId: sessionId }
  await host.ctx.workspaceRegistry.projects.plan(workspace.id, {
    goal: 'Prepare the harbor guide', constraints: [], steps: [
      { title: 'Read tide tables', acceptance: 'Identify the daily minimum' },
      { title: 'Write the guide', acceptance: 'Check times and sources' },
    ],
  }, 10, command)
  // Exercise composition on the installed graphics driver, including the existing WebGL layer.
  const browser = await chromium.launch({ args: ['--enable-gpu'] })
  onTestFinished(() => browser.close())
  return { host, browser }
}

type PaintRecord = { draws: number; started: number[]; paint: number[]; layout: number; styles: number; backgrounds: number }

declare global {
  interface Window {
    pondMeasurement: PaintRecord
  }
}

function measurePaint() {
  const metrics: PaintRecord = { draws: 0, started: [], paint: [], layout: 0, styles: 0, backgrounds: 0 }
  Object.defineProperty(window, 'pondMeasurement', { value: metrics })
  // oxlint-disable-next-line typescript/unbound-method -- The wrapper supplies the original Element receiver below.
  const layout = Element.prototype.getBoundingClientRect
  const style = window.getComputedStyle
  const raf = window.requestAnimationFrame
  let inFrame = false
  let measured = false
  const world = (canvas: HTMLCanvasElement | OffscreenCanvas) => {
    if (canvas instanceof HTMLCanvasElement && canvas.dataset.pondWorld && canvas.isConnected) measured = true
  }
  // oxlint-disable-next-line typescript/unbound-method -- The wrapper supplies the original 2D context receiver below.
  const original = CanvasRenderingContext2D.prototype.clearRect
  CanvasRenderingContext2D.prototype.clearRect = function (x, y, width, height) {
    world(this.canvas)
    original.call(this, x, y, width, height)
  }
  if (typeof WebGL2RenderingContext !== 'undefined') {
    // oxlint-disable-next-line typescript/unbound-method -- The wrapper supplies the original WebGL receiver below.
    const draw = WebGL2RenderingContext.prototype.drawArrays
    WebGL2RenderingContext.prototype.drawArrays = function (mode, first, count) {
      world(this.canvas)
      draw.call(this, mode, first, count)
    }
  }
  // oxlint-disable-next-line typescript/unbound-method -- The Proxy forwards the original call receiver.
  const images = CanvasRenderingContext2D.prototype.drawImage
  CanvasRenderingContext2D.prototype.drawImage = new Proxy(images, {
    apply(target, context: CanvasRenderingContext2D, args) {
      if (args[0] instanceof HTMLImageElement && args[0].naturalWidth === 3840) metrics.backgrounds++
      Reflect.apply(target, context, args)
    },
  })
  Element.prototype.getBoundingClientRect = function () {
    if (inFrame && this.closest('[data-graph-pond]')) metrics.layout++
    return layout.call(this)
  }
  window.getComputedStyle = function (element, pseudo) {
    if (inFrame && element.closest('[data-graph-pond]')) metrics.styles++
    return style.call(window, element, pseudo)
  }
  window.requestAnimationFrame = callback => raf.call(window, (timestamp) => {
    const start = performance.now()
    inFrame = true
    measured = false
    try {
      callback(timestamp)
    } finally {
      if (measured) {
        metrics.draws++
        metrics.started.push(start)
        metrics.paint.push(performance.now() - start)
      }
      inFrame = false
    }
  })
}

async function still(page: Page) {
  const count = () => page.evaluate(() => window.pondMeasurement.draws)
  const before = await count()
  await page.evaluate(async () => {
    for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame)
  })
  expect(await count()).toBe(before)
}

async function measureSchool(page: Page, width: number) {
  const result = await page.evaluate(async () => {
    const graph = document.querySelector('[data-graph-pond]')?.parentElement
    if (!graph) throw new Error('Missing graph surface')
    const data = window.pondMeasurement
    const first = data.draws
    const { styles, backgrounds, layout } = data
    let changes = 0
    const updates = new MutationObserver((records) => { changes += records.length })
    updates.observe(graph, { childList: true, attributes: true, characterData: true, subtree: true })
    const now = performance.now()
    while (data.draws < first + 28 && performance.now() - now < 12_000) await new Promise(requestAnimationFrame)
    updates.disconnect()
    return {
      elapsed: performance.now() - now, started: data.started.slice(first), paint: data.paint.slice(first),
      styleReads: data.styles - styles, layout: data.layout - layout, changes, rebuilds: data.backgrounds - backgrounds,
    }
  })
  expect(result.paint.length).toBeGreaterThanOrEqual(24)
  expect(result.paint.length).toBeLessThanOrEqual(Math.ceil(result.elapsed * 0.031) + 1)
  expect(result.rebuilds).toBe(0)
  expect(result.changes).toBe(0)
  expect(result.layout).toBe(0)
  expect(result.styleReads).toBe(0)
  const directory = process.env.PCS_REL_EVIDENCE_PATH
  if (directory) {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'water-paint-' + String(width) + '.json'), JSON.stringify(result) + '\n', { flag: 'wx' })
  }
}

async function settings(page: Page, zh: boolean) {
  const nav = page.getByRole('navigation', { name: zh ? '全局面板' : 'Global panels', exact: true })
  await nav.hover()
  await nav.getByRole('button', { name: zh ? '设置' : 'Settings', exact: true }).click()
  const dialog = page.locator('[data-pcs-settings-panel]')
  const pond = dialog.getByRole('button', { name: zh ? '锦鲤池塘' : 'Koi pond', exact: true })
  await pond.click()
  const panel = dialog.locator('[data-pond-settings]')
  await panel.waitFor()
  return panel
}

it('uses the selected city for opt-in pond weather updates', async () => {
  const { host, browser } = await openPond()
  const page = await browser.newPage({ viewport: { width: 1024, height: 850 }, locale: 'zh-CN' })
  page.setDefaultTimeout(22_000)
  await page.route('https://geocoding-api.open-meteo.com/**', route => route.fulfill({ json: { results: [{
    name: 'Seattle', admin1: 'Washington', country: 'United States', latitude: 47.6, longitude: -122.3,
  }] } }))
  await page.route('https://api.open-meteo.com/**', route => route.fulfill({ json: {
    current: { weather_code: 61, precipitation: 4.2, snowfall: 0, is_day: 1, temperature_2m: 9.5 },
  } }))
  await page.goto(host.authenticatedUrl)
  const panel = await settings(page, true)
  await panel.getByRole('textbox', { name: '搜索城市' }).fill('Seattle')
  await panel.getByRole('button', { name: '查找城市', exact: true }).click()
  await panel.getByRole('button', { name: 'Seattle · Washington · United States', exact: true }).click()
  await panel.getByText('当前城市：Seattle', { exact: true }).waitFor()
  await panel.getByText('城市天气已更新，当前气温 9.5°C。', { exact: true }).waitFor()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pcs.graph.pond.v1') ?? 'null') as {
    weatherLocation?: { name: string; latitude: number; longitude: number }
  } | null)
  expect(saved).not.toHaveProperty('temperature')
  expect(saved?.weatherLocation).toEqual({
    name: 'Seattle', admin1: 'Washington', country: 'United States', latitude: 47.6, longitude: -122.3,
  })
  await page.reload()
  const reopened = await settings(page, true)
  await reopened.getByText('当前城市：Seattle', { exact: true }).waitFor()
  await reopened.getByRole('button', { name: '停止同步', exact: true }).click()
  expect(await page.evaluate(() => (JSON.parse(localStorage.getItem('pcs.graph.pond.v1')!) as {
    weatherLocation: object | null
  }).weatherLocation)).toBeNull()
})

it.each([
  { width: 1440, locale: 'zh-CN', colorScheme: 'light', deviceScaleFactor: 1 },
  { width: 1024, locale: 'en-US', colorScheme: 'dark', deviceScaleFactor: 1 },
  { width: 390, locale: 'zh-CN', colorScheme: 'dark', deviceScaleFactor: 3 },
] as const)('keeps the transparent pixel pond beneath the current graph at $width pixels', async ({ width, locale, colorScheme, deviceScaleFactor }) => {
  const { host, browser } = await openPond()
  const zh = locale === 'zh-CN'
  const page = await browser.newPage({ viewport: { width, height: 850 }, locale, colorScheme, deviceScaleFactor })
  page.setDefaultTimeout(22_000)
  const { capture, finish } = observeProjectView(page, 'water-' + String(width), host.workspaceCwd)
  const assets: string[] = []
  let outside = 0
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (/^https?:$/u.test(url.protocol) && url.origin !== new URL(host.authenticatedUrl).origin) outside++
    if (url.pathname.includes('runtime-') && url.pathname.endsWith('.png')) assets.push(url.pathname.split('/').at(-1)!)
  })
  await page.addInitScript(measurePaint)
  await page.goto(host.authenticatedUrl)
  const node = page.locator('[data-graph-node="task"]').first()
  const svg = page.locator('svg:has([data-graph-node="task"])')
  const pond = page.locator('[data-graph-pond][data-pond-ready]')
  await node.waitFor()
  await pond.waitFor()
  const world = pond.locator('canvas[data-pond-world]')
  const layers = await pond.evaluate((layer) => {
    const area = layer.getBoundingClientRect()
    const stage = layer.parentElement!
    const chart = stage.querySelector('svg')!
    const ripple = stage.querySelector('[data-project-ripple]')!
    const canvas = layer.querySelector<HTMLCanvasElement>('canvas[data-pond-world]')!
    const style = getComputedStyle(layer)
    return {
      width: area.width, height: area.height, ratio: canvas.width / area.width, kind: canvas.dataset.pondWorld,
      stack: [layer, chart, ripple].map(el => Number(getComputedStyle(el).zIndex)),
      inert: layer.tabIndex < 0 && layer.ariaHidden === 'true' && style.pointerEvents === 'none',
      borderless: style.borderStyle === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)',
      filter: style.filter, opacity: style.opacity, style: layer.dataset.pondStyle, dark: document.body.hasAttribute('data-ds-dark-theme'),
    }
  })
  expect(layers.width).toBeGreaterThan(220)
  expect(layers.height).toBeGreaterThan(120)
  expect(['webgl2', '2d']).toContain(layers.kind)
  expect(layers.ratio).toBeCloseTo(0.4, 2)
  expect(layers.stack).toEqual([0, 1, 2])
  expect(layers.inert && layers.borderless).toBe(true)
  expect(layers.style).toBe('pixel')
  expect(layers.opacity).toBe('0.34')
  expect(layers.filter).toBe('saturate(0)')
  expect(layers.dark).toBe(colorScheme === 'dark')
  expect(assets).toHaveLength(0)
  const clear = await world.evaluate((el: HTMLCanvasElement) => {
    const pixels = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    let empty = 0
    for (let i = 3; i < pixels.length; i += 4) if (!pixels[i]) empty++
    return empty * 4 / pixels.length
  })
  expect(clear).toBeGreaterThan(0.65)
  expect(clear).toBeLessThan(0.999)
  const water = await world.evaluate((el: HTMLCanvasElement) => {
    const pixels = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    let visibleBank = 0
    let openWater = 0
    for (let x = 0; x < el.width; x++) {
      for (let y = 0; y < el.height; y++) {
        const alpha = pixels[(y * el.width + x) * 4 + 3]!
        if (Math.abs(x / el.width - 0.5) > 0.29 && alpha > 90) visibleBank++
        if (Math.abs(x / el.width - 0.5) < 0.13 && alpha === 0) openWater++
      }
    }
    return { bank: visibleBank / (el.width * el.height), center: openWater / (el.width * el.height) }
  })
  expect(water.bank).toBeGreaterThan(0.018)
  expect(water.center).toBeGreaterThan(0.20)
  await capture('overview', node)
  await measureSchool(page, width)
  const point = await pond.evaluate((el) => {
    const box = el.getBoundingClientRect()
    for (const x of [0.29, 0.68, 0.52, 0.37]) {
      for (const y of [0.36, 0.61, 0.46]) {
        const left = Math.round(box.left + box.width * x)
        const top = Math.round(box.top + box.height * y)
        const hit = document.elementFromPoint(left, top)
        if (hit instanceof SVGSVGElement && hit.parentElement?.parentElement === el.parentElement) return { x: left, y: top }
      }
    }
    throw new Error('No free water under the graph')
  })
  await page.mouse.move(point.x, point.y)
  const transform = () => svg.locator(':scope > g').first().getAttribute('transform')
  const start = await transform()
  await page.mouse.down()
  await page.mouse.move(point.x + 38, point.y + 13, { steps: 4 })
  await expect.poll(transform).not.toBe(start)
  await page.mouse.move(point.x, point.y)
  await page.mouse.up()
  await expect.poll(transform).toBe(start)
  await page.mouse.wheel(0, -120)
  await expect.poll(transform).not.toBe(start)
  await svg.press('0')
  await expect.poll(transform).toBe(start)
  await svg.press('ArrowLeft')
  await expect.poll(transform).not.toBe(start)
  await svg.press('0')
  await expect.poll(transform).toBe(start)
  const back = page.getByRole('button', { name: zh ? '返回图谱' : 'Back to graph', exact: true })
  await node.locator('circle').last().click()
  await back.waitFor()
  await still(page)
  await back.press('Enter')
  await expect.poll(() => node.evaluate(el => document.activeElement === el)).toBe(true)
  await page.mouse.click(point.x, point.y)
  await capture('tap', pond)
  await page.mouse.move(0, 0)
  await node.press('Enter')
  await back.waitFor()
  await still(page)
  await back.press('Enter')
  await expect.poll(() => node.evaluate(element => document.activeElement === element)).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  await still(page)
  // The focused node shows the graph preview card; clicking water moves focus to the SVG viewport.
  // Clear that unrelated preview before comparing the unchanging pond pixels.
  await node.evaluate((element) => { (element as SVGElement).blur() })
  await page.locator('[role="tooltip"]').waitFor({ state: 'hidden' })
  await page.mouse.click(point.x, point.y)
  await page.mouse.move(0, 0)
  await still(page)
  const alternate = colorScheme === 'dark' ? 'light' : 'dark'
  await page.emulateMedia({ colorScheme: alternate })
  await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(alternate === 'dark')
  await capture('still', pond)
  await still(page)
  await page.emulateMedia({ forcedColors: 'active' })
  await pond.waitFor({ state: 'hidden' })
  await still(page)
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference', colorScheme })
  await pond.waitFor()
  const rest = await page.evaluate(() => window.pondMeasurement.draws)
  await expect.poll(() => page.evaluate(() => window.pondMeasurement.draws)).toBeGreaterThan(rest)
  const panel = await settings(page, zh)
  const preview = panel.locator('[data-pond-ready]')
  await preview.waitFor()
  await capture('settings', panel)
  const pick = (name: string) => panel.getByRole('button', { name, exact: true })
  const range = (name: string) => panel.getByRole('slider', { name, exact: true })
  const saturation = range(zh ? '饱和度' : 'Saturation')
  const transparency = range(zh ? '透明度' : 'Transparency')
  expect(await saturation.inputValue()).toBe('0')
  expect(await transparency.inputValue()).toBe('66')
  await pick(zh ? '细像素' : 'Fine pixels').press('Enter')
  const fineScale = () => preview.evaluate(el => el.querySelector<HTMLCanvasElement>('[data-pond-world]')!.width /
    el.getBoundingClientRect().width)
  await expect.poll(fineScale).toBeCloseTo(0.8, 2)
  expect(await transparency.inputValue()).toBe('66')
  await capture('fine-pixel', preview)
  await pick(zh ? '像素画' : 'Pixel art').click()
  const pixelScale = () => preview.evaluate(el => el.querySelector<HTMLCanvasElement>('[data-pond-world]')!.width /
    el.getBoundingClientRect().width)
  await expect.poll(pixelScale).toBeCloseTo(0.4, 2)
  expect(await preview.locator('[data-pond-world]').evaluate(el => getComputedStyle(el).imageRendering)).toBe('pixelated')
  await capture('pixel', preview)
  await transparency.press('End')
  await expect.poll(() => panel.locator('canvas').count()).toBe(0)
  await still(page)
  await transparency.press('ArrowLeft')
  expect(await transparency.inputValue()).toBe('99')
  await pick(zh ? '恢复默认' : 'Restore defaults').click()
  await preview.waitFor()
  await pick(zh ? '像素画' : 'Pixel art').click()
  await saturation.press('ArrowRight')
  expect(await saturation.inputValue()).toBe('1')
  expect(await transparency.inputValue()).toBe('66')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await expect.poll(() => world.evaluate((el: HTMLCanvasElement) => el.width / el.getBoundingClientRect().width)).toBeCloseTo(0.4, 2)
  await page.reload()
  await pond.waitFor()
  expect(await pond.getAttribute('data-pond-style')).toBe('pixel')
  expect(await pond.evaluate(el => getComputedStyle(el).filter)).toBe('saturate(0.01)')
  await capture('restored', node)
  expect(outside).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  const directory = process.env.PCS_REL_EVIDENCE_PATH
  if (directory) {
    await writeFile(join(directory, 'water-' + String(width) + '.json'), JSON.stringify({
      width, locale, colorScheme, deviceScaleFactor, layers, assets, outside,
    }) + '\n', { flag: 'wx' })
  }
  finish()
}, 180_000)

it('keeps SVG navigation and WebGL refraction usable when canvas creation fails', async () => {
  const { host, browser } = await openPond()
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1024, height: 850 } })
  const { capture, finish } = observeProjectView(page, 'water-invalid', host.workspaceCwd)
  page.setDefaultTimeout(7000)
  await page.addInitScript(() => {
    const proto = HTMLCanvasElement.prototype
    Object.defineProperty(proto, 'getContext', { value() { return null } })
  })
  await page.addInitScript(measurePaint)
  await page.goto(host.authenticatedUrl)
  const node = page.locator('[data-graph-node="task"]').first()
  await node.waitFor()
  await page.locator('[data-graph-pond]').waitFor({ state: 'attached' })
  expect(await page.locator('[data-graph-pond][data-pond-ready]').count()).toBe(0)
  await capture('graph-survives-renderer-failure', node)
  expect(await page.evaluate(() => window.pondMeasurement.draws)).toBe(0)
  await node.press('Enter')
  await page.getByRole('button', { name: 'Back to graph', exact: true }).press('Enter')
  await expect.poll(() => node.evaluate(el => el === document.activeElement)).toBe(true)
  finish()
}, 90_000)
