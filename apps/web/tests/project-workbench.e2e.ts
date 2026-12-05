/** Keyless coverage of the workbench opt-in and shared composer. */
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('keeps the standard project journey and opens the empty workbench only when opted in', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Workbench example')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  await page.goto(host.authenticatedUrl)
  const graph = page.getByRole('main', { name: 'Project graph', exact: true })
  await graph.waitFor()
  const launcher = page.getByRole('button', { name: 'Multi-agent collaboration', exact: true })
  expect(await launcher.count()).toBe(0)
  const composer = page.locator('[data-composer-input][contenteditable="true"]')
  await composer.waitFor()
  expect(await composer.count()).toBe(1)

  await page.addInitScript(() => { Object.defineProperty(globalThis, '__PANOPTIC_PROJECT_WORKBENCH__', { value: true }) })
  await page.reload()
  const sidebar = page.locator('[data-project-sidebar]')
  const entries = sidebar.getByRole('button', { name: /^Project inbox/ })
    .or(launcher).or(sidebar.getByRole('button', { name: 'Project board', exact: true }))
  await launcher.waitFor()
  expect(await entries.evaluateAll(buttons => buttons.map(entry => entry.getAttribute('aria-label'))))
    .toEqual([expect.stringMatching(/^Project inbox/), 'Multi-agent collaboration', 'Project board'])
  await launcher.press('Enter')
  const workbench = page.getByRole('main', { name: 'Multi-agent collaboration' })
  await workbench.getByText(/No team activity yet/).waitFor()
  expect(await launcher.getAttribute('aria-current')).toBe('page')
  expect(await composer.count()).toBe(1)
  const header = page.locator('[data-pcs-workspace-header]')
  await header.getByRole('button', { name: 'Project history', exact: true }).click()
  const history = page.getByRole('main', { name: 'Project timeline' })
  await history.waitFor()
  await header.getByRole('button', { name: 'Back to the workbench', exact: true }).click()
  await workbench.waitFor()
  await page.setViewportSize({ width: 860, height: 900 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(860)
})
