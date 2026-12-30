/** Project state changes through the shipped Web composition. Only host responses and transport timing are controlled. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { chromium, type Page } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { observeProjectView } from './release-view-evidence.ts'
import { writeComposerDraft } from './support.ts'

async function projectPage(journey: string) {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 },
    colorScheme: 'light', reducedMotion: 'reduce' })
  page.setDefaultTimeout(9000)
  const { capture, finish } = observeProjectView(page, journey)
  const panel = (name: string) => page.getByRole('main', { name, exact: true })
  const graph = panel('Graph')
  const board = panel('Board')
  const inbox = panel('Inbox')
  const sidebar = page.locator('[data-project-sidebar]')
  const showBoard = () => sidebar.getByRole('button', { name: 'Board', exact: true }).press('Enter')
  const showInbox = () => sidebar.getByRole('button', { name: /^Inbox,/u }).press('Enter')
  const showShelf = async () => {
    const nav = page.getByRole('navigation', { name: 'Global panels', exact: true })
    await nav.hover()
    await nav.getByRole('button', { name: 'Workspaces', exact: true }).click()
    await panel('Workspaces').waitFor()
  }
  const back = async () => {
    await page.getByRole('button', { name: 'Back to graph', exact: true }).press('Enter')
    await graph.waitFor()
  }
  return { page, host, graph, board, inbox, shelf: panel('Workspaces'), capture, finish, showShelf, showBoard, showInbox, back }
}

it('starts at an empty graph, creates a workspace from the shelf and reopens its own project', async () => {
  const { page, host, graph, shelf, capture, finish, showShelf } = await projectPage('shelf')
  const directory = join(host.workspaceCwd, 'Intake')
  await mkdir(directory)
  await page.goto(host.authenticatedUrl)
  await capture('UI4-1', graph.getByText('Select New workspace to get started'))
  await showShelf()
  await capture('UI1-1', shelf.getByText('No workspaces yet'))
  await page.locator('[data-pcs-workspace-header]').getByRole('button', { name: 'New workspace', exact: true }).press('Enter')
  const picker = page.getByRole('dialog', { name: 'Select Workspace Directory' })
  await picker.getByRole('button', { name: 'Edit path', exact: true }).click()
  const path = picker.getByRole('textbox', { name: 'Edit path', exact: true })
  await path.fill(directory)
  await path.press('Enter')
  await picker.getByRole('button', { name: 'Open', exact: true }).click()
  const root = graph.getByRole('button', { name: 'Workspace · Intake', exact: true })
  await root.waitFor()
  await showShelf()
  const open = shelf.getByRole('button', { name: 'Open workspace', exact: true })
  expect(await shelf.locator('[data-project-bookshelf]').getByRole('button').count()).toBe(1)
  await capture('UI1-4', open, [shelf.locator('p[title]')])
  await open.press('Enter')
  await root.waitFor()
  expect(host.ctx.workspaceRegistry.list()).toHaveLength(1)
  finish()
})

it('keeps project navigation available while waiting for the graph, board and inbox', async () => {
  const { page, host, graph, board, inbox, capture, finish, showBoard, showInbox, back } = await projectPage('loading')
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Intake')
  await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const gate = Promise.withResolvers<undefined>()
  const request = '**/api/workspace/projectGraph*'
  await page.route(request, async (route) => {
    await gate.promise
    await route.continue()
  })
  try {
    const reading = page.waitForRequest(request)
    await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' })
    await reading
    await showBoard()
    await capture('UI5-2', board.getByText('Loading tasks'))
    await back()
    await showInbox()
    await capture('UI7-2', inbox.getByText('Loading items that need attention'))
    await back()
    await capture('UI4-2', graph.getByText('Loading workspace graph'))
    await showBoard()
  } finally {
    gate.resolve(undefined)
    await page.unrouteAll({ behavior: 'wait' })
  }
  await capture('UI5-1', board.getByText('Create a plan in the main conversation to see its tasks here.'))
  await back()
  await showInbox()
  await capture('UI7-1', inbox.getByText('Nothing needs your attention right now'))
  await back()
  await graph.getByRole('button', { name: 'Workspace · Intake' }).waitFor()
  expect(host.ctx.workspaceRegistry.projects.listTasks(id)).toHaveLength(0)
  finish()
})

it('shows matching evidence on the graph, board, inbox and task details and restores keyboard focus', async () => {
  const { page, host, graph, board, inbox, capture, finish, showBoard, showInbox, back } = await projectPage('ready')
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Intake')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const actor = { actor: 'local-fixture', commandId: 'plan', correlationId: sessionId }
  await projects.plan(id, { goal: 'Check the inventory', constraints: ['Preserve both original files'], steps: [
    { title: 'Compare both inputs', acceptance: 'Check every batch' },
    { title: 'Prepare the report', acceptance: 'Cite the input rows' },
  ] }, 10, actor)
  const first = projects.listTasks(id)[0]!
  const run = await projects.startRun(id, first.id, { executor: sessionId }, actor)
  await projects.endRun(id, run.id, 'succeeded', actor, { seq: 18, tool: 'read', sha256: 'b'.repeat(64), sessionId })
  const blocked = await projects.createTask(id, { goalId: first.goalId, title: 'Choose the cutoff', acceptance: ['Name a date'] }, actor)
  await projects.transitionTask(id, blocked.id, { to: 'blocked', missing: ['Cutoff date'] }, actor)
  await page.goto(host.authenticatedUrl)
  const task = graph.getByRole('button', { name: /Compare both inputs.*To verify/u })
  await task.focus()
  await capture('UI4-4', task)
  expect(await graph.locator('[data-graph-node="evidence"]').count()).toBe(1)
  const tooltip = graph.getByRole('tooltip')
  expect(await tooltip.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
  const seat = page.locator('[data-composer-seat]:visible')
  const composer = await seat.boundingBox()
  if (!composer) throw new Error('Missing composer')
  const labels = await graph.locator('[data-graph-node] text').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().bottom))
  expect(Math.max(...labels)).toBeLessThan(composer.y)
  await page.keyboard.press('Escape')
  await tooltip.waitFor({ state: 'hidden' })
  await showBoard()
  const card = board.getByRole('button', { name: /Compare both inputs.*To verify/u })
  await capture('UI5-4', card)
  expect(await board.locator('[data-project-task]').count()).toBe(3)
  await card.press('Enter')
  const verified = page.getByRole('dialog', { name: 'Compare both inputs' })
  await verified.getByText('Check every batch', { exact: true }).waitFor()
  await capture('UI6-4', verified.getByRole('button', { name: /Conversation record #18/u }))
  await page.keyboard.press('Escape')
  await expect.poll(() => card.evaluate(element => element === document.activeElement)).toBe(true)
  await back()
  await showInbox()
  const item = inbox.getByRole('button', { name: /Choose the cutoff.*Cutoff date/u })
  await capture('UI7-4', item)
  await item.press('Enter')
  const details = page.getByRole('dialog', { name: 'Choose the cutoff' })
  await capture('UI6-1', details.getByText('No records', { exact: true }).first())
  expect(await details.getByText('Cutoff date', { exact: true }).isVisible()).toBe(true)
  await details.getByText('No evidence yet. Open the conversation to check what is missing.').waitFor()
  await details.getByRole('button', { name: 'Open main conversation', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await expect.poll(() => item.evaluate(element => element === document.activeElement)).toBe(true)
  await item.press('Enter')
  await details.getByRole('button', { name: 'Open main conversation', exact: true }).press('Enter')
  await task.waitFor()
  await page.locator('[data-composer-input][contenteditable="true"]:visible').first().waitFor()
  expect(projects.readProject(id)?.runs).toHaveLength(1)
  finish()
})

it.each(['error', 'unavailable', 'offline'] as const)('recovers project surfaces after %s without authorizing a write', async (failure) => {
  const { page, host, graph, board, inbox, capture, finish, showBoard, showInbox, back } = await projectPage(failure)
  const registry = host.ctx.workspaceRegistry
  const { id } = await registry.create(host.workspaceCwd, 'Intake')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const projects = registry.projects
  await projects.plan(id, { goal: 'Check the inventory', constraints: [], steps: [
    { title: 'Read the inventory', acceptance: 'Check each record' },
    { title: 'Record totals', acceptance: 'Check group totals' },
  ] }, 9, { actor: 'local-fixture', commandId: 'plan', correlationId: sessionId })
  await projects.routeRequest(id, { actor: 'host', commandId: 'choose', correlationId: sessionId, sessionId }, {
    title: 'Confirm the cutoff', kind: 'clarify', reason: 'Missing date',
    detail: { kind: 'clarify', reason: 'Missing date', checks: ['Compared inputs'], elapsedMs: 5,
      question: 'Which cutoff?', options: [] },
  })
  const before = projects.readProject(id)
  await page.goto(host.authenticatedUrl)
  const task = graph.getByRole('button', { name: /Read the inventory/u })
  await task.waitFor()
  const compose = page.locator('[data-composer-input][contenteditable="true"]').first()
  const draft = 'Check the cutoff before sending.'
  await writeComposerDraft(page, compose, draft)
  const get = registry.get.bind(registry)
  const read = projects.context.bind(projects)
  const workspace = vi.spyOn(registry, 'get')
  const context = vi.spyOn(projects, 'context')
  const state = failure === 'error' ? '3' : failure === 'unavailable' ? '5' : '6'
  const reason = failure === 'error' ? 'Showing the last loaded state. Retry to check for updates.'
    : failure === 'unavailable' ? 'This workspace is unavailable or your account does not have access.' : 'Connection lost'
  try {
    if (failure === 'error') context.mockImplementation((key) => {
      if (key === id) throw new Error('Fixture read interrupted')
      return read(key)
    })
    if (failure === 'unavailable') workspace.mockImplementation(key => key === id ? undefined : get(key))
    if (failure === 'offline') await page.context().setOffline(true)
    await capture('UI4-' + state, graph.getByText(reason, { exact: true }))
    expect(await page.locator('[data-composer-seat]:visible').count()).toBe(0)
    expect(await compose.evaluate(element => element === document.activeElement)).toBe(false)
    if (failure === 'unavailable') expect(await graph.getByRole('button', { name: /Workspace · Intake/u }).count()).toBe(0)
    else {
      expect(await task.getAttribute('aria-disabled')).toBe('true')
      await task.focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Space')
      const target = await task.locator('circle').first().boundingBox()
      if (!target) throw new Error('Expected a cached task')
      await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2)
      expect(await graph.locator('[data-graph-results][data-open]').count()).toBe(0)
    }
    await showBoard()
    await capture('UI5-' + state, board.getByText(reason, { exact: true }))
    expect(await board.locator('[data-project-task]').count()).toBe(failure === 'unavailable' ? 0 : 3)
    await back()
    await showInbox()
    await capture('UI7-' + state, inbox.getByText(reason, { exact: true }))
    expect(await inbox.getByRole('button', { name: /Approve|Answer|Resume/u }).count()).toBe(0)
  } finally {
    context.mockRestore()
    workspace.mockRestore()
    if (failure === 'offline') await page.context().setOffline(false)
  }
  const retry = inbox.getByRole('button', { name: 'Retry', exact: true })
  if (await retry.isVisible()) await retry.press('Enter')
  await inbox.getByRole('button', { name: 'Answer and continue', exact: true }).waitFor()
  await inbox.getByText('Which cutoff?', { exact: true }).waitFor()
  await back()
  await task.waitFor()
  expect(await task.getAttribute('aria-disabled')).toBeNull()
  await compose.waitFor()
  expect(await compose.textContent()).toBe(draft)
  await showBoard()
  await expect.poll(() => board.locator('[data-project-task]').count()).toBe(3)
  if (failure === 'unavailable') {
    const denial = vi.spyOn(projects, 'context').mockImplementation((key) => {
      if (key === id) throw new RemoteError('remote-access/denied', 'Fixture refusal',
        { action: 'workspace/projectGraph', reason: 'no-allow' })
      return read(key)
    })
    try {
      await board.getByText(reason, { exact: true }).waitFor()
      expect(await board.locator('[data-project-task]').count()).toBe(0)
    } finally {
      denial.mockRestore()
    }
    await expect.poll(() => board.locator('[data-project-task]').count(), { timeout: 5000 }).toBe(3)
  }
  expect(projects.readProject(id)?.tasks).toEqual(before?.tasks)
  expect(projects.readProject(id)?.operations).toEqual(before?.operations)
  expect(projects.readProject(id)?.runs).toEqual(before?.runs)
  finish(failure === 'offline' ? ['graph-read', 'ERR_INTERNET_DISCONNECTED'] : failure === 'error' ? ['graph-read'] : [])
})

/** Delay the first real list frame or end its subscription after the first snapshot, within this isolated page. */
async function observeWorkspaceList(page: Page, hold: boolean) {
  let count = 0
  let release: (() => void) | undefined
  let fail: ((refused: boolean) => void) | undefined
  await page.routeWebSocket('**/api/remote.mux', (client) => {
    const server = client.connectToServer()
    let first: string | undefined
    client.onMessage((message) => {
      if (typeof message === 'string') {
        const frame = JSON.parse(message) as { type: string; streamId: string; endpoint?: string }
        if (frame.type === 'open' && frame.endpoint === 'workspace/follow' && ++count === 1) first = frame.streamId
      }
      server.send(message)
    })
    server.onMessage((message) => {
      if (first !== undefined && typeof message === 'string') {
        const frame = JSON.parse(message) as { type: string; streamId: string; value?: { type?: string } }
        if (frame.streamId === first && frame.type === 'item' && frame.value?.type === 'baseline') {
          const streamId = first
          first = undefined
          if (hold) {
            release = () => { client.send(message) }
            return
          }
          fail = (refused) => {
            const error = refused
              ? { code: 'remote-access/denied', message: 'Fixture refusal', details: { action: 'workspace/follow', reason: 'no-allow' } }
              : { code: 'gateway/internal', message: 'Fixture interruption', details: {} }
            server.send(JSON.stringify({ type: 'cancel', streamId }))
            client.send(JSON.stringify({ type: 'error', streamId, error }))
          }
        }
      }
      client.send(message)
    })
  })
  return {
    count: () => count,
    release: () => {
      if (!release) throw new Error('Missing workspace list baseline')
      release()
    },
    fail: (refused: boolean) => {
      if (!fail) throw new Error('Missing live workspace list')
      fail(refused)
    },
  }
}

it('keeps the workspace shelf escapable while the first list is loading', async () => {
  const { page, host, graph, shelf, capture, finish, showShelf } = await projectPage('shelf-loading')
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Intake')
  await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const list = await observeWorkspaceList(page, true)
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' })
  await showShelf()
  await capture('UI1-2', shelf.getByText('Loading workspaces', { exact: true }))
  await page.locator('[data-pcs-workspace-header]').getByRole('button', { name: 'Back to workspace' }).press('Escape')
  await graph.getByText('Loading workspaces', { exact: true }).waitFor()
  await showShelf()
  expect(list.count()).toBe(1)
  list.release()
  await shelf.getByRole('button', { name: 'Open workspace' }).press('Enter')
  await graph.getByRole('button', { name: 'Workspace · Intake' }).waitFor()
  finish()
})

it.each(['error', 'denied'] as const)('opens one fresh workspace shelf after %s', async (failure) => {
  const { page, host, graph, shelf, capture, finish, showShelf } = await projectPage('shelf-' + failure)
  const registry = host.ctx.workspaceRegistry
  const { id } = await registry.create(host.workspaceCwd, 'Intake')
  await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const before = registry.list()
  const refused = failure === 'denied'
  const reason = refused ? 'You do not have access to the workspace list. Check your access and retry.'
    : 'Could not load the workspace list. Check the local connection and retry.'
  const list = await observeWorkspaceList(page, false)
  await page.goto(host.authenticatedUrl)
  await graph.getByRole('button', { name: 'Workspace · Intake' }).waitFor()
  await showShelf()
  const open = shelf.getByRole('button', { name: 'Open workspace' })
  await open.waitFor()
  list.fail(refused)
  const failed = shelf.getByText(reason, { exact: true })
  await capture(refused ? 'UI1-5' : 'UI1-3', failed, [shelf.locator('p[title]')])
  expect(await open.count()).toBe(0)
  expect(await shelf.locator('[data-project-bookshelf], p[title]').count()).toBe(0)
  expect(await page.locator('[data-pcs-workspace-header]').getByRole('button', { name: 'New workspace' }).isEnabled()).toBe(false)
  expect(await page.getByText(/Fixture refusal|Fixture interruption/u).count()).toBe(0)
  expect(list.count()).toBe(1)
  await shelf.getByRole('button', { name: 'Retry', exact: true }).press('Enter')
  await open.waitFor()
  expect(list.count()).toBe(2)
  expect(await shelf.evaluate(element => element.contains(document.activeElement))).toBe(true)
  await open.press('Enter')
  await graph.getByRole('button', { name: 'Workspace · Intake' }).waitFor()
  expect(registry.list()).toEqual(before)
  expect(registry.projects.listTasks(id)).toHaveLength(0)
  finish()
})

it('withholds the workspace shelf when offline and resumes with the current list', async () => {
  const { page, host, graph, shelf, capture, finish, showShelf } = await projectPage('shelf-offline')
  const registry = host.ctx.workspaceRegistry
  const { id } = await registry.create(host.workspaceCwd, 'Intake')
  await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  await page.goto(host.authenticatedUrl)
  await graph.getByRole('button', { name: 'Workspace · Intake' }).waitFor()
  await showShelf()
  const open = shelf.getByRole('button', { name: 'Open workspace' })
  await open.waitFor()
  try {
    await page.context().setOffline(true)
    await capture('UI1-6', shelf.getByText('Connection lost', { exact: true }), [shelf.locator('p[title]')])
    expect(await open.count()).toBe(0)
    expect(await page.locator('[data-pcs-workspace-header]').getByRole('button', { name: 'New workspace' }).isEnabled()).toBe(false)
    await shelf.getByRole('button', { name: 'Retry', exact: true }).press('Enter')
    await shelf.getByText('Connection lost', { exact: true }).waitFor()
  } finally {
    await page.context().setOffline(false)
  }
  await open.press('Enter')
  await graph.getByRole('button', { name: 'Workspace · Intake' }).waitFor()
  expect(registry.list()).toHaveLength(1)
  expect(registry.projects.listTasks(id)).toHaveLength(0)
  finish(['connection-retry', 'ERR_INTERNET_DISCONNECTED'])
})
