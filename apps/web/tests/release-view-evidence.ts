/** Sanitized, per-screen evidence for the local project journeys. */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright'
import { expect, onTestFinished } from 'vitest'

/**
 * Record only fixture pixels and event types. Browser URLs and console arguments can contain local information.
 * @param page - Isolated page with synthetic input.
 * @param journey - Unique path component for this case.
 * @param localRoot - Hide the fixture path in its own layer when an open dialog covers the workspace shelf.
 * @returns A checkpoint writer and a final console check.
 */
export function observeProjectView(page: Page, journey: string, localRoot?: string) {
  const output = process.env.PCS_REL_EVIDENCE_PATH
  const directory = output && join(output, 'views', journey)
  const events: string[] = []
  const checks: { id: string; width: number; height: number; sha256: string; elapsedMs: number; events: number }[] = []
  const start = performance.now()
  let finished = false
  page.on('pageerror', () => { events.push('uncaught') })
  page.on('console', (message) => {
    const kind = message.type()
    if (kind !== 'error' && kind !== 'warning') return
    const network = /net::(ERR_[A-Z_]+)/u.exec(message.text())?.[1]
    const graphRead = kind === 'warning' && message.text() === 'Could not load project graph'
    const reconnect = kind === 'warning' && /^\[connection\] connection lost, retry #\d+$/u.test(message.text())
    events.push(graphRead ? 'graph-read' : reconnect ? 'connection-retry' : network ?? kind)
  })
  page.on('response', (response) => {
    if (response.status() >= 400) events.push('HTTP ' + String(response.status()))
  })
  onTestFinished(async () => {
    if (!directory) return
    await mkdir(directory, { recursive: true })
    const report = { journey, browser: page.context().browser()?.version(), finished, events, checks }
    await writeFile(join(directory, 'observations.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  })
  return {
    capture: async (id: string, target: Locator, mask: Locator[] = []) => {
      await target.waitFor({ state: 'visible' })
      if (localRoot) await target.scrollIntoViewIfNeeded()
      const viewport = page.viewportSize()
      if (!viewport) throw new Error('Expected a fixed test viewport')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      if (!directory) return
      await mkdir(directory, { recursive: true })
      const privatePaths = localRoot ? [page.locator('p:not([title])').filter({ hasText: localRoot })] : []
      const pixels = await page.screenshot({
        animations: 'disabled', mask: [...mask, ...privatePaths], path: join(directory, id + '.png'),
        ...(localRoot && { style: 'p[title^=' + JSON.stringify(localRoot) + '] { visibility: hidden !important }' }),
      })
      checks.push({ id, ...viewport, sha256: createHash('sha256').update(pixels).digest('hex'),
        elapsedMs: Math.round(performance.now() - start), events: events.length })
    },
    finish: (expected: readonly string[] = []) => {
      expect(events.filter(event => !expected.includes(event))).toEqual([])
      for (const item of expected) expect(events).toContain(item)
      finished = true
    },
  }
}
