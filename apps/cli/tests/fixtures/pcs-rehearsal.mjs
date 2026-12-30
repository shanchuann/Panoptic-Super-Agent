/** Exercise a local Web profile with synthetic records in an isolated upgrade rehearsal. */
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

export const name = 'pcs-rehearsal-fixture'
export const inject = ['workspaceRegistry', 'sessionController', 'sessionQuery', 'memory', 'appReady', 'appExit', 'agents', 'llm',
  'agentDefaultModel']

const provider = 'local-rehearsal'
const model = 'scripted'
const preference = 'Keep the count in the report'
const content = 'Batch A contains 76 accepted files. [counts.txt, line 1]\n'
const hash = value => createHash('sha256').update(value).digest('hex')
const script = [
  ['memory_write', { kind: 'preference', summary: preference, quote: preference }], 'Preference saved.',
  ['project_plan', { goal: 'Check the count in counts.txt', constraints: ['Preserve the input file.'],
    steps: [{ title: 'Report the count', acceptance: 'Cite the input and check the saved report.' },
      { title: 'Review the report', acceptance: 'Compare the report with the source.' }] }],
  ['project_task', { action: 'start', revision: 1, step: 0 }],
  ['read', { file_path: 'counts.txt' }],
  ['write', { file_path: 'report.md', content }],
  ['project_artifact', { path: 'report.md' }],
  ['read', { file_path: 'report.md' }],
  ['project_verify', { revision: 1, step: 0 }],
  'The report matches the count.',
  ['project_task', { action: 'start', revision: 1, step: 1 }],
  ['read', { file_path: 'counts.txt' }],
  ['read', { file_path: 'report.md' }],
  ['project_verify', { revision: 1, step: 1 }],
  'Both checks match.',
]

class OfflineAdapter extends LlmAdapter {
  count = 0

  async resolveModel() {
    return { provider, id: model, name: model }
  }

  async listModels() {
    return [await this.resolveModel()]
  }

  async *stream() {
    const next = (this.resuming ? [
      ['read', { file_path: 'counts.txt' }],
      ['read', { file_path: 'report.md' }],
      'Read-only comparison finished.',
    ] : script)[this.count++]
    if (typeof next === 'string') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: next } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (!next) throw new Error('Unexpected fixture request')
    const [name, value] = next
    const id = (this.resuming ? 'resumed-' : 'rehearse-') + String(this.count)
    const args = JSON.stringify(value)
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

/**
 * Restrict the overlay to the local rehearsal driver and its own newly created directories.
 * @param ctx - The Web profile under test.
 * @param config - One rehearsal phase and its scratch directory.
 */
export function apply(ctx, config) {
  const { root, mode } = config
  const home = mode === 'previous' ? 'seed' : ['resumed', 'checked'].includes(mode) ? 'rollback' : mode
  if (root !== process.env.PCS_REHEARSAL_ROOT || !['seed', 'previous', 'preview', 'break', 'rollback', 'resumed', 'checked'].includes(mode)
    || process.env.PCS_HOME !== resolve(root, home)) throw new Error('Missing test directory')
  const timeout = setTimeout(() => ctx.appExit(71), 75_000)
  ctx.effect(() => () => { clearTimeout(timeout) })
  const adapter = new OfflineAdapter()
  ctx.effect(() => ctx.llm.registerAdapter([provider], adapter))
  ctx.effect(() => ctx.appReady.onReady(() => {
    void check(ctx, root, mode, adapter).catch(async error => {
      const frames = error instanceof Error ? error.stack?.split('\n').slice(1, 6)
        .map(line => [line.match(/(?:^\s+at (?:async )?)([\w$.]+)/u)?.[1], line.match(/:(\d+):\d+\)?$/u)?.[1]]) : []
      const code = typeof error?.code === 'string' && /^[\w/-]{1,60}$/u.test(error.code) ? error.code : undefined
      const diagnostic = { name: error instanceof Error ? error.name : 'unknown', code, frames, requests: adapter.count }
      await writeFile(join(root, mode + '.error'), JSON.stringify(diagnostic), { flag: 'wx' })
      ctx.appExit(72)
    })
  }))
}

async function seed(ctx, root) {
  const selected = ctx.agentDefaultModel.currentSelection()
  if (selected.provider !== provider || selected.model !== model) throw new Error('Invalid test model')
  const workspace = await ctx.workspaceRegistry.create(join(root, 'work'), 'Isolated count')
  const { sessionId } = await ctx.sessionController.create({ workspaceId: workspace.id, projectConversation: true })
  ctx.effect(() => ctx.on('user-questions/request', (request, next) => {
    const question = request.questions[0]
    if (question?.intent?.kind === 'plan-review') {
      return Promise.resolve({ answers: [{ id: question.id, selected: [question.intent.approve] }] })
    }
    if (question?.id.startsWith('memory-') && question.detail.includes(preference)) {
      return Promise.resolve({ answers: [{ id: question.id, selected: ['Save project memory'] }] })
    }
    return next()
  }, { prepend: true }))
  const send = async text => {
    await ctx.sessionController.prompt({ sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text }] }, new AbortController().signal)
    await ctx.agents.get(sessionId).whenIdle()
  }
  await send('Remember my preference. ' + preference)
  const finish = async step => {
    for (let retry = 0; retry < 120; retry++) {
      if (ctx.workspaceRegistry.projects.readProject(workspace.id)?.tasks[step]?.status === 'done') return
      await delay(100)
    }
    throw new Error('Task did not settle')
  }
  await send('Plan the report. Use counts.txt to make a short report. Save and verify report.md.')
  await finish(0)
  await send('Compare the report with the source once more and finish.')
  await finish(1)
}

async function check(ctx, root, mode, adapter) {
  if (mode === 'seed') await seed(ctx, root)
  const workspace = ctx.workspaceRegistry.list().find(item => item.path === join(root, 'work'))
  if (!workspace) return ctx.appExit(73)
  const id = workspace.id
  if (mode === 'resumed') {
    adapter.resuming = true
    const { sessionId } = await ctx.sessionController.create({ workspaceId: id, projectConversation: true })
    await ctx.sessionController.prompt({ sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: 'Read counts.txt and report.md again. Compare the counts without changing any file.' }],
    }, new AbortController().signal)
    await ctx.agents.get(sessionId).whenIdle()
  }
  const record = ctx.workspaceRegistry.projects.readProject(id)
  if (!record) return ctx.appExit(74)
  const { sessionId } = record
  const facts = ctx.memory.recall(id, '')
  const log = await ctx.sessionQuery.readSession(sessionId)
  const source = await readFile(join(root, 'work', 'counts.txt'))
  let version
  if (record.artifacts.length === 1 && (mode === 'preview' || mode === 'break')) {
    const result = await ctx.sessionController.projectArtifact({ workspaceId: id, artifactId: record.artifacts[0].id },
      new AbortController().signal)
    version = result.kind === 'ready' && result.text === content
  }
  const proof = {
    source: hash(source), id: hash(id), session: hash(sessionId), events: log.events.length,
    plans: record.plans.length, tasks: record.tasks.map(item => item.status), runs: record.runs.map(item => item.status),
    operations: record.operations.map(item => item.state), artifacts: record.artifacts.map(item => [item.version, item.sha256]),
    audit: record.audit.length, facts: facts.length, memory: facts[0]?.summary === preference,
    citation: facts[0]?.handle.session === sessionId, pinned: facts[0]?.pinned === true, expected: hash(content),
    requests: adapter.count, version,
  }
  if (mode === 'resumed' || mode === 'checked') {
    const reads = log.events.filter(event => event.type === 'tool/result'
      && event.data.message.toolCallId.startsWith('resumed-') && !event.data.message.isError && !event.data.error)
    proof.readResults = reads.length
    proof.checkedContent = reads.every(event => JSON.stringify(event.data.message.content).includes('76 accepted files'))
      && JSON.stringify(reads[1]?.data.message.content ?? '').includes('[counts.txt, line 1]')
  }
  if (mode === 'break') {
    await ctx.memory.pin(id, sessionId, facts[0].id, true)
    proof.postUpgradeMutation = ctx.memory.get(id, facts[0].id)?.pinned === true
  }
  await writeFile(join(root, mode + '.json'), JSON.stringify(proof) + '\n', { flag: 'wx' })
  ctx.appExit(mode === 'break' ? 75 : 0)
}
