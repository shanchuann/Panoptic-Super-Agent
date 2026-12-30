/** Role routing and usage audit for existing project Sessions. */
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { contentHasImage, HarnessError, isAgentLoopRequest, LlmError, nextProjectModel, stopsProjectModelRetry } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, ProjectModelRole, ProjectModelRoute, ProjectModelSpec, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

type Projects = WorkspaceRegistry['projects']
type ModelEvent = Parameters<Projects['recordModelEvent']>[2]

interface Routing {
  agent: Agent
  owner: SessionId
  project: WorkspaceId
  role: ProjectModelRole
  turn: number
  step: number
  model: string
  attempt: number
  failures: number
  spec: ProjectModelSpec | undefined
  route: ProjectModelRoute | undefined
  started: number
  maxSteps: number
  durationMs: number
  lifetime: AbortController
}

function roleOf(name?: string): ProjectModelRole {
  if (name === 'researcher' || name === 'writer' || name === 'reviewer' || name === 'verifier') return name
  if (name === 'developer' || name === 'builder') return 'builder'
  return 'worker'
}

function prepare(ctx: Context, agent: Agent, turn: number): Routing | undefined {
  const projects = ctx.workspaceRegistry.projects
  const parent = agent.session.header.parentSession
  const owner = parent ?? agent.id
  const project = projects.ownerOf(owner)
  if (!project) return
  const record = projects.readProject(project)
  const selection = agent.model.current()
  if (!record || !selection) return
  const run = record.runs.findLast(item => item.sessionId === agent.id && item.status === 'running')
  const task = run && record.tasks.find(item => item.id === run.taskId)
  const advice = parent !== undefined && agent.id.startsWith('pcs-triage-')
  if (parent && !advice && !run && ctx.get('projectTeamIdentity')?.actorOf(agent.id, parent)?.role !== 'member') return
  const role = !parent || advice ? 'lead' : run?.review?.role ?? roleOf(task?.routing?.worker?.role ?? task?.role)
  const limits = projects.routingLimits
  const maxSteps = advice || run?.review ? 1 : task?.limits?.steps ?? limits.maxStepsPerRun
  const durationMs = advice ? limits.maxRoutingAdviceMs : task?.limits?.durationMs ?? limits.maxRunDurationMs
  const spec = ctx.llm.resolve({ provider: selection.provider, role, maxSteps, durationMs })
  if (spec && spec.model !== selection.model) agent.model.select({ provider: spec.provider, model: spec.model })
  return { agent, project, owner, role, turn, step: 0, model: spec?.model ?? selection.model, failures: 0, attempt: 0,
    spec, route: spec, started: run?.startedAt ?? Date.now(),
    maxSteps, durationMs, lifetime: new AbortController() }
}

// A primary task can start or resume after inbox claim. Recheck its original budget before dispatch.
function refreshLimits(projects: Projects, state: Routing): void {
  const record = projects.readProject(state.project)
  if (!record) return
  for (const run of record.runs) {
    if (run.sessionId !== state.agent.id || run.status !== 'running') continue
    const task = record.tasks.find(item => item.id === run.taskId)
    const duration = task?.limits?.durationMs ?? projects.routingLimits.maxRunDurationMs
    if (run.startedAt + duration <= state.started + state.durationMs) {
      state.started = run.startedAt
      state.durationMs = duration
    }
    state.maxSteps = Math.min(state.maxSteps, task?.limits?.steps ?? projects.routingLimits.maxStepsPerRun)
  }
}

function watchDeadline(projects: Projects, state: Routing, signal: AbortSignal | undefined) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false
  const check = () => {
    if (signal?.aborted || state.lifetime.signal.aborted) return
    const remaining = state.durationMs - (Date.now() - state.started)
    if (remaining > 0) {
      timer = setTimeout(check, Math.min(remaining, 2_147_483_647))
      return
    }
    expired = true
    state.agent.cancel({ kind: 'hook', reason: 'project-limit' }, { keepInbox: true })
  }
  check()
  return async () => {
    clearTimeout(timer)
    if (expired) {
      await projects.guardRun(state.project, { sessionId: state.agent.id, turn: state.turn, step: state.step }, 'model')
    }
  }
}

function position(state: Routing, sessionId: SessionId) {
  return { sessionId, role: state.role, turn: state.turn, step: state.step, attempt: state.attempt }
}

async function * observe(
  projects: Projects, state: Routing, sessionId: SessionId, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>,
): AsyncGenerator<StreamChunk> {
  const { provider, model } = options
  const start = performance.now()
  refreshLimits(projects, state)
  const finishDeadline = watchDeadline(projects, state, options.signal)
  state.attempt++
  let usage: TokenUsage | undefined
  let outcome: Extract<ModelEvent, { kind: 'request' }>['outcome'] = 'failed'
  try {
    options.signal?.throwIfAborted()
    state.lifetime.signal.throwIfAborted()
    const route = state.route
    if (route && route.provider === provider && route.model === model) {
      const missing = options.tools?.length && !route.capabilities.tools ? 'tools'
        : !route.capabilities.image && options.messages.some(m => contentHasImage(m.content)) ? 'image' : undefined
      if (missing) {
        outcome = 'refused'
        throw new LlmError('Project model does not support ' + missing, 'MODEL_CAPABILITY')
      }
    }
    for await (const chunk of next()) {
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'finish') {
        const finish = chunk.reason.kind
        if (finish === 'aborted') outcome = 'cancelled'
        else if (finish !== 'error') {
          outcome = finish === 'max-tokens' ? 'truncated' : 'completed'
          state.failures = 0
        }
      }
      yield chunk
    }
  } finally {
    try {
      await projects.recordModelEvent(state.project, state.owner, {
        kind: 'request', ...position(state, sessionId), provider, model,
        outcome: options.signal?.aborted ? 'cancelled' : outcome, elapsedMs: Math.round(performance.now() - start),
        ...usage === undefined ? {} : { usage },
      })
    } finally {
      await finishDeadline()
    }
  }
}

/**
 * Bind role policy before the existing step snapshot and log results in the owning project.
 * @param ctx - Session controller context owning all scoped listeners.
 */
export function installProjectModels(ctx: Context): void {
  const active = new Map<SessionId, Routing>()
  const refused = new Map<SessionId, { turn: number; error: LlmError }>()
  const end = (id: SessionId) => {
    refused.delete(id)
    active.get(id)?.lifetime.abort()
    active.delete(id)
  }
  ctx.on('agent/inbox/claimed', ({ agent, turn }) => {
    if (active.get(agent.id)?.turn === turn || refused.get(agent.id)?.turn === turn) return
    end(agent.id)
    try {
      const state = prepare(ctx, agent, turn)
      if (state) active.set(agent.id, state)
    } catch (error) {
      // Claim is a notification. Enforce a failed selection at the awaited step boundary.
      const failure = error instanceof HarnessError && (error.code === 'MODEL_CAPABILITY' || error.code === 'PROJECT_LIMIT')
        ? new LlmError(error.message, error.code)
        : new LlmError('Check your project model settings before retrying.', 'PROJECT_MODEL_UNAVAILABLE')
      refused.set(agent.id, { turn, error: failure })
    }
  })
  ctx.on('agent/pre-step', async ({ agent, turn, step, modelSelection }, next) => {
    const rejection = refused.get(agent.id)
    if (rejection?.turn === turn) throw rejection.error
    const state = active.get(agent.id)
    if (state?.turn === turn) {
      state.step = step
      state.model = modelSelection.model
      if (state.route && (state.route.provider !== modelSelection.provider || state.route.model !== modelSelection.model)) {
        state.route = undefined
        state.spec = undefined
      }
    }
    return next()
  }, { prepend: true })
  ctx.on('llm/stream', (options, next) => {
    const id = options.sessionId
    const state = id && active.get(id)
    if (!id || !state || !isAgentLoopRequest(options)) return next()
    return observe(ctx.workspaceRegistry.projects, state, id, options, next)
  }, { prepend: true })
  ctx.on('agent/request-error', async ({ agent, provider, failure, signal, retryPolicy, turn, step }, next) => {
    const state = active.get(agent.id)
    if (!state) return next()
    const projects = ctx.workspaceRegistry.projects
    const stopped = () => signal.aborted || state.lifetime.signal.aborted || state.turn !== turn || state.step !== step
      || projects.pending(state.project, agent.id).length > 0 || Date.now() - state.started >= state.durationMs
    const selectionChanged = () => {
      const current = agent.model.current()
      return current?.provider !== provider || current.model !== state.model
    }
    if (stopsProjectModelRetry(failure) || stopped() || selectionChanged()) return
    if (++state.failures > 2 || state.failures >= state.maxSteps) return
    const { spec, route } = state
    if (!spec || !route) {
      const finishDeadline = watchDeadline(projects, state, signal)
      try {
        const decision = await next()
        return stopped() || selectionChanged() ? undefined : decision
      } finally {
        await finishDeadline()
      }
    }
    if (route.provider !== provider) return
    const selected = nextProjectModel(spec, route.model, failure.code, state.failures)
    if (!selected) return
    const wait = failure.providerRetryAfterMs ?? (selected.model === route.model ? retryPolicy?.initialDelayMs : undefined)
    if (wait !== undefined && wait > 0) {
      if (wait > (retryPolicy?.maxDelayMs ?? 0) || Date.now() - state.started + wait >= state.durationMs) return
      const waiting = AbortSignal.any([signal, state.lifetime.signal])
      try {
        await delay(wait, undefined, { signal: waiting })
      } catch (error) {
        if (!waiting.aborted) throw error
        return
      }
    }
    if (stopped() || selectionChanged()) return
    if (selected.model === route.model) return { kind: 'retry' }
    await projects.recordModelEvent(state.project, state.owner, {
      kind: 'fallback', ...position(state, agent.id), provider, model: route.model, nextModel: selected.model,
      cause: state.failures === 2 && selected.model === spec.strong.model ? 'escalation'
        : failure.code === 'TIMEOUT' ? 'timeout' : failure.code === 'RATE_LIMIT' ? 'rate-limit' : 'transient',
    })
    if (stopped() || selectionChanged()) return
    state.route = selected
    return { kind: 'reselect', selection: { provider: selected.provider, model: selected.model } }
  }, { prepend: true })
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') end(agent.id) })
  ctx.on('agent/disposed', ({ agent }) => { end(agent.id) })
  ctx.effect(() => async () => {
    const sessions = [...active.values()]
    for (const { agent } of sessions) {
      end(agent.id)
      agent.cancel({ kind: 'disposed' }, { keepInbox: true })
    }
    refused.clear()
    await Promise.allSettled(sessions.map(({ agent }) => agent.whenIdle()))
  }, 'project models: stop requests and drain usage records')
}
