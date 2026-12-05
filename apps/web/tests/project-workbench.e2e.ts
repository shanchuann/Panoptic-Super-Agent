/** Keyless coverage of the workbench opt-in and shared composer. */
import { randomUUID } from 'node:crypto'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { launchWebScaffold, seedSession } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('keeps the standard project journey and follows the optional workbench projection', async () => {
  const anchor = fileURLToPath(new URL('./fixtures/plugins/fixture-workbench/package.json', import.meta.url))
  const host = await launchWebScaffold({ panoptic: true, extraInstallAnchors: [anchor] })
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Workbench example')
  await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const recording = await readFile(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url), 'utf8')
  const reviewer = await seedSession(host, recording, 'workbench-reviewer-session', 'standard')
  await workspace.attachSession(reviewer)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  const evidence = process.env.PCS_WORKBENCH_EVIDENCE_PATH
  if (evidence !== undefined) await mkdir(evidence, { recursive: true })
  const capture = async (name: string) => {
    if (evidence !== undefined) await page.screenshot({ animations: 'disabled', path: join(evidence, name + '.png') })
  }
  await page.goto(host.authenticatedUrl)
  const graph = page.getByRole('main', { name: 'Graph', exact: true })
  await graph.waitFor()
  const launcher = page.getByRole('button', { name: 'Workbench', exact: true })
  expect(await launcher.count()).toBe(0)
  const composer = page.locator('[data-composer-input][contenteditable="true"]')
  await composer.waitFor()
  expect(await composer.count()).toBe(1)

  const entryId = await host.ctx.loader.create({ name: '@fixture/workbench' })
  const sidebar = page.locator('[data-project-sidebar]')
  const entries = sidebar.getByRole('button', { name: /^Inbox,/ })
    .or(launcher).or(sidebar.getByRole('button', { name: 'Board', exact: true }))
  await launcher.waitFor()
  expect(await entries.evaluateAll(buttons => buttons.map(entry => entry.getAttribute('aria-label'))))
    .toEqual([expect.stringMatching(/^Inbox,/), 'Workbench', 'Board'])
  await launcher.press('Enter')
  const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
  await workbench.getByText(/No team activity yet/).waitFor()
  expect(await launcher.getAttribute('aria-current')).toBe('page')
  expect(await composer.count()).toBe(1)
  const header = page.locator('[data-pcs-workspace-header]')
  await header.getByRole('button', { name: 'Workspace history', exact: true }).click()
  const history = page.getByRole('main', { name: 'Timeline', exact: true })
  await history.waitFor()
  await header.getByRole('button', { name: 'Back to the workbench', exact: true }).click()
  await workbench.waitFor()

  const fixture = await page.evaluate((session) => {
    const at = Date.now()
    const kinds = ['message', 'task', 'member', 'approval', 'artifact', 'recovery']
    const projection = {
      members: [{ id: 'reviewer', name: 'Reviewer', phase: 'idle', session }],
      tasks: [{
        id: 'review', title: 'Review the notes', status: 'blocked', blockedBy: [], writeScopes: ['release.md'],
        description: 'Review the work before release. '.repeat(35),
      }],
      teamEvents: Array.from({ length: 201 }, (_, seq) => ({
        id: String(seq), at, recordedAt: seq, seq, kind: seq === 200 ? 'message' : kinds[seq % kinds.length],
        title: 'Collaboration event ' + String(seq),
        ...(seq === 200 ? { reference: { kind: 'session', session, seq: 3 } } : {}),
      })),
      projectEvents: [],
    }
    document.dispatchEvent(new CustomEvent('fixture-workbench-read', { detail: { status: 'ready', projection } }))
    return projection
  }, reviewer)
  const feed = workbench.getByRole('region', { name: 'Collaboration feed', exact: true })
  await feed.getByText('Collaboration event 200', { exact: true }).waitFor({ timeout: 1000 })
  expect(await feed.locator('ol > li').count()).toBe(200)
  expect(await feed.getByText('Collaboration event 0', { exact: true }).count()).toBe(0)
  const task = workbench.getByRole('button', { name: 'Review the notes', exact: true })
  const tasks = workbench.getByRole('region', { name: 'Team tasks', exact: true })
  await tasks.getByText('Blocked', { exact: true }).waitFor({ timeout: 1000 })
  await page.setViewportSize({ width: 860, height: 320 })
  await task.press('Enter')
  const details = page.getByRole('dialog', { name: 'Review the notes', exact: true })
  const body = details.getByRole('region', { name: 'Review the notes', exact: true })
  const close = details.getByRole('button', { name: 'Close', exact: true })
  const closeBox = await close.boundingBox()
  expect(closeBox?.y).toBeGreaterThanOrEqual(0)
  expect(closeBox === null ? Infinity : closeBox.y + closeBox.height).toBeLessThanOrEqual(320)
  expect((await details.boundingBox())?.width).toBe(640)
  await expect.poll(() => body.getAttribute('tabindex')).toBe('0')
  await page.keyboard.press('Tab')
  expect(await body.evaluate(element => element.ownerDocument.activeElement === element)).toBe(true)
  await page.keyboard.press('PageDown')
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await body.getByText('release.md', { exact: true }).waitFor()
  expect(await close.boundingBox()).toEqual(closeBox)
  await capture('workbench-details-860x320')
  await page.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  await expect.poll(() => task.evaluate(element => element.ownerDocument.activeElement === element)).toBe(true)
  await page.setViewportSize({ width: 1680, height: 900 })
  await feed.getByRole('button', { name: 'Collaboration event 200', exact: true }).press('Enter')
  const transcript = page.locator('[data-project-history]:visible')
  await transcript.getByText(/Use the read tool twice in one assistant message/).waitFor()
  await capture('workbench-reviewer')
  await header.getByRole('button', { name: 'Back to the workbench', exact: true }).click()
  await workbench.waitFor()
  await transcript.waitFor({ state: 'hidden' })
  await workbench.getByRole('button', { name: 'Reviewer', exact: true }).press('Enter')
  await transcript.getByText('DONE', { exact: true }).waitFor()
  await header.getByRole('button', { name: 'Back to the workbench', exact: true }).click()
  await workbench.waitFor()
  await page.evaluate((projection) => {
    const tasks = projection.tasks.map(row => ({ ...row, status: 'completed' }))
    document.dispatchEvent(new CustomEvent('fixture-workbench-read', { detail: { status: 'ready', projection: { ...projection, tasks } } }))
  }, fixture)
  await tasks.getByText('Complete', { exact: true }).waitFor({ timeout: 1000 })
  await capture('workbench-1680')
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
  await capture('workbench-680')
  host.ctx.loader.remove(entryId)
  await launcher.waitFor({ state: 'detached' })
  await graph.waitFor()
  expect(await composer.count()).toBe(1)
})

const teamProfile = '../../../packages/experimental/agent-team-profile/'
const workbenchOptions = {
  panoptic: true,
  extraOverlayPath: [
    fileURLToPath(new URL(teamProfile + 'cordis.patch.yml', import.meta.url)),
    fileURLToPath(new URL('../../../packages/bundle/web-app/workbench.patch.yml', import.meta.url)),
  ],
  extraInstallAnchors: [fileURLToPath(new URL(teamProfile + 'package.json', import.meta.url))],
}

it('shows a project task from the enabled Host team projection', async () => {
  const host = await launchWebScaffold(workbenchOptions)
  onTestFinished(() => host.close())
  const provider = 'workbench-member-fixture'
  const adapter = new MockAdapter([
    toolCallResponse('member-plan', 'project_plan', { goal: 'Replace owner plan', constraints: [], steps: [
      { title: 'Start', acceptance: 'First' }, { title: 'Finish', acceptance: 'Second' },
    ] }),
    'hang',
    toolCallResponse('close-parent', 'project_task', { action: 'cancel', revision: 1, step: 0, force_children: true }),
    textResponse('The parent task and its child are closed.'),
  ])
  host.ctx.effect(() => host.ctx.llm.registerAdapter([provider], adapter))
  await host.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Project collaboration')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const lead = host.ctx.agents.get(sessionId)
  if (lead === undefined) throw new Error('The project conversation did not start its Lead.')
  const { projects } = host.ctx.workspaceRegistry
  await projects.plan(workspace.id, {
    goal: 'Review the project ledger', constraints: [], steps: [
      { title: 'Review the ledger', acceptance: 'Record three findings' },
      { title: 'Publish the review', acceptance: 'Include a reference to each finding' },
    ],
  }, 1, { commandId: 'workbench-test-plan', actor: sessionId, correlationId: sessionId })
  const parent = projects.listTasks(workspace.id)[0]
  if (parent === undefined) throw new Error('The plan has no project task.')

  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1260)
  await page.goto(host.authenticatedUrl)
  await page.getByRole('button', { name: 'Workbench', exact: true }).click()
  const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
  await workbench.waitFor()
  const created = await host.ctx.agentTeams.createTask(lead, {
    subject: 'Check the audit entries', description: 'Record the command attribution.', parentTaskId: parent.id,
  })
  const tasks = workbench.getByRole('region', { name: 'Team tasks', exact: true })
  const feed = workbench.getByRole('region', { name: 'Collaboration feed', exact: true })
  await tasks.getByRole('button', { name: 'Check the audit entries', exact: true }).waitFor({ timeout: 1000 })
  await feed.getByText('Check the audit entries', { exact: true }).waitFor({ timeout: 1000 })
  expect(projects.listTasks(workspace.id)).toContainEqual(expect.objectContaining({
    teamTask: { id: created.id, parentTaskId: parent.id },
  }))
  const { member } = await host.ctx.agentTeams.spawnTeammate(lead, {
    name: 'reviewer', description: 'Review the project ledger', prompt: [{ type: 'text', text: 'Wait for assignment.' }],
    context: 'fresh', provider: 'spawn', signal: new AbortController().signal,
  })
  const members = workbench.getByRole('region', { name: 'Members', exact: true })
  await members.getByRole('button', { name: 'reviewer', exact: true }).waitFor({ timeout: 1000 })
  await expect.poll(() => projects.readProject(workspace.id)?.audit.find(entry => entry.reason === 'member-authority-denied'))
    .toMatchObject({ target: 'project_plan', teamActor: { sessionId: member.id, teamId: lead.id, role: 'member' } })
  await host.ctx.agentTeams.updateTask(lead, {
    taskId: created.id, expectedRevision: created.revision, action: 'reassign', owner: member.name,
  })
  const child = projects.listTasks(workspace.id).find(task => task.teamTask?.id === created.id)
  await tasks.getByText('In progress · reviewer', { exact: true }).waitFor({ timeout: 1000 })
  expect(projects.readProject(workspace.id)?.runs).toMatchObject([{ id: child?.runId, executor: member.id, status: 'running' }])
  const childTask = tasks.getByRole('button', { name: 'Check the audit entries', exact: true })
  await childTask.click()
  const dialog = page.getByRole('dialog', { name: 'Check the audit entries' })
  await dialog.getByText('Execution ledger', { exact: true }).waitFor()
  expect(host.ctx.sessionController.workbenchRecords(workspace.id, new AbortController().signal)?.events)
    .toContainEqual(expect.objectContaining({ action: 'run.created', detail: 'running', taskId: child?.id }))
  await expect.poll(() => dialog.innerText(), { timeout: 5_000 }).toContain('run.created · running')
  await dialog.getByText(/Executor reviewer/).waitFor()
  const evidence = process.env.PCS_WORKBENCH_EVIDENCE_PATH
  if (evidence !== undefined) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ animations: 'disabled', path: join(evidence, 'workbench-host.png') })
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  host.ctx.effect(() => host.ctx.on('approval/request', (request, next) => request.agent.id === lead.id
    && request.toolName === 'project_task' ? Promise.resolve('allowed-once' as const) : next(), { prepend: true }))
  await host.ctx.sessionController.prompt({
    sessionId, requestId: randomUUID() as SessionRequestId, mode: 'queue',
    content: [{ type: 'text', text: 'Cancel the task and its child.' }],
  }, new AbortController().signal)
  await expect.poll(() => projects.listTasks(workspace.id).find(task => task.id === parent.id)?.status).toBe('cancelled')
  expect(lead.session.snapshotEvents()).toContainEqual(expect.objectContaining({
    type: 'approval/decided', data: expect.objectContaining({ outcome: 'allowed-once' }),
  }))
  expect(host.ctx.agents.get(member.id)).toBeUndefined()
  expect(projects.readProject(workspace.id)?.runs).toMatchObject([{ id: child?.runId, status: 'cancelled', reason: 'cancelled' }])
  expect(projects.listTasks(workspace.id).find(task => task.id === child?.id)?.teamTask?.closeReason).toBe('cancelled')
  expect(host.ctx.jobs.list(member.id).filter(job => job.status === 'running' || job.status === 'stopping')).toEqual([])
  await tasks.getByText('Cancelled · reviewer', { exact: true }).waitFor()
  await feed.getByText('team-task.closed', { exact: true }).waitFor()
})

it('records a member write under the assigned Run and reconciles the Run after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pcs-team-recovery-'))
  const world = { workspaceCwd: join(root, 'workspace'), persistenceRoot: join(root, 'sessions') }
  let host: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  const controller = new AbortController()
  const provider = 'workbench-recovery-fixture'
  const adapter = new MockAdapter([
    textResponse('Ready for an assignment.'),
    toolCallResponse('outside-write', 'write', { file_path: join(root, 'outside.txt'), content: 'blocked' }),
    toolCallResponse('own-write', 'write', { file_path: 'review.txt', content: 'reviewed ledger\n' }),
    toolCallResponse('record-review', 'project_artifact', { path: 'review.txt' }),
    'hang',
  ])
  try {
    await mkdir(world.workspaceCwd)
    await mkdir(world.persistenceRoot)
    host = await launchWebScaffold({ ...workbenchOptions, world })
    const first = host
    first.ctx.effect(() => first.ctx.llm.registerAdapter([provider], adapter))
    await first.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
    const workspace = await first.ctx.workspaceRegistry.create(world.workspaceCwd, 'Recover team review')
    const { sessionId } = await first.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    const lead = first.ctx.agents.get(sessionId)
    if (lead === undefined) throw new Error('The project conversation did not start its Lead.')
    const leadReplies = new MockAdapter([textResponse('I will wait for the review.')])
    const memberStream = adapter.stream.bind(adapter)
    vi.spyOn(adapter, 'stream').mockImplementation(options => options.sessionId === lead.id
      ? leadReplies.stream(options) : memberStream(options))
    const { projects } = first.ctx.workspaceRegistry
    await projects.plan(workspace.id, {
      goal: 'Record the review', constraints: [], steps: [
        { title: 'Review the ledger', acceptance: 'Save the review file' },
        { title: 'Publish the review', acceptance: 'Include a source reference' },
      ],
    }, 1, { commandId: 'workbench-recovery-plan', actor: sessionId, correlationId: sessionId })
    const parent = projects.listTasks(workspace.id)[0]
    if (parent === undefined) throw new Error('The plan has no parent task.')
    const task = await first.ctx.agentTeams.createTask(lead, {
      subject: 'Save the ledger review', description: 'Write review.txt in the project.', parentTaskId: parent.id,
    })
    const initial = first.whenTurnSettled()
    const { member } = await first.ctx.agentTeams.spawnTeammate(lead, {
      name: 'reviewer', description: 'Review the project ledger', prompt: [{ type: 'text', text: 'Wait for assignment.' }],
      context: 'fresh', provider: 'spawn', signal: controller.signal,
    })
    expect(await initial).toBe(member.id)
    await first.ctx.agentTeams.updateTask(lead, {
      taskId: task.id, action: 'reassign', expectedRevision: task.revision, owner: member.name,
    })
    const ownerAnswer = Promise.withResolvers<'allowed-once'>()
    const ownerRequest = vi.fn()
    first.ctx.effect(() => first.ctx.on('approval/request', (request, next) => {
      if (request.agent.id !== member.id) return next()
      ownerRequest(request.callId)
      return ownerAnswer.promise
    }, { prepend: true }))
    await first.ctx.agentTeams.sendMessage(lead, {
      target: member.name, content: [{ type: 'text', text: 'Write the approved review.' }], signal: controller.signal,
    })
    await expect.poll(() => ownerRequest.mock.calls).toEqual([['own-write']])
    await expect(readFile(join(world.workspaceCwd, 'review.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(projects.readProject(workspace.id)?.operations).toEqual([])
    ownerAnswer.resolve('allowed-once')
    await expect.poll(() => adapter.requests.filter(request => request.sessionId === member.id).length, { timeout: 10_000 }).toBe(5)
    {
      using afterWrite = await first.ctx.sessionQuery.observeSession(member.id)
      expect(afterWrite.events.filter(event => event.type === 'approval/policy').map(event => event.data))
        .toEqual([{ policy: 'never', source: 'delegation' }])
      expect(afterWrite.events.filter(event => event.type === 'approval/asked').map(event => event.data.callId))
        .toEqual(['own-write'])
    }
    await expect.poll(() => projects.readProject(workspace.id)?.operations).toMatchObject([
      { state: 'committed', tool: 'write', approver: 'local-owner', authorization: expect.any(String),
        teamActor: { sessionId: member.id, teamId: lead.id, role: 'member' }, runId: expect.any(String) },
    ])
    await expect.poll(() => projects.readProject(workspace.id)?.artifacts.map(artifact => artifact.path)).toEqual(['review.txt'])
    expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({ reason: 'member-write-outside-workspace' }))
    await expect(readFile(join(root, 'outside.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(world.workspaceCwd, 'review.txt'), 'utf8')).toBe('reviewed ledger\n')
    const settled = first.whenTurnSettled()
    const liveMember = first.ctx.agents.get(member.id)
    if (liveMember === undefined) throw new Error('The fixture member has no active turn to interrupt.')
    liveMember.cancel({ kind: 'disposed' })
    expect(await settled).toBe(member.id)
    await first.close()
    host = undefined

    const restarted = await launchWebScaffold({ ...workbenchOptions, world, harnessHome: join(root, 'restarted-home') })
    host = restarted
    const reopened = await restarted.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    expect(reopened.sessionId).toBe(sessionId)
    expect(restarted.ctx.workspaceRegistry.projects.readProject(workspace.id)).toMatchObject({
      runs: [{ sessionId: member.id, status: 'failed', reason: 'interrupted' }],
      operations: [{ state: 'committed', teamActor: { sessionId: member.id } }],
      artifacts: [{ path: 'review.txt' }],
    })
    expect(restarted.ctx.jobs.list(member.id).filter(job => job.status === 'running' || job.status === 'stopping')).toEqual([])
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser, 1260)
      await page.goto(restarted.authenticatedUrl)
      await page.getByRole('button', { name: 'Workbench', exact: true }).click()
      const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
      await workbench.getByText('interrupted', { exact: true }).waitFor()
      await workbench.getByRole('region', { name: 'Team tasks' }).getByRole('button', { name: 'Save the ledger review' }).click()
      await page.getByRole('dialog').getByText('review.txt', { exact: true }).waitFor()
    } finally {
      await browser.close()
    }
  } finally {
    controller.abort()
    try {
      await host?.close()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}, 90_000)
