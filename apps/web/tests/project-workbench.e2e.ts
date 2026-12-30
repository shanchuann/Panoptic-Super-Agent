/** Keyless coverage of the workbench opt-in and shared composer. */
import { randomUUID } from 'node:crypto'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { errorChain, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { chromium, type Locator } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { launchWebScaffold, seedSession } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

async function chooseOption(area: Locator, label: string, value: string): Promise<void> {
  await area.getByRole('combobox', { name: label, exact: true }).click()
  await area.getByRole('option', { name: value, exact: true }).click()
}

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
  await workbench.getByRole('heading', { name: 'Team chat', exact: true }).waitFor()
  await workbench.getByRole('tab', { name: 'Agent details', exact: true }).click()
  await workbench.getByRole('heading', { name: 'Conversation with Lead', exact: true }).waitFor()
  await workbench.getByRole('tab', { name: 'Team chat', exact: true }).click()
  await workbench.getByText('You', { exact: true }).waitFor()
  await capture('workbench-conversation')
  await page.locator('[data-sidebar-collapsed]').waitFor()
  expect(await sidebar.evaluate(element => element.closest('[inert]') !== null)).toBe(true)
  await page.locator('[data-pcs-workspace-header]').getByRole('button', { name: 'Exit', exact: true }).waitFor()
  expect(await composer.count()).toBe(1)
  const header = page.locator('[data-pcs-workspace-header]')
  await header.getByRole('heading', { name: 'Workbench', exact: true }).waitFor()
  await expect.poll(() => header.evaluate((element) => {
    const actions = Array.from(element.querySelectorAll('[data-pcs-project-leading] button, [data-pcs-project-trailing] button, [data-sidebar-right-expand]'))
    const centers = actions.map((button) => {
      const box = button.getBoundingClientRect()
      return box.top + box.height / 2
    })
    return actions.length === 3 && Math.max(...centers) - Math.min(...centers) <= 1
  })).toBe(true)
  await header.getByRole('button', { name: 'Workspace history', exact: true }).click()
  const history = page.getByRole('main', { name: 'Timeline', exact: true })
  await history.waitFor()
  expect(await composer.isVisible()).toBe(false)
  await header.getByRole('button', { name: 'Back to the workbench', exact: true }).click()
  await workbench.waitFor()
  await page.locator('[data-sidebar-collapsed]').waitFor()
  await page.locator('[data-pcs-workspace-header]').getByRole('button', { name: 'Exit', exact: true }).press('Enter')
  await page.locator('[data-sidebar-collapsed]').waitFor({ state: 'detached' })
  await launcher.press('Enter')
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
  await workbench.getByRole('tab', { name: 'Tasks and activity', exact: true }).click()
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
  expect(await transcript.getByRole('button', { name: 'Branch into a new conversation' }).count()).toBe(0)
  await workbench.getByRole('button', { name: 'Lead', exact: true }).click()
  await workbench.getByRole('heading', { name: 'Conversation with Lead', exact: true }).waitFor()
  await transcript.waitFor({ state: 'hidden' })
  await workbench.getByRole('button', { name: 'Reviewer', exact: true }).press('Enter')
  await transcript.getByText('DONE', { exact: true }).waitFor()
  await workbench.getByRole('tab', { name: 'Tasks and activity', exact: true }).click()
  await feed.waitFor()
  await page.evaluate((projection) => {
    const tasks = projection.tasks.map(row => ({ ...row, status: 'completed' }))
    document.dispatchEvent(new CustomEvent('fixture-workbench-read', { detail: { status: 'ready', projection: { ...projection, tasks } } }))
  }, fixture)
  await tasks.getByText('Complete', { exact: true }).waitFor({ timeout: 1000 })
  await capture('workbench-1680')
  await page.setViewportSize({ width: 680, height: 900 })
  await workbench.getByRole('button', { name: /^Members ·/ }).click()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(680)
  const members = workbench.getByRole('region', { name: 'Members', exact: true })
  const memberList = await members.boundingBox()
  const feedList = await feed.boundingBox()
  expect(memberList).not.toBeNull()
  expect(feedList?.x).toBe(memberList?.x)
  expect(feedList?.y).toBeGreaterThan(memberList?.y ?? Infinity)
  await chooseOption(feed, 'Members', 'Reviewer')
  await feed.getByText('No matching events', { exact: true }).waitFor()
  await capture('workbench-680')
  await page.setViewportSize({ width: 390, height: 844 })
  await workbench.getByRole('tab', { name: 'Team chat' }).click()
  await workbench.getByRole('heading', { name: 'Team chat' }).waitFor()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await capture('workbench-390')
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

it('loads the roster on entry, reveals the room once and expands the sidebar on exit', async () => {
  const host = await launchWebScaffold(workbenchOptions)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, '产品发布')
  await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const records = vi.spyOn(host.ctx.sessionController, 'workbenchRecords')
  const agents = vi.spyOn(host.ctx.workspaceRegistry, 'roomAgents')
  const folder = join(host.harnessHome, 'peers')
  await mkdir(folder, { recursive: true })
  const registration = join(folder, 'mcp.json')
  const tool = { id: 'mcp-reference', name: '资料助手', url: 'http://127.0.0.1:8131/query', tool: 'search', argument: 'text' }
  await writeFile(registration, JSON.stringify([tool]))
  onTestFinished(() => { records.mockRestore(); agents.mockRestore() })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 960 }, reducedMotion: 'no-preference' })
  page.setDefaultTimeout(15_000)
  const capture = async (name: string) => {
    const evidence = process.env.PCS_ROOM_EVIDENCE
    if (!evidence) return
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ path: join(evidence, name + '.png') })
  }
  await page.addInitScript(() => {
    document.addEventListener('animationstart', (event) => {
      const target = event.target
      if (!(target instanceof Element) || !target.matches('[data-room-entry] span:first-child')) return
      const entry = target.closest('[data-room-entry]')!
      const root = document.documentElement
      root.dataset.roomReveals = String(Number(root.dataset.roomReveals ?? '0') + 1)
      if (root.dataset.roomReveals !== '1') return
      for (const effect of entry.getAnimations({ subtree: true })) {
        effect.pause()
        effect.currentTime = 320
      }
    })
  })
  await page.goto(host.authenticatedUrl)
  const open = page.getByRole('button', { name: '协作工作台', exact: true })
  const exit = page.getByRole('button', { name: '退出', exact: true })
  const folded = page.locator('[data-pcs-frame][data-sidebar-collapsed]')
  const entry = page.locator('[data-room-entry]')
  const room = page.getByRole('main', { name: '协作工作台', exact: true })
  const chat = room.getByRole('tab', { name: '团队群聊' })
  await open.waitFor()
  await page.getByRole('main').first().waitFor()
  expect(records).not.toHaveBeenCalled()
  expect(agents).not.toHaveBeenCalled()
  await open.press('Enter')
  await folded.waitFor()
  await entry.getByText('协作室', { exact: true }).waitFor()
  await expect.poll(() => records.mock.calls.length).toBeGreaterThan(0)
  await page.locator('html[data-room-reveals="1"]').waitFor()
  expect(await entry.locator('span').first().evaluate(el => getComputedStyle(el).filter)).toMatch(/blur/)
  expect(await page.locator('[data-pcs-prompt]').first().isVisible()).toBe(false)
  const navigation = page.locator('[data-pcs-nav-host]')
  expect(await navigation.isVisible()).toBe(false)
  expect(await exit.isEnabled()).toBe(true)
  await capture('room-reveal-zh')
  await entry.evaluate((el) => { for (const effect of el.getAnimations({ subtree: true })) effect.play() })
  await chat.waitFor()
  await page.locator('[data-pcs-prompt]').first().waitFor()
  await exit.waitFor()
  await navigation.waitFor()
  await room.getByText('资料助手', { exact: true }).waitFor()
  await room.getByText('本机已登记', { exact: true }).waitFor()
  expect(agents).toHaveBeenCalledExactlyOnceWith(workspace.id, expect.anything())
  await capture('room-zh')
  await room.getByRole('tab', { name: '任务与记录' }).click()
  await page.getByRole('button', { name: '工作区历史', exact: true }).click()
  await page.getByRole('button', { name: '返回协作工作台', exact: true }).click()
  await chat.click()
  await folded.waitFor()
  expect(await entry.count()).toBe(0)
  await expect.poll(() => records.mock.calls.length).toBeGreaterThan(1)
  expect(agents).toHaveBeenCalledTimes(1)
  await page.setViewportSize({ width: 390, height: 844 })
  await exit.press('Enter')
  await open.waitFor()
  await folded.waitFor({ state: 'detached' })
  const afterExit = records.mock.calls.length
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1366, height: 900 })
  await open.waitFor()
  expect(records.mock.calls.length).toBe(afterExit)
  await writeFile(registration, 'broken')
  await open.click()
  await chat.waitFor()
  const retry = room.getByRole('button', { name: '重试', exact: true })
  await retry.waitFor()
  expect(agents).toHaveBeenCalledTimes(2)
  expect(await room.getByText('资料助手', { exact: true }).count()).toBe(0)
  await writeFile(registration, JSON.stringify([{ ...tool, name: '索引助手' }]))
  await retry.click()
  await room.getByText('索引助手', { exact: true }).waitFor()
  expect(agents).toHaveBeenCalledTimes(3)
  await folded.waitFor()
  expect(await page.locator('html').getAttribute('data-room-reveals')).toBe('1')
  await exit.click()
  await open.waitFor()
  await capture('room-exit-zh')
}, 90_000)

it('discards a delayed roster when the owner promptly exits and reopens the room', async () => {
  const host = await launchWebScaffold(workbenchOptions)
  onTestFinished(() => host.close())
  const registry = host.ctx.workspaceRegistry
  const workspace = await registry.create(host.workspaceCwd, '交接记录')
  await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const folder = join(host.harnessHome, 'peers')
  await mkdir(folder, { recursive: true })
  const register = (name: string) => writeFile(join(folder, 'mcp.json'), JSON.stringify([{
    id: 'mcp-reference', name, url: 'http://127.0.0.1:8131/query', tool: 'search', argument: 'text',
  }]))
  await register('上次登记')
  const read = registry.roomAgents.bind(registry)
  const release = Promise.withResolvers<undefined>()
  let pending: AbortSignal | undefined
  const records = vi.spyOn(host.ctx.sessionController, 'workbenchRecords')
  const agents = vi.spyOn(registry, 'roomAgents').mockImplementationOnce(async (id, signal) => {
    const roster = await read(id, signal)
    pending = signal
    await release.promise
    return roster
  })
  onTestFinished(async () => {
    release.resolve(undefined)
    await Promise.allSettled(agents.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []))
    agents.mockRestore()
    records.mockRestore()
  })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1024, height: 860 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(12_000)
  const issues: string[] = []
  page.on('pageerror', error => issues.push(error.message))
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) issues.push(message.text()) })
  await page.goto(host.authenticatedUrl)
  const open = page.getByRole('button', { name: '协作工作台', exact: true })
  const exit = page.getByRole('button', { name: '退出', exact: true })
  const folded = page.locator('[data-pcs-frame][data-sidebar-collapsed]')
  await open.waitFor()
  expect(agents).not.toHaveBeenCalled()
  await open.press('Enter')
  await folded.waitFor()
  await expect.poll(() => pending?.aborted).toBe(false)
  await exit.press('Enter')
  await open.waitFor()
  await folded.waitFor({ state: 'detached' })
  await expect.poll(() => pending?.aborted).toBe(true)
  await register('本次登记')
  await open.press('Enter')
  const active = page.getByText('本次登记', { exact: true })
  await active.waitFor()
  await folded.waitFor()
  const count = records.mock.calls.length
  release.resolve(undefined)
  await expect(agents.mock.results[0]?.value).resolves.toMatchObject([{ name: '上次登记' }])
  await expect.poll(() => records.mock.calls.length, { timeout: 8_000 }).toBeGreaterThan(count)
  expect(agents).toHaveBeenCalledTimes(2)
  expect(await active.isVisible()).toBe(true)
  expect(await page.getByText('上次登记', { exact: true }).count()).toBe(0)
  const evidence = process.env.PCS_ROOM_EVIDENCE
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ path: join(evidence, 'room-reopened-zh-1024.png') })
  }
  await exit.press('Enter')
  await open.waitFor()
  await folded.waitFor({ state: 'detached' })
  expect(issues).toEqual([])
}, 60_000)

it('keeps room replies, mentions, filters and local membership separate from project delivery', async () => {
  const host = await launchWebScaffold({ ...workbenchOptions, extraOverlayPath: [...workbenchOptions.extraOverlayPath,
    fileURLToPath(new URL('../../../packages/bundle/web-app/pcs-team.patch.yml', import.meta.url)),
  ] })
  onTestFinished(() => host.close())
  const provider = 'room-controls'
  const adapter = new MockAdapter(Array.from({ length: 12 }, () => textResponse('Ready for the next assignment.')))
  host.ctx.effect(() => host.ctx.llm.registerAdapter([provider], adapter))
  await host.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Release notes')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const { projects } = host.ctx.workspaceRegistry
  const view = () => projects.roomView(workspace.id)
  const lead = host.ctx.agents.get(sessionId)
  if (!lead) throw new Error('Missing room Lead')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1000)
  const errors: string[] = []
  page.on('pageerror', (error) => { errors.push(error.message) })
  page.setDefaultTimeout(12_000)
  const evidence = process.env.PCS_ROOM_EVIDENCE
  const capture = async (name: string) => {
    if (!evidence) return
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
  }
  await page.goto(host.authenticatedUrl)
  const open = page.getByRole('button', { name: 'Workbench', exact: true })
  await open.click()
  const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
  const chat = workbench.getByRole('region', { name: 'Team chat', exact: true })
  const invite = workbench.getByRole('button', { name: 'Invite locally', exact: true })
  await invite.press('Enter')
  const form = page.getByRole('dialog', { name: 'Invite locally' })
  await form.getByRole('button', { name: 'Writer', exact: true }).click()
  await form.getByRole('button', { name: 'Invite locally' }).click()
  await form.waitFor({ state: 'hidden' })
  const position = view().invites[0]!.position
  expect(host.ctx.agentTeams.listMembers(lead)).toHaveLength(1)
  await workbench.getByRole('button', { name: 'Accept invitation' }).press('Enter')
  const writer = () => host.ctx.agentTeams.listMembers(lead).find(row => row.name === 'writer')
  await expect.poll(() => writer()?.status, { timeout: 12_000 }).toBe('inactive')
  const memberId = writer()!.id
  expect(projects.teamPermission(workspace.id, memberId)).toBe('workspace-write')
  const command = (value: Parameters<typeof host.ctx.workspaceController.teamCommand>[0]['command']) =>
    host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command: value }, AbortSignal.timeout(10_000))
  await expect(command({ kind: 'accept-invite', leadId: sessionId, position })).resolves.toMatchObject({ kind: 'rejected' })
  await expect(command({ kind: 'reply-message', leadId: memberId, seq: 1, text: 'Foreign' })).resolves.toMatchObject({ kind: 'rejected' })
  await expect(command({ kind: 'reply-message', leadId: sessionId, seq: 99999, text: 'Invisible' })).resolves.toMatchObject({ kind: 'rejected' })
  await expect(command({ kind: 'read-room', leadId: sessionId, seq: 99999 })).resolves.toMatchObject({ kind: 'rejected' })
  const root = 'Chapter 2 covers local backups.'
  await host.ctx.agentTeams.sendMessage(lead, {
    target: 'writer', content: [{ type: 'text', text: root }], signal: AbortSignal.timeout(10_000),
  })
  await expect.poll(() => writer()?.status).toBe('inactive')
  const message = chat.locator('[data-room-message]').filter({ hasText: root })
  await message.waitFor()
  const seq = Number(await message.getAttribute('data-room-message'))
  const tasks = projects.listTasks(workspace.id)
  const reply = message.getByRole('button', { name: 'Reply', exact: true })
  await reply.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Thread', exact: true })
  const note = 'Mention recovery in the last paragraph.'
  const replyBox = dialog.getByRole('textbox', { name: 'Reply' })
  await replyBox.fill(note)
  await expect.poll(() => replyBox.evaluate((element) => {
    const field = element.parentElement!.getBoundingClientRect()
    const box = element.getBoundingClientRect()
    return box.top >= field.top && box.bottom <= field.bottom
  })).toBe(true)
  const mentionPicker = dialog.getByRole('combobox', { name: 'Mention a member', exact: true })
  await mentionPicker.press('ArrowDown')
  const memberOptions = dialog.getByRole('listbox', { name: 'Mention a member', exact: true })
  await expect.poll(() => mentionPicker.getAttribute('aria-expanded')).toBe('true')
  expect(await dialog.getByRole('listbox').ariaSnapshot()).toContain('listbox "Mention a member"')
  await memberOptions.waitFor()
  expect(await memberOptions.getAttribute('data-menu-material')).toBe('translucent')
  await expect.poll(() => memberOptions.evaluate(list => list.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await memberOptions.waitFor({ state: 'hidden' })
  expect(await mentionPicker.evaluate(element => element === document.activeElement)).toBe(true)
  expect(await replyBox.inputValue()).toBe(note)
  await chooseOption(dialog, 'Mention a member', 'writer')
  await dialog.getByRole('button', { name: 'Post reply' }).press('Enter')
  await dialog.getByRole('listitem').getByText(note, { exact: true }).waitFor()
  expect(view().replies).toMatchObject([{ seq, text: note, mention: 'writer' }])
  expect(view().mentions).toHaveLength(1)
  await capture('room-thread')
  await dialog.getByRole('button', { name: 'Back to message' }).press('Enter')
  const chain = message.getByRole('button', { name: 'Replies · 1' })
  await expect.poll(() => chain.evaluate(element => element === document.activeElement)).toBe(true)
  await chain.press('Enter')
  await dialog.getByText(root, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await chat.getByRole('button', { name: 'Mark as read' }).click()
  await expect.poll(() => view().readThrough).toBeGreaterThanOrEqual(seq)
  await chat.getByRole('button', { name: 'Search room' }).click()
  const search = chat.getByRole('search')
  await search.getByRole('searchbox').fill('backups')
  await chooseOption(search, 'From', 'Lead')
  await search.getByLabel('Start date').fill('2000-01-01')
  await search.getByLabel('End date').fill('2100-01-01')
  await message.waitFor()
  await search.getByText('Matching conversations · 1').waitFor()
  await page.setViewportSize({ width: 1440, height: 960 })
  const geometry = async () => search.evaluate((element) => {
    const boxes = [...element.querySelectorAll('label [data-state], [role="combobox"], button:not([role])')]
      .filter(control => control instanceof HTMLElement && control.offsetWidth > 0)
      .map(control => control.getBoundingClientRect())
    return boxes.map(box => Math.round(box.height))
  })
  await expect.poll(geometry).toEqual([44, 44, 44, 44, 44])
  expect(await search.locator('input').evaluateAll(inputs => inputs.every(element =>
    element.getBoundingClientRect().right <= element.parentElement!.getBoundingClientRect().right))).toBe(true)
  await search.getByRole('searchbox').press('Escape')
  await search.getByRole('searchbox').fill('backups')
  await chat.getByRole('heading', { name: 'Team chat' }).click()
  await capture('room-desktop')
  await search.getByLabel('End date').fill('2001-01-01')
  await search.getByText('No messages match these filters.').waitFor()
  await search.getByRole('button', { name: 'Clear filters' }).click()
  await search.getByRole('searchbox').fill('last paragraph')
  await message.waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', '') })
  await chain.scrollIntoViewIfNeeded()
  await expect.poll(() => chain.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const input = document.querySelector('[data-pcs-prompt]')?.getBoundingClientRect()
    return input && input.top - box.bottom
  })).toBeGreaterThanOrEqual(8)
  await expect.poll(() => workbench.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await capture('room-narrow')
  await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme') })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.locator('[data-pcs-workspace-header]').getByRole('button', { name: 'Exit', exact: true }).click()
  await page.getByRole('button', { name: 'Inbox, 1 need attention' }).click()
  const inbox = page.getByRole('main', { name: 'Inbox', exact: true })
  await inbox.getByText(note, { exact: true }).waitFor()
  await capture('room-inbox')
  await inbox.getByRole('button', { name: 'Mark handled' }).press('Enter')
  await page.getByRole('button', { name: 'Inbox, 0 need attention' }).waitFor()
  expect(view().mentions).toHaveLength(0)
  expect(projects.listTasks(workspace.id)).toEqual(tasks)
  await open.click()
  await chain.waitFor()
  await workbench.getByText('Remove member', { exact: true }).click()
  await workbench.getByRole('button', { name: 'Remove writer' }).click()
  const remove = page.getByRole('dialog', { name: 'Remove writer' })
  await remove.getByRole('button', { name: 'Remove writer' }).click()
  await remove.waitFor({ state: 'hidden' })
  expect(view().removed).toEqual([memberId])
  expect(view().formerNames[memberId]).toBe('writer')
  expect(writer()).toBeUndefined()
  expect(host.ctx.projectTeamIdentity.actorOf(memberId, sessionId)).toBeUndefined()
  await expect(command({ kind: 'send-message', memberId, text: 'Retired' })).resolves.toMatchObject({ kind: 'rejected' })
  await expect(command({ kind: 'reply-message', leadId: sessionId, seq, text: 'Retired', memberId }))
    .resolves.toMatchObject({ kind: 'rejected' })
  await expect(command({ kind: 'invite-member', name: 'writer', role: 'Other' })).resolves.toMatchObject({ kind: 'rejected' })
  expect(view().replies).toHaveLength(1)
  expect(projects.readProject(workspace.id)?.runs).toEqual([])
  await page.reload()
  await open.click()
  await chain.waitFor()
  expect(await workbench.getByRole('button', { name: 'Message writer' }).count()).toBe(0)
  await page.getByRole('button', { name: 'Exit', exact: true }).click()
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await composer.pressSequentially('@')
  await page.getByText('Auto-route', { exact: true }).first().waitFor()
  const options = await page.getByRole('option').evaluateAll(items => items.map(item => ({ id: item.id, label: item.textContent })))
  expect(options.some(item => item.id.includes('team-member') && item.label?.includes('Lead'))).toBe(true)
  expect(options.filter(item => item.id.includes('team-member') && item.label?.includes('writer'))).toEqual([])
  expect(options.filter(item => item.label?.includes('writer') && !item.id.includes('reference'))).toEqual([])
  await composer.press('Escape')
  expect(errors).toEqual([])
}, 110_000)

it('routes a draft to the writer from the shared composer and shows the reply in team chat', async () => {
  const host = await launchWebScaffold({ ...workbenchOptions, extraOverlayPath: [...workbenchOptions.extraOverlayPath,
    fileURLToPath(new URL('../../../packages/bundle/web-app/pcs-team.patch.yml', import.meta.url)),
  ] })
  onTestFinished(() => host.close())
  const provider = 'project-writer-fixture'
  const prompt = 'Draft a welcome note.'
  const reply = 'Welcome to the writing team.'
  const respond = (request: GenerateOptions) => {
    if (request.messages.some(row => row.role === 'user' && JSON.stringify(row.content).includes(prompt))
      && !request.messages.some(row => row.role === 'tool' && String(row.toolCallId) === 'return-draft')) {
      return toolCallResponse('return-draft', 'send_message', { target: 'lead', message: reply })
    }
    return textResponse('Acknowledged.')
  }
  const adapter = new MockAdapter(Array.from({ length: 10 }, () => respond))
  host.ctx.effect(() => host.ctx.llm.registerAdapter([provider], adapter))
  await host.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Editorial team')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1260)
  await page.goto(host.authenticatedUrl)
  await page.getByRole('button', { name: 'Workbench', exact: true }).click()
  const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
  await workbench.getByRole('button', { name: 'Create member' }).click()
  const form = page.getByRole('dialog', { name: 'Create member' })
  await form.getByRole('button', { name: 'Writer', exact: true }).click()
  await form.getByRole('button', { name: 'Create member' }).click()
  await form.waitFor({ state: 'hidden' })
  const lead = host.ctx.agents.get(sessionId)
  if (!lead) throw new Error('Missing project Lead')
  await expect.poll(() => host.ctx.agentTeams.listMembers(lead).find(row => row.name === 'writer')?.status).toBe('inactive')
  await page.getByRole('button', { name: 'Exit', exact: true }).click()
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await composer.pressSequentially('@auto')
  await page.getByText('Auto-route', { exact: true }).first().click()
  await composer.pressSequentially(prompt)
  await composer.press('Enter')
  const chat = workbench.getByRole('region', { name: 'Team chat' })
  await chat.getByText(prompt, { exact: true }).waitFor()
  await chat.getByText(reply, { exact: true }).waitFor()
  expect(host.ctx.workspaceRegistry.projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'team-command.route-message.M1.rules.writer', actor: 'local-owner', sessionId,
  }))
  const writer = host.ctx.agentTeams.listMembers(lead).find(row => row.name === 'writer')
  if (!writer) throw new Error('Missing writer')
  const followUp = 'Keep the greeting short.'
  await host.ctx.subagents.sendMessage(lead, writer.id, [{ type: 'text', text: followUp }], {
    signal: AbortSignal.timeout(10_000),
  })
  await chat.getByText(followUp, { exact: true }).waitFor()
  expect(await chat.getByText(followUp, { exact: true }).count()).toBe(1)
  await workbench.getByRole('button', { name: 'Auto-route' }).click()
  await composer.pressSequentially('Translate into Spanish.')
  await composer.press('Enter')
  await page.getByText(/No unique idle Workspace Write specialist/).first().waitFor()
  expect(await composer.textContent()).toContain('Translate into Spanish.')
  expect(adapter.requests.some(item => JSON.stringify(item.messages).includes('Translate into Spanish.'))).toBe(false)
}, 90_000)

it('lets a project owner create native members and assign a mapped task from the browser', async () => {
  const host = await launchWebScaffold({ ...workbenchOptions, extraOverlayPath: [...workbenchOptions.extraOverlayPath,
    fileURLToPath(new URL('./workbench-member-limit.overlay.yml', import.meta.url))] })
  onTestFinished(() => host.close())
  const provider = 'workbench-owner-commands-fixture'
  const reviewerName = 'project-owner'
  const scenario: { pending?: { taskId: string; sessionId: NonNullable<typeof reviewerSession> } } = {}
  const respond = (request: GenerateOptions) => {
    const pending = scenario.pending
    if (pending === undefined || request.sessionId !== pending.sessionId
      || !request.messages.some(message => message.role === 'user' && JSON.stringify(message).includes('Verify the appendices too.'))) {
      return textResponse('Acknowledged.')
    }
    const calls = new Set(request.messages.flatMap(message => message.role === 'tool' ? [String(message.toolCallId)] : []))
    if (!calls.has('review-pending-task')) {
      return toolCallResponse('review-pending-task', 'team_task_get', { task_id: pending.taskId })
    }
    if (!calls.has('review-claim-pending-task')) {
      return toolCallResponse('review-claim-pending-task', 'team_task_update', {
        task_id: pending.taskId, expected_revision: 1, action: 'claim',
      })
    }
    if (!calls.has('review-edit-pending-task')) {
      return toolCallResponse('review-edit-pending-task', 'team_task_update', {
        task_id: pending.taskId, expected_revision: 2, action: 'edit',
        description: 'Check the additional source. Retain audit notes.',
      })
    }
    if (!calls.has('review-read-pending-task')) {
      return toolCallResponse('review-read-pending-task', 'team_task_get', { task_id: pending.taskId })
    }
    return textResponse('Acknowledged.')
  }
  const adapter = new MockAdapter(Array.from({ length: 20 }, () => respond))
  host.ctx.effect(() => host.ctx.llm.registerAdapter([provider], adapter))
  await host.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Workbench owner commands')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const signal = new AbortController().signal
  const { projects } = host.ctx.workspaceRegistry
  await expect(host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command: {
    kind: 'create-member', name: 'unconfirmed', role: 'Review the input', preset: 'danger-full-access', acknowledged: false,
  } }, signal)).resolves.toEqual({ kind: 'rejected', reason: 'TEAM_PERMISSION_CONFIRMATION_REQUIRED' })
  await projects.plan(workspace.id, {
    goal: 'Review the input', constraints: [], steps: [
      { title: 'Prepare a review', acceptance: 'Record the findings' },
      { title: 'Publish a review', acceptance: 'Link the findings' },
    ],
  }, 1, { commandId: 'm2-plan', actor: sessionId, correlationId: sessionId })

  const lookup = vi.spyOn(host.ctx.subagents, 'getProvider').mockReturnValueOnce(undefined)
  try {
    await expect(host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command: {
      kind: 'create-member', name: 'researcher', role: 'Find primary evidence.', preset: 'workspace-write', acknowledged: false,
    } }, signal)).resolves.toEqual({ kind: 'rejected', reason: 'TEAM_INVALID_CONFIG' })
  } finally {
    lookup.mockRestore()
  }
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'authority.denied', target: 'create-member', reason: 'TEAM_INVALID_CONFIG',
  }))

  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1260)
  await page.goto(host.authenticatedUrl)
  await page.getByRole('button', { name: 'Workbench', exact: true }).click()
  const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
  await workbench.getByRole('tab', { name: 'Tasks and activity', exact: true }).click()
  await workbench.getByText('Members 0/2 · tasks 0/8', { exact: true }).waitFor()
  const members = workbench.getByRole('region', { name: 'Members', exact: true })
  for (const [name, role] of [['researcher', 'Find primary evidence.'], [reviewerName, 'Check each finding for {{customer_name}}.']] as const) {
    await workbench.getByRole('button', { name: 'Create member', exact: true }).click()
    const form = page.getByRole('dialog', { name: 'Create member' })
    await form.getByLabel('Member name').fill(name)
    await form.getByLabel('Role description').fill(role)
    await form.getByRole('button', { name: 'Create member', exact: true }).click()
    await members.getByRole('button', { name, exact: true }).waitFor()
    await form.waitFor({ state: 'hidden' })
  }
  await workbench.getByText('Members 2/2 · tasks 0/8', { exact: true }).waitFor()
  await workbench.getByRole('button', { name: 'Create member', exact: true }).click()
  const limitEvent = workbench.getByRole('region', { name: 'Collaboration feed', exact: true })
  const limitedForm = page.getByRole('dialog', { name: 'Create member' })
  await limitedForm.getByLabel('Member name').fill('third-worker')
  await limitedForm.getByLabel('Role description').fill('Check the team limit.')
  await limitedForm.getByRole('button', { name: 'Create member', exact: true }).click()
  await limitedForm.getByRole('alert').getByText('This team reached a limit. Check its existing members and tasks.').waitFor()
  await expect.poll(() => workbench.getByText('Members 2/2 · tasks 0/8', { exact: true }).count()).toBe(1)
  await expect.poll(async () => await limitEvent.getByText('TEAM_MEMBER_LIMIT', { exact: true }).count()).toBe(1)
  await expect.poll(async () => await limitEvent.getByText('Failed', { exact: true }).count()).toBe(1)
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'authority.denied', target: 'create-member', reason: 'TEAM_MEMBER_LIMIT',
  }))
  await limitedForm.getByRole('button', { name: 'Close', exact: true }).click()
  const project = projects.readProject(workspace.id)
  const reviewer = project?.audit.findLast(item => item.action === 'team-command.create-member')?.target
  const lead = host.ctx.agents.get(sessionId)
  if (lead === undefined) throw new Error('The project Lead is unavailable')
  const roomCommand = (command: Parameters<typeof host.ctx.workspaceController.teamCommand>[0]['command']) =>
    host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command }, AbortSignal.timeout(10_000))
  await expect(roomCommand({ kind: 'invite-member', name: 'reserve', role: 'Writer' })).resolves.toEqual({ kind: 'room-updated' })
  const invitation = projects.roomView(workspace.id).invites[0]!
  await expect(roomCommand({ kind: 'accept-invite', leadId: sessionId, position: invitation.position }))
    .resolves.toEqual({ kind: 'rejected', reason: 'TEAM_MEMBER_LIMIT' })
  expect(projects.roomView(workspace.id).invites).toEqual([invitation])
  await expect(roomCommand({ kind: 'revoke-invite', leadId: sessionId, position: invitation.position }))
    .resolves.toEqual({ kind: 'room-updated' })
  expect(projects.roomView(workspace.id).invites).toEqual([])
  const roster = host.ctx.agentTeams.listMembers(lead)
  const reviewerSession = roster.find(item => item.name === reviewerName)?.id
  const researcherSession = roster.find(item => item.name === 'researcher')?.id
  expect(reviewer).toBe(reviewerSession)
  if (reviewerSession === undefined || researcherSession === undefined) throw new Error('The project members are not rostered')
  {
    using saved = await host.ctx.sessionQuery.observeSession(reviewerSession)
    expect(saved.header.parentSession).toBe(sessionId)
    expect(saved.header.origin).toBe('subagent')
  }
  await vi.waitFor(() => {
    const request = adapter.requests.find(item => item.messages.some(message => message.role === 'system'
      && JSON.stringify(message.content).includes('Check each finding for {{customer_name}}.')))
    expect(request?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['read', 'team_task_update']))
  })

  await workbench.getByRole('button', { name: 'Assign team task', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Assign team task' })
  await chooseOption(form, 'Parent task', 'Prepare a review')
  await chooseOption(form, 'Assigned member', reviewerName)
  await form.getByLabel('Task title').fill('Check the report')
  await form.getByLabel('Task details', { exact: true }).fill('Review the source list.')
  await form.getByLabel('Child task acceptance criterion (optional)').fill('Verify each citation.')
  await form.getByRole('button', { name: 'Assign team task', exact: true }).click()
  await workbench.getByRole('region', { name: 'Team tasks' }).getByRole('button', { name: 'Check the report' }).click()
  const details = page.getByRole('dialog', { name: 'Check the report' })
  await details.getByText(/Executor project-owner/).waitFor()
  await details.getByText('Verify each citation.', { exact: true }).waitFor()
  const evidence = process.env.PCS_WORKBENCH_EVIDENCE_PATH
  if (evidence !== undefined) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ animations: 'disabled', path: join(evidence, 'm2-assignment.png') })
  }
  const record = projects.readProject(workspace.id)
  const child = record?.tasks.find(item => item.title === 'Check the report')
  expect(child?.teamTask?.parentTaskId).toBe(record?.tasks.find(item => item.title === 'Prepare a review')?.id)
  expect(child?.acceptance).toEqual(['Verify each citation.'])
  await vi.waitFor(() => {
    expect(adapter.requests.some(request => request.messages.some(message => message.role === 'user'
      && message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').includes('Acceptance criteria:\n- Verify each citation.')))).toBe(true)
  }, { timeout: 5_000 })
  expect(record?.runs.find(run => run.id === child?.runId)?.executor).toBe(reviewerSession)
  if (child?.teamTask === undefined) throw new Error('The assignment fixture has no project task')
  const broad = await host.ctx.agentTeams.createTask(lead, {
    subject: 'Broad write scope', description: 'Own the source tree.', parentTaskId: child.teamTask.parentTaskId,
    writeScopes: ['src'],
  })
  const narrow = await host.ctx.agentTeams.createTask(lead, {
    subject: 'Nested write scope', description: 'Own a nested source path.', parentTaskId: child.teamTask.parentTaskId,
    writeScopes: ['src/nested'],
  })

  const broadClaim = await host.ctx.agentTeams.updateTask(lead, {
    taskId: broad.id, expectedRevision: broad.revision, action: 'reassign', owner: 'researcher',
  })
  await expect(roomCommand({ kind: 'remove-member', memberId: researcherSession }))
    .resolves.toEqual({ kind: 'rejected', reason: 'TEAM_MEMBER_BUSY' })
  expect(projects.roomView(workspace.id).removed).toEqual([])
  await expect(host.ctx.agentTeams.updateTask(lead, {
    taskId: narrow.id, expectedRevision: narrow.revision, action: 'claim',
  })).rejects.toMatchObject({ code: 'TEAM_TASK_WRITE_CONFLICT' })
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'authority.denied', target: `team-task.claim:${narrow.id}`, reason: 'TEAM_TASK_WRITE_CONFLICT',
    teamActor: { sessionId, teamId: sessionId, role: 'lead' },
  }))
  await host.ctx.agentTeams.updateTask(lead, {
    taskId: broad.id, expectedRevision: broadClaim.revision, action: 'release',
  })
  await expect(host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command: {
    kind: 'assign-task', parentId: child.teamTask.parentTaskId, memberId: reviewerSession,
    title: 'Review the follow-up', description: 'Check the additional source.', acceptance: 'Verify the original date.',
  } }, signal)).resolves.toEqual({ kind: 'task-pending', reason: 'team-executor-unavailable' })
  const pending = projects.readProject(workspace.id)?.tasks.find(task => task.title === 'Review the follow-up')
  expect(pending).toMatchObject({
    status: 'ready', acceptance: ['Verify the original date.'],
  })
  if (pending?.teamTask === undefined) throw new Error('The pending assignment has no team task')
  scenario.pending = { taskId: pending.teamTask.id, sessionId: reviewerSession }
  const assigned = host.ctx.agentTeams.listTasks(lead).find(task => task.id === child.teamTask?.id)
  if (assigned === undefined) throw new Error('The active team task is unavailable')
  await host.ctx.agentTeams.updateTask(lead, { taskId: assigned.id, action: 'release', expectedRevision: assigned.revision })
  await details.getByRole('button', { name: 'Close', exact: true }).click()

  expect(await page.locator('[data-conversation-content]').getAttribute('data-conversation-session')).toBe(sessionId)
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await workbench.getByRole('button', { name: `Message ${reviewerName}`, exact: true }).click()
  await workbench.getByText(/^Sending to project-owner\./).waitFor()
  if (evidence !== undefined) {
    await page.screenshot({ animations: 'disabled', path: join(evidence, 'workbench-recipient.png') })
  }
  await composer.pressSequentially('Verify the appendices too.')
  await composer.press('Enter')
  await vi.waitFor(() => {
    expect(lead.session.snapshotEvents().some(event =>
      event.type === 'team/message/queued' && event.data.message.targetId === reviewerSession)).toBe(true)
  })
  await workbench.getByRole('tab', { name: 'Tasks and activity', exact: true }).click()
  const feed = workbench.getByRole('region', { name: 'Collaboration feed' })
  await feed.getByText('Verify the appendices too.').waitFor()
  await expect(host.ctx.agentTeams.sendMessage(lead, {
    target: reviewerName, content: [{ type: 'text', text: 'Lead follow-up message.' }], signal,
  })).resolves.toHaveProperty('messageId')
  const reviewerAgent = host.ctx.agents.get(reviewerSession)
  if (reviewerAgent === undefined) throw new Error('The reviewer Agent is unavailable')
  await expect(host.ctx.agentTeams.sendMessage(reviewerAgent, {
    target: 'lead', content: [{ type: 'text', text: 'Member report.' }], signal,
  })).resolves.toHaveProperty('messageId')
  await expect(host.ctx.agentTeams.sendMessage(reviewerAgent, {
    target: 'researcher', content: [{ type: 'text', text: 'Please coordinate through the Lead.' }], signal,
  })).rejects.toMatchObject({ code: 'TEAM_PROJECT_PEER_MESSAGE_DENIED' })
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'authority.denied', target: 'team-message', reason: 'member-to-member-messaging-disabled',
    teamActor: { sessionId: reviewerSession, teamId: sessionId, role: 'member' },
  }))
  await workbench.getByRole('tab', { name: 'Team chat' }).click()
  const chat = workbench.getByRole('region', { name: 'Team chat' })
  await chat.getByText('Verify the appendices too.', { exact: true }).waitFor()
  await chat.getByText('Member report.', { exact: true }).waitFor()
  const ownerMessage = chat.getByRole('listitem').filter({ hasText: 'Verify the appendices too.' })
  const memberMessage = chat.getByRole('listitem').filter({ hasText: 'Member report.' })
  await memberMessage.getByText(reviewerName, { exact: true }).waitFor()
  expect(await memberMessage.getAttribute('data-own')).toBeNull()
  expect(await ownerMessage.getAttribute('data-own')).toBe('true')
  await expect.poll(() => lead.status).toBe('idle')
  await workbench.getByRole('tab', { name: 'Agent details', exact: true }).click()
  expect(await workbench.getByRole('button', { name: 'Branch into a new conversation' }).count()).toBe(0)
  await workbench.getByRole('tab', { name: 'Team chat', exact: true }).click()
  await chat.getByText('To Lead', { exact: true }).first().waitFor()
  if (evidence !== undefined) {
    await chat.getByRole('heading', { name: 'Team chat' }).scrollIntoViewIfNeeded()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.screenshot({ animations: 'disabled', path: join(evidence, 'workbench-team-chat.png') })
    await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', '') })
    await page.screenshot({ animations: 'disabled', path: join(evidence, 'workbench-team-chat-dark.png') })
    await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme') })
  }
  await workbench.getByRole('tab', { name: 'Tasks and activity' }).click()
  await expect.poll(async () => {
    using history = await host.ctx.sessionQuery.observeSession(reviewerSession)
    const result = history.events.find(event => event.type === 'tool/result'
      && event.data.message.toolCallId === 'review-read-pending-task')
    const block = result?.type === 'tool/result' ? result.data.message.content.find(item => item.type === 'text') : undefined
    if (block?.type !== 'text') return undefined
    return JSON.parse(block.text) as { description: string; acceptanceCriteria?: string[] }
  }).toMatchObject({
    revision: 3,
    description: 'Check the additional source. Retain audit notes.',
    acceptanceCriteria: ['Verify the original date.'],
  })
  expect(projects.readProject(workspace.id)?.audit).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'team-command.assign-task', actor: 'local-owner', sessionId }),
    expect.objectContaining({ action: 'team-command.send-message', actor: 'local-owner', sessionId }),
  ]))
  await expect(host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command: {
    kind: 'send-message', memberId: sessionId, text: 'The Lead is not a registered teammate.',
  } }, signal)).resolves.toEqual({ kind: 'rejected', reason: 'TEAM_INVALID_TARGET' })
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'authority.denied', target: 'send-message', reason: 'TEAM_INVALID_TARGET', actor: 'local-owner',
  }))
  await workbench.getByRole('button', { name: 'Assign team task', exact: true }).click()
  const taskLimitForm = page.getByRole('dialog', { name: 'Assign team task' })
  for (const index of [1, 2, 3, 4]) {
    await chooseOption(taskLimitForm, 'Parent task', 'Prepare a review')
    await chooseOption(taskLimitForm, 'Assigned member', index % 2 === 0 ? reviewerName : 'researcher')
    await taskLimitForm.getByLabel('Task title').fill('Limited task ' + String(index))
    await taskLimitForm.getByLabel('Task details', { exact: true }).fill('A capacity-bound task.')
    await taskLimitForm.getByRole('button', { name: 'Assign team task', exact: true }).click()
    await workbench.getByRole('region', { name: 'Team tasks' }).getByRole('button', { name: 'Limited task ' + String(index), exact: true }).waitFor()
    await workbench.getByRole('button', { name: 'Assign team task', exact: true }).click()
  }
  await workbench.getByText('Members 2/2 · tasks 8/8', { exact: true }).waitFor()
  await chooseOption(taskLimitForm, 'Parent task', 'Prepare a review')
  await chooseOption(taskLimitForm, 'Assigned member', reviewerName)
  await taskLimitForm.getByLabel('Task title').fill('Ninth task')
  await taskLimitForm.getByLabel('Task details', { exact: true }).fill('This task must be rejected.')
  await taskLimitForm.getByRole('button', { name: 'Assign team task', exact: true }).click()
  await taskLimitForm.getByRole('alert').getByText('This team reached a limit. Check its existing members and tasks.').waitFor()
  await expect.poll(() => workbench.getByText('Members 2/2 · tasks 8/8', { exact: true }).count()).toBe(1)
  await expect.poll(async () => await limitEvent.getByText('TEAM_TASK_LIMIT', { exact: true }).count()).toBe(1)
  await expect.poll(async () => await limitEvent.getByText('TEAM_MEMBER_LIMIT', { exact: true }).count()).toBe(2)
  await expect.poll(async () => await limitEvent.getByText('Failed', { exact: true }).count()).toBe(3)
  expect(host.ctx.agentTeams.listTasks(lead)).toHaveLength(8)
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'authority.denied', target: 'assign-task', reason: 'TEAM_TASK_LIMIT',
  }))
  await expect(host.ctx.agentTeams.createTask(lead, { subject: 'Tool ninth task', description: 'The Team tool must also be audited.' }))
    .rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
  expect(host.ctx.agentTeams.listTasks(lead)).toHaveLength(8)
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'authority.denied', target: 'team-task.create', reason: 'TEAM_TASK_LIMIT',
    sessionId, teamActor: { sessionId, teamId: sessionId, role: 'lead' },
  }))
})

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
  await workbench.getByRole('tab', { name: 'Tasks and activity', exact: true }).click()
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
  expect((await host.ctx.sessionController.workbenchRecords({ workspaceId: workspace.id, entering: false },
    new AbortController().signal))?.events)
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
  await expect.poll(() => adapter.requests[1]?.sessionId, { timeout: 10_000 }).toBe(member.id)
  host.ctx.effect(() => host.ctx.on('approval/request', (request, next) => request.agent.id === lead.id
    && request.toolName === 'project_task' ? Promise.resolve('allowed-once' as const) : next(), { prepend: true }))
  await host.ctx.sessionController.prompt({
    sessionId, requestId: randomUUID() as SessionRequestId, mode: 'queue',
    content: [{ type: 'text', text: 'Cancel the task and its child.' }],
  }, new AbortController().signal)
  await lead.whenIdle()
  expect(projects.listTasks(workspace.id).find(task => task.id === parent.id)?.status).toBe('cancelled')
  expect(lead.session.snapshotEvents().some(event =>
    event.type === 'approval/decided' && event.data.outcome === 'allowed-once')).toBe(true)
  expect(host.ctx.agents.get(member.id)).toBeUndefined()
  expect(projects.readProject(workspace.id)?.runs).toMatchObject([{ id: child?.runId, status: 'cancelled', reason: 'cancelled' }])
  expect(projects.listTasks(workspace.id).find(task => task.id === child?.id)?.teamTask?.closeReason).toBe('cancelled')
  expect(host.ctx.jobs.list(member.id).filter(job => job.status === 'running' || job.status === 'stopping')).toEqual([])
  await tasks.getByText('Cancelled · reviewer', { exact: true }).waitFor()
  await feed.getByText('team-task.closed', { exact: true }).waitFor()
})

it('applies confirmed member permissions while preserving Run attribution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pcs-workbench-permissions-'))
  const world = { workspaceCwd: join(root, 'workspace'), persistenceRoot: join(root, 'sessions') }
  const provider = 'workbench-permissions-fixture'
  const outside = join(root, 'outside.txt')
  const adapter = new MockAdapter([
    textResponse('Ready for an assignment.'),
    toolCallResponse('write-first', 'write', { file_path: 'alias/.gitignore', content: 'draft' }),
    toolCallResponse('write-second', 'write', { file_path: 'alias/.gitignore', content: 'final' }),
    textResponse('Saved the review.'),
    toolCallResponse('write-full-access', 'write', { file_path: outside, content: 'owner confirmed' }),
    textResponse('Saved the permitted file.'),
    toolCallResponse('write-after-downgrade', 'write', { file_path: outside, content: 'should be blocked' }),
    textResponse('The write was rejected.'),
    textResponse('Ready to resume later.'),
  ])
  let host: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const signal = new AbortController().signal
  try {
    await mkdir(world.workspaceCwd)
    await mkdir(world.persistenceRoot)
    await mkdir(join(world.workspaceCwd, 'notes'))
    await symlink(join(world.workspaceCwd, 'notes'), join(world.workspaceCwd, 'alias'), 'junction')
    await mkdir(join(root, 'outside-directory'))
    await symlink(join(root, 'outside-directory'), join(world.workspaceCwd, 'outside'), 'junction')
    host = await launchWebScaffold({ ...workbenchOptions, world })
    const current = host
    current.ctx.effect(() => current.ctx.llm.registerAdapter([provider], adapter))
    await current.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
    const workspace = await current.ctx.workspaceRegistry.create(world.workspaceCwd, 'Member permissions')
    const { sessionId } = await current.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    const lead = current.ctx.agents.get(sessionId)
    if (lead === undefined) throw new Error('Expected project Lead')
    const leadReplies = new MockAdapter([textResponse('I will wait for the review.')])
    const memberStream = adapter.stream.bind(adapter)
    vi.spyOn(adapter, 'stream').mockImplementation(options => options.sessionId === lead.id
      ? leadReplies.stream(options) : memberStream(options))
    const { projects } = current.ctx.workspaceRegistry
    await projects.plan(workspace.id, { goal: 'Review the workspace', constraints: [], steps: [
      { title: 'Write the review', acceptance: 'Save review.txt' },
      { title: 'Inspect writes', acceptance: 'Attribute writes to the assigned Run' },
    ] }, 1, { commandId: 'permissions-plan', actor: lead.id, correlationId: lead.id })
    const parent = projects.listTasks(workspace.id)[0]
    if (parent === undefined) throw new Error('Expected project task')
    const task = await current.ctx.agentTeams.createTask(lead, {
      subject: 'Save the review', description: 'Write review.txt.', parentTaskId: parent.id,
    })
    const ready = current.whenTurnSettled()
    const { member } = await current.ctx.agentTeams.spawnTeammate(lead, {
      name: 'reviewer', description: 'Review the workspace', prompt: [{ type: 'text', text: 'Wait for an assignment.' }],
      context: 'fresh', provider: 'spawn', signal,
    })
    expect(await ready).toBe(member.id)
    await current.ctx.agentTeams.updateTask(lead, {
      taskId: task.id, action: 'reassign', expectedRevision: task.revision, owner: member.name,
    })
    const run = projects.readProject(workspace.id)?.runs.find(item => item.sessionId === member.id)
    if (run === undefined) throw new Error('Expected member Run')
    const send = async (text: string) => {
      const settled = current.whenTurnSettled(undefined, member.id)
      const [completed] = await Promise.all([
        settled,
        current.ctx.agentTeams.sendMessage(lead, { target: member.name, content: [{ type: 'text', text }], signal }),
      ])
      expect(completed).toBe(member.id)
      await expect.poll(() => current.ctx.agents.get(member.id)?.status).not.toBe('running')
    }
    browser = await chromium.launch()
    const page = await newEnglishPage(browser, 1260)
    await page.goto(current.authenticatedUrl)
    await page.getByRole('button', { name: 'Workbench', exact: true }).click()
    const workbench = page.getByRole('main', { name: 'Workbench', exact: true })
    await workbench.getByRole('tab', { name: 'Tasks and activity', exact: true }).click()
    await workbench.getByRole('region', { name: 'Team tasks' }).getByRole('button', { name: 'Save the review', exact: true }).click()
    const detail = page.getByRole('dialog', { name: 'Save the review' })
    await expect(current.ctx.sessionController.grantWorkbenchWrite({
      workspaceId: workspace.id, runId: run.id, path: 'outside/ungranted.txt',
    }, signal)).rejects.toThrow('Choose a file inside the current project')
    await detail.getByLabel('Workspace-relative file path').fill('alias/.gitignore')
    await detail.getByRole('button', { name: 'Allow writes for this run', exact: true }).click()
    await detail.getByText('team-write.granted · notes/.gitignore', { exact: true }).waitFor()
    await detail.getByRole('button', { name: 'Close', exact: true }).click()
    await send('Write and update the review.')
    expect(await readFile(join(world.workspaceCwd, 'notes', '.gitignore'), 'utf8')).toBe('final')
    const permissions = workbench.getByRole('button', { name: 'Change permissions for reviewer', exact: true })
    await permissions.click()
    const risk = page.getByRole('dialog', { name: 'Enable Full access?' })
    const confirm = risk.getByRole('button', { name: 'Enable Full access', exact: true })
    expect(await confirm.isDisabled()).toBe(true)
    await risk.getByRole('checkbox').check()
    await confirm.click()
    await expect.poll(() => projects.teamPermission(workspace.id, member.id)).toBe('danger-full-access')
    await workbench.getByRole('region', { name: 'Members' }).getByText('Full access', { exact: true }).waitFor()
    const evidence = process.env.PCS_WORKBENCH_EVIDENCE_PATH
    if (evidence !== undefined) {
      await mkdir(evidence, { recursive: true })
      await page.screenshot({ animations: 'disabled', path: join(evidence, 'member-full-access.png') })
    }
    await send('Write the file outside the workspace.')
    expect(await readFile(outside, 'utf8')).toBe('owner confirmed')
    await permissions.click()
    await workbench.getByRole('region', { name: 'Members' }).getByText('Workspace write', { exact: true }).waitFor()
    await send('Repeat the outside write.')
    expect(await readFile(outside, 'utf8')).toBe('owner confirmed')
    using history = await current.ctx.sessionQuery.observeSession(member.id)
    expect(history.events.filter(event => event.type === 'approval/asked')).toEqual([])
    const record = projects.readProject(workspace.id)
    expect(record?.operations).toMatchObject(Array.from({ length: 3 }, () => ({
      state: 'committed', runId: run.id, teamActor: { sessionId: member.id, teamId: lead.id, role: 'member' },
    })))
    expect(record?.audit).toContainEqual(expect.objectContaining({ action: 'team-permission.selected',
      actor: 'local-owner', sessionId: lead.id, target: member.id, from: 'workspace-write', to: 'danger-full-access',
      reason: 'full-access-acknowledged' }))
    expect(record?.audit).toContainEqual(expect.objectContaining({ reason: 'member-write-outside-workspace' }))
    await current.ctx.sessionController.setWorkbenchPermission({
      workspaceId: workspace.id, memberId: member.id, preset: 'danger-full-access', acknowledged: true,
    }, signal)
    await send('Wait for the owner to restart the Host.')
    {
      using saved = await current.ctx.sessionQuery.observeSession(member.id)
      expect(saved.events.findLast(event => event.type === 'sandbox/mode')?.data).toMatchObject({ mode: 'danger-full-access' })
    }
    await browser.close()
    browser = undefined
    await current.close()
    host = undefined
    host = await launchWebScaffold({
      ...workbenchOptions, world, extraOverlayPath: workbenchOptions.extraOverlayPath.slice(0, 1),
      harnessHome: join(root, 'disabled-home'),
    })
    const disabled = host
    disabled.ctx.effect(() => disabled.ctx.llm.registerAdapter([provider], new MockAdapter([])))
    await disabled.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
    const reopened = await disabled.ctx.sessionController.resolveAgent(lead.id)
    if ('error' in reopened) throw reopened.error
    await expect(host.ctx.agentTeams.sendMessage(reopened.agent, {
      target: member.name, content: [{ type: 'text', text: 'Resume without the workbench.' }], signal,
    })).rejects.toSatisfy((error: unknown) =>
      errorChain(error).includes('Enable the project workbench before resuming this member'))
    expect(host.ctx.agents.get(member.id)).toBeUndefined()
  } finally {
    try {
      await browser?.close()
    } finally {
      try {
        await host?.close()
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  }
})

async function assignLedgerReview(first: Awaited<ReturnType<typeof launchWebScaffold>>, adapter: MockAdapter,
  provider: string, signal: AbortSignal) {
  first.ctx.effect(() => first.ctx.llm.registerAdapter([provider], adapter))
  await first.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
  const workspace = await first.ctx.workspaceRegistry.create(first.workspaceCwd, 'Recover team review')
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
    context: 'fresh', provider: 'spawn', signal,
  })
  expect(await initial).toBe(member.id)
  await first.ctx.agentTeams.updateTask(lead, {
    taskId: task.id, action: 'reassign', expectedRevision: task.revision, owner: member.name,
  })
  return { workspace, sessionId, lead, projects, member }
}

it('continues two granted writes and asks once for a different member file', async () => {
  const host = await launchWebScaffold(workbenchOptions)
  onTestFinished(() => host.close())
  const signal = new AbortController().signal
  const adapter = new MockAdapter([
    textResponse('Ready for an assignment.'),
    toolCallResponse('review-draft', 'write', { file_path: 'review.txt', content: 'draft' }),
    toolCallResponse('review-final', 'write', { file_path: './review.txt', content: 'final' }),
    toolCallResponse('other-file', 'write', { file_path: 'unapproved.txt', content: 'blocked' }),
    textResponse('Saved the review only.'),
  ])
  const { projects, workspace, lead, member } = await assignLedgerReview(host, adapter, 'member-grant-scope', signal)
  const run = projects.readProject(workspace.id)?.runs.find(item => item.sessionId === member.id)
  if (!run) throw new Error('Expected the assigned Run')
  const file = 'review.txt'
  await host.ctx.sessionController.grantWorkbenchWrite({ workspaceId: workspace.id, runId: run.id, path: file }, signal)
  const requests: string[] = []
  host.ctx.effect(() => host.ctx.on('approval/request', (request, next) => {
    if (request.agent.id !== member.id) return next()
    requests.push(request.callId ?? '')
    return Promise.resolve('rejected' as const)
  }, { prepend: true }))
  const done = host.whenTurnSettled(undefined, member.id)
  await host.ctx.agentTeams.sendMessage(lead, {
    target: member.name, content: [{ type: 'text', text: 'Save the draft and its revision.' }], signal,
  })
  expect(await done).toBe(member.id)
  expect(requests).toEqual(['other-file'])
  expect(await readFile(join(host.workspaceCwd, file), 'utf8')).toBe('final')
  await expect(stat(join(host.workspaceCwd, 'unapproved.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  const state = projects.readProject(workspace.id)
  expect(state?.operations).toMatchObject(['review-draft', 'review-final'].map(callId => ({
    callId, tool: 'write', state: 'committed', runId: run.id, teamActor: { sessionId: member.id, role: 'member' },
  })))
  expect(state?.audit.filter(row => row.action === 'team-write.granted')).toHaveLength(1)
  expect(state?.audit).toContainEqual(expect.objectContaining({ action: 'approval.decided', to: 'rejected', target: run.id }))
  expect(projects.pending(workspace.id)).toEqual([])
}, 90_000)

it.each(['en', 'zh'])('records a member write under the assigned Run and reconciles the Run after restart (%s)', async (locale) => {
  const root = await mkdtemp(join(tmpdir(), 'pcs-team-recovery-'))
  const world = { workspaceCwd: join(root, 'workspace'), persistenceRoot: join(root, 'sessions') }
  let host: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  const controller = new AbortController()
  const provider = 'workbench-recovery-fixture'
  const adapter = new MockAdapter([
    textResponse('Ready for an assignment.'),
    toolCallResponse('outside-write', 'write', { file_path: join(root, 'outside.txt'), content: 'blocked' }),
    toolCallResponse('deny-write', 'write', { file_path: 'declined.txt', content: 'blocked' }),
    toolCallResponse('own-write', 'write', { file_path: 'review.txt', content: 'reviewed ledger\n' }),
    toolCallResponse('expire-write', 'write', { file_path: 'expired.txt', content: 'blocked' }),
    toolCallResponse('record-review', 'project_artifact', { path: 'review.txt' }),
    'hang',
  ])
  try {
    await mkdir(world.workspaceCwd)
    await mkdir(world.persistenceRoot)
    const approvalOverlay = join(root, 'approval-deadline.patch.yml')
    await writeFile(approvalOverlay, '- id: approval\n  config:\n    projectOperationTimeout: 8\n')
    host = await launchWebScaffold({ ...workbenchOptions, world,
      extraOverlayPath: [...workbenchOptions.extraOverlayPath, approvalOverlay] })
    const first = host
    const { workspace, sessionId, lead, projects, member } = await assignLedgerReview(first, adapter, provider, controller.signal)
    const ownerBrowser = await chromium.launch()
    try {
      const zh = locale === 'zh'
      const page = await ownerBrowser.newPage({
        viewport: { width: 1440, height: 960 }, locale: zh ? 'zh-CN' : 'en-US', reducedMotion: 'reduce',
      })
      page.setDefaultTimeout(10_000)
      const issues: string[] = []
      page.on('pageerror', (error) => { issues.push(error.name) })
      page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') issues.push(message.type()) })
      await page.goto(first.authenticatedUrl)
      await page.getByRole('button', { name: zh ? '协作工作台' : 'Workbench', exact: true }).click()
      const members = page.getByRole('region', { name: zh ? '团队成员' : 'Members', exact: true })
      await members.getByRole('button', { name: 'reviewer', exact: true }).waitFor()
      await first.ctx.agentTeams.sendMessage(lead, {
        target: member.name, content: [{ type: 'text', text: 'Write the approved review.' }], signal: controller.signal,
      })
      await page.getByRole('tab', { name: zh ? '团队群聊' : 'Team chat', selected: true }).waitFor()
      const reject = page.getByRole('button', { name: zh ? '拒绝' : 'Reject', exact: true })
      await reject.waitFor({ timeout: 10_000 })
      expect(await page.locator('[data-approval-scroll]:visible').innerText()).toContain('declined.txt')
      await reject.press('Enter')
      const runId = projects.readProject(workspace.id)?.runs.find(run => run.executor === member.id)?.id
      expect(runId).toBeDefined()
      const expectDecision = (outcome: string, timeout = 5_000) => expect.poll(
        () => projects.readProject(workspace.id)?.audit, { timeout },
      ).toContainEqual(expect.objectContaining({
        action: 'approval.decided', target: runId, to: outcome, actor: 'local-owner',
        sessionId: member.id, teamActor: { role: 'member', sessionId: member.id, teamId: lead.id },
      }))
      await expectDecision('rejected')
      await expect(readFile(join(world.workspaceCwd, 'declined.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      const allow = page.getByRole('button', { name: zh ? '允许一次' : 'Allow once', exact: true })
      await allow.waitFor({ timeout: 10_000 })
      const detail = page.locator('[data-approval-scroll]:visible')
      const summary = await detail.innerText()
      expect(summary).toContain(zh ? '写入“review.txt”一次' : 'Write “review.txt” once')
      expect(summary).not.toContain(world.workspaceCwd)
      expect(summary).not.toContain('reviewed ledger')
      expect(await page.locator('[data-composer-seat]:visible').count()).toBe(1)
      await expect(readFile(join(world.workspaceCwd, 'review.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      expect(projects.readProject(workspace.id)?.operations).toEqual([])
      const evidence = process.env.PCS_WORKBENCH_EVIDENCE_PATH
      if (evidence !== undefined) await mkdir(evidence, { recursive: true })
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 })
        await allow.focus()
        expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        expect(await allow.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return el === document.activeElement && rect.left >= 0 && rect.right <= window.innerWidth
            && rect.bottom <= window.innerHeight
            && el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        })).toBe(true)
        if (evidence !== undefined) {
          await page.screenshot({ animations: 'disabled', path: join(evidence, 'owner-approval-' + locale + '-' + String(width) + '.png') })
        }
      }
      await page.keyboard.press('Enter')
      await expectDecision('allowed-once')
      await expectDecision('timed-out', 15_000)
      await allow.waitFor({ state: 'hidden' })
      expect(issues).toEqual([])
      await expect(readFile(join(world.workspaceCwd, 'expired.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await ownerBrowser.close()
    }
    await expect.poll(() => adapter.requests.filter(request => request.sessionId === member.id).length, { timeout: 10_000 }).toBe(7)
    {
      using afterWrite = await first.ctx.sessionQuery.observeSession(member.id)
      expect(afterWrite.events.filter(event => event.type === 'approval/policy').map(event => event.data))
        .toEqual([{ policy: 'never', source: 'delegation' }])
      expect(afterWrite.events.filter(event => event.type === 'approval/asked').map(event => event.data.callId))
        .toEqual(['deny-write', 'own-write', 'expire-write'])
    }
    await expect.poll(() => projects.readProject(workspace.id)?.operations).toMatchObject([
      { state: 'committed', tool: 'write', approver: 'local-owner',
        teamActor: { sessionId: member.id, teamId: lead.id, role: 'member' } },
    ])
    const committed = projects.readProject(workspace.id)?.operations[0]
    expect(committed?.authorization).toBeTypeOf('string')
    expect(committed?.runId).toBeTypeOf('string')
    {
      using saved = await first.ctx.sessionQuery.observeSession(member.id)
      expect(saved.events.some(event => event.type === 'approval/asked' && event.data.callId === 'own-write'
        && event.data.id === committed?.authorization && event.data.reason === 'Project operation requires explicit approval')).toBe(true)
    }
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
      await workbench.getByRole('tab', { name: 'Tasks and activity', exact: true }).click()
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

it('stops a member Run and its promoted Node process tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pcs-team-cancel-'))
  const world = { workspaceCwd: join(root, 'workspace'), persistenceRoot: join(root, 'sessions') }
  const controller = new AbortController()
  const provider = 'workbench-cancel-fixture'
  const tool = process.platform === 'win32' ? 'pwsh' : 'bash'
  const command = '# workbench-cancel-node-fixture'
  const heartbeatMs = 100
  const heartbeatFile = join(world.workspaceCwd, 'heartbeat.txt')
  const pidFile = join(world.workspaceCwd, 'process-ids.txt')
  const worker = [
    'const { appendFileSync, writeFileSync } = require("node:fs")',
    'appendFileSync(process.argv[2], ".")',
    'writeFileSync(process.argv[1], [process.ppid, process.pid, Date.now()].join(" "))',
    'const timer = setInterval(() => appendFileSync(process.argv[2], "."), Number(process.argv[3]))',
    'setTimeout(() => clearInterval(timer), 75_000)',
  ].join('; ')
  const launcher = [
    'const { spawn } = require("node:child_process")',
    'const child = spawn(process.execPath, ["-e", process.argv[1], ...process.argv.slice(2)], {stdio: "inherit"})',
    'child.once("exit", code => { process.exitCode = code ?? 1 })',
  ].join('; ')
  const adapter = new MockAdapter([
    textResponse('Ready for an assignment.'),
    toolCallResponse('member-background', tool, { description: 'Run the cancellation fixture', timeoutMs: 3_000, command }),
    'hang',
    textResponse('Ready for the next assignment.'),
  ])
  const processState = (pid: number): 'alive' | 'ESRCH' => {
    try {
      process.kill(pid, 0)
      return 'alive'
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return 'ESRCH'
      throw error
    }
  }
  let host: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  let fixtureProcess: SubprocessHandle | undefined
  try {
    await mkdir(world.workspaceCwd)
    await mkdir(world.persistenceRoot)
    host = await launchWebScaffold({ ...workbenchOptions, world })
    const first = host
    const subprocess = first.ctx.subprocess
    const spawn = subprocess.spawn.bind(subprocess)
    const spawnSpy = vi.spyOn(subprocess, 'spawn').mockImplementation((spec) => {
      if (spec.cwd !== world.workspaceCwd || !spec.argv.at(-1)?.endsWith(command)) return spawn(spec)
      const argv = [process.execPath, '-e', launcher, worker, pidFile, heartbeatFile, String(heartbeatMs)]
      fixtureProcess = spawn({ ...spec, argv })
      return fixtureProcess
    })
    onTestFinished(() => { spawnSpy.mockRestore() })
    first.ctx.effect(() => first.ctx.llm.registerAdapter([provider], adapter))
    await first.ctx.agentDefaultModel.saveSelection({ provider, model: 'scripted' })
    const workspace = await first.ctx.workspaceRegistry.create(world.workspaceCwd, 'Cancel the team job')
    const { sessionId } = await first.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    const lead = first.ctx.agents.get(sessionId)
    if (lead === undefined) throw new Error('The project conversation did not start its Lead.')
    const leadReplies = new MockAdapter([textResponse('I will wait for the fixture.')])
    const memberStream = adapter.stream.bind(adapter)
    vi.spyOn(adapter, 'stream').mockImplementation(options => options.sessionId === lead.id
      ? leadReplies.stream(options) : memberStream(options))
    const { projects } = first.ctx.workspaceRegistry
    await projects.plan(workspace.id, {
      goal: 'Verify child process cancellation', constraints: [], steps: [
        { title: 'Run the fixture', acceptance: 'Stop the child process' },
        { title: 'Check recovery', acceptance: 'Preserve the cancellation on reopen' },
      ],
    }, 1, { commandId: 'workbench-cancel-plan', actor: sessionId, correlationId: sessionId })
    const parent = projects.listTasks(workspace.id)[0]
    if (parent === undefined) throw new Error('The plan has no parent task.')
    const task = await first.ctx.agentTeams.createTask(lead, {
      subject: 'Run the background fixture', description: 'Start a Node process tree.', parentTaskId: parent.id,
    })
    const initial = first.whenTurnSettled()
    const { member } = await first.ctx.agentTeams.spawnTeammate(lead, {
      name: 'researcher', description: 'Check cancellation', prompt: [{ type: 'text', text: 'Wait for assignment.' }],
      context: 'fresh', provider: 'spawn', signal: controller.signal,
    })
    expect(await initial).toBe(member.id)
    await first.ctx.agentTeams.updateTask(lead, {
      taskId: task.id, action: 'reassign', expectedRevision: task.revision, owner: member.name,
    })
    const run = projects.readProject(workspace.id)?.runs.find(item => item.executor === member.id)
    if (run === undefined) throw new Error('The member has no assigned Run.')
    first.ctx.effect(() => first.ctx.on('approval/request', (request, next) => request.agent.id === member.id
      && request.projectMemberOperation === true && request.toolName === tool
      ? Promise.resolve('allowed-once' as const) : next(), { prepend: true }))
    await first.ctx.agentTeams.sendMessage(lead, {
      target: member.name, content: [{ type: 'text', text: 'Start the background fixture.' }], signal: controller.signal,
    })
    await expect.poll(async () => {
      try { return (await readFile(pidFile, 'utf8')).trim() } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return ''
        throw error
      }
    }, { timeout: 18_000 }).toMatch(/^\d+ \d+ \d+$/)
    const [parentPid, childPid, startedAt] = (await readFile(pidFile, 'utf8')).trim().split(' ').map(Number)
    if (parentPid === undefined || childPid === undefined || startedAt === undefined) throw new Error('Missing process facts')
    const ids = [parentPid, childPid]
    expect(startedAt).toBeLessThanOrEqual(Date.now())
    const before = ids.map(processState)
    expect(before).toEqual(['alive', 'alive'])
    const initialHeartbeat = (await stat(heartbeatFile)).size
    await expect.poll(async () => (await stat(heartbeatFile)).size).toBeGreaterThan(initialHeartbeat)
    await expect.poll(() => projects.readProject(workspace.id)?.operations.find(operation => operation.callId === 'member-background'),
      { timeout: 15_000 }).toMatchObject({ runId: run.id, resultValue: { kind: 'promoted' } })
    await expect.poll(() => adapter.requests.filter(request => request.sessionId === member.id).length).toBe(3)
    const job = first.ctx.jobs.list(member.id).find(item => item.kind === tool && item.status === 'running')
    if (job === undefined) throw new Error('The member has no live promoted Node fixture job.')
    const stopped = first.whenTurnSettled()
    expect(first.ctx.subagents.interruptByParent(member.id, lead.id, 'continuable')).toEqual({ accepted: true })
    expect(await stopped).toBe(member.id)
    expect(first.ctx.agentTeams.listMembers(lead).find(item => item.id === member.id)?.status).toBe('inactive')
    await expect.poll(() => projects.readProject(workspace.id)?.runs.find(item => item.id === run.id)?.status,
      { timeout: 20_000 }).toBe('cancelled')
    expect(projects.listTasks(workspace.id).find(item => item.id === run.taskId)?.status).toBe('cancelled')
    expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
      action: 'run.ended', target: run.id, to: 'cancelled', actor: 'local-owner', sessionId: member.id,
    }))
    expect(first.ctx.jobs.list(member.id).filter(item => item.id === job.id
      && (item.status === 'running' || item.status === 'stopping'))).toEqual([])
    await expect.poll(() => ids.map(processState)).toEqual(['ESRCH', 'ESRCH'])
    const after = ids.map(processState)
    const stoppedHeartbeat = (await stat(heartbeatFile)).size
    await delay(2 * heartbeatMs)
    const finalHeartbeat = (await stat(heartbeatFile)).size
    expect(finalHeartbeat).toBe(stoppedHeartbeat)
    await expect.poll(() => first.ctx.agentTeams.listMembers(lead).find(item => item.id === member.id)?.status).toBe('inactive')
    const next = first.whenTurnSettled()
    await first.ctx.agentTeams.sendMessage(lead, {
      target: member.name, content: [{ type: 'text', text: 'Confirm the member can continue.' }], signal: controller.signal,
    })
    expect(await next).toBe(member.id)
    expect(adapter.requests.filter(request => request.sessionId === member.id)).toHaveLength(4)
    {
      using history = await first.ctx.sessionQuery.observeSession(member.id)
      expect(history.events.filter(event => event.type === 'assistant/message').at(-1)?.data.message.content)
        .toEqual([{ type: 'text', text: 'Ready for the next assignment.' }])
    }
    await first.close()
    host = undefined

    const restarted = await launchWebScaffold({ ...workbenchOptions, world, harnessHome: join(root, 'restarted-home') })
    host = restarted
    const reopened = await restarted.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    expect(reopened.sessionId).toBe(sessionId)
    expect(restarted.ctx.workspaceRegistry.projects.readProject(workspace.id)?.runs).toMatchObject([
      { id: run.id, sessionId: member.id, status: 'cancelled', reason: 'user' },
    ])
    const evidence = process.env.PCS_WORKBENCH_EVIDENCE_PATH
    if (evidence !== undefined) {
      await mkdir(evidence, { recursive: true })
      await writeFile(join(evidence, 'cancel-orphans.txt'), [
        `Node parent and child PID: ${ids.join(', ')}. Worker start (epoch ms): ${startedAt}.`,
        `Signal zero before cancellation: ${before.join(', ')}. After cancellation: ${after.join(', ')}.`,
        `Heartbeat bytes before and after two periods: ${stoppedHeartbeat}, ${finalHeartbeat}.`,
        `Run ${run.id}: cancelled. Task cancelled. Audit recorded. No running or stopping job.`,
        'The member answered the next message. After reopening the project, the Run remained cancelled.',
      ].join('\n') + '\n')
    }
  } finally {
    controller.abort()
    try {
      try { await host?.close() } finally {
        if (fixtureProcess !== undefined) {
          fixtureProcess.terminate()
          expect(await fixtureProcess.waitForExit(AbortSignal.timeout(5_000))).toBe(true)
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}, 120_000)

it('shares and unshares a pinned project artifact through the room command', async () => {
  const host = await launchWebScaffold(workbenchOptions)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Room file')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const owner = { actor: sessionId, commandId: 'room-file-plan', correlationId: sessionId }
  await projects.plan(workspace.id, { goal: 'Share the report', constraints: [], steps: [
    { title: 'Write the report', acceptance: 'Keep the source intact' },
    { title: 'Share the report', acceptance: 'Keep the pinned version visible' },
  ] }, 1, owner)
  const task = projects.listTasks(workspace.id)[0]!
  const source = { ...owner, sessionId, turn: 3, step: 1 }
  await projects.startRun(workspace.id, task.id, { executor: sessionId }, source)
  const artifact = await projects.registerFileArtifact(workspace.id, { path: 'out/report.md', sha256: 'a'.repeat(64), bytes: 12, seq: 5 }, source)
  const post = (kind: 'share-file' | 'unshare-file') =>
    host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command: { kind, artifactId: artifact.id } },
      AbortSignal.timeout(10_000))
  await expect(post('share-file')).resolves.toEqual({ kind: 'room-updated' })
  expect(projects.roomView(workspace.id).sharedFiles).toMatchObject([{
    artifactId: artifact.id, path: 'out/report.md', version: 1, bytes: 12, status: 'draft',
  }])
  await expect(post('share-file')).resolves.toEqual({ kind: 'rejected', reason: 'file-already-shared' })
  await expect(post('unshare-file')).resolves.toEqual({ kind: 'room-updated' })
  expect(projects.roomView(workspace.id).sharedFiles).toEqual([])
  await expect(post('unshare-file')).resolves.toEqual({ kind: 'rejected', reason: 'room-item-unavailable' })
})
it('delivers a local peer task through the shared composer without creating a member', async () => {
  const host = await launchWebScaffold(workbenchOptions)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Local peers')
  await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const local = host.ctx.workspaceRegistry.peers
  let connected = false
  let sent = ''
  vi.spyOn(local, 'read').mockImplementation(() => ({
    agents: [{ id: 'codex', name: 'Codex', status: connected ? 'idle' : 'available' }],
    messages: !sent ? [] : [
      { id: 'one', from: 'owner', to: 'codex', type: 'task', text: sent, at: 1, correlationId: 'request' },
      { id: 'two', from: 'codex', to: 'owner', type: 'result', text: 'Local answer', at: 2, correlationId: 'request' },
    ],
  }))
  const execute = vi.spyOn(local, 'execute').mockImplementation(async (_, _cwd, command) => {
    if (command.kind === 'register-peer') connected = true
    if (command.kind === 'message-peer') sent = command.text
    if (command.kind === 'disconnect-peer') connected = false
    return { kind: 'message-accepted' }
  })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1260)
  await page.goto(host.authenticatedUrl)
  await page.getByRole('button', { name: 'Workbench', exact: true }).click()
  const row = page.locator('[data-peer="codex"]')
  await row.getByRole('button', { name: 'Register', exact: true }).click()
  await row.getByRole('button', { name: 'One-time task' }).click()
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await composer.pressSequentially('Read the plan')
  await composer.press('Enter')
  await page.getByText('Local answer', { exact: true }).waitFor()
  expect(execute).toHaveBeenLastCalledWith(workspace.id, workspace.path, {
    kind: 'message-peer', peer: 'codex', persistent: false, text: 'Read the plan',
  }, expect.any(AbortSignal))
  if (process.env.PCS_WORKBENCH_EVIDENCE_PATH) {
    await page.screenshot({ path: join(process.env.PCS_WORKBENCH_EVIDENCE_PATH, 'pcs-peers.png'), animations: 'disabled' })
  }
  await composer.pressSequentially('@cod')
  await page.getByText('peer:codex', { exact: false }).last().click()
  await composer.pressSequentially('Continue the review')
  await composer.press('Enter')
  await expect.poll(() => sent).toBe('Continue the review')
  expect(execute).toHaveBeenLastCalledWith(workspace.id, workspace.path, {
    kind: 'message-peer', peer: 'codex', persistent: true, text: 'Continue the review',
  }, expect.any(AbortSignal))
  await row.getByRole('button', { name: 'Codex', exact: true }).click()
  await page.getByRole('heading', { name: 'Conversation history with Codex' }).waitFor()
  await page.getByText('Continue the review', { exact: true }).waitFor()
  await page.getByRole('tab', { name: 'Team chat' }).click()
  await page.getByRole('tab', { name: 'Tasks and activity' }).click()
  const tasks = page.getByRole('region', { name: 'Team tasks' })
  await tasks.getByText('Codex · Done').waitFor()
  await tasks.getByRole('button', { name: 'Continue the review' }).click()
  await page.getByRole('heading', { name: 'Conversation history with Codex' }).waitFor()
  await row.getByRole('button', { name: 'Disconnect' }).click()
  await row.getByRole('button', { name: 'Register', exact: true }).waitFor()
}, 90000)

it('completes an authorized peer review through the shared composer and two separate CLI processes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pcs-review-'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const author = join(root, 'node_modules/@openai/codex/bin')
  const reviewer = join(root, 'node_modules/@anthropic-ai/claude-code')
  await mkdir(author, { recursive: true })
  await mkdir(reviewer, { recursive: true })
  await writeFile(join(author, 'codex.js'), [
    "let input = ''",
    "process.stdin.setEncoding('utf8').on('data', s => { input += s }).on('end', () => {",
    "  console.log(JSON.stringify({thread_id:'author-session'}))",
    "  const text = input.endsWith('Check the plan') ? 'PCS_REVIEW\\nReview the draft'",
    "    : input.endsWith('Add tests') && process.argv.includes('author-session') ? 'Plan with tests' : 'Unexpected input'",
    "  console.log(JSON.stringify({item:{type:'agent_message',text}}))",
    '})',
  ].join('\n'))
  await writeFile(join(reviewer, 'cli.js'), [
    "let input = ''",
    "process.stdin.setEncoding('utf8').on('data', s => { input += s }).on('end', () => {",
    "  const text = input.endsWith('Review the draft') ? 'Add tests' : input.endsWith('Plan with tests') ? 'Checked final' : 'Unexpected input'",
    "  console.log(JSON.stringify({session_id:'review-session',result:text}))",
    '})',
  ].join('\n'))
  vi.stubEnv('PCS_HOME', root)
  vi.stubEnv('PCS_COLLABORATION', '1')
  vi.stubEnv('PATH', [root, process.env.PATH].join(delimiter))
  const host = await launchWebScaffold(workbenchOptions)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Review')
  onTestFinished(() => host.ctx.workspaceRegistry.peers.revoke(workspace.id))
  await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1260)
  await page.goto(host.authenticatedUrl)
  await page.getByRole('button', { name: 'Workbench', exact: true }).click()
  const codex = page.locator('[data-peer="codex"]')
  const claude = page.locator('[data-peer="claude"]')
  for (const row of [codex, claude]) {
    await row.getByRole('button', { name: 'Register', exact: true }).click()
    await row.getByRole('button', { name: 'Disconnect' }).waitFor()
  }
  await codex.getByRole('button', { name: 'Collaborate' }).click()
  await codex.getByRole('button', { name: 'Allow review by Claude Code' }).click()
  await page.getByText('Codex can share one draft', { exact: false }).waitFor()
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await composer.pressSequentially('Check the plan')
  await composer.press('Enter')
  for (const text of ['Review the draft', 'Add tests', 'Plan with tests']) {
    await page.getByText(text, { exact: true }).waitFor()
  }
  expect(host.ctx.workspaceRegistry.peers.read(workspace.id)?.messages.map(item => item.type))
    .toEqual(['task', 'query', 'result', 'result'])
  const read = () => host.ctx.workspaceRegistry.projects.readProject(workspace.id)
  await expect.poll(() => read()?.runs[0]?.status, { timeout: 15000 }).toBe('succeeded')
  const project = read()!
  const group = host.ctx.workspaceRegistry.peers.read(workspace.id)?.messages[0]?.correlationId
  expect(project.tasks).toMatchObject([{ projectId: workspace.id, correlationId: group, status: 'verifying' }])
  expect(project.runs).toMatchObject([{ taskId: project.tasks[0]!.id, executor: 'peer:codex', correlationId: group }])
  expect(project.audit.filter(entry => entry.action.startsWith('peer.')).map(entry => entry.actor))
    .toEqual(['local-owner', 'peer:claude', 'peer:codex'])
  expect(project.operations).toEqual([])
  if (process.env.PCS_WORKBENCH_EVIDENCE_PATH) {
    await page.screenshot({ path: join(process.env.PCS_WORKBENCH_EVIDENCE_PATH, 'pcs-review.png'), animations: 'disabled' })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByText('Plan with tests', { exact: true }).waitFor()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  if (process.env.PCS_WORKBENCH_EVIDENCE_PATH) {
    await page.screenshot({ path: join(process.env.PCS_WORKBENCH_EVIDENCE_PATH, 'pcs-review-mobile.png'), animations: 'disabled' })
  }
  const final = host.ctx.workspaceRegistry.peers.read(workspace.id)!.messages.at(-1)!
  await expect(host.ctx.workspaceController.teamCommand({ workspaceId: workspace.id, command: {
    kind: 'forward-peer', peer: 'claude', messageId: final.id,
  } }, AbortSignal.timeout(5000))).resolves.toEqual({ kind: 'message-accepted' })
  await expect.poll(() => read()?.runs[1]?.status, { timeout: 15000 }).toBe('succeeded')
  expect(read()?.runs[1]?.executor).toBe('peer:claude')
  expect(read()?.tasks).toHaveLength(2)
  expect(read()?.audit.filter(entry => entry.action === 'peer.review_received')).toHaveLength(2)
  await page.getByText('Checked final', { exact: true }).waitFor()
}, 90000)
