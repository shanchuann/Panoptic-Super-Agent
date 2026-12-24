/** Keyless project-board navigation, shared state and render measurement. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('opens the read-only board and graph with the same 200 task records', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Release workspace')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const command = { actor: 'board-fixture', commandId: 'seed', correlationId: sessionId }
  await projects.plan(workspace.id, { goal: 'Publish the release notes', constraints: [], steps: [
    { title: 'Review release notes', acceptance: 'Check the version number' },
    { title: 'Publish release notes', acceptance: 'Confirm the release is visible' },
  ] }, 10, command)
  const first = projects.listTasks(workspace.id)[0]
  if (first === undefined) throw new Error('Expected the first plan task')
  const run = await projects.startRun(workspace.id, first.id, { executor: sessionId }, command)
  const artifact = {
    runId: run.id, path: 'out/release.md', sha256: 'a'.repeat(64),
    evidence: { seq: 18, tool: 'read', sha256: 'b'.repeat(64), sessionId },
  }
  await projects.recordArtifact(workspace.id, { ...artifact, status: 'draft' }, command)
  await projects.recordArtifact(workspace.id, { ...artifact, status: 'candidate' }, command)
  const blocked = await projects.createTask(workspace.id, {
    goalId: first.goalId, role: 'reviewer', title: 'Confirm the release window', acceptance: ['Choose a release date'],
  }, command)
  await projects.transitionTask(workspace.id, blocked.id, { to: 'blocked', missing: ['Release date'] }, command)
  const boardEvidence = process.env.PCS_BOARD_EVIDENCE_PATH
  const graphEvidence = process.env.PCS_GRAPH_EVIDENCE_PATH
  if (boardEvidence !== undefined) await mkdir(boardEvidence, { recursive: true })
  if (graphEvidence !== undefined) await mkdir(graphEvidence, { recursive: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1680)
  await page.setViewportSize({ width: 1680, height: 900 })
  const errors: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => { errors.push(error.message) })
  await page.goto(host.authenticatedUrl)
  const graph = page.getByRole('main', { name: 'Graph' })
  await graph.getByRole('button', { name: 'Task · Review release notes · Running', exact: true }).waitFor()
  if (graphEvidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(graphEvidence, 'status-1680.png') })

  const nav = page.getByRole('button', { name: 'Board', exact: true })
  await nav.click()
  expect(await nav.getAttribute('aria-current')).toBe('page')
  const board = page.getByRole('main', { name: 'Board' })
  await page.locator('[data-pcs-header-leading]').getByText('Release workspace', { exact: true }).waitFor()
  await expect.poll(() => board.locator('[data-project-task]').count()).toBe(3)
  expect(await page.locator('[data-composer-seat]:visible').count()).toBe(0)
  expect(await board.getByRole('region').count()).toBe(7)
  const card = board.getByRole('region', { name: 'In progress' }).getByRole('button', { name: /Review release notes.*Running/ })
  await card.click()
  const details = page.getByRole('dialog', { name: 'Review release notes' })
  await details.getByText('Check the version number', { exact: true }).waitFor()
  await details.getByRole('heading', { name: 'Task artifacts', exact: true }).waitFor()
  expect(await details.getByText('out/release.md', { exact: true }).count()).toBe(2)
  expect(await details.getByRole('button', { name: /cancel task|retry task|approve|edit task/i }).count()).toBe(0)
  if (boardEvidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(boardEvidence, 'details-1680.png') })
  await page.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  await expect.poll(() => card.evaluate(element => element === document.activeElement)).toBe(true)
  const files = page.getByRole('button', { name: 'Artifacts 2', exact: true })
  await files.click()
  const library = page.getByRole('dialog', { name: 'Artifacts' })
  await library.getByRole('heading', { name: 'out/release.md', exact: true }).waitFor()
  await library.getByText('Version 2 · Candidate', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await library.waitFor({ state: 'hidden' })

  const rootNav = page.getByRole('navigation', { name: 'Global panels', exact: true })
  const dark = page.getByRole('button', { name: 'Switch to dark mode', exact: true })
  const light = page.getByRole('button', { name: 'Switch to light mode', exact: true })
  if (boardEvidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(boardEvidence, 'light-1680.png') })
  await rootNav.hover()
  await dark.click()
  await light.waitFor()
  if (boardEvidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(boardEvidence, 'dark-1680.png') })
  await page.setViewportSize({ width: 860, height: 900 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(860)
  if (boardEvidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(boardEvidence, 'dark-860.png') })
  await rootNav.hover()
  await light.click()
  await dark.waitFor()
  if (boardEvidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(boardEvidence, 'light-860.png') })
  await page.getByRole('button', { name: 'Back to graph', exact: true }).click()
  await graph.getByRole('button', { name: 'Task · Review release notes · Running', exact: true }).waitFor()
  expect(await nav.getAttribute('aria-current')).toBeNull()

  for (let index = 0; index < 197; index++) {
    await projects.createTask(workspace.id, {
      goalId: first.goalId, title: `Release check ${index + 1}`, acceptance: ['Review the release'],
    }, command)
  }
  const beforeRead = performance.now()
  const projection = host.ctx.workspaceController.projectGraph(workspace.id, new AbortController().signal)
  const readMs = performance.now() - beforeRead
  expect(projection.tasks).toHaveLength(200)
  await page.setViewportSize({ width: 1680, height: 900 })
  await expect.poll(() => graph.locator('[data-graph-node="task"]').count(), { timeout: 10_000 }).toBe(200)
  await nav.evaluate((button) => { button.addEventListener('click', () => performance.mark('board-trigger'), { once: true }) })
  await nav.click()
  await expect.poll(() => board.locator('[data-project-task]').count()).toBe(200)
  const renderMs = await board.evaluate(() => {
    const trigger = performance.getEntriesByName('board-trigger').at(-1)
    if (trigger === undefined) throw new Error('Board action was not marked')
    return performance.now() - trigger.startTime
  })
  console.info('Project board fixture:', { tasks: 200, hostReadMs: readMs, renderMs })
  expect(errors).toEqual([])
}, 150_000)
