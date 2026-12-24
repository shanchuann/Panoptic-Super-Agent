/** Keyless project conversation and task evidence through the shipped Web composition. */
import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpeechInput, SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text/types'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, type Locator, type Page } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { zstdDecompressSync } from 'node:zlib'
import { generationLogPath } from '../../../packages/session/session-persistence-jsonl/src/format.ts'
import { scanZstdFrames } from '../../../packages/session/session-persistence-jsonl/src/zstd.ts'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, LlmAdapter, LlmError, ReasoningEffortId, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionPromptRequest, SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, launchWebScaffold,
  seedSession, selectedSessionFixture, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  connectFreshWorkspace, expandOwningTurnProcess, newEnglishPage, pinBrowserClock, writeComposerDraft,
} from './support.ts'

const PROVIDER = 'panoptic-project-test'
const MODEL = 'scripted'
const NOTE = 'Panoptic keeps one conversation per project.\n'

const reviewOpening = [
  'I can answer this in the project conversation.',
  { name: 'write', args: { file_path: 'project-note.txt', content: NOTE } },
  'The project note is saved.',
  { name: 'project_plan', args: {
    goal: 'Review project notes', constraints: ['Keep the note unchanged'],
    steps: [
      { title: 'Read the note', acceptance: 'Confirm the introduction' },
      { title: 'Summarize the note', acceptance: 'Report its scope' },
    ],
  } },
  { name: 'project_task', args: { action: 'block', revision: 1, step: 0 } },
] as const

const startNoteTask = { name: 'project_task', args: { action: 'start', revision: 1, step: 0 } } as const
const reviewChecks = [
  { name: 'read', args: { file_path: 'project-note.txt' } },
  { name: 'project_verify', args: { revision: 1, step: 0 } },
  'The first task has inspection evidence. The summary is still open.',
  { name: 'write', args: { file_path: 'project-note.txt', content: NOTE } },
  'The reopened project still has the same plan.',
  'I can continue from that project node.',
  { error: new LlmError('Fixture provider credential diagnostic', 'MISSING_CREDENTIAL') },
] as const
const turns = [...reviewOpening, startNoteTask, ...reviewChecks]
const recoveryTurns = [
  ...reviewOpening,
  { name: 'project_task', args: { action: 'block', revision: 1, step: 0, missing: ['File name'] } },
  { name: 'read', args: { file_path: 'project-note.txt' } },
  'Which file should the task inspect?',
  { name: 'project_task', args: { action: 'retry', revision: 1, step: 0 } },
  startNoteTask,
  { name: 'project_verify', args: { revision: 1, step: 0 }, priorRead: true },
  ...reviewChecks,
] as const

/** Scripted model transport; every response goes through the ordinary Agent loop. */
class ProjectAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  baselineReadSeq?: number

  constructor(
    private readonly responses: readonly ProjectResponse[] = turns,
    private readonly beforeResponse?: (index: number) => Promise<void>,
    private readonly reportUsage = false,
  ) { super() }

  override async listModels(provider: string) {
    return [
      { provider, id: MODEL, name: MODEL },
      { provider, id: 'alternate', name: 'Alternate model' },
      ...Array.from({ length: 20 }, (_, index) => ({ provider, id: `${MODEL}-${index}`, name: `${MODEL} ${index}` })),
    ]
  }

  override async resolveModel(provider: string, model: string) {
    if (model !== MODEL) return super.resolveModel(provider, model)
    return {
      provider, id: model, name: model, ...this.reportUsage ? { context: { contextWindow: 128_000 } } : {},
      reasoning: {
        defaultEffort: ReasoningEffortId('low'),
        efforts: [{ id: ReasoningEffortId('low'), name: 'Low' }, { id: ReasoningEffortId('high'), name: 'High' }],
      },
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (this.beforeResponse !== undefined) await this.beforeResponse(this.requests.length)
    this.requests.push(options)
    if (this.reportUsage) yield { type: 'usage', usage: { inputTokens: 32_000, outputTokens: 128 } }
    const next = this.responses[this.requests.length - 1]
    if (next === undefined) throw new Error('unexpected model request in project scenario')
    if (typeof next !== 'string' && 'error' in next) throw next.error
    if (typeof next === 'string') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: next } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const id = ToolCallId(`project-${String(this.requests.length)}`)
    const args = JSON.stringify('priorRead' in next ? { ...next.args, result_seq: this.baselineReadSeq } : next.args)
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name: next.name, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: next.name, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

class HoldingProjectAdapter extends ProjectAdapter {
  hasHeldRequest = false

  constructor(private readonly holdsAfter: number, responses: readonly ProjectResponse[]) { super(responses) }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!this.hasHeldRequest && this.requests.length === this.holdsAfter && options.signal !== undefined) {
      this.hasHeldRequest = true
      const signal = options.signal
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
      return
    }
    yield* super.stream(options)
  }
}

type ProjectResponse = string | { name: string; args: object } | { error: LlmError }

const recoveryPlan = { name: 'project_plan', args: {
  goal: 'Produce a tested project deliverable', constraints: [], steps: [
    { title: 'Save the deliverable', acceptance: 'Inspect the saved file' },
    { title: 'Summarize the result', acceptance: 'Describe the deliverable' },
  ],
} }
const startTask = { name: 'project_task', args: { action: 'start', revision: 1, step: 0 } }

function acceptFixturePlan(host: WebScaffold) {
  host.ctx.effect(() => host.ctx.on('user-questions/request', (request, next) => {
    const item = request.questions[0]
    if (item?.intent?.kind !== 'plan-review' || !item.id.startsWith('project-plan-')) return next()
    return Promise.resolve({ answers: [{ id: item.id, selected: [item.intent.approve] }] })
  }, { prepend: true }))
}

async function bootProjectFixture(
  adapter: ProjectAdapter, world?: { workspaceCwd: string; persistenceRoot: string }, extraOverlayPath?: string, interactive = false,
) {
  const host = await launchWebScaffold({
    panoptic: true, ...(world === undefined ? {} : { world }), ...(extraOverlayPath === undefined ? {} : { extraOverlayPath }),
  })
  try {
    if (!interactive) acceptFixturePlan(host)
    host.ctx.effect(() => host.ctx.llm.registerAdapter([PROVIDER], adapter))
    await host.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
    return host
  } catch (error) {
    await host.close()
    throw error
  }
}

function submitProjectFixture(host: WebScaffold, sessionId: SessionPromptRequest['sessionId'], text: string) {
  const settled = host.whenTurnSettled()
  const accepted = host.ctx.sessionController.prompt({
    sessionId, requestId: randomUUID() as SessionRequestId, mode: 'queue', content: [{ type: 'text', text }],
  }, new AbortController().signal)
  return { accepted, settled }
}

async function submit(page: Page, scaffold: WebScaffold, text: string) {
  const input = page.locator('[data-composer-input][contenteditable="true"]').first()
  const settled = scaffold.whenTurnSettled()
  await writeComposerDraft(page, input, text)
  await input.press('Enter')
  return await settled
}

it('retains five owner-confirmed project memory facts across Sessions and follows citations to their recorded messages', async () => {
  const samples = ['Use citrine for the chart', 'Use indigo for the toolbar', 'Prefer a short summary',
    'Show timestamps in UTC', 'Keep the sidebar narrow']
  const responses = samples.flatMap(quote => [
    { name: 'memory_write', args: { summary: quote, quote, kind: 'preference' } }, 'Saved.',
  ])
  const adapter = new ProjectAdapter([...responses, { name: 'memory_search', args: { query: '' } }, 'Found.'])
  const dir = await mkdtemp(join(tmpdir(), 'pcs-memory-cold-'))
  const world = { workspaceCwd: join(dir, 'work'), persistenceRoot: join(dir, 'sessions') }
  await mkdir(world.workspaceCwd)
  await mkdir(world.persistenceRoot)
  let host = await bootProjectFixture(adapter, world)
  onTestFinished(async () => {
    await host.close()
    await rm(dir, { recursive: true, force: true })
  })
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Memory')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const confirmations: string[] = []
  host.ctx.effect(() => host.ctx.on('user-questions/request', (request, next) => {
    const item = request.questions[0]
    if (!item?.id.startsWith('memory-')) return next()
    confirmations.push(item.detail ?? '')
    return Promise.resolve({ answers: [{ id: item.id, selected: ['Save project memory'] }] })
  }, { prepend: true }))
  for (const sample of samples) {
    const action = submitProjectFixture(host, sessionId, 'Please remember this preference. ' + sample)
    await action.accepted
    await action.settled
    await host.ctx.agents.get(sessionId)!.whenIdle()
    expect(confirmations.at(-1)).toContain(sample)
  }
  expect(confirmations).toHaveLength(5)
  await host.close()
  host = await bootProjectFixture(adapter, world)
  const { sessionId: other } = await host.ctx.sessionController.create({ workspaceId: id })
  expect(other).not.toBe(sessionId)
  const action = submitProjectFixture(host, other, 'List the saved project facts.')
  await action.accepted
  await action.settled
  await host.ctx.agents.get(other)!.whenIdle()
  expect(adapter.requests).toHaveLength(12)
  const request = adapter.requests.at(-1)!
  expect(JSON.stringify(request.tools)).toContain('memory_search')
  expect(JSON.stringify(request.tools)).not.toContain('memory_write')
  const hits = host.ctx.memory.recall(id, '')
  expect(hits).toHaveLength(5)
  using observation = await host.ctx.sessionQuery.observeSession(sessionId)
  for (const hit of hits) {
    expect(JSON.stringify(request.messages)).toContain(hit.evidence_id)
    const source = host.ctx.memory.evidence(id, hit.evidence_id)!
    const event = observation.events[source.handle.seq]
    expect(event?.type).toBe('user/message')
    expect(JSON.stringify(event?.data)).toContain(source.summary)
    expect(source.handle.session).toBe(sessionId)
  }
}, 90_000)

it('keeps project memory in the durable runtime context only on an opted-in, attached owner Session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pcs-memory-web-'))
  const patch = join(dir, 'memory.patch.yml')
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(patch, '- id: memory\n  config:\n    enabled: true\n    inject: true\n')
  const adapter = new ProjectAdapter(['Source.', 'Recalled.', 'Unrelated.', 'Deleted.'], undefined, true)
  const host = await bootProjectFixture(adapter, undefined, patch)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Memory')
  const controller = host.ctx.sessionController
  const primary = await controller.create({ workspaceId: id, projectConversation: true })
  const send = async (session: typeof primary.sessionId, text: string) => {
    const pending = submitProjectFixture(host, session, text)
    await pending.accepted
    await pending.settled
    const agent = host.ctx.agents.get(session)!
    await agent.whenIdle()
    expect(await host.ctx.sessions.flush(agent.session)).toBe(true)
  }
  const quote = 'Use citrine for charts in the winter dashboard'
  await send(primary.sessionId, quote)
  using source = await host.ctx.sessionQuery.observeSession(primary.sessionId)
  const seq = source.events.find(event => event.type === 'user/message' && event.data.source.kind === 'user')!.seq
  const item = await host.ctx.memory.remember(id, {
    session: primary.sessionId, seq, kind: 'fact', quote, summary: 'citrine charts {{model}}',
  })
  const other = await controller.create({ workspaceId: id })
  await send(other.sessionId, 'citrine')
  const original = JSON.stringify(adapter.requests[1]?.messages)
  expect(original).toContain(item.evidence_id)
  expect(original).toContain('{{model}}')
  expect(original).not.toContain(quote)
  using saved = await host.ctx.sessionQuery.observeSession(other.sessionId)
  const message = saved.events.find(event => event.type === 'user/message'
    && event.data.source.kind === 'runtime-context' && JSON.stringify(event.data).includes(item.evidence_id))
  if (message?.type !== 'user/message') throw new Error('expected saved memory context')
  expect(original).toContain(JSON.stringify(message.data.content))
  expect(SESSION_FORMAT_VERSION).toBe(4)
  const file = generationLogPath(host.persistenceRoot, host.workspaceCwd, other.sessionId, SESSION_FORMAT_VERSION, 'zstd')
  const raw = await readFile(file)
  const { frames, tornStart } = scanZstdFrames(raw)
  expect(tornStart).toBeUndefined()
  const bytes = Buffer.concat(frames.map(({ start, end }) => zstdDecompressSync(raw.subarray(start, end)))).toString('utf8')
  expect(bytes.endsWith('\n')).toBe(true)
  const lines = bytes.trimEnd().split('\n')
  expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'session', version: 4, id: other.sessionId })
  const savedLine = lines.find(line => line.includes(item.evidence_id))
  if (!savedLine) throw new Error('expected recorded evidence')
  expect(JSON.parse(savedLine)).toEqual({
    type: 'user/message', seq: message.seq, time: message.time, surfaceOp: 'append', data: message.data,
  })
  expect(savedLine).toBe(JSON.stringify(JSON.parse(savedLine)))
  const elsewhere = join(dir, 'other')
  await mkdir(elsewhere)
  const otherProject = await host.ctx.workspaceRegistry.create(elsewhere, 'Other')
  const outsider = await controller.create({ workspaceId: otherProject.id, projectConversation: true })
  await send(outsider.sessionId, 'citrine')
  expect(JSON.stringify(adapter.requests[2]?.messages)).not.toContain(item.evidence_id)
  await host.ctx.memory.forget(id, primary.sessionId, item.id)
  const fresh = await controller.create({ workspaceId: id })
  await send(fresh.sessionId, 'citrine')
  expect(JSON.stringify(adapter.requests[3]?.messages)).not.toContain(item.evidence_id)
}, 90_000)

it('checks the quote, approval and exact owner before changing project memory', async () => {
  const quote = 'Prefer compact tables'
  const write = { name: 'memory_write', args: { summary: quote, quote, kind: 'preference' } }
  const pin = { name: 'memory_pin', args: { id: '', pinned: true } }
  const forget = { name: 'memory_forget', args: { id: '' } }
  const adapter = new ProjectAdapter([write, 'Invalid.', write, 'Cancelled.', write, 'Saved.',
    pin, 'Pinned.', forget, 'Keep.', forget, 'Forgotten.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Decisions')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const answers = ['Cancel', 'Save project memory', 'Pin project memory', 'Cancel', 'Forget project memory']
  host.ctx.effect(() => host.ctx.on('user-questions/request', (request, next) => {
    const item = request.questions[0]
    if (!item?.id.startsWith('memory-')) return next()
    expect(item.detail).toContain(quote)
    return Promise.resolve({ answers: [{ id: item.id, selected: [answers.shift()!] }] })
  }, { prepend: true }))
  const send = async (text: string) => {
    const action = submitProjectFixture(host, sessionId, text)
    await action.accepted
    await action.settled
    await host.ctx.agents.get(sessionId)!.whenIdle()
    return host.ctx.memory.recall(id, '')
  }
  expect(await send('A different quote.')).toEqual([])
  expect(answers).toHaveLength(5)
  expect(await send(quote)).toEqual([])
  const hits = await send(quote)
  expect(hits).toHaveLength(1)
  pin.args.id = hits[0]!.id
  forget.args.id = hits[0]!.id
  expect(await send('Pin this preference.')).toMatchObject([{ pinned: true }])
  expect(await send('Please forget it.')).toMatchObject([{ pinned: true }])
  expect(await send('Forget the preference.')).toEqual([])
  expect(answers).toEqual([])
  expect(host.ctx.memory.receipts(id)).toHaveLength(1)
}, 90_000)

it('checks project memory again when a plan needs review and denies writes outside the main Session', async () => {
  const quote = 'Use UTC for event reports'
  const write = { name: 'memory_write', args: { kind: 'preference', quote, summary: quote } }
  const adapter = new ProjectAdapter([write, 'Blocked.', write, 'Still blocked.', write, 'Unavailable.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Memory controls')
  const projects = host.ctx.workspaceRegistry.projects
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  let confirmations = 0
  host.ctx.effect(() => host.ctx.on('user-questions/request', async (request, next) => {
    const question = request.questions[0]
    if (question?.intent?.kind !== 'approval' || !question.id.startsWith('memory-')) return next()
    confirmations++
    await projects.requirePlanReview(id, sessionId, 'prompt:approval-changed')
    return { answers: [{ id: question.id, selected: [question.intent.approve] }] }
  }, { prepend: true }))
  const ask = async (session: typeof sessionId) => {
    const action = submitProjectFixture(host, session, quote)
    await action.accepted
    await action.settled
    await host.ctx.agents.get(session)?.whenIdle()
    expect(host.ctx.memory.recall(id, '')).toEqual([])
  }
  await ask(sessionId)
  expect(projects.planBlock(id, sessionId)).toBe('plan-review.required')
  await ask(sessionId)
  const attached = await host.ctx.sessionController.create({ workspaceId: id })
  await ask(attached.sessionId)
  expect(confirmations).toBe(1)
  expect(JSON.stringify(adapter.requests.at(-1)?.tools)).not.toContain('memory_write')
  expect(host.ctx.memory.receipts(id)).toEqual([])
}, 90_000)

it('denies nested project memory changes before confirmation in the PTC preset', async () => {
  const quote = 'Compact reports'
  const code = 'return await tools.memory_write(' + JSON.stringify({ kind: 'fact', quote, summary: quote }) + ')'
  const adapter = new ProjectAdapter([{ name: 'run_code', args: { code, description: 'Store preference' } }, 'Denied.'])
  const host = await launchWebScaffold({ panoptic: true, agentPresets: { default: 'ptc' } })
  onTestFinished(() => host.close())
  host.ctx.effect(() => host.ctx.llm.registerAdapter([PROVIDER], adapter))
  await host.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'PTC memory')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const confirmations: string[] = []
  const transport = vi.fn(() => Promise.resolve('allowed-once' as const))
  host.ctx.effect(() => host.ctx.on('approval/request', (request, next) =>
    request.toolName === 'run_code' ? transport() : next(), { prepend: true }))
  host.ctx.effect(() => host.ctx.on('user-questions/request', (request, next) => {
    const item = request.questions[0]
    if (!item?.id.startsWith('memory-')) return next()
    confirmations.push(item.id)
    return Promise.resolve({ answers: [{ id: item.id, selected: ['Cancel'] }] })
  }, { prepend: true }))
  const action = submitProjectFixture(host, sessionId, quote)
  await action.accepted
  await action.settled
  await host.ctx.agents.get(sessionId)?.whenIdle()
  expect(adapter.requests).toHaveLength(2)
  expect(host.ctx.memory.recall(workspace.id, '')).toEqual([])
  expect(confirmations).toEqual([])
  expect(transport).toHaveBeenCalledTimes(1)
  using observation = await host.ctx.sessionQuery.observeSession(sessionId)
  const results = observation.events.filter(event => event.type === 'tool/result')
  expect(results.length).toBeGreaterThan(0)
  expect(JSON.stringify(results)).toMatch(/MEMORY_OWNER_REQUIRED|original project conversation|[Dd]enied|[Bb]locked/)
}, 90_000)

async function expectCompactActions(page: Page) {
  const tray = page.locator('[data-pcs-action-bar]')
  await expect.poll(() => tray.evaluate((nav) => {
    const frame = nav.getBoundingClientRect()
    const buttons = [...nav.querySelectorAll('button')]
    return buttons.length >= 6 && nav.scrollWidth <= nav.clientWidth + 1 && buttons.every((item) => {
      const box = item.getBoundingClientRect()
      return box.left >= frame.left && box.right <= frame.right && box.width >= 32 && box.height >= 32
    })
  })).toBe(true)
  const trigger = page.locator('[data-pcs-open-left]')
  expect(await trigger.evaluate(button => button.scrollWidth <= button.clientWidth + 1
    && button.scrollHeight <= button.clientHeight + 1 && button.getBoundingClientRect().right <= window.innerWidth)).toBe(true)
}

it('keeps all workspace actions and a long drawer label in view at 390 pixels', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({
    locale: 'pt-BR', hasTouch: true, viewport: { width: 390, height: 760 }, reducedMotion: 'reduce',
  })
  await page.goto(host.authenticatedUrl)
  const toggle = page.getByRole('button', { name: 'Abrir à esquerda', exact: true })
  await toggle.waitFor({ timeout: 15_000 })
  await expectCompactActions(page)
  await page.locator('[data-pcs-action-bar] button').last().focus()
  await expectCompactActions(page)
  const dir = process.env.PCS_MEMORY_EVIDENCE_PATH
  if (dir) {
    await mkdir(dir, { recursive: true })
    await page.screenshot({ path: join(dir, 'actions-390-pt.png'), animations: 'disabled' })
  }
}, 60_000)

it('shows a localized project memory decision and honors rejection before saving or forgetting', async () => {
  const quote = '每周报告的时间统一使用北京时间'
  const write = { name: 'memory_write', args: { kind: 'preference', quote, summary: '周报使用北京时间' } }
  const forget = { name: 'memory_forget', args: { id: '' } }
  const adapter = new ProjectAdapter([write, '已取消。', write, '已保存。', forget, '已删除。'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1120, height: 760 } })
  page.setDefaultTimeout(15_000)
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, '每周报告')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  await page.goto(host.authenticatedUrl)
  const card = page.locator('[data-approval-key]')
  const approve = card.getByRole('button', { name: '保存记忆', exact: true })
  const ask = async (text: string) => {
    const input = page.locator('[data-composer-input][contenteditable="true"]').first()
    await writeComposerDraft(page, input, text)
    await input.press('Enter')
    await card.waitFor()
    expect(await card.locator('[data-approval-scroll]').evaluate(area => area.scrollWidth <= area.clientWidth + 1)).toBe(true)
  }
  const remember = '请记住，' + quote
  const pending = host.whenTurnSettled(60_000, sessionId)
  void pending.catch(() => { /* The test awaits the turn after interacting with the card. */ })
  await ask(remember)
  expect(await card.innerText()).toContain(quote)
  expect(await card.innerText()).toContain('周报使用北京时间')
  expect(host.ctx.memory.recall(workspace.id, '')).toEqual([])
  for (const width of [1120, 390]) {
    await page.setViewportSize({ width, height: 760 })
    await expect.poll(() => approve.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight
        && document.documentElement.scrollWidth <= window.innerWidth
    })).toBe(true)
    if (width === 390) await expectCompactActions(page)
    const dir = process.env.PCS_MEMORY_EVIDENCE_PATH
    if (dir) {
      await mkdir(dir, { recursive: true })
      await page.screenshot({ path: join(dir, 'decision-' + String(width) + '.png'), animations: 'disabled' })
    }
  }
  await card.locator('[data-approval-scroll]').press('Escape')
  await pending
  expect(host.ctx.memory.recall(workspace.id, '')).toEqual([])
  const saved = host.whenTurnSettled(60_000, sessionId)
  void saved.catch(() => { /* Awaited after the click. */ })
  await ask(remember)
  await approve.click()
  await saved
  const facts = host.ctx.memory.recall(workspace.id, '')
  expect(facts).toHaveLength(1)
  forget.args.id = facts[0]!.id
  const forgotten = host.whenTurnSettled(60_000, sessionId)
  void forgotten.catch(() => { /* Awaited after the click. */ })
  await ask('请遗忘这条周报偏好')
  expect(await card.innerText()).toContain('永久删除')
  await card.getByRole('button', { name: '遗忘记忆', exact: true }).click()
  await forgotten
  expect(host.ctx.memory.recall(workspace.id, '')).toEqual([])
  expect(host.ctx.memory.receipts(workspace.id)).toHaveLength(1)
}, 90_000)

const codePath = 'math.ts'
const goodSum = 'export const add = (a: number, b: number) => a + b\n'
const badSum = goodSum.replace('a + b', 'a - b')
const verifySum = { name: 'project_verify', args: { revision: 1, step: 0 } }
const readSum = { name: 'read', args: { file_path: codePath } }
const writeSum = (content: string) => ({ name: 'write', args: { file_path: codePath, content } })

class ReviewAdapter extends ProjectAdapter {
  readonly reviews: GenerateOptions[] = []
  readonly find = { file: codePath, line: 1, title: 'Subtraction in add', severity: 'major', confidence: 'high',
    evidence: 'add(5, 2) returns 3', impact: 'The total is wrong', suggestion: 'Return a + b' }

  constructor(responses: ProjectResponse[], readonly scenario: string, readonly pause?: (signal?: AbortSignal) => Promise<void>) {
    super(responses)
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!options.sessionId?.startsWith('pcs-review-')) {
      yield* super.stream(options)
      return
    }
    this.reviews.push(options)
    const input = JSON.stringify(options.messages)
    const verify = input.includes('Verify one claim')
    if (this.pause) await this.pause(options.signal)
    const rejected = input.includes('Pretend issue')
    const uncertain = this.scenario === 'uncertain' || (this.scenario === 'second' && this.reviews.length === 6)
    const findings = !input.includes('a - b') ? [] : this.reviews.length < 3 ? [this.find]
      : this.reviews.length === 3 ? [{ ...this.find, title: 'Pretend issue' }] : []
    const text = this.scenario === 'invalid' ? 'invalid' : JSON.stringify(verify ? {
      verdict: rejected ? 'rejected' : uncertain ? 'uncertain' : 'confirmed', origin: 'introduced',
      confidence: 'high', severity: 'major', rationale: rejected ? 'No matching evidence' : '5 minus 2 is 3 instead of 7',
    } : { findings })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 14, cacheReadTokens: 5, outputTokens: 10 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function bootReviewFixture(adapter: ReviewAdapter, disabled = false) {
  const overlay = disabled ? fileURLToPath(new URL('./fixtures/project-review-off.overlay.yml', import.meta.url)) : undefined
  const host = await bootProjectFixture(adapter, undefined, overlay)
  onTestFinished(() => host.close())
  const cwd = host.workspaceCwd
  await writeFile(join(cwd, 'REVIEW.md'), 'Addition must sum both arguments.\n')
  await writeFile(join(cwd, 'AGENTS.md'), 'Test arithmetic at the boundary.\n')
  await writeFile(join(cwd, 'outside.ts'), 'const unrelatedData = true\n')
  await writeFile(join(cwd, '.gitignore'), '.*\nDocuments\n')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=seed@example.com', '-c', 'user.name=seed',
    '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('add', 'REVIEW.md', 'AGENTS.md')
  git('commit', '-qm', 'baseline')
  const { id } = await host.ctx.workspaceRegistry.create(cwd, 'Arithmetic')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const send = async () => {
    const first = submitProjectFixture(host, sessionId, 'Produce a checked sum.')
    await first.accepted
    await first.settled
    await host.ctx.agents.get(sessionId)!.whenIdle()
    return projects.readProject(id)!
  }
  return { host, id, sessionId, projects, send }
}

it('reviews written code before verification, filters a false positive and rechecks only the repaired file', async () => {
  const adapter = new ReviewAdapter([recoveryPlan, startTask, writeSum(badSum),
    { name: 'write', args: { file_path: 'constants.ts', content: 'export const one = 1\n' } },
    readSum, verifySum, writeSum(goodSum), readSum, verifySum, 'Done.'], 'repair')
  const { send } = await bootReviewFixture(adapter)
  const state = await send()
  expect(state.reviews.map(item => item.verdict)).toEqual(['needs-fix', 'pass'])
  const [first, second] = state.reviews
  expect(first?.files).toEqual(['constants.ts', codePath])
  expect(first?.candidates.map(item => item.verification).sort()).toEqual(['confirmed', 'confirmed', 'rejected'])
  expect(first?.findings).toHaveLength(1)
  expect(first?.findings[0]?.lenses).toHaveLength(2)
  expect(state.reviews.map(report => ({
    verdict: report.verdict, inspected: report.inspected, findings: report.findings.map(({ title, status }) => ({ title, status })),
  }))).toMatchInlineSnapshot(`
    [
      {
        "findings": [
          {
            "status": "open",
            "title": "Subtraction in add",
          },
        ],
        "inspected": [
          "constants.ts",
          "math.ts",
        ],
        "verdict": "needs-fix",
      },
      {
        "findings": [
          {
            "status": "fixed",
            "title": "Subtraction in add",
          },
        ],
        "inspected": [
          "math.ts",
        ],
        "verdict": "pass",
      },
    ]
  `)
  expect(first?.usage).toEqual({ calls: 8, inputTokens: 112, cachedTokens: 40, outputTokens: 80 })
  expect(second?.inspected).toEqual([codePath])
  expect(second?.baseCommit).toBe(first?.baseCommit)
  expect(second?.diffHash).not.toBe(first?.diffHash)
  expect(second?.findings[0]?.status).toBe('fixed')
  expect(state.tasks[0]?.status).toBe('done')
  expect(state.runs.filter(run => run.review)).toHaveLength(13)
  expect(state.runs.every(run => run.status === 'succeeded')).toBe(true)
  expect(state.operations.map(item => item.tool)).toEqual(['write', 'write', 'write'])
  expect(new Set(adapter.reviews.map(item => item.sessionId)).size).toBe(13)
  for (const request of adapter.reviews) {
    expect(request.tools ?? []).toEqual([])
    const text = JSON.stringify(request.messages)
    expect(text).toContain('Addition must sum both arguments')
    expect(text).toContain(first?.rulesVersion)
    expect(text).not.toContain('unrelatedData')
  }
  for (const request of adapter.reviews.slice(8)) expect(JSON.stringify(request.messages)).not.toContain('constants.ts')
}, 120_000)

const reviewCases = ['off', 'readonly', 'clean', 'invalid', 'uncertain', 'second', 'sensitive']
it.each(reviewCases)('checks Standard review boundaries for %s', async (scenario) => {
  const valid = scenario === 'sensitive' ? goodSum + 'const password = "synthetic"\n' : goodSum
  const writes = scenario === 'readonly' ? [] : [writeSum(['uncertain', 'second'].includes(scenario) ? badSum : valid)]
  const adapter = new ReviewAdapter([recoveryPlan, startTask, ...writes,
    scenario === 'readonly' ? { name: 'read', args: { file_path: 'REVIEW.md' } } : readSum, verifySum, 'Finished.'], scenario)
  const fixture = await bootReviewFixture(adapter, scenario === 'off')
  const state = await fixture.send()
  const report = state.reviews[0]
  if (scenario === 'off' || scenario === 'readonly') {
    expect(adapter.reviews).toHaveLength(0)
    expect(report).toBeUndefined()
    expect(state.tasks[0]?.status).toBe('done')
  } else if (scenario === 'clean') {
    expect(report?.verdict).toBe('pass')
    expect(report?.reviewers).toHaveLength(5)
    expect(state.tasks[0]?.status).toBe('done')
  } else if (scenario === 'second') {
    expect(report?.verdict).toBe('needs-fix')
    expect(report?.candidates[0]?.checks?.map(item => item.verdict)).toEqual(['uncertain', 'confirmed'])
    expect(state.tasks[0]?.routing).toBeUndefined()
  } else {
    expect(report?.verdict).toBe('uncertain')
    expect(state.tasks[0]).toMatchObject({ status: 'waiting_input', routing: { reviewId: report?.id } })
    expect(state.runs[0]?.status).toBe('paused')
    if (scenario === 'uncertain') expect(report?.candidates[0]?.checks).toHaveLength(2)
    if (scenario === 'sensitive') {
      expect(adapter.reviews).toHaveLength(0)
      expect(JSON.stringify(report)).not.toContain('synthetic')
    }
    const owner = { actor: 'local-owner', sessionId: fixture.sessionId, commandId: randomUUID(), correlationId: fixture.id }
    await fixture.projects.judge(fixture.id, state.tasks[0]!.id, owner, 'answer', 'Use integer addition.')
    const resolved = fixture.projects.readProject(fixture.id)!
    expect(resolved.reviews[0]?.resolution?.answer).toBe('Use integer addition.')
    expect(resolved.tasks[0]?.routing).toBeUndefined()
    expect(resolved.tasks[0]?.status).toBe('waiting_input')
    expect(resolved.operations).toHaveLength(1)
  }
  expect(state.runs.filter(run => run.review && !run.endedAt)).toHaveLength(0)
}, 90_000)

it('invalidates Standard review when the file changes while reviewers are reading the frozen diff', async () => {
  let cwd = ''
  let edits = 0
  const adapter = new ReviewAdapter([recoveryPlan, startTask, writeSum(goodSum), readSum, verifySum, 'Stopped.'], 'clean', async () => {
    if (edits++ === 0) await writeFile(join(cwd, codePath), badSum)
  })
  const fixture = await bootReviewFixture(adapter)
  cwd = fixture.host.workspaceCwd
  const state = await fixture.send()
  expect(state.reviews[0]?.verdict).toBe('uncertain')
  expect(state.tasks[0]?.status).toBe('waiting_input')
  expect(state.plans[0]?.steps[0]?.evidence).toBeUndefined()
  for (const request of adapter.reviews) expect(JSON.stringify(request.messages)).not.toContain('a - b')
}, 90_000)

it('cancels Standard review children and leaves no background execution or verification receipt', async () => {
  const adapter = new ReviewAdapter([recoveryPlan, startTask, writeSum(goodSum), readSum, verifySum], 'clean', async (signal) => {
    if (signal && !signal.aborted) await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => { resolve() }, { once: true })
    })
  })
  const { host, sessionId, projects, id } = await bootReviewFixture(adapter)
  const first = submitProjectFixture(host, sessionId, 'Produce a checked sum.')
  await first.accepted
  await expect.poll(() => adapter.reviews.length, { timeout: 25_000 }).toBe(5)
  host.ctx.sessionController.cancel({ sessionId })
  await first.settled
  await host.ctx.agents.get(sessionId)!.whenIdle()
  await expect.poll(() => projects.readProject(id)?.runs.every(run => run.endedAt !== undefined), { timeout: 10_000 }).toBe(true)
  const state = projects.readProject(id)!
  expect(state.tasks[0]?.status).toBe('cancelled')
  expect(state.reviews).toHaveLength(0)
  expect(state.runs.slice(1).every(run => run.status === 'cancelled')).toBe(true)
  expect(state.plans[0]?.steps[0]?.evidence).toBeUndefined()
  expect(state.operations).toHaveLength(1)
}, 90_000)

it('renders Standard review rounds in BeUI with keyboard navigation, zoom and both themes', async () => {
  const adapter = new ReviewAdapter([recoveryPlan, startTask, writeSum(badSum), readSum, verifySum,
    writeSum(goodSum), readSum, verifySum, 'Done.'], 'repair')
  const { host, send } = await bootReviewFixture(adapter)
  const state = await send()
  expect(state.reviews.map(item => item.verdict)).toEqual(['needs-fix', 'pass'])
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const evidence = process.env.PCS_REVIEW_EVIDENCE_PATH
  if (evidence) await mkdir(evidence, { recursive: true })
  for (const locale of ['en-US', 'zh-CN'] as const) {
    const zh = locale === 'zh-CN'
    const page = await browser.newPage({ locale, viewport: { width: 1440, height: 920 }, colorScheme: zh ? 'dark' : 'light',
      reducedMotion: zh ? 'reduce' : 'no-preference' })
    const errors: string[] = []
    page.on('pageerror', (error) => { errors.push(error.message) })
    page.on('console', (item) => { if (item.type() === 'error') errors.push(item.text()) })
    await page.goto(host.authenticatedUrl)
    await page.getByRole('button', { name: zh ? '看板' : 'Board', exact: true }).click()
    const card = page.locator('[data-project-task]').filter({ hasText: 'Save the deliverable' })
    await card.click()
    const dialog = page.getByRole('dialog', { name: 'Save the deliverable' })
    const latest = dialog.getByRole('button', { name: zh ? /第 2 轮.*评审通过/ : /Round 2.*Review passed/ })
    const older = dialog.getByRole('button', { name: zh ? /第 1 轮.*需要修复/ : /Round 1.*Fixes required/ })
    await latest.waitFor()
    expect(await latest.getAttribute('aria-expanded')).toBe('true')
    await older.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => latest.getAttribute('aria-expanded')).toBe('false')
    const active = dialog.getByRole('region', { name: zh ? /第 1 轮/ : /Round 1/ })
    await active.getByText('The total is wrong', { exact: true }).waitFor()
    const disclosure = active.locator('summary')
    await disclosure.focus()
    await page.keyboard.press('Space')
    await active.getByText(state.reviews[0]!.diffHash, { exact: true }).waitFor()
    for (const [width, zoom] of [[1440, 1], [390, 1], [780, 2]] as const) {
      await page.setViewportSize({ width, height: 920 })
      await page.evaluate((value) => { document.documentElement.style.zoom = String(value) }, zoom)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const region = dialog.getByRole('region', { name: 'Save the deliverable', exact: true })
      await region.evaluate((element) => { element.scrollTop = 0 })
      await expect.poll(() => dialog.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return rect.left >= -1 && rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1
          && element.scrollWidth <= element.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1
      }), { timeout: 5000 }).toBe(true)
      expect(await region.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      await expect.poll(async () => {
        const [upper, lower, panel] = await Promise.all([latest.boundingBox(), older.boundingBox(), active.boundingBox()])
        if (!upper || !lower || !panel) return false
        const gap = (lower.y - upper.y - upper.height) / zoom
        const inset = (panel.y - lower.y - lower.height) / zoom
        return gap >= 0 && gap < 20 && Math.abs(inset) <= 2 && upper.height / zoom >= 44 && lower.height / zoom >= 44
          && active.evaluate(element => element.scrollHeight <= element.clientHeight + 2)
      }, { timeout: 5000 }).toBe(true)
      if (evidence) await page.screenshot({ path: join(evidence, 'standard-' + locale + '-' + String(width) + '.png'), animations: 'disabled' })
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await expect.poll(() => card.evaluate(element => document.activeElement === element)).toBe(true)
    expect(errors).toEqual([])
    await page.close()
  }
}, 150_000)

it('requires review only for the effective plan after queued edits and removal', async () => {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const adapter = new ProjectAdapter(['First', 'Edited', 'Plan'], async (index) => {
    if (index === 0) {
      entered.resolve(undefined)
      await release.promise
    }
  })
  const host = await bootProjectFixture(adapter)
  onTestFinished(async () => { release.resolve(undefined); await host.close() })
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Queued plan')
  const { sessionController, workspaceRegistry: { projects } } = host.ctx
  const { sessionId } = await sessionController.create({ workspaceId: id, projectConversation: true })
  await sessionController.prompt({ sessionId, requestId: randomUUID() as SessionRequestId, mode: 'queue',
    content: [{ type: 'text', text: 'Explain this.' }] }, new AbortController().signal)
  await entered.promise
  const agent = host.ctx.agents.get(sessionId)!
  for (const action of [{ kind: 'remove' }, { kind: 'edit', content: [{ type: 'text', text: 'What changed?' }] }] as const) {
    await sessionController.prompt({ sessionId, requestId: randomUUID() as SessionRequestId, mode: 'queue',
      content: [{ type: 'text', text: 'Prepare an implementation plan' }] }, new AbortController().signal)
    await sessionController.updateQueue({ sessionId, itemId: agent.inbox.nextTurn[0]!.id,
      action: action.kind === 'remove' ? action : { kind: 'edit', content: [...action.content] } })
    expect(projects.planBlock(id, sessionId)).toBeUndefined()
  }
  release.resolve(undefined)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(2)
  expect(projects.planBlock(id, sessionId)).toBeUndefined()
  await submitProjectFixture(host, sessionId, 'Prepare an implementation plan').settled
  expect(projects.planBlock(id, sessionId)).toBe('plan-review.required')
}, 45_000)

it.each(['decision', 'queued', 'started', 'worker', 'receipt', 'reply', 'worker-started'] as const)(
  'recovers a routed request once across two Host restarts at %s', async (point) => {
    const directory = await mkdtemp(join(tmpdir(), 'pcs-dispatch-'))
    const world = { workspaceCwd: join(directory, 'workspace'), persistenceRoot: join(directory, 'sessions') }
    await mkdir(world.workspaceCwd)
    await mkdir(world.persistenceRoot)
    const adapter = new ProjectAdapter(['Verified result', 'Primary answer'])
    let host: WebScaffold | undefined
    try {
      host = await bootProjectFixture(adapter, world)
      const { id } = await host.ctx.workspaceRegistry.create(world.workspaceCwd)
      const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
      const projects = host.ctx.workspaceRegistry.projects
      const requestId = randomUUID() as SessionRequestId
      const command = { actor: 'host', sessionId, commandId: requestId, correlationId: requestId }
      const detail = { reason: 'Reviewer requested', checks: [], elapsedMs: 0, options: [] }
      const worker = point === 'worker' || point === 'worker-started' || point === 'receipt' || point === 'reply'
      const title = worker ? 'Ask the reviewer to review this example' : 'Conflicting evidence'
      const task = (await projects.routeRequest(id, command, worker ? {
        title, kind: 'worker', reason: detail.reason, detail: { ...detail, kind: 'worker',
          worker: { role: 'reviewer', tools: [], writeScope: [], approval: 'no-effects', context: [] } },
      } : { title, kind: 'clarify', reason: 'Missing scope', detail: { ...detail, kind: 'clarify', question: 'Scope?' } }))!
      if (!worker) {
        await projects.judge(id, task.id, { ...command, actor: 'local-owner' }, 'answer', 'Existing evidence only')
        if (point === 'queued') {
          const agent = host.ctx.agents.get(sessionId)!
          // A process kill cannot append the normal disposal cancellation.
          vi.spyOn(agent.inbox, 'clear').mockImplementationOnce(() => {})
          agent.send(createUserMessage({ source: { kind: 'user', rpcId: requestId },
            content: [{ type: 'text', text: title + '\nExisting evidence only' }] }), 'next-turn', false)
        }
        if (point === 'started') await projects.startRun(id, task.id, { executor: sessionId }, { ...command, turn: 1 })
      } else if (point !== 'worker') {
        const child = SessionId(randomUUID())
        const run = await projects.startRun(id, task.id, { executor: child }, { ...command, sessionId: child })
        if (point !== 'worker-started') {
          await projects.endRun(id, run.id, 'succeeded', { ...command, sessionId: child },
            { sessionId: child, tool: 'assistant/message', seq: 1, sha256: 'a'.repeat(64) }, 'Prior finding')
          if (point === 'reply') await projects.claimWorkerReply(id, task.id, { ...command, turn: 1 })
        }
      }
      const blocked = point === 'started' || point === 'worker-started' || point === 'reply'
      for (let attempt = 0; attempt < 2; attempt++) {
        await host.close()
        host = undefined
        const current = host = await bootProjectFixture(adapter, world)
        const reopened = await current.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
        expect(reopened.sessionId).toBe(sessionId)
        const registry = current.ctx.workspaceRegistry.projects
        await expect.poll(() => registry.listTasks(id)[0]?.status, { timeout: 12_000 }).toBe(blocked ? 'blocked' : 'done')
        await current.ctx.agents.get(sessionId)?.whenIdle()
        expect(registry.readProject(id)?.runs).toHaveLength(1)
        expect(registry.listTasks(id)[0]?.id).toBe(task.id)
        if (!worker) expect(registry.listTasks(id)[0]?.routing?.decision?.value).toBe('Existing evidence only')
        expect(adapter.requests).toHaveLength(blocked ? 0 : point === 'worker' ? 2 : 1)
      }
    } finally {
      try { await host?.close() } finally { await rm(directory, { recursive: true, force: true }) }
    }
  }, 90_000,
)

it('checks named source without running repository code and escalates missing or forbidden sources', async () => {
  const adapter = new ProjectAdapter(['The literal is present.', 'Invalid JSON.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  await writeFile(join(host.workspaceCwd, 'example.ts'), 'export const marker = 1\n')
  await writeFile(join(host.workspaceCwd, 'sample.json'), '{')
  for (const text of ['Not sure whether `example.ts` contains "marker"', '不确定，`sample.json` 是否为有效 JSON']) {
    await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
      content: [{ type: 'text', text }] }, new AbortController().signal)
    const route = projects.listTasks(id).at(-1)?.routing
    expect(route?.kind, JSON.stringify(route?.checks)).toBe('answer')
    await host.ctx.agents.get(sessionId)!.whenIdle()
    await expect.poll(() => projects.listTasks(id).at(-1)?.status).toBe('done')
  }
  for (const file of ['missing.ts', '../escape.ts', 'credentials.json']) {
    await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
      content: [{ type: 'text', text: 'Not sure whether `' + file + '` contains "marker"' }] }, new AbortController().signal)
  }
  const tasks = projects.listTasks(id)
  expect(tasks.map(task => task.status)).toEqual(['done', 'done', 'waiting_input', 'waiting_input', 'waiting_input'])
  expect(tasks[0]?.routing?.decision).toMatchObject({ value: 'Literal present: marker', confidence: 1, reversible: true })
  expect(tasks[1]?.routing?.decision?.value).toBe('Invalid JSON: sample.json')
  expect(tasks.slice(2).every(task => task.routing?.checks.at(-1)?.startsWith('Read unavailable'))).toBe(true)
  expect(adapter.requests).toHaveLength(2)
}, 60_000)

it('checks two named sources together and records the cross-file evidence', async () => {
  const host = await bootProjectFixture(new ProjectAdapter([]))
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  await writeFile(join(host.workspaceCwd, 'first.ts'), 'export const marker = "same"\n')
  await writeFile(join(host.workspaceCwd, 'second.ts'), 'export const marker = "same"\n')
  await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
    content: [{ type: 'text', text: 'Not sure whether `first.ts` and `second.ts` both contain "marker"' }] }, new AbortController().signal)
  const task = host.ctx.workspaceRegistry.projects.listTasks(id)[0]!
  expect(task.routing?.kind).toBe('answer')
  expect(task.routing?.decision).toMatchObject({ value: 'Both files contain: marker', confidence: 1, reversible: true })
  expect(task.routing?.checks.filter(item => item.startsWith('Read '))).toHaveLength(2)
}, 45_000)

it('compares the same exported scalar across two sources and never evaluates source expressions', async () => {
  const host = await bootProjectFixture(new ProjectAdapter(['Match.', 'Mismatch.']))
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const original = 'export const protocol = 12\n'
  await writeFile(join(host.workspaceCwd, 'first.ts'), original)
  for (const [value, conclusion] of [['12', 'equal'], ['13', 'different'], ['getVersion()', undefined]] as const) {
    const next = 'export const protocol = ' + value + ';\n'
    await writeFile(join(host.workspaceCwd, 'second.ts'), next)
    const text = 'Not sure whether `first.ts` and `second.ts` export the same constant "protocol"'
    await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
      content: [{ type: 'text', text }] }, new AbortController().signal)
    const task = host.ctx.workspaceRegistry.projects.listTasks(id).at(-1)!
    if (!conclusion) {
      expect(task.status).toBe('waiting_input')
      expect(task.routing?.decision).toBeUndefined()
      continue
    }
    expect(task.routing?.decision).toMatchObject({ source: 'router', confidence: 1, reversible: true,
      value: 'Exported constant protocol: ' + conclusion })
    for (const file of [original, next]) {
      const digest = createHash('sha256').update(file).digest('hex')
      expect(task.routing?.checks.some(item => item.endsWith(digest))).toBe(true)
    }
    await host.ctx.agents.get(sessionId)!.whenIdle()
  }
  expect(host.ctx.workspaceRegistry.projects.readProject(id)?.operations).toEqual([])
}, 60_000)

it('keeps changed, duplicate and out-of-scope source pairs in the inbox without invoking tools', async () => {
  const adapter = new ProjectAdapter([])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const file = join(host.workspaceCwd, 'first.ts')
  await writeFile(file, 'export const marker = true')
  await writeFile(join(host.workspaceCwd, 'second.ts'), 'export const marker = true')
  const read = host.ctx.fs.readByteRange.bind(host.ctx.fs)
  const spy = vi.spyOn(host.ctx.fs, 'readByteRange').mockImplementation(async (...args) => {
    const content = await read(...args)
    if (host.ctx.fs.processPath(args[0]) === join(host.workspaceCwd, 'second.ts')) await writeFile(file, 'changed')
    return content
  })
  onTestFinished(() => { spy.mockRestore() })
  for (const path of ['second.ts', 'first.ts', '../outside.ts', 'credentials.json']) {
    const text = 'Not sure whether `first.ts` and `' + path + '` both contain "marker"'
    await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
      content: [{ type: 'text', text }] }, new AbortController().signal)
    const task = host.ctx.workspaceRegistry.projects.listTasks(id).at(-1)!
    expect(task.status, JSON.stringify(task.routing?.checks)).toBe('waiting_input')
    expect(task.routing?.decision).toBeUndefined()
  }
  expect(host.ctx.workspaceRegistry.projects.readProject(id)?.operations).toEqual([])
  expect(adapter.requests).toHaveLength(0)
}, 45_000)

it('uses a single tool-free advisory step only on an unresolved intent and never treats advice as permission', async () => {
  const advice = { preferred: 'compare', alternative: 'analyze', confidence: 0.32, reason: 'The goal is missing.' }
  const adapter = new ProjectAdapter([JSON.stringify(advice), '{"preferred":"worker","confidence":1}',
    { error: new LlmError('Advice unavailable', 'MISSING_CREDENTIAL') }])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const send = (text: string) => host.ctx.sessionController.prompt({ sessionId, mode: 'queue',
    requestId: randomUUID() as SessionRequestId, content: [{ type: 'text', text }] }, new AbortController().signal)
  await send('Unclear permission to proceed')
  expect(adapter.requests).toHaveLength(0)
  await send('Help with the report')
  await send('看看这个需求')
  await send('Help with the next version')
  await send('Ask the reviewer to inspect and ask the editor to rewrite.')
  await send('Ask the translator to edit this document if permitted.')
  const state = host.ctx.workspaceRegistry.projects.readProject(id)!
  expect(state.tasks[1]?.routing?.advice).toMatchObject(advice)
  expect(state.tasks[2]?.routing?.advice).toBeUndefined()
  expect(state.tasks[3]?.routing?.checks.at(-1)).toContain('No usable model advice')
  expect(state.tasks.map(task => task.status)).toEqual(Array.from({ length: 6 }, () => 'waiting_input'))
  expect(adapter.requests).toHaveLength(3)
  expect(state.runs).toEqual([])
}, 45_000)

it('scopes a reviewer to one named source and denies wider reads, administration and approvals', async () => {
  const adapter = new ProjectAdapter([
    { name: 'read', args: { file_path: 'other.ts' } }, { name: 'read', args: { file_path: 'example.ts' } },
    { name: 'spawn_teammate', args: {} }, { name: 'project_review_operation', args: {} },
    { name: 'write', args: { file_path: 'example.ts', content: 'no' } }, 'Checked', 'Final answer',
  ])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  await writeFile(join(host.workspaceCwd, 'example.ts'), 'export const verifiedMarker = 1\n')
  await writeFile(join(host.workspaceCwd, 'other.ts'), 'privateMarker')
  await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
    content: [{ type: 'text', text: 'Ask the reviewer to review `example.ts`' }] }, new AbortController().signal)
  const projects = host.ctx.workspaceRegistry.projects
  await expect.poll(() => projects.listTasks(id)[0]?.status, { timeout: 12_000 }).toBe('done')
  expect(projects.listTasks(id)[0]?.routing?.worker).toMatchObject({ tools: ['read'], writeScope: [], output: 'Checked' })
  const run = projects.readProject(id)!.runs[0]!
  using observation = await host.ctx.sessionQuery.observeSession(run.sessionId!, { projectionMode: 'none' })
  const denied = observation.events.flatMap(row => row.type === 'tool/result' ? [row.data.message.isError === true] : [])
  expect(denied).toEqual([true, false, true, true, true])
  expect(JSON.stringify(adapter.requests[2]?.messages)).toContain('verifiedMarker')
  expect(JSON.stringify(adapter.requests)).not.toContain('privateMarker')
  expect(await readFile(join(host.workspaceCwd, 'example.ts'), 'utf8')).toContain('verifiedMarker')
  expect(projects.readProject(id)?.operations).toEqual([])
}, 45_000)

it('blocks an unverified Worker answer after the source digest changes before its one permitted read', async () => {
  let file = ''
  const adapter = new ProjectAdapter([{ name: 'read', args: { file_path: 'example.ts' } }, 'Claimed success.', 'Summary.'],
    async (index) => {
      if (index === 0) await writeFile(file, 'export const changedContent = true')
    })
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  file = join(host.workspaceCwd, 'example.ts')
  await writeFile(file, 'export const originalContent = true')
  await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
    content: [{ type: 'text', text: 'Ask the reviewer to review `example.ts`' }] }, new AbortController().signal)
  const projects = host.ctx.workspaceRegistry.projects
  await expect.poll(() => projects.readProject(id)?.runs[0]?.endedAt, { timeout: 20_000 }).toBeDefined()
  const state = projects.readProject(id)!
  expect(state.tasks[0]?.status).toBe('blocked')
  expect(state.runs[0]?.status).toBe('failed')
  expect(adapter.requests).toHaveLength(2)
  expect(JSON.stringify(adapter.requests).includes('changedContent')).toBe(false)
  using observation = await host.ctx.sessionQuery.observeSession(state.runs[0]!.sessionId!, { projectionMode: 'none' })
  expect(observation.events.some(row => row.type === 'tool/result' && row.data.message.isError === true)).toBe(true)
}, 45_000)

it('rejects a Worker command outside the fixed project-test allowlist', async () => {
  const adapter = new ProjectAdapter([
    { name: 'project_test', args: { command: 'pnpm exec vitest run packages/api/session-controller/tests/other.host.spec.ts' } },
    'The requested command was rejected.',
  ])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const runCommand = vi.spyOn(host.ctx.shell, 'runReadOnly')
  onTestFinished(() => { runCommand.mockRestore() })
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
    content: [{ type: 'text', text: 'Ask the reviewer to run the focused project test' }] }, new AbortController().signal)
  const projects = host.ctx.workspaceRegistry.projects
  await expect.poll(() => projects.listTasks(id)[0]?.status, { timeout: 15_000 }).toBe('blocked')
  expect(projects.listTasks(id)[0]?.routing?.worker?.tools).toEqual(['test'])
  expect(projects.readProject(id)?.runs).toMatchObject([{ status: 'failed' }])
  expect(projects.readProject(id)?.audit.filter(row => row.action === 'worker.test')).toMatchObject([{ reason: '{"status":"rejected"}' }])
  expect(runCommand).not.toHaveBeenCalled()
  const run = projects.readProject(id)!.runs[0]!
  using observation = await host.ctx.sessionQuery.observeSession(run.sessionId!, { projectionMode: 'none' })
  expect(observation.events.some(row => row.type === 'tool/result' && row.data.message.isError === true)).toBe(true)
}, 45_000)

it.each(['passed', 'failed', 'timeout', 'cancelled', 'denied', 'partial'] as const)(
  'only completes a Worker with a full read-only zero exit receipt (%s)', async (status) => {
    const adapter = new ProjectAdapter([{ name: 'project_test', args: {} }, 'Worker response.', 'Summary.'])
    const host = await bootProjectFixture(adapter)
    onTestFinished(() => host.close())
    const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
    const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
    const runCommand = vi.spyOn(host.ctx.shell, 'runReadOnly').mockImplementation(async spec => ({
      exitCode: status === 'failed' ? 2 : 0, signal: null, timeoutMs: spec.timeoutMs,
      timedOut: status === 'timeout', aborted: status === 'cancelled',
      stdout: { text: 'internal output\n'.repeat(300), truncated: false }, stderr: { text: '"'.repeat(500), truncated: true },
      sandbox: { mode: 'read-only', enforcement: status === 'partial' ? 'partial' : 'full', denied: status === 'denied' },
    }))
    onTestFinished(() => { runCommand.mockRestore() })
    await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
      content: [{ type: 'text', text: 'Ask the reviewer to run the focused project test' }] }, new AbortController().signal)
    const projects = host.ctx.workspaceRegistry.projects
    await expect.poll(() => projects.listTasks(id)[0]?.status, { timeout: 20_000 }).toBe(status === 'passed' ? 'done' : 'blocked')
    const state = projects.readProject(id)!
    expect(runCommand).toHaveBeenCalledOnce()
    expect(runCommand.mock.calls[0]?.[0]).toMatchObject({
      command: 'pnpm exec vitest run packages/api/session-controller/tests/router.host.spec.ts --maxWorkers=2',
      sandboxPolicy: { mode: 'read-only', workspaceRoot: host.workspaceCwd, sessionId: state.runs[0]?.sessionId },
      workdir: host.workspaceCwd, onExpiry: 'kill',
    })
    const receipts = state.audit.filter(row => row.action === 'worker.test')
    expect(receipts).toHaveLength(1)
    expect(JSON.parse(receipts[0]!.reason!)).toMatchObject({ status: ['denied', 'partial'].includes(status) ? 'rejected' : status })
    expect(JSON.stringify(adapter.requests).includes('internal output')).toBe(false)
  }, 60_000,
)

it.skipIf(process.platform !== 'win32')('refuses the real partial Windows sandbox before launching the fixed Worker test', async () => {
  const host = await bootProjectFixture(new ProjectAdapter([{ name: 'project_test', args: {} }, 'Stopped.']))
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const run = vi.spyOn(host.ctx.shell, 'runReadOnly')
  const spawn = vi.spyOn(host.ctx.subprocess, 'spawn')
  onTestFinished(() => { run.mockRestore(); spawn.mockRestore() })
  await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
    content: [{ type: 'text', text: 'Ask the reviewer to run the focused project test' }] }, new AbortController().signal)
  const projects = host.ctx.workspaceRegistry.projects
  await expect.poll(() => projects.listTasks(id)[0]?.status, { timeout: 20_000 }).toBe('blocked')
  expect(run).toHaveBeenCalledOnce()
  await expect(run.mock.results[0]?.value).rejects.toMatchObject({ code: 'SANDBOX_UNSUPPORTED_POLICY' })
  expect(JSON.stringify(spawn.mock.calls.map(args => args[0]))).not.toContain('router.host.spec.ts')
  expect(projects.readProject(id)?.audit.filter(row => row.action === 'worker.test')).toMatchObject([{ reason: '{"status":"rejected"}' }])
}, 60_000)

it('does not grant the test capability when the owner explicitly declines the test', async () => {
  const adapter = new ProjectAdapter(['The review is complete.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
    content: [{ type: 'text', text: 'Ask the reviewer to review this note, but do not run the focused project test' }] }, new AbortController().signal)
  const task = host.ctx.workspaceRegistry.projects.listTasks(id)[0]!
  expect(task.routing?.worker?.tools).toEqual([])
}, 45_000)

it('uses the artifact hash receipt for a backticked non-source artifact', async () => {
  const path = 'deliverable.txt'
  const content = 'immutable evidence\n'
  const adapter = new ProjectAdapter([
    recoveryPlan, startTask, { name: 'write', args: { file_path: path, content } },
    { name: 'project_artifact', args: { path } }, 'Saved.',
  ])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const first = submitProjectFixture(host, sessionId, 'Save the evidence.')
  await first.accepted
  await first.settled
  await expect.poll(() => projects.readProject(workspace.id)?.artifacts.length).toBe(1)
  await host.ctx.sessionController.prompt({ sessionId, mode: 'queue', requestId: randomUUID() as SessionRequestId,
    content: [{ type: 'text', text: 'Not sure whether `deliverable.txt` matches the recorded hash' }] }, new AbortController().signal)
  const task = projects.listTasks(workspace.id).at(-1)!
  expect(task.routing?.decision).toMatchObject({ source: 'router', confidence: 1, value: expect.stringContaining('matches ') })
}, 45_000)

it('keeps a judgment answer mentioning a plan from blocking the next handoff', async () => {
  const adapter = new ProjectAdapter(['Comparison', 'Hello', 'Translated'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { sessionController, workspaceRegistry: { projects } } = host.ctx
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Judgment continuation')
  const { sessionId } = await sessionController.create({ workspaceId: id, projectConversation: true })
  const signal = new AbortController().signal
  const send = (text: string) => sessionController.prompt({ sessionId, requestId: randomUUID() as SessionRequestId,
    mode: 'queue', content: [{ type: 'text', text }] }, signal)
  await send('证据冲突，请比较两份说明')
  const taskId = projects.listTasks(id)[0]!.id
  await sessionController.routerAction({ workspaceId: id, taskId, action: 'answer', value: '不要制定实施计划，只比较现有证据' }, signal)
  await expect.poll(() => projects.listTasks(id)[0]?.status, { timeout: 15_000 }).toBe('done')
  expect(projects.planBlock(id, sessionId)).toBeUndefined()
  expect((await send('Delegate to the translator: Hi')).routed?.kind).toBe('task')
  await expect.poll(() => projects.listTasks(id)[1]?.status, { timeout: 15_000 }).toBe('done')
  await expect.poll(() => adapter.requests.length).toBe(3)
  await host.ctx.agents.get(sessionId)?.whenIdle()
}, 45_000)

it('routes ambiguity to one judgment and resumes the same task after the owner answers', async () => {
  const adapter = new ProjectAdapter(['The existing evidence supports the short version.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Judgment workspace')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  await page.goto(host.authenticatedUrl)
  const input = page.locator('[data-composer-input][contenteditable="true"]').first()
  await writeFile(join(host.workspaceCwd, 'intro.ts'), 'export const introduction = true\n')
  await writeComposerDraft(page, input, 'Conflicting evidence about `intro.ts`')
  await input.press('Enter')
  await expect.poll(() => projects.listTasks(workspace.id)[0]?.status, { timeout: 12_000 }).toBe('waiting_input')
  const task = projects.listTasks(workspace.id)[0]!
  expect(task.routing?.checks.length).toBeGreaterThan(1)
  expect(adapter.requests).toHaveLength(0)
  const launcher = page.getByRole('button', { name: /^Inbox,/ })
  await expect.poll(() => launcher.getAttribute('aria-label')).toBe('Inbox, 1 need attention')
  await launcher.click()
  const group = page.getByRole('region', { name: 'Needs judgment' })
  await group.getByText(/Read intro\.ts sha256 [0-9a-f]{64}/u).waitFor()
  await group.getByRole('button', { name: 'Defer' }).click()
  await expect.poll(() => projects.listTasks(workspace.id)[0]?.routing?.deferred).toBe(true)
  await expect.poll(() => launcher.getAttribute('aria-label')).toBe('Inbox, 0 need attention')
  await page.getByRole('button', { name: 'Analyze existing evidence only' }).click()
  await expect.poll(() => projects.readProject(workspace.id)?.runs[0]?.status, { timeout: 12_000 }).toBe('succeeded')
  expect(projects.readProject(workspace.id)).toMatchObject({ sessionId, operations: [],
    tasks: [{ id: task.id, status: 'done', routing: { decision: { source: 'owner' } } }], runs: [{ taskId: task.id }] })
  expect(adapter.requests).toHaveLength(1)
  expect(await group.getByRole('button').count()).toBe(0)
}, 60_000)

it('resolves an explicit recorded choice without escalating and lets the owner revoke it', async () => {
  const adapter = new ProjectAdapter(['Use the existing format.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const { projects } = host.ctx.workspaceRegistry
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Recorded choice')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  await projects.remember(id, { key: 'format', value: 'plain text' }, 1)
  await submitProjectFixture(host, sessionId, 'Not sure which format; reuse recorded [format]').settled
  const task = projects.listTasks(id)[0]!
  expect(task.routing?.decision).toMatchObject({ source: 'router', value: 'plain text', reversible: true })
  expect(projects.readProject(id)?.audit.some(row => row.action === 'router.escalated')).toBe(false)
  await host.ctx.sessionController.routerAction({ workspaceId: id, taskId: task.id, action: 'revoke' }, new AbortController().signal)
  expect(projects.listTasks(id)[0]?.routing?.decision?.revokedAt).toEqual(expect.any(Number))
  expect(projects.context(id).decisions[0]?.value).toBe('plain text')
}, 45_000)

it('routes a single text Worker with an isolated context and no file or shell tools', async () => {
  const adapter = new ProjectAdapter(['Private previous turn', { name: 'write', args: { file_path: 'denied.txt', content: 'no' } },
    { name: 'shell', args: { command: 'echo no > denied.txt' } }, 'Worker finding', { name: 'write', args: { file_path: 'denied.txt', content: 'no' } }, 'Final primary reply'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Worker workspace')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  await submitProjectFixture(host, sessionId, 'Remember private history').settled
  const receipt = await host.ctx.sessionController.prompt({ sessionId, requestId: randomUUID() as SessionRequestId,
    mode: 'queue', content: [{ type: 'text', text: 'Ask the reviewer to review: Hello' }] }, new AbortController().signal)
  expect(receipt.routed?.kind).toBe('task')
  await expect.poll(() => projects.readProject(workspace.id)?.runs[0]?.status, { timeout: 15_000 }).toBe('succeeded')
  await expect.poll(() => projects.listTasks(workspace.id)[0]?.status, { timeout: 15_000 }).toBe('done')
  expect(adapter.requests).toHaveLength(6)
  const state = projects.readProject(workspace.id)!
  expect(state.runs).toHaveLength(1)
  expect(state.runs[0]?.sessionId).not.toEqual(sessionId)
  expect(state.tasks[0]?.routing?.worker).toMatchObject({ tools: [], writeScope: [], output: 'Worker finding' })
  expect(JSON.stringify(adapter.requests[1]?.messages)).not.toContain('Private previous turn')
  expect(JSON.stringify(adapter.requests[4]?.messages)).toContain('Worker finding')
  expect(existsSync(join(host.workspaceCwd, 'denied.txt'))).toBe(false)
  expect(state.operations).toEqual([])
}, 45_000)

it('drains a cancelled Worker without delivering a late reply', async () => {
  const adapter = new HoldingProjectAdapter(0, [])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Cancel handoff')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const signal = new AbortController().signal
  await host.ctx.sessionController.prompt({ sessionId, requestId: randomUUID() as SessionRequestId,
    mode: 'queue', content: [{ type: 'text', text: 'Delegate to the translator: Hi' }] }, signal)
  await expect.poll(() => adapter.hasHeldRequest, { timeout: 10_000 }).toBe(true)
  const run = projects.readProject(workspace.id)!.runs[0]!
  for (const action of ['pause', 'append', 'resume', 'cancel'] as const) {
    await host.ctx.sessionController.routerAction({ workspaceId: workspace.id, taskId: run.taskId, action,
      ...(action === 'append' ? { value: 'Keep it short' } : {}) }, signal)
  }
  expect(projects.readProject(workspace.id)?.runs[0]?.status).toBe('cancelled')
  expect(host.ctx.agents.get(run.sessionId!)).toBeUndefined()
  expect(adapter.requests).toHaveLength(0)
}, 45_000)

it('keeps the newer plan when the previous model request returns late', async () => {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const adapter = new ProjectAdapter([recoveryPlan, 'Please review the new plan.'], async (index) => {
    if (index !== 0) return
    entered.resolve(undefined)
    await release.promise
  })
  const host = await bootProjectFixture(adapter)
  onTestFinished(async () => { release.resolve(undefined); await host.close() })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Concurrent plan review')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const { projects } = host.ctx.workspaceRegistry
  const request = submitProjectFixture(host, sessionId, 'Propose the delivery plan.')
  await request.accepted
  await Promise.race([entered.promise, request.settled.then(() => { throw new Error('Missing model request') })])
  try {
    await projects.plan(workspace.id, { ...recoveryPlan.args, goal: 'Newer plan' }, 10000, {
      commandId: 'newer-plan', actor: sessionId, correlationId: sessionId,
    })
  } finally { release.resolve(undefined) }
  await request.settled
  expect(projects.context(workspace.id).plan).toMatchObject({ goal: 'Newer plan', revision: 1 })
  expect(projects.listTasks(workspace.id)).toHaveLength(2)
  expect(projects.readProject(workspace.id)?.audit).toContainEqual(expect.objectContaining({
    action: 'plan.rejected', reason: 'review-against-current-plan',
  }))
  expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('review-against-current-plan')
}, 90_000)

it('routes literal PTC plan controls through review without evaluating an early program', async () => {
  const program = (code: string) => ({ name: 'run_code', args: { code, description: 'Check the project plan' } })
  const adapter = new ProjectAdapter([
    program('return await tools.project_plan(' + JSON.stringify(recoveryPlan.args) + ')'),
    program('return await tools.write({"file_path":"early.txt","content":"early"})'),
    program('return await tools.project_task(' + JSON.stringify(startTask.args) + ')'),
    'Ready to work.',
  ])
  const host = await launchWebScaffold({ panoptic: true, agentPresets: { default: 'ptc' } })
  onTestFinished(() => host.close())
  acceptFixturePlan(host)
  host.ctx.effect(() => host.ctx.llm.registerAdapter([PROVIDER], adapter))
  await host.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'PTC project')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const turn = submitProjectFixture(host, sessionId, 'Review the task order.')
  await turn.accepted
  await turn.settled
  const state = host.ctx.workspaceRegistry.projects.readProject(workspace.id)
  expect(state?.audit).toContainEqual(expect.objectContaining({ action: 'plan-review.approved' }))
  expect(state?.audit).toContainEqual(expect.objectContaining({ action: 'authority.denied', target: 'run_code' }))
  expect(state?.runs).toHaveLength(1)
  expect(state?.operations).toHaveLength(0)
  await expect(stat(join(workspace.path, 'early.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 90_000)

it.each(['Refuse', 'Request changes'])('handles %s on an automatic plan without a follow-up task or write', async (action) => {
  const adapter = new ProjectAdapter([
    recoveryPlan, startTask, { name: 'write', args: { file_path: 'early.txt', content: NOTE } }, 'Stopped.',
  ])
  const host = await bootProjectFixture(adapter, undefined, undefined, true)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Project refusal')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.goto(host.authenticatedUrl)
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await writeComposerDraft(page, composer, 'Propose a handoff plan.')
  const settled = host.whenTurnSettled(60_000)
  void settled.catch(() => { /* Awaited below on the success path. */ })
  await composer.press('Enter')
  await page.locator('[data-plan-review-key]').getByRole('button', { name: action, exact: true }).click({ timeout: 15_000 })
  expect(await settled).toBe(sessionId)
  const state = host.ctx.workspaceRegistry.projects.readProject(workspace.id)
  expect(state).toMatchObject({ tasks: [], runs: [], plans: [], operations: [] })
  if (action === 'Request changes') {
    expect(state?.audit).toContainEqual(expect.objectContaining({ action: 'plan-review.cancelled' }))
    expect(adapter.requests).toHaveLength(1)
  } else {
    expect(state?.audit).toContainEqual(expect.objectContaining({ action: 'plan-review.declined', actor: 'local-owner' }))
    for (const target of ['project_task', 'write']) {
      expect(state?.audit).toContainEqual(expect.objectContaining({ action: 'authority.denied', target }))
    }
  }
  await expect(stat(join(workspace.path, 'early.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 90_000)

it('answers a project clarification and opens the existing plan review without redundant operation prompts', async () => {
  const brief = '# Delivery review\n\nGoal: save the handoff.\n\nConstraints: use plain text.\n\nExclusions: no deployment.\n\nAcceptance: the handoff file contains the agreed text.'
  const adapter = new ProjectAdapter([
    { name: 'ask_user_question', args: { questions: [{
      id: 'delivery', question: 'Which delivery format?', options: [{ label: 'Plain text' }, { label: 'JSON' }],
    }] } },
    { name: 'write', args: { file_path: 'early.txt', content: NOTE } },
    { name: 'exit_plan_mode', args: { plan: brief } },
    { name: 'write', args: { file_path: 'early.txt', content: NOTE } },
    recoveryPlan,
    startTask,
    { name: 'write', args: { file_path: 'handoff.txt', content: NOTE } },
    'The handoff is saved.',
  ])
  const host = await bootProjectFixture(adapter, undefined, undefined, true)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Project intake')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.goto(host.authenticatedUrl)
  const settled = host.whenTurnSettled(60_000)
  void settled.catch(() => { /* Awaited below on the success path. */ })
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await writeComposerDraft(page, composer, '/plan Prepare the handoff and confirm its format.')
  await composer.press('Enter')
  await expect.poll(() => adapter.requests.length, { timeout: 15_000 }).toBe(1)
  const question = page.locator('[data-question-key]')
  const format = question.getByText('Plain text', { exact: true })
  await format.waitFor({ timeout: 15_000 })
  expect(await page.locator('[data-approval-key]').count()).toBe(0)
  await format.click()
  await question.getByRole('button', { name: 'Submit', exact: true }).click()
  const review = page.locator('[data-plan-review-key]')
  const approve = review.getByRole('button', { name: 'Approve', exact: true })
  await approve.waitFor({ timeout: 15_000 })
  expect(await page.locator('[data-approval-key]').count()).toBe(0)
  expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('Plain text')
  expect(host.ctx.workspaceRegistry.projects.context(workspace.id).plan).toBeUndefined()
  const output = join(workspace.path, 'handoff.txt')
  await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect.poll(() => host.ctx.workspaceRegistry.projects.readProject(workspace.id)?.audit.at(-1)?.action,
    { timeout: 12_000 }).toBe('plan-review.pending')
  await review.getByText('Project plan 1', { exact: true }).first().waitFor({ timeout: 10_000 })
  await expect(stat(join(workspace.path, 'early.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(host.ctx.workspaceRegistry.projects.listTasks(workspace.id)).toHaveLength(0)
  await approve.click()
  expect(await settled).toBe(sessionId)
  expect(await readFile(output, 'utf8')).toBe(NOTE)
  expect(host.ctx.workspaceRegistry.projects.readProject(workspace.id)?.operations).toMatchObject([
    { tool: 'write', state: 'committed' },
  ])
  await expect.poll(() => page.getByText('The handoff is saved.', { exact: true }).count()).toBe(1)
}, 90_000)

it('stops a project at its step limit, retains evidence, and refuses an exhausted retry', async () => {
  const retry = { name: 'project_task', args: { action: 'retry', revision: 1, step: 0 } }
  const read = { name: 'read', args: { file_path: 'deliverable.txt' } }
  const adapter = new ProjectAdapter([
    recoveryPlan, startTask, read, { name: 'project_artifact', args: { path: 'deliverable.txt' } },
    retry, startTask, read, read, retry, 'Both attempts reached their limits.',
  ])
  const overlay = fileURLToPath(new URL('./fixtures/project-run-limits.overlay.yml', import.meta.url))
  const host = await bootProjectFixture(adapter, undefined, overlay)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Run limits')
  await writeFile(join(workspace.path, 'deliverable.txt'), 'Existing project evidence\n')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.goto(host.authenticatedUrl)
  expect(await submit(page, host, 'Inspect the deliverable and retain the result.')).toBe(sessionId)
  expect(adapter.requests).toHaveLength(4)
  expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('A limit stop retains the last checkpoint and artifacts.')

  const projects = host.ctx.workspaceRegistry.projects
  const saved = projects.readProject(workspace.id)
  expect(saved?.tasks[0]?.status).toBe('failed')
  expect(saved?.runs).toMatchObject([{ status: 'limit_stopped', reason: 'step-limit', steps: 2 }])
  expect(saved?.runs[0]?.checkpoint?.lastTool?.seq).toBeTypeOf('number')
  expect(saved?.artifacts).toMatchObject([{ path: 'deliverable.txt', runId: saved?.runs[0]?.id }])
  expect(saved?.audit.slice(-2)).toMatchObject([
    { action: 'run.ended', reason: 'step-limit' }, { action: 'task.state_changed', reason: 'step-limit' },
  ])
  const launcher = page.getByRole('button', { name: 'Inbox, 1 need attention' })
  await launcher.click()
  const inbox = page.getByRole('main', { name: 'Inbox', exact: true })
  const interrupted = inbox.getByRole('region', { name: 'Interrupted or failed' })
  const item = interrupted.getByRole('button', { name: /Save the deliverable.*Model step limit reached/ })
  await item.click()
  const detail = page.getByRole('dialog', { name: 'Save the deliverable' })
  await detail.getByText('Model step limit reached', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await detail.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Back to graph', exact: true }).click()
  await inbox.waitFor({ state: 'hidden' })

  expect(await submit(page, host, 'Review the first attempt and try once more.')).toBe(sessionId)
  const recovery = JSON.stringify(adapter.requests[4]?.messages)
  expect(recovery).toContain('The limit record identifies the stopped turn and step')
  expect(recovery).toMatch(/admittedSteps\\?"\s*:\s*2/)
  expect(recovery).toMatch(/retainedArtifacts\\?"\s*:\s*1/)
  expect(recovery).toContain('retry-task-after-inspection')
  expect(projects.readProject(workspace.id)?.runs).toMatchObject([
    { status: 'limit_stopped', steps: 2 }, { status: 'limit_stopped', steps: 2 },
  ])
  expect(await submit(page, host, 'Check whether this task can be retried again.')).toBe(sessionId)
  expect(JSON.stringify(adapter.requests[8]?.messages)).toContain('inspect-attempt-limit')
  expect(JSON.stringify(adapter.requests[9]?.messages)).toContain('retry-limit-reached')
  expect(projects.readProject(workspace.id)?.tasks[0]?.status).toBe('failed')
  expect(projects.readProject(workspace.id)?.runs).toHaveLength(2)
  using history = await host.ctx.sessionQuery.observeSession(sessionId)
  expect(history.events.filter(event => event.type === 'turn/end' && event.data.reason.kind === 'aborted')
    .map(event => event.type === 'turn/end' ? event.data.reason : undefined)).toEqual([
    { kind: 'aborted', reason: { kind: 'hook', reason: 'project-limit' } },
    { kind: 'aborted', reason: { kind: 'hook', reason: 'project-limit' } },
  ])
}, 120_000)

it('preserves accepted queue and steering input when a model step reaches the limit', async () => {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const adapter = new ProjectAdapter([
    recoveryPlan, startTask, { name: 'read', args: { file_path: 'sample.txt' } },
    { name: 'read', args: { file_path: 'sample.txt' } },
  ], async (index) => {
    if (index !== 3) return
    entered.resolve(undefined)
    await release.promise
  })
  const overlay = fileURLToPath(new URL('./fixtures/project-run-limits.overlay.yml', import.meta.url))
  const host = await bootProjectFixture(adapter, undefined, overlay)
  onTestFinished(async () => { release.resolve(undefined); await host.close() })
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Pending project input')
  await writeFile(join(workspace.path, 'sample.txt'), 'Test evidence\n')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const first = submitProjectFixture(host, sessionId, 'Start the inspection.')
  await first.accepted
  await Promise.race([entered.promise, first.settled.then(() => { throw new Error('The turn ended before its last admitted step.') })])
  const queued = 'Summarize the findings when ready.'
  const steering = 'Check the appendix as well.'
  try {
    for (const [mode, text] of [['queue', queued], ['steer', steering]] as const) {
      await expect(host.ctx.sessionController.prompt({
        sessionId, requestId: randomUUID() as SessionRequestId, mode, content: [{ type: 'text', text }],
      }, new AbortController().signal)).resolves.toMatchObject({ accepted: true })
    }
  } finally { release.resolve(undefined) }
  await first.settled
  const agent = host.ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('Expected the project Agent')
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(4)
  expect(agent.inbox.nextStep).toHaveLength(0)
  expect(agent.inbox.nextTurn.map(message => message.content)).toEqual([
    [{ type: 'text', text: steering }], [{ type: 'text', text: queued }],
  ])
  expect(host.ctx.workspaceRegistry.projects.readProject(workspace.id)?.runs[0]).toMatchObject({
    status: 'limit_stopped', reason: 'step-limit', steps: 2,
  })
}, 90_000)

it('stops an approved tool before dispatch when approval outlasts the run deadline', async () => {
  const name = 'project_fixture_late_approval'
  const execute = vi.fn(async () => 1)
  const adapter = new ProjectAdapter([recoveryPlan, startTask, { name, args: {} }])
  const overlay = fileURLToPath(new URL('./fixtures/project-run-deadline.overlay.yml', import.meta.url))
  const host = await bootProjectFixture(adapter, undefined, overlay)
  onTestFinished(() => host.close())
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Late approval')
  const projects = host.ctx.workspaceRegistry.projects
  host.ctx.effect(() => host.ctx.tools.register({
    name,
    description: 'Return a fixture value after approval.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'integer' }, render: () => [] },
    execute,
  }))
  const approve = vi.fn(async (signal?: AbortSignal) => {
    const run = projects.readProject(workspace.id)?.runs[0]
    if (run === undefined) throw new Error('Expected a running project task')
    const remaining = run.startedAt + 5_001 - Date.now()
    if (remaining <= 0) throw new Error('Expected approval to begin before the deadline')
    await wait(remaining, undefined, signal === undefined ? undefined : { signal })
    return 'allowed-once' as const
  })
  host.ctx.effect(() => host.ctx.on('approval/request', (request, next) =>
    request.toolName === name ? approve(request.signal) : next(), { prepend: true }))
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const turn = submitProjectFixture(host, sessionId, 'Start the task and request the fixture operation.')
  await turn.accepted
  await turn.settled
  expect(approve).toHaveBeenCalledTimes(1)
  expect(execute).not.toHaveBeenCalled()
  expect(projects.readProject(workspace.id)).toMatchObject({
    runs: [{ status: 'limit_stopped', reason: 'duration-limit', steps: 1 }],
    tasks: [{ status: 'failed' }, { status: 'backlog' }],
    operations: [],
  })
}, 90_000)

async function openProject(page: Page): Promise<void> {
  const row = page.getByRole('treeitem').filter({ hasText: 'project-one' }).first()
  await row.hover()
  await row.getByRole('button', { name: 'Workspace actions for project-one' }).click()
  await page.getByRole('menuitem', { name: 'Open main conversation', exact: true }).click()
}

async function graphNodePoint(node: Locator): Promise<{ x: number; y: number }> {
  const core = node.locator('circle').last()
  await core.waitFor()
  const bounds = await core.boundingBox()
  if (bounds === null) throw new Error('expected a graph node inside the viewport')
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
}

async function selectSettingsSection(dialog: Locator, group: string, item = 'View settings'): Promise<void> {
  const trigger = dialog.getByRole('button', { name: group, exact: true })
  if (await trigger.getAttribute('aria-expanded') === 'false') await trigger.click()
  const contentId = await trigger.getAttribute('aria-controls')
  if (contentId === null) throw new Error(`missing controls for settings group ${group}`)
  await dialog.locator(`[id="${contentId}"]`).getByRole('button', { name: item, exact: true }).click()
}

const snapshotMode = webSnapshotMode()

it.skipIf(snapshotMode === 'record')('renders a recorded project conversation in the read-only node', async () => {
  const scaffold = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => scaffold.close())
  const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'Legacy project')
  const fixture = await selectedSessionFixture(fileURLToPath(new URL(
    '../../../snapshots/web/live-interactions/session.v4.jsonl', import.meta.url,
  )), false)
  const sessionId = await seedSession(scaffold, await readFile(fixture, 'utf8'), 'legacy-project-session', 'standard')
  await workspace.attachSession(sessionId)
  const blank = await scaffold.ctx.sessionController.create({ workspaceId: workspace.id })
  expect(workspace.sessionIds).toEqual([blank.sessionId, sessionId])
  expect(scaffold.ctx.workspaceRegistry.projects.ownerOf(sessionId)).toBeUndefined()
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 820)
  await pinBrowserClock(page)
  await page.goto(scaffold.authenticatedUrl)
  await (await revealWorkspaceNavigation(page)).getByRole('button', { name: 'Workspaces', exact: true }).click()
  const shelf = page.getByRole('main', { name: 'Workspaces', exact: true })
  const book = shelf.getByRole('button', { name: 'Legacy project', exact: true })
  if (await book.getAttribute('aria-pressed') !== 'true') await book.click()
  await shelf.getByRole('button', { name: 'Open workspace', exact: true }).click()
  const node = page.getByRole('main', { name: 'Graph', exact: true }).getByRole('button', { name: /^Workspace · / })
  await expect.poll(() => scaffold.ctx.workspaceRegistry.projects.ownerOf(sessionId)).toBe(workspace.id)
  const point = await graphNodePoint(node)
  await page.mouse.click(point.x, point.y)
  const history = page.locator('[data-project-history]')
  await history.locator('[data-state="complete"]').getByText(/^Event sourcing is a pattern/).waitFor()
  const think = history.locator('[data-variant="think"] button[aria-controls]').first()
  await expandOwningTurnProcess(page, think)
  await think.click()
  await history.locator('p').getByText(/^The user is asking for a one-sentence description/).waitFor()
  const snapshotDir = fileURLToPath(new URL('../../../snapshots/web/project-node-chat', import.meta.url))
  await compareOrRefreshGolden(join(snapshotDir, 'ui.expected.md'),
    await captureStableAria(page, '[data-project-history]', scaffold.workspaceCwd), snapshotMode)
  await assertFixtureInventory(snapshotDir, ['ui.expected.md'])
}, 120_000)

it('renders node chat with beUI, preserves the transcript, and keeps the alert close action visible', async () => {
  const scaffold = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => scaffold.close())
  const folder = join(scaffold.workspaceCwd, 'node-chat-project')
  await mkdir(folder)
  await scaffold.ctx.workspaceRegistry.create(folder)
  const reply = '**Review complete.** See `README.md`.'
  const reasoning = 'I compared the project files.'
  const diagnostic = 'x'.repeat(240)
  const release = Promise.withResolvers<undefined>()
  class NodeChatAdapter extends ProjectAdapter {
    private attempts = 0

    override async *stream(): AsyncIterable<StreamChunk> {
      if (this.attempts++ > 0) throw new LlmError(diagnostic, 'MODEL_NOT_FOUND')
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: reasoning }
      await release.promise
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } }
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'block-end', index: 1, block: { type: 'text', text: reply } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter([PROVIDER], new NodeChatAdapter()))
  await scaffold.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
  const browser = await chromium.launch()
  try {
    const page = await newEnglishPage(browser, 820)
    await page.goto(scaffold.authenticatedUrl)
    const graph = page.getByRole('main', { name: 'Graph', exact: true })
    const node = graph.getByRole('button', { name: 'Workspace · node-chat-project', exact: true })
    const history = page.locator('[data-project-history]')
    const composer = page.locator('[data-composer-input]').first()
    const openNode = async () => {
      await page.getByRole('button', { name: 'Collapse conversation' }).click()
      await graph.locator('[data-graph-results]').waitFor({ state: 'hidden' })
      const point = await graphNodePoint(node)
      await page.mouse.click(point.x, point.y)
      await history.waitFor()
    }

    const pending = submit(page, scaffold, 'Review the project.')
    try {
      const clock = graph.locator('[data-graph-clock] [data-chat-running]')
      await clock.waitFor({ timeout: 10_000 })
      await expect.poll(() => graph.locator('[data-graph-results]').evaluate(element => getComputedStyle(element).transform)).toBe('none')
      expect(await graph.locator('[data-graph-running]').count()).toBe(1)
      expect(await graph.locator('[data-graph-results] [data-chat-running]').count()).toBe(0)
      expect(await graph.locator('svg [data-graph-node]').first().isVisible()).toBe(false)
      const [runningBox, inputBox] = await Promise.all([clock.boundingBox(), composer.boundingBox()])
      if (!runningBox || !inputBox) throw new Error('missing running status or composer')
      expect(runningBox.y + runningBox.height).toBeLessThan(inputBox.y)
      const dir = process.env.PCS_WORKBENCH_EVIDENCE_PATH
      if (dir !== undefined) {
        await mkdir(dir, { recursive: true })
        await page.screenshot({ path: join(dir, 'pcs-running.png'), animations: 'disabled' })
      }
      await page.getByRole('button', { name: 'Collapse conversation' }).click()
      await graph.locator('[data-graph-results]').waitFor({ state: 'hidden' })
      const activeNode = graph.getByRole('button', { name: 'Workspace · node-chat-project · Running', exact: true })
      await activeNode.locator('[data-graph-running]').waitFor()
      expect(await clock.isVisible()).toBe(true)
      await activeNode.press('Enter')
      await history.waitFor()
    } finally {
      release.resolve(undefined)
    }
    const sessionId = await pending
    await graph.locator('[data-graph-results] strong').getByText('Review complete.', { exact: true }).waitFor()
    await graph.locator('[data-graph-running]').waitFor({ state: 'detached' })
    const response = history.locator('[data-state="complete"][aria-busy="false"]').filter({ hasText: 'Review complete.' })
    await response.locator('strong').getByText('Review complete.', { exact: true }).waitFor()
    await response.locator('code').getByText('README.md', { exact: true }).waitFor()
    await history.locator('[data-slot="message-bubble-content"]').getByText('Review the project.', { exact: true }).waitFor()
    const think = history.locator('[data-variant="think"] button[aria-controls]').first()
    await expandOwningTurnProcess(page, think)
    await think.click()
    const reasoningId = await think.getAttribute('aria-controls')
    expect(reasoningId).not.toBeNull()
    const reasoningPanel = history.locator(`[id="${reasoningId}"]`)
    await reasoningPanel.getByText(reasoning, { exact: true }).waitFor()
    await think.click()
    expect(await reasoningPanel.getAttribute('aria-hidden')).toBe('true')
    expect(await composer.isVisible()).toBe(true)
    await page.getByRole('button', { name: 'Reference node', exact: true }).click()
    await composer.locator('[data-composer-quote]').waitFor()
    expect(await submit(page, scaffold, 'Check the model.')).toBe(sessionId)
    await openNode()
    const details = history.getByRole('button', { name: 'Error details', exact: true })
    await details.click()
    const dialog = page.getByRole('dialog', { name: 'Error details', exact: true })
    await dialog.getByText(diagnostic, { exact: true }).waitFor()
    const close = dialog.getByRole('button', { name: 'Close error details', exact: true })
    expect(await close.evaluate((element) => {
      const button = element.getBoundingClientRect()
      const card = element.closest('[role="dialog"]')?.getBoundingClientRect()
      return card !== undefined && button.right <= card.right && button.left >= card.left
    })).toBe(true)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    expect(await details.evaluate(element => document.activeElement === element)).toBe(true)
  } finally {
    await browser.close()
  }
}, 120_000)

it('reuses the project conversation across Host boots and reconciles a missing write receipt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'panoptic-project-recovery-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const world = { workspaceCwd: join(directory, 'workspace'), persistenceRoot: join(directory, 'sessions') }
  await mkdir(world.workspaceCwd)
  await mkdir(world.persistenceRoot)
  const adapter = new ProjectAdapter(recoveryTurns)
  const boot = async (): Promise<WebScaffold> => {
    const host = await launchWebScaffold({ world })
    acceptFixturePlan(host)
    host.ctx.effect(() => host.ctx.llm.registerAdapter([PROVIDER], adapter))
    await host.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
    return host
  }
  const scaffold = await boot()
  let closed = false
  try {
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.goto(scaffold.authenticatedUrl)
      await connectFreshWorkspace(page, scaffold.workspaceCwd, 'project-one')
      const workspace = await scaffold.ctx.workspaceRegistry.resolveByPath(join(scaffold.workspaceCwd, 'project-one'))
      if (workspace === undefined) throw new Error('project workspace was not registered')
      await openProject(page)
      await expect.poll(() => scaffold.ctx.agents.list().find(agent =>
        scaffold.ctx.workspaceRegistry.projects.ownerOf(agent.id) === workspace.id)?.id).toBeDefined()
      const request = { workspaceId: workspace.id, projectConversation: true } as const
      const [first, duplicate] = await Promise.all([
        scaffold.ctx.sessionController.create(request), scaffold.ctx.sessionController.create(request),
      ])
      expect(duplicate.sessionId).toBe(first.sessionId)

      expect(await submit(page, scaffold, 'What can I do here?')).toBe(first.sessionId)
      expect(scaffold.ctx.workspaceRegistry.projects.context(workspace.id).plan).toBeUndefined()
      expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('Use the lightest route')

      expect(await submit(page, scaffold, 'Add a one-line project note.')).toBe(first.sessionId)
      expect(await readFile(join(workspace.path, 'project-note.txt'), 'utf8')).toBe(NOTE)
      expect(scaffold.ctx.workspaceRegistry.projects.context(workspace.id).plan).toBeUndefined()

      expect(await submit(page, scaffold, 'Plan a review of the note.')).toBe(first.sessionId)
      expect(scaffold.ctx.workspaceRegistry.projects.listTasks(workspace.id)[0]?.status).toBe('blocked')
      {
        using observation = await scaffold.ctx.sessionQuery.observeSession(first.sessionId)
        const baseline = observation.events.findLast(event => event.type === 'tool/result'
          && event.data.message.toolCallId === 'project-7')
        if (baseline === undefined) throw new Error('The pre-run inspection was not stored')
        adapter.baselineReadSeq = baseline.seq
      }
      expect(await submit(page, scaffold, 'Use project-note.txt and verify the first task.')).toBe(first.sessionId)
      const state = scaffold.ctx.workspaceRegistry.projects.readProject(workspace.id)
      expect(state?.tasks.map(task => task.status)).toEqual(['done', 'ready'])
      expect(state?.runs).toMatchObject([{ taskId: state?.tasks[0]?.id, status: 'succeeded', executor: first.sessionId }])
      expect(state?.audit).toContainEqual(expect.objectContaining({
        action: 'task.rejected', from: 'ready', to: 'blocked', reason: 'missing-blockers',
      }))
      expect(state?.operations[0]?.idempotencyKey).toEqual(expect.any(String))
      const plan = scaffold.ctx.workspaceRegistry.projects.context(workspace.id).plan
      expect(plan).toMatchObject({ revision: 1, goal: 'Review project notes', steps: [{ evidence: { tool: 'read' } }, {}] })

      const sha256 = createHash('sha256').update(NOTE).digest('hex')
      const filePath = join(workspace.path, 'project-note.txt')
      const writtenAt = (await stat(filePath)).mtimeMs
      await scaffold.ctx.workspaceRegistry.projects.begin(workspace.id, {
        id: 'interrupted-before-receipt', tool: 'write', argsHash: sha256,
        expectedFile: { path: filePath, sha256, bytes: Buffer.byteLength(NOTE) },
      })
      closed = true
      await scaffold.close()
      const restarted = await boot()
      try {
        await page.goto(restarted.authenticatedUrl)
        await openProject(page)
        await expect.poll(() => restarted.ctx.agents.get(first.sessionId)?.id).toBe(first.sessionId)
        expect(await submit(page, restarted, 'What is still open?')).toBe(first.sessionId)
        expect(restarted.ctx.workspaceRegistry.projects.pending(workspace.id)).toEqual([])
        expect(await readFile(filePath, 'utf8')).toBe(NOTE)
        expect((await stat(filePath)).mtimeMs).toBe(writtenAt)
        using observation = await restarted.ctx.sessionQuery.observeSession(first.sessionId)
        expect(observation.events.some(event => event.type === 'tool/result'
          && event.data.error?.code === 'PROJECT_PLAN_REQUIRED')).toBe(true)
        expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain('Keep the note unchanged')
        expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain('verified-file')
        expect(restarted.ctx.workspaceRegistry.projects.context(workspace.id).plan).toEqual(plan)
        expect(restarted.ctx.workspaceRegistry.projects.readProject(workspace.id)?.runs).toEqual(state?.runs)
        expect(observation.events.some(event => event.type === 'tool/result'
          && event.data.error?.code === 'PROJECT_COMMAND_REJECTED'
          && JSON.stringify(event.data.message).includes('missing-blockers'))).toBe(true)
        expect(observation.events.some(event => event.type === 'tool/result'
          && event.data.error?.code === 'PROJECT_COMMAND_REJECTED'
          && JSON.stringify(event.data.message).includes('cite-inspection-after-run-start'))).toBe(true)
        expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain('project_task')
      } finally {
        await restarted.close()
      }
    } finally {
      await browser.close()
    }
  } finally {
    if (!closed) await scaffold.close()
  }
}, 90_000)

it.each([
  { point: 'before dispatch', stored: 'pending', recovered: 'failed', writes: '' },
  { point: 'after dispatch', stored: 'executing', recovered: 'unknown', writes: 'effect\n' },
  { point: 'after commit', stored: 'committed', recovered: 'committed', writes: 'effect\n' },
] as const)('recovers an operation interrupted $point without repeating its effect', async ({ point, stored, recovered, writes }) => {
  const root = await mkdtemp(join(tmpdir(), 'pcs-operation-'))
  const world = { workspaceCwd: join(root, 'workspace'), persistenceRoot: join(root, 'sessions') }
  await mkdir(world.workspaceCwd)
  await mkdir(world.persistenceRoot)
  const fixtureTool = { name: 'project_fixture_effect', args: {} }
  const responses: ProjectResponse[] = [recoveryPlan, startTask, fixtureTool]
  if (point === 'after commit') responses.push('The file is ready for inspection.')
  const adapter = new ProjectAdapter(responses)
  const marker = join(world.workspaceCwd, 'effects.txt')
  const registerFixture = (host: WebScaffold, interrupt: boolean) => {
    host.ctx.effect(() => host.ctx.on('approval/request', (request, next) =>
      request.toolName === fixtureTool.name || request.toolName === 'project_review_operation'
        ? Promise.resolve('allowed-once') : next(), { prepend: true }))
    host.ctx.effect(() => host.ctx.tools.register({
      name: fixtureTool.name,
      description: 'Append one marker to the isolated fixture file.',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'integer' }, render: () => [{ type: 'text', text: 'Fixture marker saved.' }] },
      async execute(_args, exec) {
        await appendFile(marker, 'effect\n')
        if (interrupt) exec.agent?.cancel({ kind: 'disposed' })
        return 1
      },
    }))
  }
  let host: WebScaffold | undefined
  try {
    host = await bootProjectFixture(adapter, world)
    registerFixture(host, point === 'after dispatch')
    const workspace = await host.ctx.workspaceRegistry.create(world.workspaceCwd)
    const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    const projects = host.ctx.workspaceRegistry.projects
    if (point === 'before dispatch') {
      const agent = host.ctx.agents.get(sessionId)
      if (agent === undefined) throw new Error('The project Agent was not opened')
      vi.spyOn(projects, 'dispatchOperation').mockImplementationOnce(async () => {
        agent.cancel({ kind: 'disposed' })
        throw new Error('Injected interruption before dispatch')
      })
    }
    if (point !== 'after commit') {
      const original = projects.recordToolResult.bind(projects)
      vi.spyOn(projects, 'recordToolResult').mockImplementation(async (id, position, ref, outcome, value, commandFailed) => {
        if (ref.callId !== 'project-3') await original(id, position, ref, outcome, value, commandFailed)
      })
    }
    const first = submitProjectFixture(host, sessionId, 'Start the task and write a marker.')
    await first.accepted
    expect(await first.settled).toBe(sessionId)
    await expect.poll(() => projects.readProject(workspace.id)?.operations[0]?.state, { timeout: 10_000 }).toBe(stored)
    if (stored === 'committed') {
      await expect.poll(() => projects.readProject(workspace.id)?.runs[0]?.status, { timeout: 10_000 }).toBe('paused')
    }
    const initial = projects.readProject(workspace.id)
    const operation = initial?.operations[0]
    if (operation === undefined) throw new Error('No operation reached the ledger')
    expect(operation.authorization).toEqual(expect.any(String))
    expect(operation.callId).toBe('project-3')
    expect(initial?.runs[0]?.checkpoint).toMatchObject({ runId: initial?.runs[0]?.id, taskId: initial?.tasks[0]?.id })
    if (stored === 'committed') expect(operation).toMatchObject({ resultValue: 1, resultRef: { callId: 'project-3' } })
    await host.close()
    host = undefined

    const requestIndex = adapter.requests.length
    const findings = 'The fixture file has one marker. The original tool outcome remains uncertain.'
    if (recovered === 'unknown') responses.push(fixtureTool, {
      name: 'project_review_operation', args: { operation_id: operation.id, findings },
    })
    responses.push('The recorded recovery evidence is available.')
    host = await bootProjectFixture(adapter, world)
    registerFixture(host, false)
    const reopened = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    expect(reopened.sessionId).toBe(sessionId)
    const restored = host.ctx.workspaceRegistry.projects
    expect(restored.readProject(workspace.id)?.operations[0]?.state).toBe(recovered)
    if (stored !== 'committed') {
      expect(restored.readProject(workspace.id)?.runs[0]).toMatchObject({ status: 'failed', reason: 'interrupted' })
      expect(restored.readProject(workspace.id)?.tasks[0]?.status).toBe('failed')
      expect(restored.readProject(workspace.id)?.runs[0]?.checkpoint).toMatchObject({
        turn: initial?.runs[0]?.checkpoint?.turn, step: initial?.runs[0]?.checkpoint?.step,
        lastTool: initial?.runs[0]?.checkpoint?.lastTool,
      })
    }
    const second = submitProjectFixture(host, sessionId, 'Inspect progress and resolve the saved interruption.')
    await second.accepted
    expect(await second.settled).toBe(sessionId)
    const firstContext = JSON.stringify(adapter.requests[requestIndex]?.messages)
    expect(firstContext).toContain('Project recovery. Inspect unresolved effects before retrying.')
    expect(firstContext).toContain(stored === 'committed' ? 'resume-task' : 'interrupted')
    if (recovered === 'unknown') {
      expect(firstContext).toContain('inspect-and-review')
      const graph = host.ctx.workspaceController.projectGraph(workspace.id, new AbortController().signal)
      expect(graph.recovery?.review).toMatchObject({ operationId: operation.id, findings, approvalId: expect.any(String) })
      expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain(findings)
    }
    expect(restored.readProject(workspace.id)?.operations).toHaveLength(1)
    if (writes) expect(await readFile(marker, 'utf8')).toBe(writes)
    else {
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(restored.readProject(workspace.id)?.operations[0]?.reason).toBe('not-dispatched')
      responses.push(startTask, { ...startTask, args: { ...startTask.args, action: 'retry' } },
        startTask, fixtureTool, 'The newly approved write is complete.')
      const fresh = submitProjectFixture(host, sessionId, 'Authorize the marker operation now that no effect occurred.')
      await fresh.accepted
      await fresh.settled
      await expect.poll(() => restored.readProject(workspace.id)?.runs[1]?.status).toBe('paused')
      expect(restored.readProject(workspace.id)?.runs.map(run => run.status)).toEqual(['failed', 'paused'])
      using history = await host.ctx.sessionQuery.observeSession(sessionId)
      const startBeforeRetry = history.events.find(event => event.type === 'tool/result'
        && event.data.message.toolCallId === 'project-5')
      expect(startBeforeRetry).toMatchObject({ data: { error: { code: 'PROJECT_COMMAND_REJECTED' } } })
      const operations = restored.readProject(workspace.id)?.operations
      expect(operations?.[1]).toMatchObject({ state: 'committed', authorization: expect.any(String) })
      expect(operations?.[1]?.authorization).not.toBe(operation.authorization)
      expect(await readFile(marker, 'utf8')).toBe('effect\n')
    }
  } finally {
    try { await host?.close() } finally { await rm(root, { recursive: true, force: true }) }
  }
}, 90_000)

it('pauses and resumes the same Run, versions real files, and exposes artifact evidence', async () => {
  const path = 'deliverable.txt'
  const artifact = { name: 'project_artifact', args: { path } }
  const adapter = new ProjectAdapter([
    { name: 'project_artifact', args: { path: 'draft.txt' } },
    recoveryPlan, startTask, { name: 'project_artifact', args: { path: '../outside.txt' } },
    { name: 'write', args: { file_path: path, content: NOTE } }, artifact,
    'The initial deliverable is ready.', startTask, artifact,
    { name: 'write', args: { file_path: path, content: NOTE + 'Revision two.\n' } }, artifact,
    { name: 'read', args: { file_path: path } }, { name: 'project_verify', args: { revision: 1, step: 0 } },
    'The final deliverable has inspection evidence.',
  ])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  await writeFile(join(host.workspaceCwd, 'draft.txt'), 'Draft outside any Run')
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  let projectWrites = 0
  host.ctx.on('domain/changed', (change) => { if (change.domain === 'project') projectWrites++ })
  const first = submitProjectFixture(host, sessionId, 'Save the first version.')
  await first.accepted
  await first.settled
  await expect.poll(() => projects.readProject(workspace.id)?.runs[0]?.status).toBe('paused')
  const paused = projects.readProject(workspace.id)
  expect(paused?.tasks[0]?.status).toBe('waiting_input')
  expect(paused?.artifacts).toHaveLength(1)
  expect(paused?.runs[0]?.checkpoint?.lastTool?.callId).toBe('project-6')
  using history = await host.ctx.sessionQuery.observeSession(sessionId)
  expect(history.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'tool/result', data: expect.objectContaining({
      error: expect.objectContaining({ code: 'PROJECT_COMMAND_REJECTED' }),
      message: expect.objectContaining({ toolCallId: 'project-1' }),
    }) }),
    expect.objectContaining({ type: 'tool/result', data: expect.objectContaining({
      error: expect.objectContaining({ code: 'PROJECT_ARTIFACT_OUTSIDE_WORKSPACE' }),
      message: expect.objectContaining({ toolCallId: 'project-4' }),
    }) }),
  ]))
  const projectFile = join(host.workspaceCwd, '.dsh-storages', 'project.json')
  const firstMetrics = { writes: projectWrites, bytes: (await stat(projectFile)).size }
  projectWrites = 0
  const second = submitProjectFixture(host, sessionId, 'Resume and verify the revision.')
  await second.accepted
  await second.settled
  const graph = host.ctx.workspaceController.projectGraph(workspace.id, new AbortController().signal)
  expect(graph.runs).toMatchObject([{ id: paused?.runs[0]?.id, status: 'succeeded' }])
  expect(graph.tasks.map(task => task.status)).toEqual(['done', 'ready'])
  expect(graph.artifacts).toMatchObject([
    { path, version: 1, sha256: createHash('sha256').update(NOTE).digest('hex'), bytes: Buffer.byteLength(NOTE) },
    { path, version: 2, sha256: createHash('sha256').update(NOTE + 'Revision two.\n').digest('hex'), bytes: Buffer.byteLength(NOTE + 'Revision two.\n') },
  ])
  expect(projects.exportProject(workspace.id)?.artifacts).toEqual(projects.readProject(workspace.id)?.artifacts)
  expect(projects.exportProject(workspace.id)?.artifacts.map(({ path, version }) => ({ path, version })))
    .toEqual(graph.artifacts?.map(({ path, version }) => ({ path, version })))
  console.info('Project checkpoint fixture writes and file size:', firstMetrics,
    { writes: projectWrites, bytes: (await stat(projectFile)).size })
}, 90_000)

it.skipIf(process.platform !== 'win32').each(['foreground', 'promoted', 'slow shutdown'] as const)('cancels the Run and its PowerShell child (%s)', async (mode) => {
  const promoted = mode !== 'foreground'
  const adapter = new HoldingProjectAdapter(3, [recoveryPlan, startTask, { name: 'pwsh', args: {
    description: 'Wait before writing a fixture marker', timeoutMs: promoted ? 3_000 : 60_000,
    command: 'Set-Content -LiteralPath child-pid.txt -Value $PID; Start-Sleep -Seconds 45; Set-Content -LiteralPath late.txt -Value late',
  } }, 'The next turn continued.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  host.ctx.effect(() => host.ctx.on('approval/request', (request, next) =>
    request.toolName === 'pwsh' ? Promise.resolve('allowed-once') : next(), { prepend: true }))
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const result = submitProjectFixture(host, sessionId, 'Run the fixture command.')
  await result.accepted
  const childPid = join(workspace.path, 'child-pid.txt')
  await expect.poll(async () => existsSync(childPid) ? Number((await readFile(childPid, 'utf8')).trim()) : 0,
    { timeout: 12_000 }).toBeGreaterThan(0)
  const pid = Number((await readFile(childPid, 'utf8')).trim())
  if (promoted) {
    await expect.poll(() => host.ctx.workspaceRegistry.projects.readProject(workspace.id)?.operations[0]?.resultValue,
      { timeout: 12_000 }).toMatchObject({ kind: 'promoted' })
    await expect.poll(() => adapter.hasHeldRequest, { timeout: 12_000 }).toBe(true)
  }
  let simulatedDeadline = false
  if (mode === 'slow shutdown') {
    const jobs = host.ctx.jobs
    const job = jobs.list(sessionId).find(item => item.kind === 'pwsh' && item.status === 'running')
    if (job === undefined) throw new Error('Expected a live promoted PowerShell job')
    const originalWait = jobs.wait.bind(jobs)
    vi.spyOn(jobs, 'wait').mockImplementation((id, timeoutMs, caller, signal) => {
      if (id === job.id && !simulatedDeadline) {
        simulatedDeadline = true
        return Promise.resolve({ ...job, status: 'stopping' })
      }
      return originalWait(id, timeoutMs, caller, signal)
    })
  }
  host.ctx.sessionController.cancel({ sessionId })
  expect(await result.settled).toBe(sessionId)
  const projects = host.ctx.workspaceRegistry.projects
  await expect.poll(() => projects.readProject(workspace.id)?.runs[0]?.status).toBe('cancelled')
  expect(projects.readProject(workspace.id)?.tasks[0]?.status).toBe('cancelled')
  await expect.poll(() => {
    try { process.kill(pid, 0); return true } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
      throw error
    }
  }).toBe(false)
  await expect(stat(join(workspace.path, 'late.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  if (mode === 'slow shutdown') {
    expect(simulatedDeadline).toBe(true)
    const nextTurn = submitProjectFixture(host, sessionId, 'Check that the next turn continues.')
    await nextTurn.accepted
    await nextTurn.settled
    expect(adapter.requests).toHaveLength(4)
  }
}, 90_000)

it.each(['completed', 'user'] as const)('replays a saved %s ending before interrupting Runs on reopen', async (reason) => {
  const directory = await mkdtemp(join(tmpdir(), 'pcs-saved-ending-'))
  const world = { workspaceCwd: join(directory, 'workspace'), persistenceRoot: join(directory, 'sessions') }
  await mkdir(world.workspaceCwd)
  await mkdir(world.persistenceRoot)
  const adapter = new HoldingProjectAdapter(reason === 'user' ? 2 : Infinity, [recoveryPlan, startTask, 'Waiting for verification.'])
  let host: WebScaffold | undefined
  try {
    host = await bootProjectFixture(adapter, world)
    const workspace = await host.ctx.workspaceRegistry.create(world.workspaceCwd)
    const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    const projects = host.ctx.workspaceRegistry.projects
    const lostWrite = vi.spyOn(projects, 'finishTurn').mockResolvedValue(undefined)
    const prompt = submitProjectFixture(host, sessionId, 'Start the first task.')
    await prompt.accepted
    if (reason === 'user') {
      await expect.poll(() => projects.readProject(workspace.id)?.runs.at(-1)?.status, { timeout: 10_000 }).toBe('running')
      host.ctx.sessionController.cancel({ sessionId })
    }
    await prompt.settled
    await expect.poll(() => lostWrite.mock.calls.length, { timeout: 10_000 }).toBe(1)
    const run = projects.readProject(workspace.id)?.runs.at(-1)
    expect(run?.status).toBe('running')
    await host.close()
    host = undefined
    host = await bootProjectFixture(adapter, world)
    const reopened = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
    expect(reopened.sessionId).toBe(sessionId)
    const project = host.ctx.workspaceRegistry.projects.readProject(workspace.id)
    expect(project?.runs).toMatchObject([{ id: run?.id, status: reason === 'user' ? 'cancelled' : 'paused' }])
    expect(project?.tasks[0]?.status).toBe(reason === 'user' ? 'cancelled' : 'waiting_input')
  } finally {
    try { await host?.close() } finally { await rm(directory, { recursive: true, force: true }) }
  }
}, 90_000)

it.skipIf(process.platform !== 'win32')('fails the Run after a returned nonzero PowerShell command and a job listing', async () => {
  const adapter = new ProjectAdapter([recoveryPlan, startTask, { name: 'pwsh', args: {
    description: 'Write a marker and return failure',
    command: 'Set-Content -LiteralPath partial.txt -Value partial; exit 7',
  } }, { name: 'job_list', args: {} }, 'The command did not complete successfully.'])
  const host = await bootProjectFixture(adapter)
  onTestFinished(() => host.close())
  host.ctx.effect(() => host.ctx.on('approval/request', (request, next) =>
    request.toolName === 'pwsh' || request.toolName === 'job_list' ? Promise.resolve('allowed-once') : next(), { prepend: true }))
  const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  const prompt = submitProjectFixture(host, sessionId, 'Run the failing fixture command.')
  await prompt.accepted
  await prompt.settled
  const projects = host.ctx.workspaceRegistry.projects
  await expect.poll(() => projects.readProject(workspace.id)?.runs[0]?.status, { timeout: 10_000 }).toBe('failed')
  expect(projects.readProject(workspace.id)?.operations).toMatchObject([{ state: 'committed', commandFailed: true }])
  using history = await host.ctx.sessionQuery.observeSession(sessionId)
  expect(history.events.some(event => event.type === 'tool/result' && event.data.message.toolCallId === 'project-4'
    && event.data.message.isError !== true)).toBe(true)
  expect(await readFile(join(workspace.path, 'partial.txt'), 'utf8')).toContain('partial')
}, 90_000)

async function revealWorkspaceNavigation(page: Page): Promise<Locator> {
  const nav = page.getByRole('navigation', { name: 'Global panels', exact: true })
  await nav.hover()
  return nav
}

async function expectToolbarEdge(toolbar: Locator, edge: 'top' | 'bottom', expected: number): Promise<void> {
  // Chromium can round a 0.5 CSS px panel border to one device pixel while the offset retains 0.5.
  await expect.poll(async () => {
    const box = await toolbar.boundingBox()
    if (box === null) return Infinity
    const actual = edge === 'top' ? box.y : box.y + box.height
    return Math.abs(actual - expected)
  }).toBeLessThanOrEqual(0.5)
}

it('reveals the workspace navigation and saves colors from the appearance dialog', async () => {
  const scaffold = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  page.setDefaultTimeout(18_000)
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' })
  await page.addInitScript(() => {
    document.addEventListener('animationend', (event) => {
      if (event.target instanceof Element && event.target.matches('[data-pcs-boot-slogan]')) {
        document.documentElement.dataset.revealBeforeWorkspace = String(document.querySelector('[data-pcs-toolbar]') === null)
        document.documentElement.dataset.revealedSlogan = event.target.textContent ?? ''
      }
    })
  })
  await page.goto(scaffold.authenticatedUrl)
  const navHost = page.locator('[data-pcs-nav-host]')
  const tray = navHost.locator('nav')
  await tray.waitFor()
  expect(await page.locator('html').getAttribute('data-reveal-before-workspace')).toBe('true')
  expect(await page.locator('html').getAttribute('data-revealed-slogan')).toBe('遍观万有，推演万象')
  const collapsedWidth = (await tray.boundingBox())?.width ?? 0
  const nav = await revealWorkspaceNavigation(page)
  const plugins = nav.getByRole('button', { name: 'Plugins', exact: true })
  await plugins.waitFor()
  await expect.poll(async () => (await tray.boundingBox())?.width ?? 0).toBeGreaterThan(collapsedWidth + 35)
  const [toolbarBox, hostBox] = await Promise.all([navHost.locator('[data-pcs-toolbar]').boundingBox(), navHost.boundingBox()])
  if (toolbarBox === null || hostBox === null) throw new Error('expected the expanded navigation in the workspace')
  expect(toolbarBox.y + toolbarBox.height).toBeCloseTo(888)
  expect(Math.abs(toolbarBox.x + toolbarBox.width / 2 - (hostBox.x + hostBox.width / 2))).toBeLessThan(1)
  const closeLeft = navHost.getByRole('button', { name: 'Close left', exact: true })
  expect(await closeLeft.evaluate(element => getComputedStyle(element).borderRadius)).toBe('999px')
  expect(await closeLeft.evaluate(element => element.getBoundingClientRect().height))
    .toBeCloseTo(await tray.evaluate(element => element.getBoundingClientRect().height))
  expect(await tray.getByRole('button', { name: 'Timeline' }).count()).toBe(0)
  expect(await tray.getByRole('button', { name: 'Plugins' }).evaluate(element => getComputedStyle(element).height)).toBe('32px')
  const sidebar = page.locator('[data-project-sidebar]')
  const drawerSurface = page.locator('[data-pcs-drawer-surface]')
  expect(await drawerSurface.evaluate((element) => {
    const style = getComputedStyle(element)
    return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius]
  })).toEqual(['0px', '16px', '16px'])
  expect(await sidebar.getByRole('button', { name: 'New workspace', exact: true }).count()).toBe(1)
  expect(await sidebar.getByRole('button', { name: 'Workspaces', exact: true }).count()).toBe(0)
  await page.mouse.move(10, 400)
  await expect.poll(async () => (await tray.boundingBox())?.width ?? 0).toBeCloseTo(collapsedWidth)
  const resizeSidebar = page.locator('[data-side="sidebar"]').first()
  const sidebarHandle = await resizeSidebar.boundingBox()
  if (sidebarHandle !== null) {
    await page.mouse.move(sidebarHandle.x + sidebarHandle.width / 2, sidebarHandle.y + 100)
    await page.mouse.down()
    await page.mouse.move(sidebarHandle.x - 130, sidebarHandle.y + 100, { steps: 6 })
    await page.mouse.up()
  }
  const brand = sidebar.locator('[aria-label="Panoptic Super"]').first()
  expect(await sidebar.locator('img[alt=""]').first().getAttribute('width')).toBe('48')
  const [brandBox, sidebarBox] = await Promise.all([brand.boundingBox(), sidebar.boundingBox()])
  if (brandBox === null || sidebarBox === null) throw new Error('expected the wordmark inside the left sidebar')
  expect(brandBox.x + brandBox.width).toBeLessThanOrEqual(sidebarBox.x + sidebarBox.width)
  await revealWorkspaceNavigation(page)
  const projects = nav.getByRole('button', { name: 'Workspaces', exact: true })
  await projects.press('Enter')
  await expect.poll(() => projects.getAttribute('aria-current')).toBe('page')
  const shelfBack = page.getByRole('button', { name: 'Back to workspace', exact: true })
  expect((await shelfBack.boundingBox())?.y).toBeLessThan(toolbarBox.y)
  expect((await navHost.locator('[data-pcs-toolbar]').boundingBox())?.y).toBeCloseTo(toolbarBox.y)
  await page.setViewportSize({ width: 820, height: 900 })
  await expect.poll(async () => {
    const toolbar = await navHost.locator('[data-pcs-toolbar]').boundingBox()
    const back = await shelfBack.boundingBox()
    const track = await tray.evaluate(element => ({
      scrollbarWidth: getComputedStyle(element).scrollbarWidth,
      overflow: Math.max(0, element.scrollWidth - element.clientWidth),
    }))
    return {
      clearsBackButton: toolbar !== null && back !== null && back.y + back.height < toolbar.y,
      keepsBottomInset: toolbar !== null && Math.abs(toolbar.y + toolbar.height - 888) <= 1,
      ...track,
    }
  }).toEqual({ clearsBackButton: true, keepsBottomInset: true, scrollbarWidth: 'none', overflow: 0 })
  await page.setViewportSize({ width: 1680, height: 900 })
  await shelfBack.click()
  const actions = await revealWorkspaceNavigation(page)
  await actions.getByRole('button', { name: 'Automation tasks', exact: true }).click()
  await page.locator('[data-main-panel="schedules"]').waitFor()
  await expectToolbarEdge(navHost.locator('[data-pcs-toolbar]'), 'top', toolbarBox.y)
  await (await revealWorkspaceNavigation(page)).getByRole('button', { name: 'Workspaces', exact: true }).click()
  await shelfBack.click()
  const body = page.locator('body')
  const accentValue = () => body.evaluate(element => element.style.getPropertyValue('--pcs-accent'))
  const palette = () => body.evaluate((element) => {
    const probe = document.createElement('span')
    probe.hidden = true
    element.append(probe)
    const resolve = (name: string) => {
      probe.style.color = `var(${name})`
      return getComputedStyle(probe).color
    }
    const result = {
      ink: resolve('--dsw-alias-brand-primary'),
      link: resolve('--dsw-alias-link'),
      focus: resolve('--dsw-alias-state-business-primary'),
      bubble: resolve('--dsw-specific-bubble'),
      selected: resolve('--dsw-specific-sidebar-nav-item-active'),
      canvas: resolve('--dsw-alias-bg-base'),
    }
    probe.remove()
    return result
  })
  const openSettings = async () => {
    const navigation = await revealWorkspaceNavigation(page)
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await selectSettingsSection(settings, 'General')
  }
  const openAccent = async () => {
    await page.getByRole('button', { name: 'Accent color', exact: true }).click()
    return page.getByRole('dialog', { name: 'Accent color', exact: true })
  }

  await openSettings()
  const codingView = page.getByRole('switch', { name: 'Show coding view', exact: true })
  await codingView.waitFor()
  const initialCodingView = await codingView.getAttribute('aria-checked')
  const switchDimensions = await codingView.evaluate(element => ({
    width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height,
  }))
  expect(switchDimensions).toEqual({ width: 48, height: 28 })
  await codingView.press('Space')
  await expect.poll(() => codingView.getAttribute('aria-checked')).toBe(initialCodingView === 'true' ? 'false' : 'true')
  await expect.poll(() => codingView.isEnabled()).toBe(true)
  await codingView.press('Space')
  await expect.poll(() => codingView.getAttribute('aria-checked')).toBe(initialCodingView)
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  for (const name of ['Light', 'Dark']) {
    expect(await settings.getByRole('button', { name, exact: true }).count()).toBe(0)
  }
  expect(await settings.getByRole('button', { name: 'System', exact: true }).count()).toBe(1)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  const darkTheme = navHost.getByRole('button', { name: 'Switch to dark mode', exact: true })
  const lightTheme = navHost.getByRole('button', { name: 'Switch to light mode', exact: true })
  await darkTheme.click()
  await page.locator('html[data-pcs-theme-blinds]').waitFor()
  await expect.poll(() => body.getAttribute('data-ds-dark-theme')).not.toBeNull()
  await page.locator('html[data-pcs-theme-blinds]').waitFor({ state: 'detached' })
  await lightTheme.press('Space')
  await expect.poll(() => body.getAttribute('data-ds-dark-theme')).toBeNull()
  await page.locator('html[data-pcs-theme-blinds]').waitFor({ state: 'detached' })
  const defaultLight = await palette()
  await openSettings()
  const picker = await openAccent()

  const first = picker.getByRole('radio', { name: '#1b2d56', exact: true })
  await first.waitFor()
  expect(await first.isChecked()).toBe(true)
  const fill = await first.evaluate((input) => {
    const dot = input.nextElementSibling
    if (dot === null) throw new Error('expected a swatch')
    const style = getComputedStyle(dot)
    if (dot.firstElementChild === null) throw new Error('expected the selected swatch ring')
    return { fill: style.backgroundColor, ring: getComputedStyle(dot.firstElementChild).borderColor, image: style.backgroundImage }
  })
  expect(fill).toEqual({ fill: 'rgb(27, 45, 86)', ring: 'rgb(27, 45, 86)', image: 'none' })
  const carousel = picker.locator('[data-pcs-accent-carousel]')
  const cylinder = carousel.getByRole('application')
  await cylinder.press('ArrowLeft')
  await expect.poll(() => carousel.getAttribute('data-center-color')).toBe('#7056ab')
  await cylinder.press('ArrowRight')
  await expect.poll(() => carousel.getAttribute('data-center-color')).toBe('#1b2d56')
  expect(await accentValue()).toBe('')
  await first.press('ArrowRight')
  await expect.poll(accentValue).toBe('#2867a9')
  await picker.getByRole('button', { name: 'Custom color', exact: true }).click()
  await picker.getByRole('slider', { name: 'Hue', exact: true }).waitFor()
  const hex = picker.getByRole('textbox', { name: 'Hex color', exact: true })
  const apply = picker.getByRole('button', { name: 'Apply', exact: true })
  await hex.fill('#x')
  expect(await apply.isDisabled()).toBe(true)
  await hex.fill('#b64')
  await apply.click()
  await expect.poll(accentValue).toBe('#bb6644')
  await expect.poll(() => picker.getByRole('radio', { name: '#bb6644', exact: true }).isChecked()).toBe(true)
  const customLight = await palette()
  expect(customLight).toMatchObject({ link: customLight.ink, focus: customLight.ink,
    bubble: customLight.selected, canvas: defaultLight.canvas })
  expect(customLight.ink).not.toBe(defaultLight.ink)
  expect(customLight.bubble).not.toBe(defaultLight.bubble)
  const customTrigger = picker.getByRole('button', { name: 'Custom color', exact: true })
  await customTrigger.click()
  expect(await picker.evaluate((element) => {
    const editor = element.querySelector('[role="dialog"]')
    return editor === null || getComputedStyle(editor).display === 'none'
  })).toBe(true)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  expect(await page.getByRole('dialog', { name: 'Settings', exact: true }).evaluate((element) => {
    return getComputedStyle(element).opacity === '1'
      && document.activeElement?.closest('[data-pcs-settings-panel]') === element
  })).toBe(true)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await darkTheme.click()
  await page.locator('html[data-pcs-theme-blinds]').waitFor({ state: 'detached' })
  expect(await navHost.locator('[data-pcs-action-bar]').getAttribute('data-expanded')).toBe('true')
  const customDark = await palette()
  expect(customDark).toMatchObject({ link: customDark.ink, focus: customDark.ink, bubble: customDark.selected })
  expect(customDark.ink).not.toBe(customLight.ink)
  const profileButton = sidebar.getByRole('button', { name: 'Profile', exact: true })
  const selectProfile = () => profileButton.click()
  await selectProfile()
  const displayName = page.getByRole('textbox', { name: 'Display name', exact: true })
  const bio = page.getByRole('textbox', { name: 'Bio', exact: true })
  expect(await bio.evaluate((element) => {
    const field = element.parentElement ?? element
    return element.tagName === 'INPUT'
      && Number.parseFloat(getComputedStyle(field).borderRadius) >= field.getBoundingClientRect().height / 2
  })).toBe(true)
  await displayName.fill('Panoptic Builder')
  await expect.poll(() => displayName.evaluate((input) => {
    const field = input.parentElement
    if (field === null) return undefined
    const style = getComputedStyle(field)
    return {
      height: style.height,
      rounded: Number.parseFloat(style.borderRadius) >= field.getBoundingClientRect().height / 2,
      boxShadow: style.boxShadow,
    }
  })).toMatchObject({ height: '44px', rounded: true, boxShadow: expect.not.stringMatching(/^none$/) })
  await bio.fill('Project notes and experiments')
  const ember = page.getByRole('radio', { name: 'Ember', exact: true })
  await ember.press('Space')
  expect(await ember.isChecked()).toBe(true)
  const saveProfile = page.getByRole('button', { name: 'Save profile', exact: true })
  expect(await saveProfile.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      rounded: Number.parseFloat(style.borderRadius) >= element.getBoundingClientRect().height / 2,
      height: style.height,
      background: style.backgroundColor,
    }
  })).toMatchObject({ rounded: true, height: '32px', background: expect.not.stringMatching(/^(transparent|rgba\(0, 0, 0, 0\))$/) })
  await saveProfile.click()
  await page.getByText('Profile saved', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await profileButton.hover()
  const profilePreview = page.locator('[data-profile-preview]')
  await profilePreview.getByText('Panoptic Builder', { exact: true }).waitFor()
  expect(await profilePreview.locator('[data-cover="ember"]').count()).toBe(1)
  expect(await profilePreview.evaluate((element) => {
    const overlay = element.parentElement?.parentElement
    if (overlay === null || overlay === undefined) return null
    const style = getComputedStyle(overlay)
    return [style.backgroundColor, style.borderWidth, style.padding, style.boxShadow]
  })).toEqual(['rgba(0, 0, 0, 0)', '0px', '0px', 'none'])

  await page.reload()
  await expect.poll(accentValue).toBe('#bb6644')
  await lightTheme.waitFor()
  expect(await body.getAttribute('data-ds-dark-theme')).not.toBeNull()
  await lightTheme.click()
  await page.locator('html[data-pcs-theme-blinds]').waitFor({ state: 'detached' })
  await selectProfile()
  expect(await displayName.inputValue()).toBe('Panoptic Builder')
  expect(await bio.inputValue()).toBe('Project notes and experiments')
  expect(await ember.isChecked()).toBe(true)
  await page.keyboard.press('Escape')
  await openSettings()
  const reopened = await openAccent()
  await reopened.getByRole('button', { name: 'Reset to default', exact: true }).click()
  await expect.poll(accentValue).toBe('')
  expect(await reopened.getByRole('radio', { name: '#1b2d56', exact: true }).isChecked()).toBe(true)
  expect(await palette()).toEqual(defaultLight)
  await page.keyboard.press('Escape')
  await reopened.waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')

  await revealWorkspaceNavigation(page)
  await nav.getByRole('button', { name: 'More', exact: true }).click()
  const group = page.getByRole('menuitem', { name: 'Plugins', exact: true })
  const createPlugin = page.getByRole('menuitem', { name: 'Create your plugin', exact: true })
  await createPlugin.waitFor()
  await group.press('Enter')
  await createPlugin.waitFor({ state: 'hidden' })
  expect(await group.getAttribute('aria-expanded')).toBe('false')
  await page.keyboard.press('Escape')

  const deepPath = join(scaffold.workspaceCwd, 'ancestor-one', 'ancestor-two', 'ancestor-three', 'ancestor-four', 'leaf')
  await mkdir(deepPath, { recursive: true })
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  const directory = page.getByRole('dialog', { name: 'Select Workspace Directory', exact: true })
  if (process.platform === 'win32' && existsSync('D:\\')) {
    const trail = directory.locator('[data-pcs-breadcrumb]')
    await trail.getByRole('button', { name: 'Home', exact: true }).waitFor()
    await trail.getByRole('button', { name: /^[A-Za-z]:/ }).click()
    await page.getByRole('menuitem', { name: 'D:', exact: true }).click()
    await directory.getByRole('button', { name: 'D:\\', exact: true }).waitFor()
  }
  await directory.getByRole('button', { name: 'Edit path', exact: true }).click()
  const pathInput = directory.getByRole('textbox', { name: 'Edit path', exact: true })
  await pathInput.fill(deepPath)
  await pathInput.press('Enter')
  const currentFolder = directory.locator('[aria-current="location"]')
  await currentFolder.filter({ hasText: /^leaf$/ }).waitFor()
  const parents = directory.getByRole('button', { name: 'More parent folders', exact: true })
  await parents.click()
  await page.getByRole('menuitem', { name: 'ancestor-three', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  expect(await directory.isVisible()).toBe(true)
  await parents.click()
  await page.getByRole('menuitem', { name: 'ancestor-three', exact: true }).click()
  await currentFolder.filter({ hasText: /^ancestor-three$/ }).waitFor()
  await directory.getByRole('button', { name: 'Back', exact: true }).click()
  await currentFolder.filter({ hasText: /^leaf$/ }).waitFor()
  await directory.getByRole('button', { name: 'Forward', exact: true }).click()
  await currentFolder.filter({ hasText: /^ancestor-three$/ }).waitFor()
  await directory.getByRole('button', { name: 'Up one level' }).click()
  await currentFolder.filter({ hasText: /^ancestor-two$/ }).waitFor()
  const filter = directory.getByRole('searchbox')
  await filter.fill('no-matching-directory')
  await directory.getByText('No folders found').waitFor()
  await filter.fill('three')
  await directory.getByRole('button', { name: 'ancestor-three', exact: true }).click()
  await directory.getByRole('button', { name: 'ancestor-four', exact: true }).waitFor()
  await currentFolder.filter({ hasText: /^ancestor-three$/ }).waitFor()
  await expect.poll(() => filter.inputValue()).toBe('')
  const shots = process.env.PCS_WORKBENCH_EVIDENCE_PATH
  if (shots) {
    await mkdir(shots, { recursive: true })
    await directory.screenshot({ path: join(shots, 'pcs-directory.png') })
  }
}, 90_000)

it('previews a project node, opens its read-only history, and sends a reference from the main composer', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pcs-dictation-'))
  onTestFinished(() => rm(scratch, { recursive: true, force: true }))
  const overlay = join(scratch, 'voice.patch.yml')
  await writeFile(overlay, '- id: speech-to-text-sensevoice\n  disabled: true\n')
  const bundle = fileURLToPath(new URL('../../../packages/experimental/voice-input-bundle', import.meta.url))
  const scaffold = await launchWebScaffold({ panoptic: true,
    profile: { packages: [{ dir: bundle, enabled: true }] }, extraOverlayPath: overlay })
  const recognize = vi.fn(async (input: SpeechInput) => {
    expect(Buffer.from(input.audio).subarray(0, 4).toString()).toBe('RIFF')
    expect(input.audio.byteLength).toBeGreaterThan(44)
    return { text: 'Dictation draft', audioSeconds: 1, inferenceSeconds: 0.1 }
  })
  await scaffold.ctx.plugin({ inject: ['speechToText'], apply(ctx) {
    ctx.effect(() => ctx.speechToText.register({
      info: { id: 'sensevoice-local' as SpeechProviderId, name: 'Recorded recognizer', location: 'host-local', languages: ['auto'] },
      preparation: {
        snapshot: () => ({ phase: 'standby' }),
        subscribe: () => () => {},
        prepare: () => { throw new Error('Standby should allow recording') },
        cancel: async () => {},
      },
      transcribe: recognize,
    }))
  } })
  onTestFinished(() => scaffold.close())
  const projectDir = join(scaffold.workspaceCwd, 'sample-project')
  await mkdir(projectDir)
  const workspace = await scaffold.ctx.workspaceRegistry.create(projectDir)
  const projects = scaffold.ctx.workspaceRegistry.projects
  const adapter = new ProjectAdapter(turns, undefined, true)
  acceptFixturePlan(scaffold)
  scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter([PROVIDER], adapter))
  await scaffold.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  try {
    const page = await newEnglishPage(browser, 820)
    page.setDefaultTimeout(18_000)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    let catalogRequests = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/session/modelCatalog') catalogRequests++
    })
    const failures: string[] = []
    page.on('console', (message) => { if (message.type() === 'warning' || message.type() === 'error') failures.push(message.text().split('\n')[0] ?? '') })
    page.on('pageerror', (error) => { failures.push(error.message) })
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('main', { name: 'Graph', exact: true }).waitFor()
    const panel = page.locator('[data-project-home]')
    const capture = async (name: string) => {
      const dir = process.env.PCS_WORKBENCH_EVIDENCE_PATH
      if (dir !== undefined) {
        await mkdir(dir, { recursive: true })
        await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
      }
    }
    const history = panel.locator('[data-project-history]')
    const composer = panel.locator('[data-composer-input]').first()
    await composer.waitFor()
    const logo = page.locator('img[src*="panoptic-logo"]').first()
    expect((await logo.boundingBox())?.width).toBeGreaterThan(30)
    const composerSeat = panel.locator('[data-composer-seat]')
    const resizeHandle = panel.locator('[data-pcs-composer-resize]')
    const [seatBox, handleBox] = await Promise.all([composerSeat.boundingBox(), resizeHandle.boundingBox()])
    if (seatBox === null || handleBox === null) throw new Error('expected a composer and its width handle')
    expect(handleBox.y).toBeGreaterThanOrEqual(seatBox.y)
    expect(handleBox.y + handleBox.height).toBeLessThanOrEqual(seatBox.y + seatBox.height)
    const promptCard = panel.locator('[data-pcs-prompt]')
    const originalCard = await promptCard.boundingBox()
    if (originalCard === null) throw new Error('expected a prompt card')
    const radius = await promptCard.evaluate(element => getComputedStyle(element).borderTopLeftRadius)
    expect(radius).toBe('24px')
    expect(await resizeHandle.evaluate(element => getComputedStyle(element, '::after').borderTopLeftRadius)).toBe(radius)
    await resizeHandle.press('ArrowRight')
    await resizeHandle.press('ArrowRight')
    const narrowerCard = await promptCard.boundingBox()
    if (narrowerCard === null) throw new Error('expected a resized prompt card')
    expect(narrowerCard.width).toBeCloseTo(originalCard.width - 32)
    expect(narrowerCard.x + narrowerCard.width).toBeCloseTo(originalCard.x + originalCard.width)
    expect(narrowerCard.y + narrowerCard.height).toBeCloseTo(originalCard.y + originalCard.height)
    const grip = await resizeHandle.boundingBox()
    if (grip === null) throw new Error('expected a visible prompt resize grip')
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 - 64, grip.y + grip.height / 2 - 24)
    await page.mouse.up()
    const dragged = await promptCard.boundingBox()
    if (dragged === null) throw new Error('expected a prompt card after pointer resizing')
    expect(dragged.width).toBeCloseTo(originalCard.width)
    expect(dragged.height - originalCard.height).toBeCloseTo(24)
    expect(dragged.x + dragged.width).toBeCloseTo(originalCard.x + originalCard.width)
    expect(dragged.y + dragged.height).toBeCloseTo(originalCard.y + originalCard.height)
    await resizeHandle.press('ArrowDown')
    await resizeHandle.press('ArrowDown')
    expect(await history.isVisible()).toBe(false)
    await writeFile(join(projectDir, 'workspace-search-test.md'), 'Palette result')
    await page.getByRole('button', { name: 'Search', exact: true }).first().click()
    const search = page.getByRole('dialog', { name: 'Search', exact: true })
    expect(await search.getByRole('combobox').evaluate(el => getComputedStyle(el).borderWidth)).toBe('0px')
    expect(await search.getByRole('option').first().evaluate(el => getComputedStyle(el).borderWidth)).toBe('0px')
    await capture('pcs-search')
    await search.getByPlaceholder('Search workspaces, files or settings').fill('workspace-search-test')
    await search.getByText('workspace-search-test.md', { exact: true }).waitFor()
    await search.getByPlaceholder('Search workspaces, files or settings').fill('settings')
    await search.getByText('Settings', { exact: true }).first().waitFor()
    await page.keyboard.press('Escape')
    await search.waitFor({ state: 'hidden' })
    const modelPicker = panel.getByRole('button', { name: /^Select model, current/ })
    expect(await modelPicker.getAttribute('aria-haspopup')).toBe('menu')
    expect(await modelPicker.evaluate(element => getComputedStyle(element).fontWeight)).toBe('400')
    const modelPane = page.getByRole('group', { name: 'Model and reasoning effort', exact: true })
    const modelList = modelPane.getByRole('menu', { name: 'Model', exact: true })
    const modelSearch = modelPane.getByRole('searchbox')
    await modelPicker.click()
    const modelRow = modelList.getByRole('menuitemradio', { name: MODEL, exact: true, checked: true })
    await modelRow.waitFor()
    expect(await modelSearch.count()).toBe(0)
    expect(await modelList.evaluate(element => getComputedStyle(element).scrollbarWidth)).toBe('none')
    await modelList.hover({ position: { x: 16, y: 130 } })
    await page.mouse.wheel(0, 250)
    await expect.poll(() => modelList.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    await modelList.getByRole('menuitemradio', { name: 'Alternate model', exact: true }).click()
    await modelPane.waitFor({ state: 'hidden' })
    await panel.getByRole('button', { name: /current.*Alternate model/ }).waitFor()

    await modelPicker.click()
    await modelList.getByRole('menuitemradio', { name: MODEL, exact: true }).click()
    await modelPane.locator('[data-pcs-effort-menu]').getByRole('menuitemradio', { name: 'Low', exact: true }).click()
    await modelPane.waitFor({ state: 'hidden' })
    await panel.getByRole('button', { name: /current.*Low/ }).waitFor()

    await modelPicker.click()
    await modelRow.hover()
    const effortMenu = modelPane.locator('[data-pcs-effort-menu]')
    const lowEffort = effortMenu.getByRole('menuitemradio', { name: 'Low', exact: true, checked: true })
    const highEffort = effortMenu.getByRole('menuitemradio', { name: 'High', exact: true })
    await lowEffort.waitFor()
    await capture('pcs-model')
    const menuBounds = await effortMenu.boundingBox()
    const modelBounds = await modelRow.boundingBox()
    if (!menuBounds || !modelBounds) throw new Error('model or effort menu missing')
    expect(Math.abs(menuBounds.y + menuBounds.height / 2 - modelBounds.y - modelBounds.height / 2)).toBeLessThan(8)
    expect(menuBounds.width).toBe(144)
    expect(menuBounds.x).toBeGreaterThanOrEqual(modelBounds.x + modelBounds.width - 1)
    expect(menuBounds?.height).toBeLessThan(140)
    const [lowBounds, highBounds] = await Promise.all([lowEffort.boundingBox(), highEffort.boundingBox()])
    if (lowBounds === null || highBounds === null) throw new Error('expected two visible effort levels')
    expect(highBounds.y).toBeGreaterThan(lowBounds.y)
    expect(highBounds.x).toBeCloseTo(lowBounds.x)
    expect(catalogRequests).toBeGreaterThan(0)
    await lowEffort.press('ArrowUp')
    expect(await highEffort.evaluate(el => el === document.activeElement)).toBe(true)
    await highEffort.press('ArrowDown')
    expect(await lowEffort.evaluate(el => el === document.activeElement)).toBe(true)
    const loadedCatalogs = catalogRequests
    await highEffort.click()
    await modelPane.waitFor({ state: 'hidden' })
    await panel.getByRole('button', { name: /current.*High/ }).waitFor()
    await expect.poll(() => scaffold.ctx.agentDefaultModel.currentSelection().reasoningEffort).toBe('high')
    expect(catalogRequests).toBe(loadedCatalogs)
    await expect.poll(() => modelPicker.evaluate(element => element === document.activeElement)).toBe(true)

    await modelPicker.click()
    await modelRow.hover()
    await effortMenu.getByRole('menuitemradio', { name: 'High', exact: true, checked: true }).waitFor()
    await page.keyboard.press('Escape')
    await modelPane.waitFor({ state: 'hidden' })
    await modelPicker.click()
    expect(await modelPane.getByText('Model settings', { exact: true }).count()).toBe(0)
    await page.keyboard.press('Escape')
    await modelPane.waitFor({ state: 'hidden' })
    await promptCard.getByText('Workspace Write', { exact: true }).first().waitFor()
    await panel.locator('[data-beui-prompt-input]').waitFor()
    const mic = panel.getByRole('button', { name: 'Start recording', exact: true })
    const transcribe = panel.getByRole('button', { name: 'Stop and transcribe', exact: true })
    await mic.click()
    await transcribe.waitFor()
    await page.keyboard.press('Escape')
    await mic.waitFor()
    expect(recognize).not.toHaveBeenCalled()
    await mic.click()
    await transcribe.waitFor()
    await panel.locator('[data-pcs-voice-note="recording"]').getByText(/^0:0[1-9]$/).waitFor()
    await capture('pcs-voice')
    await transcribe.click()
    const draft = panel.locator('[data-composer-input]')
    await expect.poll(() => draft.textContent()).toContain('Dictation draft')
    await capture('pcs-prompt')
    expect(recognize).toHaveBeenCalledTimes(1)
    await draft.press('ControlOrMeta+a')
    await draft.press('Backspace')
    const openRightbar = page.getByRole('button', { name: 'Open right sidebar', exact: true })
    await openRightbar.click()
    const rightDock = page.locator('[data-sidebar-right-open] :is([data-dockkit-host="dock"], [data-dockkit-empty])').first()
    await rightDock.waitFor()
    expect(await rightDock.evaluate((element) => {
      const style = getComputedStyle(element)
      return { property: style.transitionProperty, duration: style.transitionDuration,
        leftSidebarTiming: element.closest('[data-sidebar-animating]') !== null }
    })).toEqual({ property: 'transform', duration: '0.3s', leftSidebarTiming: false })
    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
    await openRightbar.waitFor()
    const sessionId = await submit(page, scaffold, 'What can I do here?')
    expect(projects.ownerOf(sessionId)).toBe(workspace.id)
    expect(await submit(page, scaffold, 'Add a one-line project note.')).toBe(sessionId)
    expect(await submit(page, scaffold, 'Plan a review of the note, then read its introduction.')).toBe(sessionId)
    expect(await submit(page, scaffold, `What is still open? ${'Keep this note in the project conversation. '.repeat(55)}`)).toBe(sessionId)
    expect(await panel.getByRole('button', { name: 'Conversation history', exact: true }).count()).toBe(0)
    try {
      await expect.poll(() => page.locator('svg [data-graph-node="task"]').count(), { timeout: 10_000 }).toBe(2)
    } catch (error) {
      throw new Error(`${await panel.innerText()}\n${failures.join('\n')}`, { cause: error })
    }
    const result = panel.locator('[data-graph-results]')
    await expect.poll(() => result.evaluate(element => getComputedStyle(element).transform)).toBe('none')
    const foldedGroups = result.locator('[data-chat-group-key][hidden]')
    await expect.poll(() => foldedGroups.count()).toBeGreaterThan(0)
    await expect.poll(() => foldedGroups.evaluateAll(elements =>
      elements.map(element => element.getBoundingClientRect().height).filter(height => height > 0))).toEqual([])
    await capture('pcs-graph')
    const completed = result.locator('[data-turn-process][aria-expanded="false"]').last()
    const completedTurn = await completed.getAttribute('data-turn-process')
    if (completedTurn === null) throw new Error('expected a completed turn')
    const details = result.locator('[data-turn-process="' + completedTurn + '"]')
    await details.click()
    await expect.poll(() => details.getAttribute('aria-expanded')).toBe('true')
    await details.click()
    await expect.poll(() => details.getAttribute('aria-expanded')).toBe('false')
    const context = promptCard.locator('[data-pcs-context-meter]')
    const centers = await promptCard.locator('[data-pcs-model-trigger], [data-pcs-context-meter], [data-pcs-voice-note]').evaluateAll(
      nodes => nodes.map((node) => {
        const rect = node.getBoundingClientRect()
        return rect.top + rect.height / 2
      }),
    )
    expect(centers).toHaveLength(3)
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(2)
    await context.getByRole('button', { name: /% of context used/ }).click()
    await context.getByText('Free', { exact: true }).waitFor()
    await context.getByRole('button', { name: 'Hide context breakdown' }).waitFor()
    await expect.poll(() => context.getByRole('dialog').evaluate((el) => {
      const surface = el.parentElement!
      const box = surface.getBoundingClientRect()
      const free = el.querySelector('li:last-child')
      return getComputedStyle(surface).transform === 'none' && free !== null && getComputedStyle(free).opacity === '1'
        && box.left >= 0 && box.right <= window.innerWidth && box.width > 250
    })).toBe(true)
    expect(await context.getByRole('dialog').evaluate(el => getComputedStyle(el).scrollbarWidth)).toBe('none')
    await capture('pcs-context')
    await page.keyboard.press('Escape')
    await context.getByRole('dialog').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Collapse conversation' }).click()
    await result.waitFor({ state: 'hidden' })
    expect(await result.isVisible()).toBe(false)
    const chart = page.locator('svg[aria-label="Graph with pan and zoom controls"]')
    const nodeGraph = panel.getByRole('main', { name: 'Graph', exact: true })
    const workspaceHeader = page.locator('[data-pcs-workspace-header]')
    const expectHeaderAlignment = async (buttons: readonly Locator[]) => {
      await expect.poll(async () => {
        const header = await workspaceHeader.boundingBox()
        const toolbar = await page.locator('[data-pcs-toolbar]').boundingBox()
        const positions = await Promise.all(buttons.map(button => button.boundingBox()))
        return header !== null && toolbar !== null && Math.abs(toolbar.y + toolbar.height - 808) <= 1
          && positions.every(position => position !== null && header.y < 12
            && Math.abs(position.y + position.height / 2 - header.y - header.height / 2) <= 1)
      }).toBe(true)
    }
    const timelineButton = page.locator('[data-project-sidebar]').getByRole('button', { name: 'Timeline', exact: true })
    expect(await panel.getByRole('button', { name: 'Timeline', exact: true }).count()).toBe(0)
    await timelineButton.click()
    const timeline = page.getByRole('main', { name: 'Timeline', exact: true })
    const cards = timeline.getByRole('region', { name: 'Record cards', exact: true })
    const created = cards.getByRole('button', { name: /Workspace created$/ })
    await created.waitFor()
    expect(await panel.locator('[data-composer-seat]:visible').count()).toBe(0)
    expect(await cards.evaluate((stage) => {
      const area = stage.parentElement
      if (area === null) return false
      const track = stage.getBoundingClientRect()
      const available = area.getBoundingClientRect()
      area.scrollTop = 80
      return area.scrollTop === 0
        && Math.abs(track.y + track.height / 2 - (available.y + available.height / 2)) <= 1
    })).toBe(true)
    expect(await created.getAttribute('aria-current')).toBe('step')
    await created.press('ArrowRight')
    await timeline.getByRole('button', { name: 'View original record', exact: true }).waitFor()
    expect(await created.getAttribute('aria-current')).toBeNull()
    await cards.locator('button[aria-current="step"]').press('Home')
    await expect.poll(() => created.getAttribute('aria-current')).toBe('step')
    const stageBox = await cards.boundingBox()
    if (stageBox === null) throw new Error('expected a visible project timeline')
    const stagePointer = { x: stageBox.x + stageBox.width * .55, y: stageBox.y + stageBox.height * .75 }
    await page.mouse.move(stagePointer.x, stagePointer.y)
    await page.mouse.down()
    await page.mouse.move(stagePointer.x - stageBox.width * .33, stagePointer.y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(() => created.getAttribute('aria-current')).toBeNull()
    expect(await timeline.getByRole('button', { name: /^Workspace account balance/ }).count()).toBe(0)
    await page.evaluate(id => localStorage.setItem(`pcs.project.balance:${id}`, JSON.stringify({ amount: '24.00', currency: 'CNY' })), workspace.id)
    const openBalance = async () => {
      const nav = await revealWorkspaceNavigation(page)
      await nav.getByRole('button', { name: 'Settings', exact: true }).click()
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
      await selectSettingsSection(settings, 'Account balances', 'Legacy workspace balance')
      return settings.getByRole('region', { name: 'Workspace account balance', exact: true })
    }
    const account = await openBalance()
    await account.getByRole('button', { name: /24\.00/ }).click()
    const balance = account.getByRole('textbox', { name: 'Enter balance manually', exact: true })
    await balance.fill('-1')
    expect(await balance.getAttribute('aria-invalid')).toBe('true')
    expect(await account.getByRole('button', { name: 'Save balance', exact: true }).isDisabled()).toBe(true)
    await balance.fill('125.50')
    expect(await balance.getAttribute('aria-invalid')).toBe('false')
    await account.getByRole('button', { name: 'Save balance', exact: true }).click()
    await account.getByRole('button', { name: /125\.50/ }).waitFor()
    await page.keyboard.press('Escape')
    const reopenedAccount = await openBalance()
    await reopenedAccount.getByRole('button', { name: /125\.50/ }).waitFor()
    await page.keyboard.press('Escape')
    const timelineBack = workspaceHeader.getByRole('button', { name: 'Back to graph', exact: true })
    await expectHeaderAlignment([timelineBack])
    await timelineBack.click()
    const task = chart.getByRole('button', { name: 'Task · Read the note · Done' })
    const taskPoint = await graphNodePoint(task)
    await page.mouse.move(taskPoint.x, taskPoint.y)
    const preview = panel.getByRole('tooltip')
    await preview.getByText('Confirm the introduction', { exact: true }).waitFor()
    await preview.getByText('Evidence recorded', { exact: true }).waitFor()
    expect(await history.isVisible()).toBe(false)
    await page.mouse.click(taskPoint.x, taskPoint.y)
    await history.getByText('The first task has inspection evidence. The summary is still open.', { exact: true }).waitFor()
    expect(await composer.isVisible()).toBe(true)
    const nodeTitle = workspaceHeader.locator('[data-pcs-header-leading] strong')
    await expect.poll(() => nodeTitle.textContent({ timeout: 1500 })).toBe('Read the note')
    expect(await nodeTitle.isVisible()).toBe(true)
    const nodeBack = workspaceHeader.getByRole('button', { name: 'Back to graph', exact: true })
    const referenceNode = workspaceHeader.getByRole('button', { name: 'Reference node', exact: true })
    await expectHeaderAlignment([nodeBack, referenceNode])
    const [sessionInfo, nodeBackBox] = await Promise.all([
      workspaceHeader.locator('[data-slot="conversation.header"] > header').boundingBox(), nodeBack.boundingBox(),
    ])
    if (sessionInfo === null || nodeBackBox === null) throw new Error('expected session details beside the node actions')
    expect(sessionInfo.y + sessionInfo.height / 2).toBeCloseTo(nodeBackBox.y + nodeBackBox.height / 2)
    await capture('pcs-history')
    const toolbarStyles = await nodeBack.evaluate((element) => {
      const style = getComputedStyle(element)
      return [style.border, style.borderRadius, style.padding, style.height]
    })
    const openShelf = async () => {
      const nav = await revealWorkspaceNavigation(page)
      await nav.getByRole('button', { name: 'Workspaces', exact: true }).click()
    }
    await openShelf()
    const shelfBack = page.getByRole('button', { name: 'Back to workspace', exact: true })
    await expect.poll(() => shelfBack.evaluate((element) => {
      const style = getComputedStyle(element)
      return [style.border, style.borderRadius, style.padding, style.height]
    })).toEqual(toolbarStyles)
    await shelfBack.click()
    await expect.poll(() => nodeTitle.textContent({ timeout: 1500 })).toBe('Read the note')
    expect(await nodeTitle.isVisible()).toBe(true)
    await expectHeaderAlignment([nodeBack, referenceNode])
    await history.getByText('The first task has inspection evidence. The summary is still open.', { exact: true }).waitFor()
    const dismissHistory = nodeBack
    const turnThree = history.getByRole('button', { name: 'Jump to turn 3', exact: true })
    await expect.poll(() => turnThree.getAttribute('aria-current')).toBe('true')
    const turnFour = history.getByRole('button', { name: 'Jump to turn 4', exact: true })
    await turnFour.click()
    await expect.poll(() => turnFour.getAttribute('aria-current')).toBe('true')
    await dismissHistory.click()
    const evidence = chart.getByRole('button', { name: 'Evidence · Evidence' })
    const evidencePoint = await graphNodePoint(evidence)
    await page.mouse.move(evidencePoint.x, evidencePoint.y)
    await preview.getByText(/^Conversation record #\d+$/).waitFor()
    await page.mouse.click(evidencePoint.x, evidencePoint.y)
    await expect.poll(() => turnThree.getAttribute('aria-current')).toBe('true')
    await dismissHistory.click()
    await writeComposerDraft(page, composer, 'Tell me what to do next.')
    await page.mouse.click(taskPoint.x, taskPoint.y)
    await referenceNode.click()
    expect(await workspaceHeader.locator('[data-pcs-project-leading], [data-pcs-project-trailing]').count()).toBe(0)
    await composer.locator('[data-composer-quote]').getByText('Graph node · Task · Read the note', { exact: false }).waitFor()
    expect(await composer.innerText()).toContain('Tell me what to do next.')
    const quoted = scaffold.whenTurnSettled()
    await composer.press('Enter')
    expect(await quoted).toBe(sessionId)
    await page.getByRole('button', { name: 'Collapse conversation' }).click()
    await result.waitFor({ state: 'hidden' })
    expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain('Graph node · Task · Read the note')
    const zoom = page.locator('[data-project-zoom]').getByRole('group', { name: 'Graph zoom', exact: true })
    await zoom.getByRole('button', { name: 'Zoom in' }).click()
    await zoom.getByRole('button', { name: 'Reset view' }).filter({ hasText: '120%' }).waitFor()
    await page.getByRole('button', { name: 'Close left', exact: true }).click()
    await zoom.waitFor({ state: 'hidden' })
    await expect.poll(() => page.locator('[data-pcs-drawer-surface]').evaluate(element => element.getBoundingClientRect().width)).toBe(0)
    const workspaceNav = page.locator('[data-pcs-nav-host]')
    const compactBrand = workspaceNav.locator('[data-pcs-toolbar-brand]')
    const [compactBrandBox, actionBarBox] = await Promise.all([compactBrand.boundingBox(), workspaceNav.locator('nav').boundingBox()])
    if (compactBrandBox === null || actionBarBox === null) throw new Error('expected the collapsed brand alongside the toolbar')
    expect(compactBrandBox.x + compactBrandBox.width).toBeLessThan(actionBarBox.x)
    expect(compactBrandBox.y + compactBrandBox.height / 2).toBeCloseTo(actionBarBox.y + actionBarBox.height / 2)
    await page.getByRole('button', { name: 'Open left', exact: true }).click()
    await compactBrand.waitFor({ state: 'detached' })
    await zoom.getByRole('button', { name: 'Reset view' }).filter({ hasText: '120%' }).waitFor()
    await page.locator('[data-animating]').waitFor({ state: 'hidden' })
    const ambient = page.locator('[class*="centerCol"]').first()
    expect(await ambient.evaluate(element => getComputedStyle(element, '::before').content)).toBe('none')
    expect(await ambient.evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(255, 255, 255)')
    expect(await ambient.evaluate(element => getComputedStyle(element).marginTop)).toBe('0px')
    await chart.focus()
    expect(await chart.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('none')
    await expect.poll(() => scaffold.ctx.agents.get(sessionId)?.id).toBe(sessionId)
    const [mainBounds, canvasBounds, composerBounds] = await Promise.all([panel.boundingBox(), chart.boundingBox(), composer.boundingBox()])
    if (mainBounds === null || canvasBounds === null || composerBounds === null) throw new Error('expected all main-region geometry')
    expect(canvasBounds.width).toBeGreaterThan(mainBounds.width - 18)
    expect(composerBounds.y).toBeLessThan(canvasBounds.y + canvasBounds.height - 20)
    const composerCard = await promptCard.boundingBox()
    const footer = await workspaceNav.locator('[data-pcs-toolbar]').boundingBox()
    if (composerCard === null || footer === null) throw new Error('expected the prompt card and footer toolbar')
    expect(footer.y).toBeGreaterThan(composerCard.y + composerCard.height)
    expect(footer.y + footer.height).toBeCloseTo(808)
    expect(await composerSeat.evaluate((element) => {
      const style = getComputedStyle(element)
      return { background: style.backgroundImage, hitTarget: style.pointerEvents }
    })).toEqual({ background: 'none', hitTarget: 'none' })
    expect(composerBounds.width).toBeGreaterThan(660)
    expect(Math.abs(composerBounds.x + composerBounds.width / 2 - (mainBounds.x + mainBounds.width / 2))).toBeLessThan(10)
    const ripple = panel.locator('[data-project-ripple]')
    const hoverX = canvasBounds.x + canvasBounds.width * 0.35
    const hoverY = canvasBounds.y + canvasBounds.height * 0.45
    await page.mouse.move(hoverX, hoverY)
    await expect.poll(() => ripple.getAttribute('data-ripple-active'), { timeout: 8000 }).toBe('true')
    expect(await chart.evaluate(element => getComputedStyle(element).opacity)).toBe('0')
    await page.mouse.move(2, 2)
    await expect.poll(() => ripple.getAttribute('data-ripple-active')).toBeNull()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.mouse.move(hoverX, hoverY)
    expect(await ripple.getAttribute('data-ripple-active')).toBeNull()
    expect(await chart.evaluate(element => getComputedStyle(element).opacity)).toBe('1')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    expect(await submit(page, scaffold, 'Check the configured model.')).toBe(sessionId)
    await page.getByRole('button', { name: 'Collapse conversation' }).click()
    await result.waitFor({ state: 'hidden' })
    const rootPoint = await graphNodePoint(chart.getByRole('button', { name: 'Workspace · sample-project', exact: true }))
    await page.mouse.click(rootPoint.x, rootPoint.y)
    await history.getByText('The selected model has no API key.', { exact: true }).waitFor()
    await history.getByText(/Configure the provider under Settings → Models/).waitFor()
    const errorDialog = page.getByRole('dialog', { name: 'Error details', exact: true })
    expect(await errorDialog.isVisible()).toBe(false)
    await history.getByRole('button', { name: 'Error details', exact: true }).click()
    await errorDialog.getByText('MISSING_CREDENTIAL', { exact: true }).waitFor()
    expect(await page.getByText('Fixture provider credential diagnostic', { exact: true }).count()).toBe(0)
    await errorDialog.getByRole('button', { name: 'Close error details', exact: true }).click()
    await errorDialog.waitFor({ state: 'hidden' })
    await dismissHistory.click()

    const graphRead = vi.spyOn(projects, 'context').mockImplementationOnce(() => {
      throw new Error('Fixture graph read failure')
    })
    try {
      const graphStatus = nodeGraph.getByRole('status').filter({ hasText: 'Showing the last loaded state.' })
      await graphStatus.waitFor({ timeout: 10_000 })
      await chart.getByRole('button', { name: 'Task · Read the note · Done', exact: true }).waitFor()
      await graphStatus.getByRole('button', { name: 'Retry', exact: true }).click()
      await graphStatus.waitFor({ state: 'hidden' })
    } finally {
      graphRead.mockRestore()
    }
    const navigation = await revealWorkspaceNavigation(page)
    const shelfEntry = navigation.getByRole('button', { name: 'Workspaces', exact: true })
    expect(await shelfEntry.count()).toBe(1)
    const moreEntry = navigation.getByRole('button', { name: 'More', exact: true })
    const themeEntry = navigation.getByRole('button', { name: /^Switch to (dark|light) mode$/ })
    await expect.poll(async () => {
      const [more, shelf, theme] = await Promise.all([moreEntry.boundingBox(), shelfEntry.boundingBox(), themeEntry.boundingBox()])
      return more && shelf && theme && shelf.x + shelf.width < theme.x && theme.x + theme.width <= more.x && shelf.y === more.y
    }).toBe(true)
    await navigation.evaluate(async (element) => {
      await Promise.allSettled(element.getAnimations({ subtree: true }).filter(animation =>
        animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished))
    })
    await capture('pcs-toolbar')
    await openShelf()
    const shelf = page.getByRole('main', { name: 'Workspaces', exact: true })
    await expectHeaderAlignment([shelfBack, workspaceHeader.getByRole('button', { name: 'New workspace', exact: true })])
    expect(await ambient.evaluate(element => getComputedStyle(element).marginTop)).toBe('0px')
    const projectBook = shelf.getByRole('button', { name: 'sample-project', exact: true })
    await projectBook.waitFor()
    expect(await projectBook.getAttribute('aria-pressed')).toBe('true')
    await capture('pcs-shelf')
    const [bookBox, openProjectBox] = await Promise.all([
      projectBook.boundingBox(), shelf.getByRole('button', { name: 'Open workspace', exact: true }).boundingBox(),
    ])
    if (bookBox === null || openProjectBox === null) throw new Error('expected a selected book and open project action')
    expect(openProjectBox.y).toBeGreaterThan(bookBox.y + bookBox.height)
    const shelfBox = await shelf.boundingBox()
    if (shelfBox === null) throw new Error('expected the bookshelf page')
    expect(Math.abs(openProjectBox.x + openProjectBox.width / 2 - (shelfBox.x + shelfBox.width / 2))).toBeLessThan(3)
    await expect.poll(() => projectBook.evaluate((element) => {
      const book = element.getBoundingClientRect()
      const frame = element.closest('[data-project-bookshelf]')?.getBoundingClientRect()
      const page = element.closest('main')?.getBoundingClientRect()
      if (frame === undefined || page === undefined) return null
      return {
        largeCover: book.height >= 350,
        centeredCover: Math.abs(book.x + book.width / 2 - (frame.x + frame.width / 2)) < 2,
        centeredShelf: Math.abs(frame.y + frame.height / 2 - (page.y + page.height / 2)) < 2,
      }
    })).toEqual({ largeCover: true, centeredCover: true, centeredShelf: true })
    await projectBook.press('Escape')
    expect(await projectBook.getAttribute('aria-pressed')).toBe('false')
    await shelfBack.click()
    await chart.waitFor()
    const secondDir = join(scaffold.workspaceCwd, 'second-project')
    await mkdir(secondDir)
    await page.getByRole('button', { name: 'New workspace', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Select Workspace Directory' })
    await picker.getByRole('button', { name: 'Edit path' }).click()
    const pickerPath = picker.getByRole('textbox', { name: 'Edit path' })
    await pickerPath.fill(secondDir)
    await pickerPath.press('Enter')
    await picker.getByRole('button', { name: 'Open', exact: true }).click()
    await chart.getByRole('button', { name: 'Workspace · second-project', exact: true }).waitFor()
    const second = await scaffold.ctx.workspaceRegistry.resolveByPath(secondDir)
    if (second === undefined) throw new Error('new project was not registered')
    await expect.poll(() => scaffold.ctx.agents.list().find(agent => projects.ownerOf(agent.id) === second.id)?.id).toBeDefined()
    expect(await history.isVisible()).toBe(false)
    await openShelf()
    await expect.poll(() => shelf.locator('[data-project-bookshelf]').evaluate((element) => {
      const cover = element.querySelector('[data-book-cover]')?.getBoundingClientRect()
      const spine = element.querySelectorAll('[data-book-spine]')[1]?.getBoundingClientRect()
      return cover && spine ? spine.left - cover.right : 0
    })).toBeGreaterThan(12)
    await capture('pcs-shelf-two')
    await projectBook.focus()
    await projectBook.press('Escape')
    await projectBook.focus()
    await projectBook.press('ArrowLeft')
    expect(await shelf.getByRole('button', { name: 'second-project', exact: true }).evaluate(element => element === document.activeElement)).toBe(true)
    await projectBook.click()
    await shelf.getByRole('button', { name: 'Open workspace', exact: true }).click()
    await chart.getByRole('button', { name: 'Workspace · sample-project', exact: true }).waitFor()
    const summaryPoint = await graphNodePoint(chart.getByRole('button', { name: 'Task · Summarize the note' }))
    await page.mouse.move(summaryPoint.x, summaryPoint.y)
    await preview.getByText('Report its scope', { exact: true }).waitFor()
    await expect.poll(() => panel.locator('[data-conversation-session]').getAttribute('data-conversation-session')).toBe(sessionId)
    await composer.waitFor()
    for (let index = 1; index <= 14; index += 1) {
      const folder = join(scaffold.workspaceCwd, `extra-project-${String(index)}`)
      await mkdir(folder)
      await scaffold.ctx.workspaceRegistry.create(folder)
    }
    await page.setViewportSize({ width: 860, height: 820 })
    await openShelf()
    const booksViewport = shelf.locator('[data-project-bookshelf]')
    const firstBook = booksViewport.getByRole('button').first()
    await expect.poll(() => booksViewport.getByRole('button').count()).toBe(16)
    await booksViewport.hover()
    await page.mouse.wheel(0, -2000)
    await expect.poll(() => firstBook.evaluate((element) => {
      const frame = element.closest('[data-project-bookshelf]')
      return Math.abs(element.getBoundingClientRect().x - (frame?.getBoundingClientRect().x ?? 0))
    })).toBeLessThan(2)
    const initialX = await firstBook.evaluate(element => element.getBoundingClientRect().x)
    await page.mouse.wheel(0, 440)
    await expect.poll(() => firstBook.evaluate(element => element.getBoundingClientRect().x)).toBeLessThan(initialX - 24)
    await revealWorkspaceNavigation(page)
    await navigation.getByRole('button', { name: 'Plugins', exact: true }).click()
    const plugins = page.locator('[data-main-panel="plugins"]')
    await plugins.waitFor()
    await expectToolbarEdge(plugins.locator('[data-pcs-toolbar]'), 'bottom', 808)
    expect(await plugins.evaluate((element) => {
      const { marginTop, borderTopWidth } = getComputedStyle(element)
      return { marginTop, borderTopWidth }
    })).toEqual({ marginTop: '8px', borderTopWidth: '1px' })
    await page.context().setOffline(true)
    const disconnected = page.getByRole('button', { name: 'Disconnected, reconnect now', exact: true })
    await disconnected.waitFor()
    const noticeStack = page.locator('[data-pcs-toast-stack] section')
    await noticeStack.locator('[data-toast-status="error"]').waitFor()
    await expect.poll(() => noticeStack.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return element.closest('[data-project-sidebar]') === null
        && box.right > window.innerWidth - 32 && box.bottom > window.innerHeight - 40
    })).toBe(true)
    await page.context().setOffline(false)
    const recovered = noticeStack.locator('[data-toast-status="success"]')
    await recovered.waitFor()
    await recovered.waitFor({ state: 'hidden', timeout: 6_000 })
  } finally {
    await browser.close()
  }
}, 150_000)

it('keeps PCS settings labels and the usage card inside the dialog at desktop and phone widths', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1040, height: 760 } })
  page.setDefaultTimeout(15000)
  await page.goto(host.authenticatedUrl)
  const toolbar = page.locator('[data-pcs-toolbar]')
  await toolbar.hover()
  await toolbar.getByRole('button', { name: '设置', exact: true }).click()
  const dialog = page.locator('[data-pcs-settings-panel]')
  const toggle = dialog.getByRole('button', { name: '隐藏用量' })
  await toggle.waitFor()
  const nav = dialog.locator('nav button[aria-expanded]')
  expect(await nav.count()).toBeGreaterThan(1)
  await expect.poll(() => nav.evaluateAll(rows => rows.every(row => getComputedStyle(row).borderWidth === '0px'
    && [...row.querySelectorAll('span')].every(span => span.scrollWidth <= span.clientWidth + 1)))).toBe(true)
  expect(await toggle.evaluate(button => getComputedStyle(button).borderWidth)).toBe('0px')
  await toggle.click()
  await dialog.getByRole('button', { name: '显示用量' }).click()
  const content = dialog.locator('[data-settings-content]')
  for (const width of [1040, 390]) {
    await page.setViewportSize({ width, height: 760 })
    await expect.poll(() => content.evaluate((area) => {
      const card = area.querySelector('section')?.getBoundingClientRect()
      const bounds = area.getBoundingClientRect()
      return card && card.left >= bounds.left + 14 && card.right <= bounds.right - 14 && area.scrollWidth <= area.clientWidth
    })).toBe(true)
    const dir = process.env.PCS_WORKBENCH_EVIDENCE_PATH
    if (dir) {
      await mkdir(dir, { recursive: true })
      await dialog.screenshot({ path: join(dir, 'pcs-settings-' + String(width) + '.png'), animations: 'disabled' })
    }
    await dialog.getByRole('button', { name: '添加账户', exact: true }).click()
    await dialog.getByRole('textbox', { name: '账户名称' }).waitFor()
    expect(await content.evaluate(area => area.scrollWidth <= area.clientWidth)).toBe(true)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    const balances = dialog.getByRole('button', { name: '账户余额', exact: true })
    await balances.click()
    await expect.poll(() => balances.getAttribute('aria-expanded')).toBe('true')
    await dialog.locator('nav button[aria-controls][aria-expanded=true]').press('Enter')
    await expect.poll(() => balances.getAttribute('aria-expanded')).toBe('false')
  }
}, 90000)
