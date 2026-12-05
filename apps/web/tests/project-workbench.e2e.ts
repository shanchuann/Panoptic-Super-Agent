/** Keyless coverage of the workbench opt-in and shared composer. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('keeps the standard project journey and follows the optional workbench projection', async () => {
  const anchor = fileURLToPath(new URL('./fixtures/plugins/fixture-workbench/package.json', import.meta.url))
  const host = await launchWebScaffold({ panoptic: true, extraInstallAnchors: [anchor] })
  onTestFinished(() => host.close())
  await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Workbench example')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  await page.goto(host.authenticatedUrl)
  const graph = page.getByRole('main', { name: 'Project graph', exact: true })
  await graph.waitFor()
  const launcher = page.getByRole('button', { name: 'Workbench', exact: true })
  expect(await launcher.count()).toBe(0)
  const composer = page.locator('[data-composer-input][contenteditable="true"]')
  await composer.waitFor()
  expect(await composer.count()).toBe(1)

  const entryId = await host.ctx.loader.create({ name: '@fixture/workbench' })
  const sidebar = page.locator('[data-project-sidebar]')
  const entries = sidebar.getByRole('button', { name: /^Project inbox/ })
    .or(launcher).or(sidebar.getByRole('button', { name: 'Project board', exact: true }))
  await launcher.waitFor()
  expect(await entries.evaluateAll(buttons => buttons.map(entry => entry.getAttribute('aria-label'))))
    .toEqual([expect.stringMatching(/^Project inbox/), 'Workbench', 'Project board'])
  await launcher.press('Enter')
  const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
  await workbench.getByText(/No team activity yet/).waitFor()
  expect(await launcher.getAttribute('aria-current')).toBe('page')
  expect(await composer.count()).toBe(1)
  const header = page.locator('[data-pcs-workspace-header]')
  await header.getByRole('button', { name: 'Workspace history', exact: true }).click()
  const history = page.getByRole('main', { name: 'Project timeline' })
  await history.waitFor()
  await header.getByRole('button', { name: 'Back to the workbench', exact: true }).click()
  await workbench.waitFor()

  const fixture = await page.evaluate(() => {
    const at = Date.now()
    const kinds = ['message', 'task', 'member', 'approval', 'artifact', 'recovery']
    const projection = {
      members: [{ id: 'reviewer', name: 'Reviewer', phase: 'idle' }],
      tasks: [{ id: 'review', title: 'Review the notes', status: 'blocked', blockedBy: [], writeScopes: ['release.md'] }],
      teamEvents: Array.from({ length: 201 }, (_, seq) => ({
        id: String(seq), at, recordedAt: seq, seq, kind: kinds[seq % kinds.length], title: 'Collaboration event ' + String(seq),
      })),
      projectEvents: [],
    }
    document.dispatchEvent(new CustomEvent('fixture-workbench-read', { detail: { status: 'ready', projection } }))
    return projection
  })
  const feed = workbench.getByRole('region', { name: 'Collaboration feed', exact: true })
  await feed.getByText('Collaboration event 200', { exact: true }).waitFor({ timeout: 1000 })
  expect(await feed.locator('ol > li').count()).toBe(200)
  expect(await feed.getByText('Collaboration event 0', { exact: true }).count()).toBe(0)
  const task = workbench.getByRole('button', { name: 'Review the notes', exact: true })
  const tasks = workbench.getByRole('region', { name: 'Team tasks', exact: true })
  await tasks.getByText('Blocked', { exact: true }).waitFor({ timeout: 1000 })
  await task.press('Enter')
  const details = page.getByRole('dialog', { name: 'Review the notes', exact: true })
  await details.getByText('release.md', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  await expect.poll(() => task.evaluate(element => element.ownerDocument.activeElement === element)).toBe(true)
  await page.evaluate((projection) => {
    const tasks = projection.tasks.map(row => ({ ...row, status: 'completed' }))
    document.dispatchEvent(new CustomEvent('fixture-workbench-read', { detail: { status: 'ready', projection: { ...projection, tasks } } }))
  }, fixture)
  await tasks.getByText('Complete', { exact: true }).waitFor({ timeout: 1000 })
  const evidence = process.env.PCS_WORKBENCH_EVIDENCE_PATH
  if (evidence !== undefined) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ animations: 'disabled', path: join(evidence, 'workbench-1680.png') })
  }
  await page.setViewportSize({ width: 680, height: 900 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(680)
  const members = workbench.getByRole('region', { name: 'Members', exact: true })
  const memberList = await members.boundingBox()
  const feedList = await feed.boundingBox()
  expect(memberList).not.toBeNull()
  expect(feedList?.x).toBe(memberList?.x)
  expect(feedList?.y).toBeGreaterThan(memberList?.y ?? Infinity)
  await feed.getByRole('combobox', { name: 'Members', exact: true }).selectOption('reviewer')
  await feed.getByText('No matching events', { exact: true }).waitFor()
  if (evidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(evidence, 'workbench-680.png') })
  host.ctx.loader.remove(entryId)
  await launcher.waitFor({ state: 'detached' })
  await graph.waitFor()
  expect(await composer.count()).toBe(1)
})
