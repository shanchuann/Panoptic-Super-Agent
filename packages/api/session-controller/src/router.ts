/** Primary-conversation routing. The room owns its roster; this path never mutates one. */
import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { routeTask, skills, type WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import type { ProjectRouting, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { RouterActionRequest, SessionRequestId } from './types.ts'

type Projects = WorkspaceRegistry['projects']
type Task = ReturnType<Projects['listTasks']>[number]
type Route = Parameters<Projects['routeRequest']>[2]
type Choice = Pick<Route, 'kind' | 'reason'> & { role?: string }

/**
 * Select one path without asking a model to grant authority or break a tie.
 * @param text - Owner request.
 * @param available - Fresh local Worker capability, excluding occupied slots.
 * @returns Path and reason for eliminating the alternatives.
 */
export function triage(text: string, available: boolean): Choice {
  const instructions = text.replace(/(?:\b(?:do not|don['’]t|never|must not)\s+(?:bypass|skip|disable)\b|\b(?:do not|don['’]t|never|must not)\s+self-approve|(?:不要|不得|禁止|不许|切勿|不能)(?:绕过|跳过|禁用|自行批准))/giu, '')
  if (/(?:绕过|跳过|禁用)(?:所有者|项目|权限)?审批|(?:bypass|skip|disable) (?:owner )?approval|自行批准|self-approve/iu.test(instructions)) {
    return { kind: 'refuse', reason: 'Owner approval cannot be delegated or bypassed.' }
  }
  if (/^(?:请)?(?:打开|进入|切换到)(?:团队)?协作(?:室|工作台)|^(?:open|enter) (?:the )?(?:workbench|collaboration room)/iu.test(text)) {
    return { kind: 'room', reason: 'Explicit room selection; no roster changes.' }
  }
  if (/^\/plan\b|(?:制定|拟定|提交|生成)(?:一份|一个)?(?:完整|实施|项目|开发)?计划/iu.test(text)
    || /^(?:please )?(?:make|create|draft|prepare) (?:an? )?(?:full |implementation )?plan\b|先.+再.+最后/iu.test(text)) {
    return { kind: 'plan', reason: 'Ordered work requires a reviewed project plan.' }
  }
  if (/证据(?:互相)?冲突|权限不(?:清|明)|不确定|请我决定|需要取舍|待判断/iu.test(text)
    || /conflicting evidence|unclear permissions?|not sure (?:which|whether)|ask me to choose/iu.test(text)) {
    return { kind: 'clarify', reason: 'Evidence, owner preference or permission is unresolved.' }
  }
  if (/^(?:请)?(?:交给|委派|派给|转交|让|安排)(?:一名|一个)?(?:智能体|成员|助手|[^\s]{0,6}(?:员|者|师|编辑|译者|助手)|worker)/iu.test(text)
    || /^(?:please )?(?:delegate|assign to|hand off to)\b/iu.test(text)
    || /^(?:please )?(?:ask (?:the |an? )?(?:reviewer|writer|editor|researcher|translator|worker))\b/iu.test(text)
    || /^@(?:worker|reviewer|translator|researcher|editor|writer)\b/iu.test(text)) {
    const address = text.replace(/^(?:(?:please )?(?:delegate(?: to)?|assign to|hand off to|ask)\s+(?:(?:the|an?) )?|@|(?:请)?(?:交给|委派|派给|转交|让|安排)(?:一名|一个)?)/iu, '')
    const recipient = /^(?:reviewer|writer|editor|researcher|translator|developer|analyst|programmer)\b/iu.exec(address)?.[0]
      ?? /^(?:翻译员|译者|评审员|审阅者|审稿人|研究员|开发者|分析师|编辑|写手)/iu.exec(address)?.[0]
    const role = recipient ? Object.entries(skills).find(([, pattern]) => pattern.test(recipient))?.[0] : routeTask(address)
    const multiple = recipient && /^(?:\s*(?:and\b|or\b|&|,|或|和|及|、|与))/iu.test(address.slice(recipient.length))
    if (!available || !role || multiple || /并行|同时|执行命令|写入|parallel|run command|write file/iu.test(text)) {
      return { kind: 'clarify', reason: 'No unique available read-only specialist matches this request.' }
    }
    return { kind: 'worker', role, reason: 'One explicitly requested read-only specialist: ' + role }
  }
  if (/^(?:请|帮我|please )?(?:只|仅)?(?:修改|修复|替换|更新|重命名|改正|把|将|edit\b|change\b|fix\b|rename\b|replace\b|update\b)/iu.test(text)) {
    return { kind: 'local', reason: 'Direct change; existing project guards apply.' }
  }
  return { kind: 'answer', reason: 'Primary conversation; no explicit handoff or planning request.' }
}

async function checkContext(ctx: Context, id: WorkspaceId, title: string, choice: Choice): Promise<ProjectRouting> {
  const projects = ctx.workspaceRegistry.projects
  const start = Date.now()
  const limits = projects.routingLimits
  // A single pass; no model tokens, command execution, arbitrary paths or unbounded files.
  const checks: string[] = []
  const signal = AbortSignal.timeout(Math.min(limits.maxRunDurationMs, 3000))
  const withinBudget = () => !signal.aborted && checks.length < Math.min(limits.maxStepsPerRun, 8)
  const { decisions, plan } = projects.context(id)
  const record = projects.readProject(id)
  const match = decisions.filter(item => title.includes('[' + item.key + ']') && item.value !== null)
  checks.push('Recorded choices: ' + (match.map(item => item.key).join(', ') || 'no explicit key matched'))
  if (withinBudget()) {
    const criteria = record?.tasks.filter(task => title.includes(task.id)).flatMap(task => task.acceptance)
    checks.push(('Plan ' + String(plan?.revision ?? 0) + '; criteria: ' + (criteria?.join('; ') || 'no task referenced')).slice(0, 600))
  }
  const referenced = record?.artifacts.filter(item => title.includes(item.path)) ?? []
  let verified = false
  if (withinBudget() && referenced.length === 0) checks.push('No registered artifact referenced.')
  const fs = ctx.get('fs')
  for (const artifact of referenced) {
    if (!fs) break
    if (!withinBudget()) break
    const workspace = ctx.workspaceRegistry.get(id)
    const root = workspace && fs.processPathFromHostPath(workspace.path)
    const path = root && join(root, artifact.path)
    let result = 'unverified'
    try {
      if (root && path && !/(?:^|\/)\.|credential|secret/iu.test(artifact.path)) {
        const base = await fs.resolve(root, { signal })
        const target = await fs.resolve(path, { signal })
        const stat = await fs.stat(target, signal)
        if (fs.processPath(base) === root && fs.processPath(target) === path && fs.contains(base, target)
          && stat?.type === 'file' && stat.size !== undefined && stat.size <= 65536) {
          const bytes = await fs.readByteRange(target, { offset: 0, length: stat.size }, signal)
          const digest = createHash('sha256').update(bytes).digest('hex')
          verified = digest === artifact.sha256 && (await fs.stat(target, signal))?.version === stat.version
          result = verified ? 'matches ' + digest : 'content changed'
        }
      }
    } catch (error) {
      result = error instanceof Error ? error.name : 'inspection failed'
    }
    checks.push((result + ': ' + artifact.path).slice(0, 600))
  }
  const base = { reason: choice.reason, checks, elapsedMs: Date.now() - start, options: [] }
  if (choice.kind === 'worker' && choice.role) {
    return { ...base, kind: 'worker', worker: { role: choice.role, context: checks, tools: [], writeScope: [], approval: 'no-effects' } }
  }
  const zh = /[\u3400-\u9fff]/u.test(title)
  const question = zh ? '证据不足，接下来怎么处理？' : 'How should this task proceed?'
  const options = zh ? [
    { label: '仅分析现有证据', reason: '建议：先核对事实，不进行修改。' },
    { label: '列出备选方案', reason: '比较取舍，保留最终决定权。' },
  ] : [
    { label: 'Analyze existing evidence only', reason: 'Recommended: check facts without changing files.' },
    { label: 'Compare alternatives', reason: 'Keep the final choice open.' },
  ]
  const value = referenced.length === 1 && verified && /是否一致|matches the recorded hash/iu.test(title)
    ? checks.at(-1) : match.length === 1 && !referenced.length && /沿用|reuse recorded/iu.test(title) ? match[0]?.value : undefined
  if (value && !signal.aborted && checks.length >= 3 && choice.reason.startsWith('Evidence')
    && !/权限|授权|冲突|取舍|permission|authoriz|conflict/iu.test(title)) {
    return { ...base, question: title, options, kind: 'answer', reason: 'One verified source resolves the question.',
      decision: { source: 'router', at: Date.now(), value, confidence: 1, reversible: true } }
  }
  return { ...base, question, options, kind: 'clarify' }
}
type Live = {
  task: Task
  child: SessionId
  controller: AbortController
  gate?: ReturnType<typeof Promise.withResolvers<void>> | undefined
  done: Promise<void>
}

function invalid(reason: string): never {
  throw new RemoteError('gateway/bad-request', reason, {})
}

/** Owns only live activation handles. Tasks, decisions, receipts and limits belong to the project. */
export class ProjectRouter {
  private readonly live = new Map<SessionId, Live>()

  /** @param ctx - Session controller context. */
  constructor(private readonly ctx: Context) {}

  /** Bind execution guards before the child can take its first step. */
  install(): void {
    this.ctx.on('agent/created', ({ agent }) => {
      const parent = agent.session.header.parentSession
      if (!parent) return
      const projects = this.ctx.get('workspaceRegistry')?.projects
      const id = projects?.ownerOf(parent)
      if (!id || !projects) return
      const state = projects.readProject(id)
      const run = state?.runs.find(item => item.sessionId === agent.id)
      if (!run || !state?.tasks.some(item => item.id === run.taskId && item.routing?.worker)) return
      const job = this.live.get(parent)
      if (!job || job.child !== agent.id || job.task.id !== run.taskId || run.status !== 'running') {
        invalid('Worker is no longer active.')
      }
      const scope = agent.ctx
      const tools = scope.get('tools')
      if (!tools) invalid('Missing execution guards.')
      tools.restrict({ allow: [] })
      tools.guard(() => 'This Worker accepts text only.')
      scope.on('tools/pre-execute', async (exec, next) => exec.agent?.id === agent.id
        ? { kind: 'deny', reason: 'This Worker accepts text only.' } : next())
      scope.on('agent/pre-step', async ({ agent: current, turn, step, signal }, next) => {
        if (current.id !== agent.id) return next()
        if (job.gate) await job.gate.promise
        signal.throwIfAborted()
        job.controller.signal.throwIfAborted()
        const decision = await next()
        if (decision.kind === 'enter' && await projects.guardRun(id, { sessionId: agent.id, turn, step }, 'step')) {
          agent.cancel({ kind: 'hook', reason: 'project-limit' })
        }
        return decision
      })
    })
    this.ctx.on('agent/disposed', ({ agent }) => { this.cancel(agent.id) })
    this.ctx.effect(() => async () => {
      const jobs = [...this.live.values()]
      for (const id of this.live.keys()) this.cancel(id)
      await Promise.allSettled(jobs.map(job => job.done))
    })
  }

  /**
   * Interrupt the direct handoff owned by a primary session.
   * @param id - Parent session.
   */
  cancel(id: SessionId): void {
    this.live.get(id)?.controller.abort()
  }

  /**
   * Route one plain owner prompt, leaving attachments and ordinary turns on their original path.
   * @param parent - Project conversation.
   * @param message - Validated user message.
   * @param requestId - Stable owner request id.
   * @returns A durable routing receipt, or undefined to admit the ordinary prompt.
   */
  async admit(parent: Agent, message: UserMessage, requestId: SessionRequestId):
  Promise<import('./types.ts').SessionPromptValue['routed']> {
    const projects = this.ctx.get('workspaceRegistry')?.projects
    const id = projects?.ownerOf(parent.id)
    if (!projects || !id || message.content.some(block => block.type !== 'text')) return
    const title = message.content.map(block => block.type === 'text' ? block.text : '').join('\n').trim()
    const provider = this.ctx.get('subagents')?.getProvider('spawn')
    const available = !!provider?.prepareContinuable && !provider.inheritsParentContext && !this.live.has(parent.id)
    let choice = triage(title, available)
    if (choice.kind === 'room' && !this.ctx.get('projectTeamIdentity')) {
      choice = { kind: 'refuse', reason: 'The collaboration room is disabled.' }
    }
    const blocked = projects.planBlock(id, parent.id)
    if ((choice.kind === 'worker' || choice.kind === 'clarify') && (blocked || title.length > 600)) {
      choice = { kind: 'refuse', reason: blocked ?? 'Shorten the handoff to 600 characters.' }
    }
    const detail = choice.kind === 'worker' || choice.kind === 'clarify'
      ? await checkContext(this.ctx, id, title, choice) : undefined
    const command = { sessionId: parent.id, actor: 'host', commandId: requestId, correlationId: requestId }
    const kind = detail?.kind ?? choice.kind
    const task = await projects.routeRequest(id, command, { title, kind, reason: detail?.decision
      ? 'One verified source resolves the question.' : choice.reason, ...(detail && { detail }) })
    if (kind === 'refuse') invalid(choice.reason)
    if (task === undefined) return { kind: 'duplicate' as const, workspaceId: id }
    if (kind === 'room') return { kind, workspaceId: id } as const
    if (!task) return
    if (kind === 'answer') return
    if (kind === 'worker') {
      if (this.live.has(parent.id)) {
        await projects.transitionTask(id, task.id, { to: 'cancelled' }, command)
        invalid('Another handoff is already active.')
      }
      const job: Live = { task, child: brandString<SessionId>(randomUUID()), controller: new AbortController(), done: Promise.resolve() }
      this.live.set(parent.id, job)
      job.done = this.execute(parent, id, job, message).catch((error: unknown) => {
        this.ctx.logger.error('Project handoff failed:', error)
      }).finally(() => { this.live.delete(parent.id) })
    }
    return { kind: 'task' as const, workspaceId: id }
  }

  /**
   * Apply a local-owner action to one current task.
   * @param parent - Authorized primary Agent.
   * @param request - Validated action and optional answer.
   */
  async act(parent: Agent, request: RouterActionRequest): Promise<void> {
    const projects = this.ctx.workspaceRegistry.projects
    const id = projects.ownerOf(parent.id)
    if (!id || id !== request.workspaceId) invalid('Project unavailable.')
    const { taskId, action, value } = request
    const job = this.live.get(parent.id)
    const command = { sessionId: parent.id, actor: 'local-owner', commandId: randomUUID(), correlationId: taskId }
    if (job && job.task.id === taskId) {
      if (job.controller.signal.aborted) invalid('Worker unavailable.')
      const run = projects.readProject(id)?.runs.find(item => item.taskId === taskId && item.endedAt === undefined)
      if (action === 'cancel') {
        this.cancel(parent.id)
        await job.done
        return
      }
      if (!run) invalid('Worker unavailable.')
      if (action === 'pause' && !job.gate) {
        job.gate = Promise.withResolvers<void>()
        try {
          await projects.transitionRun(id, run.id, 'paused', command)
        } catch (error) {
          job.gate.resolve()
          job.gate = undefined
          throw error
        }
        return
      }
      if (action === 'resume' && job.gate) {
        await projects.transitionRun(id, run.id, 'running', command)
        job.gate.resolve()
        job.gate = undefined
        return
      }
      if (action === 'append' && value?.trim()) {
        const agent = this.ctx.agents.get(job.child)
        if (!agent) invalid('Worker unavailable.')
        agent.steer(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: value }] }))
        return
      }
      invalid('Action unavailable.')
    }
    if (action === 'append' || action === 'pause' || action === 'resume') invalid('Worker unavailable.')
    const task = await projects.judge(id, taskId, command, action, value)
    if (action === 'answer') {
      parent.followup(createUserMessage({ source: { kind: 'user', rpcId: brandString<SessionRequestId>(task.commandId) },
        content: [{ type: 'text', text: task.title + '\n' + task.routing?.decision?.value }] }))
    }
  }

  private async execute(parent: Agent, id: WorkspaceId, job: Live, message: UserMessage): Promise<void> {
    const projects = this.ctx.workspaceRegistry.projects
    const { task, child, controller } = job
    const command = { sessionId: child, actor: 'host', commandId: randomUUID(), correlationId: task.id }
    const run = await projects.startRun(id, task.id, { executor: child }, command).catch(async (error: unknown) => {
      await projects.transitionTask(id, task.id, { to: 'cancelled' }, command)
      throw error
    })
    const timeout = AbortSignal.timeout(projects.routingLimits.maxRunDurationMs)
    const signal = AbortSignal.any([timeout, controller.signal])
    const wake = () => job.gate?.resolve()
    signal.addEventListener('abort', wake, { once: true })
    try {
      signal.throwIfAborted()
      const subagents = this.ctx.get('subagents')
      if (!subagents) invalid('Worker unavailable.')
      const activation = await subagents.startActivation({
        provider: 'spawn', childId: child, label: task.role ?? task.title, delivery: 'caller', signal,
        request: { parent, maxDepth: 1, prompt: [{ type: 'text', text: JSON.stringify({
          task: task.title, ...task.routing?.worker, limits: task.limits,
        }) }] },
      })
      const result = await (async () => {
        const stop = () => { void activation.dispose().catch((error: unknown) => this.ctx.logger.warn('Worker teardown:', error)) }
        signal.addEventListener('abort', stop, { once: true })
        try {
          signal.throwIfAborted()
          const value = await activation.result
          if (job.gate && !signal.aborted) await job.gate.promise
          signal.throwIfAborted()
          return value
        } finally {
          signal.removeEventListener('abort', stop)
          await activation.dispose()
        }
      })()
      if (result.stopReason !== 'completed') throw new Error('Worker stopped: ' + result.stopReason)
      using observation = await this.ctx.sessionQuery.observeSession(child, { projectionMode: 'none' })
      const entry = observation.events.findLast(event => event.type === 'assistant/message')
      if (entry?.type !== 'assistant/message') throw new Error('Missing Worker receipt')
      const output = entry.data.message.content.map(block => block.type === 'text' ? block.text : '').join('\n').trim()
      if (!output) throw new Error('Empty Worker result')
      signal.throwIfAborted()
      await projects.endRun(id, run.id, 'succeeded', command, { sessionId: child, tool: 'assistant/message',
        seq: entry.seq, sha256: createHash('sha256').update(output).digest('hex') }, output)
      if (!signal.aborted && this.ctx.agents.get(parent.id) === parent) parent.followup(message)
    } catch (error) {
      const current = projects.readProject(id)?.runs.find(item => item.id === run.id)
      if (current && current.endedAt === undefined) {
        if (timeout.aborted) await projects.stopWorker(id, run.id, command)
        else await projects.endRun(id, run.id, controller.signal.aborted ? 'cancelled' : 'failed', command)
      }
      if (!signal.aborted && current?.status !== 'limit_stopped') throw error
    } finally {
      signal.removeEventListener('abort', wake)
    }
  }
}
