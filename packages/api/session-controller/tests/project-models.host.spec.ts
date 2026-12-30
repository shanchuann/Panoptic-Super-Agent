/** Exercise role selection and recovery through the production Agent driver. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, ProjectModelPolicy, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installProjectModels } from '../src/project-models.ts'

const policy: ProjectModelPolicy = {
  tiers: { strong: 'large', medium: 'mid', cheap: 'small' },
  fallback: ['mid', 'alternate'], roles: {}, timeoutMs: 5000,
  capabilities: () => ({ text: true, image: false, audio: false, tools: true, cache: true, contextWindow: 8192 }),
}

async function fixture(options: {
  role?: string
  failures?: string[]
  maxSteps?: number
  status?: number
  outstanding?: boolean
  durationMs?: number
  retryAfterMs?: number
  holdUntilAbort?: boolean
  elapsedMs?: number
  manual?: boolean
  single?: boolean
  noText?: boolean
  outside?: boolean
  onRequest?: () => void
} = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  const project = WorkspaceId('one')
  const owner = SessionId('primary')
  const child = SessionId('pcs-worker-1')
  const recordModelEvent = vi.fn<WorkspaceRegistry['projects']['recordModelEvent']>(async () => {})
  const guardRun = vi.fn(async () => true)
  const startedAt = Date.now() - (options.elapsedMs ?? 0)
  const review = options.role === 'verifier' || options.role === 'reviewer'
  ctx.provide('workspaceRegistry', {
    projects: {
      ownerOf: (sessionId: SessionId) => !options.outside && sessionId === owner ? project : undefined,
      readProject: () => ({
        runs: [{ id: 'run', taskId: 'task', sessionId: child, status: 'running', startedAt, turn: 1,
          ...review ? { review: { role: options.role } } : {} }],
        tasks: [{ id: 'task', routing: { worker: { role: options.role } } }],
      }),
      routingLimits: { maxStepsPerRun: options.maxSteps ?? 8, maxRunDurationMs: options.durationMs ?? 60000 },
      pending: () => options.outstanding ? [{ state: 'executing' }] : [],
      guardRun,
      recordModelEvent,
    },
  } as never)
  const gateway = await ctx.plugin(Object.assign((scope: Context) => {
    installProjectModels(scope)
  }, { inject: ['workspaceRegistry', 'llm'] }))
  const requests: GenerateOptions[] = []
  class Adapter extends LlmAdapter {
    override projectPolicy() {
      if (options.manual) return
      if (options.noText) return { ...policy, capabilities: (id: string) => ({ ...policy.capabilities(id), text: false }) }
      if (options.single) return { ...policy, tiers: { strong: 'one', medium: 'one', cheap: 'one' }, fallback: ['one'] }
      return policy
    }
    async * stream(request: GenerateOptions): AsyncGenerator<StreamChunk> {
      requests.push(request)
      options.onRequest?.()
      if (options.holdUntilAbort) {
        const signal = request.signal
        if (!signal) throw new Error('Missing request cancellation')
        await new Promise<undefined>((resolve, reject) => {
          const timer = setTimeout(() => { reject(new Error('Adapter still running after deadline')) }, 1500)
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined) }, { once: true })
        })
        signal.throwIfAborted()
      }
      const code = options.failures?.[requests.length - 1]
      if (code) throw new LlmError('private-error', code, {
        ...options.status === undefined ? {} : { status: options.status },
        ...options.retryAfterMs === undefined ? {} : { providerRetryAfterMs: options.retryAfterMs },
      })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
      yield { type: 'usage', usage: { inputTokens: 7, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 1 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['local'], new Adapter())
  const selection = { provider: 'local', model: 'manual' }
  const parent = await harness.create(owner, selection)
  const agent = options.role ? (await ctx.agents.create({
    sessionId: child, meta: { parentSession: owner, origin: 'subagent' }, parentAgent: parent, agentOptions: selection,
  })).agent : parent
  const ask = async () => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'private-question' }], source: { kind: 'user' } }))
    await agent.whenIdle()
  }
  return { ask, agent, requests, recordModelEvent, ctx, guardRun, gateway }
}

it('keeps the selected route outside projects and audits manual routes without recording prompts', async () => {
  for (const outside of [true, false]) {
    const { ask, requests, recordModelEvent } = await fixture({ outside, manual: !outside })
    await ask()
    expect(requests.map(request => request.model)).toEqual(['manual'])
    expect(recordModelEvent).toHaveBeenCalledTimes(outside ? 0 : 1)
    expect(JSON.stringify(recordModelEvent.mock.calls)).not.toContain('private-question')
  }
})

it.each([
  [undefined, 'lead', 'large'],
  ['developer', 'builder', 'mid'],
  ['researcher', 'researcher', 'small'],
  ['writer', 'writer', 'small'],
  ['reviewer', 'reviewer', 'large'],
  ['verifier', 'verifier', 'large'],
])('selects %s before the step and audits the first request', async (role, expectedRole, model) => {
  const { ask, requests, recordModelEvent } = await fixture({ ...role ? { role } : {} })
  await ask()
  expect(requests.map(request => request.model)).toEqual([model])
  expect(recordModelEvent).toHaveBeenCalledExactlyOnceWith(WorkspaceId('one'), SessionId('primary'), expect.objectContaining({
    kind: 'request', role: expectedRole, turn: 1, step: 1, attempt: 1, model, provider: 'local', outcome: 'completed',
    usage: { inputTokens: 7, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 1 },
  }))
})

it('records a retryable failure, advances to the fallback, and escalates once without a second input', async () => {
  const { ask, agent, requests, recordModelEvent } = await fixture({ role: 'writer', failures: ['RATE_LIMIT', 'TIMEOUT'] })
  await ask()
  expect(requests.map(request => request.model)).toEqual(['small', 'mid', 'large'])
  for (const request of requests) expect(request.messages.filter(m => m.role === 'user' && m.source?.kind === 'user')).toHaveLength(1)
  const events = recordModelEvent.mock.calls.map(([, , event]) => event)
  expect(events).toMatchObject([
    { kind: 'request', step: 1, attempt: 1, model: 'small', outcome: 'failed' },
    { kind: 'fallback', step: 1, cause: 'rate-limit', nextModel: 'mid' },
    { kind: 'request', step: 2, attempt: 2, model: 'mid', outcome: 'failed' },
    { kind: 'fallback', step: 2, cause: 'escalation', nextModel: 'large' },
    { kind: 'request', step: 3, attempt: 3, model: 'large', outcome: 'completed' },
  ])
  expect(JSON.stringify(events)).not.toContain('private-')
  expect(agent.session.snapshotEvents().filter(e => e.type === 'assistant/attempt')).toHaveLength(2)
  expect(agent.session.snapshotEvents().filter(e => e.type === 'tool/call')).toHaveLength(0)
  await ask()
  expect(requests.at(-1)?.model).toBe('small')
})

it('keeps advisory limits and cancellation authoritative over a provider failure', async () => {
  for (const role of ['verifier', 'writer']) {
    const { ask, requests, recordModelEvent } = await fixture({ role, failures: ['TIMEOUT'], maxSteps: 1 })
    await ask()
    expect(requests).toHaveLength(1)
    expect(recordModelEvent).toHaveBeenCalledOnce()
  }
  const { ask, agent, requests, recordModelEvent } = await fixture({
    role: 'writer', failures: ['RATE_LIMIT'], onRequest: () => { agent.cancel({ kind: 'user' }) },
  })
  await ask()
  expect(requests).toHaveLength(1)
  expect(recordModelEvent.mock.calls[0]?.[2]).toMatchObject({ outcome: 'cancelled' })
})

it('does not continue after the project audit fails to save or a non-retryable response arrives', async () => {
  for (const code of ['TIMEOUT', 'INVALID_REQUEST']) {
    const { ask, requests, recordModelEvent } = await fixture({ role: 'writer', failures: [code] })
    if (code === 'TIMEOUT') recordModelEvent.mockRejectedValueOnce(new Error('storage unavailable'))
    await ask()
    expect(requests).toHaveLength(1)
    expect(recordModelEvent).toHaveBeenCalledOnce()
  }
})

it('stops project authentication failures even when a downstream policy retries every request', async () => {
  for (const manual of [true, false]) {
    for (const failure of [{ code: 'AUTH' }, { code: 'INVALID_CREDENTIAL' }, { code: 'MISSING_CREDENTIAL' },
      { code: 'SERVER', status: 401 }, { code: 'SERVER', status: 403 }]) {
      const { ctx, ask, requests, recordModelEvent } = await fixture({
        manual, role: 'writer', failures: [failure.code], ...failure.status ? { status: failure.status } : {},
      })
      const retry = vi.fn(async () => ({ kind: 'retry' as const }))
      ctx.on('agent/request-error', retry)
      await ask()
      expect(retry).not.toHaveBeenCalled()
      expect(requests).toHaveLength(1)
      expect(recordModelEvent).toHaveBeenCalledOnce()
    }
  }
  const { ctx, ask, requests } = await fixture({ outside: true, failures: ['AUTH'] })
  ctx.on('agent/request-error', async () => ({ kind: 'retry' }))
  await ask()
  expect(requests).toHaveLength(2)
})

it('does not retry or reselect while a project operation lacks a receipt', async () => {
  for (const manual of [true, false]) {
    const { ctx, ask, requests, recordModelEvent } = await fixture({
      role: 'writer', outstanding: true, manual, failures: ['TIMEOUT'],
    })
    ctx.on('agent/request-error', async () => ({ kind: 'retry' }))
    await ask()
    expect(requests).toHaveLength(1)
    expect(recordModelEvent).toHaveBeenCalledOnce()
  }
})

it('does not schedule a fallback beyond the project deadline', async () => {
  const { ask, requests, recordModelEvent } = await fixture({
    role: 'writer', durationMs: 500, retryAfterMs: 1000, failures: ['RATE_LIMIT'],
  })
  await ask()
  expect(requests).toHaveLength(1)
  expect(recordModelEvent).toHaveBeenCalledOnce()
})

it('cancels in-flight requests at the original Run deadline, without billing another step', async () => {
  for (const manual of [true, false]) {
    const { ask, requests, recordModelEvent, guardRun } = await fixture({
      role: 'writer', durationMs: 5000, elapsedMs: 4600, manual, holdUntilAbort: true,
    })
    await ask()
    expect(requests).toHaveLength(1)
    expect(requests[0]?.signal?.aborted).toBe(true)
    expect(guardRun).toHaveBeenCalledExactlyOnceWith(WorkspaceId('one'), {
      sessionId: SessionId('pcs-worker-1'), turn: 1, step: 1,
    }, 'model')
    expect(recordModelEvent.mock.calls[0]?.[2]).toMatchObject({ outcome: 'cancelled' })
  }
})

it('does not dispatch or retry a model request after the original deadline', async () => {
  const { ask, requests, guardRun, recordModelEvent } = await fixture({
    role: 'writer', durationMs: 5000, elapsedMs: 5100, failures: ['TIMEOUT'],
  })
  await ask()
  expect(requests).toHaveLength(0)
  expect(guardRun).toHaveBeenCalledOnce()
  expect(recordModelEvent.mock.calls.map(([, , event]) => event)).toMatchObject([{ outcome: 'cancelled' }])
})

it('ends a manual recovery wait on the Run deadline before a retry can start', async () => {
  const { ctx, ask, requests, guardRun } = await fixture({
    role: 'writer', durationMs: 5000, elapsedMs: 4600, manual: true, failures: ['TIMEOUT'],
  })
  let stopped = false
  ctx.on('agent/request-error', async ({ signal }) => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      signal.addEventListener('abort', () => { clearTimeout(timer); stopped = true; resolve() }, { once: true })
    })
    return { kind: 'retry' }
  })
  await ask()
  expect(stopped).toBe(true)
  expect(requests).toHaveLength(1)
  expect(guardRun).toHaveBeenCalledOnce()
})

it('stops a single-model project without pretending to switch tiers', async () => {
  for (const role of ['writer', 'builder', 'verifier']) {
    const { ask, requests, recordModelEvent } = await fixture({ role, single: true, failures: ['RATE_LIMIT'] })
    await ask()
    expect(requests.map(entry => entry.model)).toEqual(['one'])
    expect(recordModelEvent.mock.calls.map(([, , event]) => event))
      .toMatchObject([{ kind: 'request', model: 'one', outcome: 'failed' }])
  }
})

it('does not retry the previous manual model after its owner changes selection during recovery', async () => {
  const { ctx, ask, requests, agent } = await fixture({ role: 'writer', manual: true, failures: ['TIMEOUT'] })
  ctx.on('agent/request-error', async () => {
    agent.model.select({ provider: 'local', model: 'new' })
    return { kind: 'retry' }
  })
  await ask()
  expect(requests.map(entry => entry.model)).toEqual(['manual'])
  expect(agent.model.current()?.model).toBe('new')
})

it('drains the adapter and its usage record before the project gateway unloads', async () => {
  const entered = Promise.withResolvers<undefined>()
  const { ask, requests, gateway, recordModelEvent } = await fixture({
    role: 'writer', holdUntilAbort: true, onRequest: () => { entered.resolve(undefined) },
  })
  const done = ask()
  try {
    await entered.promise
    await gateway.dispose()
    expect(requests[0]?.signal?.aborted).toBe(true)
    expect(recordModelEvent.mock.calls.map(([, , event]) => event)).toMatchObject([{ outcome: 'cancelled' }])
  } finally {
    await done
  }
  expect(requests).toHaveLength(1)
})

it('refuses a role without text capability before dispatch instead of using the manual route', async () => {
  const { ask, requests, agent } = await fixture({ role: 'writer', noText: true })
  await ask()
  expect(requests).toHaveLength(0)
  const end = agent.session.snapshotEvents().find(event => event.type === 'turn/end')
  expect(end?.data.reason).toMatchObject({ kind: 'error', error: { code: 'MODEL_CAPABILITY' } })
})

it('cancels a pending recovery on unload and leaves unrelated conversations alone', async () => {
  const entered = Promise.withResolvers<undefined>()
  const { ctx, ask, gateway, requests } = await fixture({ manual: true, failures: ['TIMEOUT'] })
  let stopped = false
  ctx.on('agent/request-error', async ({ signal }) => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      signal.addEventListener('abort', () => { clearTimeout(timer); stopped = true; resolve() }, { once: true })
      entered.resolve(undefined)
    })
    return { kind: 'retry' }
  })
  const done = ask()
  try {
    await entered.promise
    await gateway.dispose()
    expect(stopped).toBe(true)
  } finally {
    await done
  }
  expect(requests).toHaveLength(1)
  const other = await fixture({ outside: true, onRequest: () => { void other.gateway.dispose() } })
  await other.ask()
  expect(other.requests).toHaveLength(1)
  expect(other.requests[0]?.signal?.aborted).toBe(false)
})

it('awaits durable request settlement even if disposal starts during the audit write', async () => {
  const entered = Promise.withResolvers<undefined>()
  const allowWrite = Promise.withResolvers<undefined>()
  const { ask, gateway, requests, recordModelEvent } = await fixture({ role: 'writer', failures: ['TIMEOUT'] })
  recordModelEvent.mockImplementationOnce(async () => {
    entered.resolve(undefined)
    await allowWrite.promise
  })
  const done = ask()
  await entered.promise
  let unloaded = false
  const unloading = gateway.dispose().then(() => { unloaded = true })
  try {
    await vi.waitFor(() => { expect(requests[0]?.signal?.aborted).toBe(true) })
    expect(unloaded).toBe(false)
  } finally {
    allowWrite.resolve(undefined)
    await Promise.all([done, unloading])
  }
  expect(unloaded).toBe(true)
  expect(recordModelEvent).toHaveBeenCalledOnce()
  expect(requests).toHaveLength(1)
})
