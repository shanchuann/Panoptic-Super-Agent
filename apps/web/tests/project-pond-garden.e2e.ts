/** Browser checks for the local koi school, persistence and release workflow in the shipped client. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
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
  const browser = await chromium.launch({ args: ['--enable-gpu'] })
  onTestFinished(() => browser.close())
  return { host, browser, workspaceId: workspace.id }
}

const schoolKey = 'pcs.graph.pond.school.v1'

it('manages, saves and restores the local koi school without touching project data', async () => {
  const { host, browser, workspaceId } = await openPond()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US', colorScheme: 'light' })
  page.setDefaultTimeout(22_000)
  const errors: string[] = []
  const outside: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => { errors.push(error.message) })
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (/^https?:$/u.test(url.protocol) && url.origin !== new URL(host.authenticatedUrl).origin) outside.push(request.url())
  })
  const openSettings = async () => {
    const nav = page.getByRole('navigation', { name: 'Global panels', exact: true })
    await nav.hover()
    await nav.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.locator('[data-pcs-settings-panel]')
    await dialog.getByRole('button', { name: 'Koi pond', exact: true }).click()
    const panel = dialog.locator('[data-pond-settings]')
    await panel.waitFor()
    return panel
  }
  await page.goto(host.authenticatedUrl)
  await page.locator('[data-graph-node="task"]').first().waitFor()
  await page.locator('[data-graph-pond][data-pond-ready]').waitFor()
  const panel = await openSettings()
  await panel.locator('[data-pond-preview] [data-pond-ready]').waitFor()
  expect(await panel.getByText('4 of 60 fish').count()).toBe(1)
  await panel.getByLabel('Fish name', { exact: true }).fill('Nami')
  await panel.getByLabel('Pattern', { exact: true }).selectOption({ label: 'Ogon' })
  await panel.getByRole('button', { name: 'Add koi', exact: true }).click()
  expect(await panel.getByText('5 of 60 fish').count()).toBe(1)
  const added = panel.getByLabel('Name of Nami', { exact: true })
  await added.fill('Mochi')
  await added.press('Tab')
  const renamed = panel.getByLabel('Name of Mochi', { exact: true })
  await renamed.waitFor()
  expect(await renamed.inputValue()).toBe('Mochi')
  const pattern = panel.getByLabel('Pattern of Mochi', { exact: true })
  await pattern.selectOption({ label: 'Karasu' })
  await expect.poll(() => pattern.inputValue()).toBe('5')
  const board = panel.getByRole('list', { name: 'Food leaderboard', exact: true })
  await board.waitFor()
  expect(await board.locator('li').count()).toBe(5)
  await panel.getByRole('button', { name: 'Release 锦时', exact: true }).click()
  await panel.getByRole('button', { name: 'Cancel releasing 锦时', exact: true }).click()
  expect(await panel.getByText('5 of 60 fish').count()).toBe(1)
  await panel.getByRole('button', { name: 'Release 锦时', exact: true }).click()
  await panel.getByRole('button', { name: 'Confirm releasing 锦时', exact: true }).click()
  expect(await panel.getByText('4 of 60 fish').count()).toBe(1)
  await panel.getByRole('button', { name: 'Randomize Mochi pattern', exact: true }).click()
  await expect.poll(async () => {
    const value = await pattern.inputValue()
    const stored = await page.evaluate((key) => {
      const raw = localStorage.getItem(key)
      return raw === null ? null : JSON.parse(raw) as { fish: { name: string; palette: number }[] }
    }, schoolKey)
    return stored?.fish.find(fish => fish.name === 'Mochi')?.palette === Number(value)
  }).toBe(true)
  const storedPattern = await pattern.inputValue()
  const stored = await page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    return raw === null ? null : JSON.parse(raw) as { fish: { name: string; palette: number }[] }
  }, schoolKey)
  expect(stored?.fish).toHaveLength(4)
  expect(stored?.fish.find(fish => fish.name === 'Mochi')?.palette).toBe(Number(storedPattern))
  expect(stored?.fish.some(fish => fish.name === '锦时')).toBe(false)
  expect(host.ctx.workspaceRegistry.projects.readProject(workspaceId)).toBeDefined()
  const evidence = process.env.PCS_REL_EVIDENCE_PATH
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ path: join(evidence, 'pixel-garden-settings.png') })
  }
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await page.reload()
  await page.locator('[data-graph-pond][data-pond-ready]').waitFor()
  const reopened = await openSettings()
  await reopened.locator('[data-pond-preview] [data-pond-ready]').waitFor()
  expect(await reopened.getByText('4 of 60 fish').count()).toBe(1)
  expect(await reopened.getByLabel('Name of Mochi', { exact: true }).inputValue()).toBe('Mochi')
  expect(await reopened.getByLabel('Pattern of Mochi', { exact: true }).inputValue()).toBe(storedPattern)
  expect(errors).toEqual([])
  expect(outside).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
}, 150_000)
