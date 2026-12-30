/** Keyless PCS inbox navigation, count reconciliation, and update latency. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('opens five kinds of attention items from the sidebar and shares the graph projection', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Release workspace')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const command = { actor: 'inbox-fixture', commandId: 'seed', correlationId: sessionId }
  await projects.plan(workspace.id, { goal: 'Release the notes', constraints: [], steps: [
    { title: 'Check release notes', acceptance: 'Check the version number' },
    { title: 'Publish release notes', acceptance: 'Confirm the release is visible' },
  ] }, 10, command)
  const first = projects.listTasks(workspace.id)[0]
  if (first === undefined) throw new Error('Expected the first plan task')
  const verification = await projects.startRun(workspace.id, first.id, { executor: sessionId }, command)
  const evidence = { seq: 18, tool: 'read', sha256: 'b'.repeat(64), sessionId }
  await projects.recordArtifact(workspace.id, {
    runId: verification.id, path: 'reports/release.md', sha256: 'a'.repeat(64), status: 'draft', evidence,
  }, command)
  await projects.endRun(workspace.id, verification.id, 'succeeded', command, evidence)
  const create = (title: string) => projects.createTask(workspace.id, {
    goalId: first.goalId, title, acceptance: ['Confirm the release details'],
  }, command)
  const blocked = await create('Choose a release window')
  await projects.transitionTask(workspace.id, blocked.id, { to: 'blocked', missing: ['Release date'] }, command)
  const waiting = await create('Confirm the audience')
  await projects.transitionTask(workspace.id, waiting.id, { to: 'ready' }, command)
  const turn = { ...command, sessionId, turn: 1 }
  await projects.startRun(workspace.id, waiting.id, { executor: sessionId }, turn)
  await projects.finishTurn(workspace.id, turn, 'completed')
  const interrupted = await create('Prepare the announcement')
  await projects.transitionTask(workspace.id, interrupted.id, { to: 'ready' }, command)
  await projects.startRun(workspace.id, interrupted.id, { executor: sessionId }, command)
  await projects.interruptRuns(workspace.id, sessionId)

  // Chromium headless hides the native scrollbar unless this flag is removed.
  const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] })
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  const errors: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => { errors.push(error.message) })
  await page.goto(host.authenticatedUrl)
  const graph = page.getByRole('main', { name: 'Graph', exact: true })
  await graph.getByRole('button', { name: /Check release notes.*To verify/ }).waitFor()
  await projects.begin(workspace.id, {
    id: 'verify-write', tool: 'write', argsHash: 'draft-args', startedAt: Date.now(), target: 'reports/release.md',
  })
  const projection = host.ctx.workspaceController.projectGraph(workspace.id, new AbortController().signal)
  expect(projection.pending).toMatchObject([{ id: 'verify-write', target: 'reports/release.md' }])
  expect(projection.tasks.filter(task => ['blocked', 'waiting_input', 'verifying', 'failed'].includes(task.status ?? '')).length
    + projection.pending.length).toBe(5)
  const sidebar = page.locator('[data-project-sidebar]')
  const launcher = sidebar.getByRole('button', { name: /^Inbox,/ })
  await expect.poll(() => launcher.getAttribute('aria-label')).toBe('Inbox, 5 need attention')
  const boardEntry = sidebar.getByRole('button', { name: 'Board', exact: true })
  expect(await launcher.or(boardEntry).evaluateAll(entries => entries.map(entry => entry.getAttribute('aria-label'))))
    .toEqual(['Inbox, 5 need attention', 'Board'])
  await launcher.press('Enter')
  expect(await launcher.getAttribute('aria-current')).toBe('page')
  const inbox = page.getByRole('main', { name: 'Inbox', exact: true })
  await page.locator('[data-pcs-workspace-header]').getByText('Needs attention: 5', { exact: true }).waitFor()
  const groups = ['Needs review', 'Blocked', 'Waiting for input', 'Awaiting verification', 'Interrupted or failed', 'Needs judgment']
  expect(await inbox.getByRole('region').locator('h2').allTextContents()).toEqual(groups)
  await inbox.getByText('Review unsettled operations before continuing work.').waitFor()
  await inbox.getByText(/Run status: Failed.*interrupted/).waitFor()
  const path = process.env.PCS_INBOX_EVIDENCE_PATH
  if (path !== undefined) await mkdir(path, { recursive: true })
  const capture = async (name: string) => {
    if (path !== undefined) await page.screenshot({ animations: 'disabled', path: join(path, name + '.png') })
  }
  const composer = page.locator('[data-composer-seat]')
  const checkVisibleGroups = async () => {
    await expect.poll(async () => {
      const last = await inbox.getByRole('region', { name: 'Interrupted or failed' }).boundingBox()
      const bounds = await inbox.boundingBox()
      return !await composer.isVisible() && last !== null && bounds !== null && last.y + last.height <= bounds.y + bounds.height + 1
    }).toBe(true)
  }
  const readInboxRail = () => inbox.locator('[data-inbox-scroll]').evaluate((scroll) => {
    return {
      width: getComputedStyle(scroll, '::-webkit-scrollbar').width,
      thumb: getComputedStyle(scroll, '::-webkit-scrollbar-thumb').backgroundColor,
      track: getComputedStyle(scroll, '::-webkit-scrollbar-track').backgroundColor,
      standardWidth: getComputedStyle(scroll).scrollbarWidth,
    }
  })
  await checkVisibleGroups()
  const lightRail = await readInboxRail()
  expect(lightRail).toMatchObject({ width: '8px', track: 'rgba(0, 0, 0, 0)', standardWidth: 'auto' })
  await capture('light-1680')

  const blockedTask = inbox.getByRole('region', { name: 'Blocked', exact: true })
    .getByRole('button', { name: /Choose a release window/ })
  await blockedTask.press('Enter')
  const blockedDetails = page.getByRole('dialog', { name: 'Choose a release window', exact: true })
  const scroller = blockedDetails.getByRole('region', { name: 'Choose a release window', exact: true })
  const blockedClose = blockedDetails.getByRole('button', { name: 'Close', exact: true })
  const focused = (element: Element) => element.ownerDocument.activeElement === element
  await expect.poll(() => scroller.getAttribute('tabindex')).toBe('-1')
  await expect.poll(() => blockedClose.evaluate(focused)).toBe(true)
  const conversation = blockedDetails.getByRole('button', { name: 'Open main conversation', exact: true })
  await page.keyboard.press('Tab')
  expect(await conversation.evaluate(focused)).toBe(true)
  await page.keyboard.press('Tab')
  expect(await blockedClose.evaluate(focused)).toBe(true)
  await page.setViewportSize({ width: 860, height: 320 })
  await expect.poll(() => scroller.getAttribute('tabindex')).toBe('0')
  const fixedClose = await blockedClose.boundingBox()
  expect(fixedClose?.y).toBeGreaterThanOrEqual(0)
  expect(fixedClose === null ? Infinity : fixedClose.y + fixedClose.height).toBeLessThanOrEqual(320)
  expect((await blockedDetails.boundingBox())?.width).toBe(640)
  await page.keyboard.press('Tab')
  expect(await scroller.evaluate(focused)).toBe(true)
  for (const key of ['ArrowDown', 'PageDown', 'Space']) {
    await scroller.evaluate((element) => { element.scrollTop = 0 })
    await page.keyboard.press(key)
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  }
  expect(await blockedClose.boundingBox()).toEqual(fixedClose)
  await capture('details-keyboard-860x320')
  await page.keyboard.press('Shift+Tab')
  expect(await blockedClose.evaluate(focused)).toBe(true)
  await page.keyboard.press('Escape')
  await blockedDetails.waitFor({ state: 'hidden' })
  await expect.poll(() => blockedTask.evaluate(focused)).toBe(true)
  await page.setViewportSize({ width: 1680, height: 900 })

  const review = inbox.getByRole('region', { name: 'Needs review' }).getByRole('button', { name: /write.*reports\/release.md/ })
  await review.press('Enter')
  await graph.waitFor()
  await page.locator('[data-composer-input]').first().waitFor()
  expect(await page.locator('[data-project-history]').isVisible()).toBe(false)
  expect(workspace.sessionIds).toEqual([sessionId])
  await launcher.click()
  const verifying = inbox.getByRole('region', { name: 'Awaiting verification' })
    .getByRole('button', { name: /Check release notes/ })
  await verifying.press('Space')
  const details = page.getByRole('dialog', { name: 'Check release notes' })
  await details.getByText('Check the version number').waitFor()
  await details.getByText('reports/release.md', { exact: true }).waitFor()
  await details.getByRole('button', { name: /View record.*18/ }).waitFor()
  await capture('details-1680')
  const checkDetailsSizing = async (theme: 'light' | 'dark' | 'accent') => {
    await page.setViewportSize({ width: 1280, height: 720 })
    expect((await details.boundingBox())?.width).toBe(640)
    if (theme === 'light') await capture('details-light-1280')

    const shortHeight = 320
    await page.setViewportSize({ width: 860, height: shortHeight })
    const close = details.getByRole('button', { name: 'Close', exact: true })
    const closeBeforeScroll = await close.boundingBox()
    expect(closeBeforeScroll?.y).toBeGreaterThanOrEqual(0)
    expect(closeBeforeScroll === null ? Infinity : closeBeforeScroll.y + closeBeforeScroll.height).toBeLessThanOrEqual(shortHeight)
    const panel = await details.boundingBox()
    expect(panel?.width).toBe(640)
    expect(panel === null ? Infinity : panel.y + panel.height).toBeLessThanOrEqual(shortHeight)
    if (theme !== 'light') await capture(`details-${theme}-860`)
    const rail = await details.evaluate((dialog) => {
      const scroll = [...dialog.querySelectorAll('div')].find(element => getComputedStyle(element).overflowY === 'auto')
      if (scroll === undefined) throw new Error('Task details have no scrollable body')
      const { scrollHeight, clientHeight } = scroll
      scroll.scrollTop = scrollHeight
      return {
        scrollTop: scroll.scrollTop,
        scrollHeight,
        clientHeight,
        width: getComputedStyle(scroll, '::-webkit-scrollbar').width,
        thumb: getComputedStyle(scroll, '::-webkit-scrollbar-thumb').backgroundColor,
        track: getComputedStyle(scroll, '::-webkit-scrollbar-track').backgroundColor,
      }
    })
    expect(rail.scrollHeight).toBeGreaterThan(rail.clientHeight)
    expect(rail.scrollTop).toBeGreaterThan(0)
    expect(rail).toMatchObject({ width: '8px', track: 'rgba(0, 0, 0, 0)' })
    expect(await close.boundingBox()).toEqual(closeBeforeScroll)
    if (theme === 'light') await capture('details-light-860')
    await page.setViewportSize({ width: 1680, height: 900 })
    return rail.thumb
  }
  const lightDetailsThumb = await checkDetailsSizing('light')
  await page.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  await expect.poll(() => verifying.evaluate(element => document.activeElement === element)).toBe(true)
  await verifying.press('Enter')
  await details.getByRole('button', { name: /View record.*18/ }).click()
  await page.locator('[data-project-history]').waitFor()
  await page.getByRole('button', { name: 'Back to graph', exact: true }).click()
  await sidebar.getByRole('button', { name: 'Timeline', exact: true }).click()
  await page.getByRole('main', { name: 'Timeline', exact: true }).waitFor()
  await boardEntry.click()
  const board = page.getByRole('main', { name: 'Board', exact: true })
  await board.getByText('5 need your attention', { exact: true }).waitFor()
  await launcher.click()
  await inbox.waitFor()
  expect(await board.count()).toBe(0)

  const nav = page.getByRole('navigation', { name: 'Global panels', exact: true })
  const dark = page.getByRole('button', { name: 'Switch to dark mode', exact: true })
  const light = page.getByRole('button', { name: 'Switch to light mode', exact: true })
  await nav.hover()
  await dark.click()
  await light.waitFor()
  const darkRail = await readInboxRail()
  expect(darkRail.thumb).not.toBe(lightRail.thumb)
  // Mirror the document projection to exercise the live theme rules without changing stored preferences.
  await page.evaluate(() => {
    document.body.style.setProperty('--pcs-accent', '#a94c90')
    document.body.setAttribute('data-pcs-accent', '#a94c90')
  })
  const accentRail = await readInboxRail()
  expect(accentRail.thumb).not.toBe(darkRail.thumb)
  expect(accentRail.width).toBe(darkRail.width)
  const checkThemedDetails = async (theme: 'dark' | 'accent') => {
    await verifying.press('Space')
    await details.waitFor()
    const thumb = await checkDetailsSizing(theme)
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
    return thumb
  }
  const accentDetailsThumb = await checkThemedDetails('accent')
  await capture('accent-dark-1680')
  await page.evaluate(() => {
    document.body.style.removeProperty('--pcs-accent')
    document.body.removeAttribute('data-pcs-accent')
  })
  expect(await readInboxRail()).toEqual(darkRail)
  const darkDetailsThumb = await checkThemedDetails('dark')
  expect(darkDetailsThumb).not.toBe(lightDetailsThumb)
  expect(accentDetailsThumb).not.toBe(darkDetailsThumb)
  await capture('dark-1680')
  await page.setViewportSize({ width: 860, height: 900 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(860)
  await checkVisibleGroups()
  await capture('dark-860')
  await nav.hover()
  await light.click()
  await dark.waitFor()
  await capture('light-860')

  await page.setViewportSize({ width: 1680, height: 900 })
  await page.getByRole('button', { name: 'Close left', exact: true }).waitFor()
  await boardEntry.click({ trial: true })
  const start = performance.now()
  await projects.transitionTask(workspace.id, blocked.id, { to: 'ready' }, command)
  await inbox.getByRole('button', { name: /Choose a release window/ }).waitFor({ state: 'detached', timeout: 1800 })
  await expect.poll(() => launcher.getAttribute('aria-label'), { timeout: 1800 }).toBe('Inbox, 4 need attention')
  const updateMs = performance.now() - start
  expect(updateMs).toBeLessThan(2000)
  await boardEntry.click()
  await board.getByText('4 need your attention', { exact: true }).waitFor()
  console.info('Project inbox fixture:', { before: 5, after: 4, updateMs })
  await launcher.click()
  const failedRow = inbox.getByRole('button', { name: /Prepare the announcement/ })
  await failedRow.waitFor()
  const retryStart = performance.now()
  await projects.transitionTask(workspace.id, interrupted.id, { to: 'ready' }, command)
  await failedRow.waitFor({ state: 'detached', timeout: 1800 })
  await expect.poll(() => launcher.getAttribute('aria-label'), { timeout: 1800 }).toBe('Inbox, 3 need attention')
  expect(performance.now() - retryStart).toBeLessThan(2000)
  await boardEntry.click()
  await board.getByText('3 need your attention', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Back to graph', exact: true }).click()
  await graph.waitFor()
  expect(errors).toEqual([])
  if (path !== undefined) {
    await writeFile(join(path, 'counts.json'), JSON.stringify({ before: 5, after: 4, updateMs }, null, 2) + '\n')
  }
}, 150_000)

it('drops superseded recovery when a replacement plan receives its own item', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Revised project')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const command = { actor: 'inbox-fixture', commandId: 'replace-plan', correlationId: sessionId }
  const makePlan = (title: string, seq: number) => projects.plan(id, {
    goal: title, constraints: [], steps: [
      { title, acceptance: 'Collect confirmation' },
      { title: 'Summarize', acceptance: 'Record the confirmation' },
    ],
  }, seq, command)
  await makePlan('Original release step', 10)
  const step = projects.listTasks(id)[0]!
  await projects.startRun(id, step.id, { executor: sessionId }, command)
  await projects.interruptRuns(id, sessionId)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  await page.goto(host.authenticatedUrl)
  const launcher = page.getByRole('button', { name: /^Inbox,/ })
  await launcher.click()
  const inbox = page.getByRole('main', { name: 'Inbox', exact: true })
  const retryHint = inbox.getByText('Inspect the interruption, then continue in the main conversation.', { exact: true })
  await retryHint.waitFor()
  await inbox.getByRole('button', { name: /Original release step/ }).waitFor()

  const revision = await makePlan('New release step', 20)
  const ready = projects.listTasks(id).find(task => task.plan?.revision === revision.revision && task.status === 'ready')!
  await projects.transitionTask(id, ready.id, { to: 'blocked', missing: ['New release date'] }, command)
  await inbox.getByRole('button', { name: /New release step.*New release date/ }).waitFor()
  expect(await inbox.getByRole('region', { name: 'Interrupted or failed' }).getByRole('button').count()).toBe(0)
  expect(await retryHint.count()).toBe(0)
  expect(await launcher.getAttribute('aria-label')).toBe('Inbox, 1 need attention')
}, 90_000)

it('returns to the graph and drops the previous project count when selecting another project', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const paths = ['Release alpha', 'Release beta'].map(name => join(host.workspaceCwd, name))
  for (const path of paths) await mkdir(path)
  const alpha = await host.ctx.workspaceRegistry.create(paths[0]!, 'Release alpha')
  const beta = await host.ctx.workspaceRegistry.create(paths[1]!, 'Release beta')
  await host.ctx.sessionController.create({ workspaceId: alpha.id, projectConversation: true })
  await host.ctx.sessionController.create({ workspaceId: beta.id, projectConversation: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  await page.goto(host.authenticatedUrl)
  const graph = page.getByRole('main', { name: 'Graph', exact: true })
  await graph.waitFor()
  const openProject = async (title: string) => {
    const nav = page.getByRole('navigation', { name: 'Global panels', exact: true })
    await nav.hover()
    await nav.getByRole('button', { name: 'Workspaces', exact: true }).click()
    const shelf = page.getByRole('main', { name: 'Workspaces', exact: true })
    const book = shelf.getByRole('button', { name: title, exact: true })
    if (await book.getAttribute('aria-pressed') !== 'true') await book.click()
    await shelf.getByRole('button', { name: 'Open workspace', exact: true }).click()
    await graph.getByRole('button', { name: 'Workspace · ' + title, exact: true }).waitFor()
  }
  await openProject('Release alpha')
  await host.ctx.workspaceRegistry.projects.begin(alpha.id, { id: 'effect', tool: 'write', argsHash: 'args' })
  const launcher = page.getByRole('button', { name: /^Inbox,/ })
  await expect.poll(() => launcher.getAttribute('aria-label')).toBe('Inbox, 1 need attention')
  await launcher.click()
  await page.getByRole('main', { name: 'Inbox', exact: true }).waitFor()
  await openProject('Release beta')
  expect(await launcher.getAttribute('aria-current')).toBeNull()
  expect(await launcher.getAttribute('aria-label')).toBe('Inbox, 0 need attention')
  await launcher.click()
  await page.getByText('Nothing needs your attention right now', { exact: true }).waitFor()
}, 90_000)
