/** Exercise the project limit policy through the existing Agent and tool hooks. */
import { resolve, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installProjectConversation } from '../src/project-conversation.ts'

async function fixture(approvedCall?: string, promotion?: {
  flush: () => Promise<boolean>
  setPlanning: () => Promise<void>
}) {
  const tools = new Map<string, ToolDefinition>()
  const admitted = new Map<string, ToolDefinition>()
  const closeChildren = vi.fn(async () => {})
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const id = WorkspaceId('project')
  const controller = new AbortController()
  const cancel = vi.fn<Agent['cancel']>((reason) => { controller.abort(reason) })
  const live: Pick<Agent, 'id' | 'ctx' | 'status' | 'cancel'> = {
    id: SessionId('primary'), ctx, status: 'running', cancel,
  }
  const session = { id: live.id, firstLiveSeq: 0, seq: 2 }
  const agent = Object.assign(live, { session }) as Agent
  const approval = { id: 'a', callId: approvedCall, toolName: 'project_task' }
  let revision = 0
  const reviewOperation = vi.fn(async () => {})
  const setPlanning = promotion?.setPlanning ?? vi.fn(async () => {})
  const planBlock = vi.fn<() => string | undefined>(() => undefined)
  const recordDenial = vi.fn(async () => {})
  const guardRun = vi.fn(async () => false)
  ctx.provide('workspaceRegistry', {
    get: () => ({ path: 'project' }),
    projects: {
      context: () => ({ plan: { revision: 1 } }),
      listTasks: () => [0, 1].map(step => ({ id: step === 0 ? 'parent' : 'other', plan: { revision: 1, step } })),
      transitionTask: async (_id: string, taskId: string, _input: object, _source: object, close: (task: string) => Promise<void>) => {
        await close(taskId)
        return { id: taskId, status: 'cancelled' }
      },
      setPlanning, planBlock, recordDenial, recoverPlanReview: async () => {}, ownerOf: () => id,
      planRevision: () => revision, readProject: () => undefined, pending: () => [], reviewOperation,
      interruptRuns: async () => {}, guardRun,
    },
  } as never)
  const register = () => () => {}
  if (approvedCall !== undefined) ctx.provide('projectTeamIdentity', { actorOf: () => undefined, closeChildren } as never)
  ctx.provide('tools', { register(tool: ToolDefinition) {
    tools.set(tool.name, tool)
    return () => tools.delete(tool.name)
  }, executable: (name: string) => admitted.get(name), get: (name: string) => tools.get(name) } as never)
  ctx.provide('systemPrompt', {
    section: register, context: register,
    getSectionOrder: () => 0, getContextOrder: () => 0,
  } as never)
  ctx.provide('sessionQuery', { observeSession: async () => ({
    events: [
      { type: 'plan/mode', seq: 0, data: { active: true } },
      { type: 'tool/call', seq: 1, data: { turn: 3, step: 2, callId: 'root' } },
      { type: 'approval/asked', seq: 2, data: approval },
      { type: 'approval/decided', seq: 3, data: { id: 'a', outcome: 'allowed-once' } },
      ...(promotion ? [] : [{ type: 'plan/mode', seq: 4, data: { active: false } }]),
    ], [Symbol.dispose]() {},
  }) } as never)
  ctx.provide('sessions', { flush: promotion?.flush ?? (async () => true) } as never)
  const projectRoot = resolve('project')
  ctx.provide('fs', {
    processPathFromHostPath: () => projectRoot,
    resolve: async (path: string) => resolve(projectRoot, path),
    processPath: (path: string) => path,
    contains: (root: string, path: string) => path.startsWith(root + sep),
  } as never)
  ctx.provide('workingDirectory', { ensure: async () => projectRoot } as never)
  await installProjectConversation(ctx, agent)
  for (const name of ['project_fixture_effect', 'web_fetch']) tools.set(name, { ...tools.get('project_task')!, name })
  for (const [name, definition] of tools) admitted.set(name, definition)
  const enter = () => agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'fixture', model: 'model' },
    messages: [], turn: 3, step: 2, signal: controller.signal,
  }, async () => ({ kind: 'enter', messages: [] }))
  const task = { action: 'cancel' as const, revision: 1, step: 0, force_children: true }
  const execution = {
    agent, signal: controller.signal, name: 'project_task', callId: 'nested', rootCallId: 'root',
    parent: Symbol('program'), token: Symbol('task'), arguments: task,
  }
  const prepare = () => ctx.waterfall('tools/pre-execute', execution as never, async () => ({ kind: 'allow' as const }))
  const close = () => tools.get('project_task')!.execute(execution.arguments, execution as never)
  return {
    tools, closeChildren, setPlanning, planBlock, recordDenial, ctx, controller, agent, id, enter, guardRun, cancel,
    close, execution, session, approval, prepare, reviewOperation, revise: () => { revision++ },
  }
}

it('reconciles the last saved planning exit even without an active Run on reopen', async () => {
  const { setPlanning, agent, id } = await fixture()
  expect(setPlanning).toHaveBeenCalledExactlyOnceWith(id, agent.id, 4, false)
})

it('does not commit a buffered planning entry when the promoted conversation fails to save', async () => {
  const setPlanning = vi.fn(async () => {})
  const flush = vi.fn(async () => false)
  await expect(fixture(undefined, { flush, setPlanning })).rejects.toMatchObject({ code: 'PROJECT_SOURCE_UNAVAILABLE' })
  expect(flush).toHaveBeenCalledOnce()
  expect(setPlanning).not.toHaveBeenCalled()
})

it('cancels the model step with the project-limit reason after the workspace guard settles', async () => {
  const { enter, guardRun, id, agent, cancel, controller } = await fixture()
  guardRun.mockResolvedValueOnce(true)
  await enter()
  expect(guardRun).toHaveBeenCalledWith(id, { sessionId: agent.id, turn: 3, step: 2 }, 'step')
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'hook', reason: 'project-limit' }, { keepInbox: true })
  expect(controller.signal.aborted).toBe(true)
})

it('checks the same turn before allowing a tool to run', async () => {
  const { ctx, enter, guardRun, id, agent, controller, cancel } = await fixture()
  await enter()
  guardRun.mockResolvedValueOnce(true)
  const next = vi.fn(async () => ({ kind: 'allow' as const }))
  await expect(ctx.waterfall('tools/pre-execute', { agent, signal: controller.signal, name: 'read' } as never, next))
    .resolves.toMatchObject({ kind: 'deny' })
  expect(guardRun).toHaveBeenLastCalledWith(id, { sessionId: agent.id, turn: 3, step: 2 }, 'tool')
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'hook', reason: 'project-limit' }, { keepInbox: true })
  expect(next).not.toHaveBeenCalled()
})

it('declines a tool body at dispatch when the deadline passed after preparation', async () => {
  const { ctx, enter, guardRun, id, agent, controller, cancel } = await fixture()
  await enter()
  guardRun.mockResolvedValueOnce(true)
  const next = vi.fn(async () => ({ isError: false as const, value: null, content: [] }))
  await expect(ctx.waterfall('tools/execute', { agent, signal: controller.signal, name: 'read' } as never, next))
    .resolves.toMatchObject({ isError: true, error: { info: { code: 'ABORTED_BEFORE_DISPATCH' } } })
  expect(guardRun).toHaveBeenLastCalledWith(id, { sessionId: agent.id, turn: 3, step: 2 }, 'tool')
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'hook', reason: 'project-limit' }, { keepInbox: true })
  expect(next).not.toHaveBeenCalled()
})

it.each(['write', 'edit', 'shell', 'run_code', 'unknown_effect'])('guards native and PTC %s before approval and again at dispatch', async (name) => {
  const { ctx, agent, controller, planBlock, recordDenial, enter } = await fixture()
  await enter()
  for (const parent of [undefined, {}]) {
    const exec = { name, parent, agent, signal: controller.signal, rootCallId: 'root' } as never
    const approve = vi.fn(async () => ({ kind: 'allow' as const }))
    const body = vi.fn(async () => ({ isError: false as const, value: null, content: [] }))
    planBlock.mockReturnValue('plan-review.pending')
    await expect(ctx.waterfall('tools/pre-execute', exec, approve)).resolves.toMatchObject({ kind: 'deny' })
    expect(approve).not.toHaveBeenCalled()
    planBlock.mockReturnValue('plan-review.expired')
    await expect(ctx.waterfall('tools/execute', exec, body)).resolves.toMatchObject({
      isError: true, error: { info: { code: 'PROJECT_PLAN_REQUIRED' } },
    })
    expect(body).not.toHaveBeenCalled()
  }
  expect(recordDenial).toHaveBeenCalledTimes(4)
})

it.each([
  ['write', 'reports/weekly.txt', 'Write “reports/weekly.txt” once', '写入“reports/weekly.txt”一次'],
  ['edit', '资料/清单.md', 'Edit “资料/清单.md” once', '编辑“资料/清单.md”一次'],
  ['edit', '../outside.txt', 'Edit a file outside the verified project', '编辑已核实的项目范围外的文件'],
  ...['.env', 'config/credentials.json', 'keys/private.pem', 'folder/evil\u202etxt', 'token-123.txt', 'a'.repeat(140)].map(
    path => ['write', path, 'Write a project file once', '写入项目文件一次']),
])('summarizes the confirmed %s target for %s without including content', async (name, file, en, zh) => {
  const { ctx, execution } = await fixture()
  const exec = { ...execution, name, arguments: { file_path: file, content: 'private contents', sandbox_permissions: 'require_escalated' } }
  const result = await ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
  expect(result).toMatchObject({ kind: 'ask', reason: 'Project operation requires explicit approval' })
  if (result.kind !== 'ask') throw new Error('Expected a decision')
  expect(result.displayReason?.en).toContain(en)
  expect(result.displayReason?.['zh']).toContain(zh)
  expect(result.displayReason?.en).toContain('sandbox override')
  expect(result.displayReason?.['zh']).toContain('沙箱限制')
  expect(JSON.stringify(result)).not.toContain('private contents')
  expect(JSON.stringify(result)).not.toContain('outside.txt')
  expect(JSON.stringify(result)).not.toContain('require_escalated')
})

it.each([
  ['shell', 'Run a command once'],
  ['pwsh', 'Run a command once'],
  ['bash', 'Run a command once'],
  ['run_code', 'Run a tool program once'],
  ['project_task', 'Stop and close open team tasks'],
  ['project_review_operation', 'Clear the pending operation without running it again'],
])('explains the single %s action without repeating arguments', async (name, copy) => {
  const { execution, prepare } = await fixture()
  execution.name = name
  const response = await prepare()
  expect(response.kind === 'ask' && response.displayReason?.en).toContain(copy)
})

it('allows only one live execution to claim a nested decision when the same call is submitted twice', async () => {
  const { approval, execution, ctx } = await fixture('nested')
  execution.name = approval.toolName = 'project_fixture_effect'
  const calls = [execution, { ...execution, token: Symbol('other dispatch') }]
  const body = vi.fn(async () => ({ isError: false as const, value: null, content: [] }))
  for (const exec of calls) {
    await expect(ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const })))
      .resolves.toMatchObject({ kind: 'ask' })
  }
  const results = await Promise.allSettled(calls.map(exec => ctx.waterfall('tools/execute', exec as never, body)))
  expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
  expect(results.find(item => item.status === 'rejected')).toMatchObject({ reason: { code: 'PROJECT_REVIEW_APPROVAL_REQUIRED' } })
  expect(body).toHaveBeenCalledOnce()
})

it.each(['removed', 'replaced', 'during-save'] as const)(
  'stops a nested effect when its registered definition is %s and records only the tool category', async (change) => {
    const { ctx, execution, approval, prepare, tools, recordDenial, id } = await fixture('nested')
    execution.name = approval.toolName = 'project_fixture_effect'
    await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
    const replace = () => { tools.set(execution.name, { ...tools.get(execution.name)! }) }
    if (change === 'removed') tools.delete(execution.name)
    else if (change === 'replaced') replace()
    else {
      const flush = vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async () => {
        replace()
        return true
      })
      onTestFinished(() => { flush.mockRestore() })
    }
    const body = vi.fn(async () => ({ isError: false as const, value: null, content: [] }))
    await expect(ctx.waterfall('tools/execute', execution as never, body)).rejects.toMatchObject({
      code: 'PROJECT_REVIEW_APPROVAL_REQUIRED',
    })
    await vi.waitFor(() => { expect(recordDenial).toHaveBeenCalledOnce() })
    expect(recordDenial).toHaveBeenCalledWith(id, expect.objectContaining({ seq: 1 }), 'external-tool', 'tool-registration-changed')
    expect(JSON.stringify(recordDenial.mock.calls)).not.toContain(execution.name)
    expect(body).not.toHaveBeenCalled()
  },
)

it.each(['project_fixture_effect', 'web_fetch'])('keeps the outer decision separate from a nested %s', async (name) => {
  const { ctx, execution, approval, prepare } = await fixture('root')
  execution.name = approval.toolName = name
  await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
  const body = vi.fn(async () => ({ isError: false as const, value: null, content: [] }))
  await expect(ctx.waterfall('tools/execute', execution as never, body)).rejects.toMatchObject({
    code: 'PROJECT_REVIEW_APPROVAL_REQUIRED',
  })
  expect(body).not.toHaveBeenCalled()
})

it('keeps a live decision when a different session changes its policy during the save', async () => {
  const { ctx, prepare, close, closeChildren } = await fixture('nested')
  await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
  const flush = vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async () => {
    ctx.emit('session/event', { id: SessionId('other') } as never, { type: 'approval/policy', seq: 5, data: { policy: 'never' } } as never)
    return true
  })
  onTestFinished(() => { flush.mockRestore() })
  await expect(close()).resolves.toMatchObject({ status: 'cancelled' })
  expect(closeChildren).toHaveBeenCalledOnce()
})

it.each(['input', 'policy', 'cancel'] as const)('stops a nested call if its %s changes while approval is saving', async (change) => {
  const { approval, prepare, execution, agent, controller, ctx } = await fixture('nested')
  execution.name = approval.toolName = 'project_fixture_effect'
  await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
  const flush = vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async () => {
    if (change === 'input') execution.arguments = { ...execution.arguments, step: 1 }
    if (change === 'cancel') controller.abort()
    if (change === 'policy') ctx.emit('session/event', agent.session, { type: 'approval/policy', seq: 5, data: { policy: 'never' } } as never)
    return true
  })
  onTestFinished(() => { flush.mockRestore() })
  const body = vi.fn(async () => ({ isError: false as const, value: null, content: [] }))
  const result = ctx.waterfall('tools/execute', execution as never, body)
  if (change === 'cancel') await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  else await expect(result).rejects.toMatchObject({ code: 'PROJECT_REVIEW_APPROVAL_REQUIRED' })
  expect(flush).toHaveBeenCalledOnce()
  expect(body).not.toHaveBeenCalled()
})

it('requires the nested PTC task approval for forced closure even when the root was approved', async () => {
  for (const approved of ['root', 'nested']) {
    const { closeChildren, agent, prepare, close } = await fixture(approved)
    await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
    const result = close()
    if (approved === 'root') {
      await expect(result).rejects.toMatchObject({ code: 'PROJECT_REVIEW_APPROVAL_REQUIRED' })
      expect(closeChildren).not.toHaveBeenCalled()
    } else {
      await expect(result).resolves.toMatchObject({ status: 'cancelled' })
      expect(closeChildren).toHaveBeenCalledExactlyOnceWith(agent.id, 'parent', 'cancelled')
    }
  }
})

it.each(['tool', 'restart', 'earlier', 'revision', 'parameter', 'root', 'token'] as const)(
  'rejects a nested approval after its %s binding changed', async (change) => {
    const { session, closeChildren, approval, execution, prepare, close, revise } = await fixture('nested')
    if (change === 'restart') session.firstLiveSeq = session.seq = 4
    if (change === 'earlier') session.seq = 4
    await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
    if (change === 'tool') approval.toolName = 'project_verify'
    if (change === 'revision') revise()
    if (change === 'parameter') execution.arguments = { ...execution.arguments, step: 1 }
    if (change === 'root') execution.parent = Symbol('other')
    if (change === 'token') execution.token = Symbol('other')
    await expect(close()).rejects.toMatchObject({ code: 'PROJECT_REVIEW_APPROVAL_REQUIRED' })
    expect(closeChildren).not.toHaveBeenCalled()
  },
)

it('consumes a live nested decision only once even before the outer tool returns', async () => {
  const { prepare, close, closeChildren } = await fixture('nested')
  await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
  await expect(close()).resolves.toMatchObject({ status: 'cancelled' })
  await expect(close()).rejects.toMatchObject({ code: 'PROJECT_REVIEW_APPROVAL_REQUIRED' })
  expect(closeChildren).toHaveBeenCalledOnce()
})

it.each(['matched', 'different-tool', 'different-input', 'old-decision', 'different-revision', 'outer-only'])(
  'checks the nested effect at the dispatch boundary for %s', async (mode) => {
    const { approval, prepare, execution, ctx, session, revise } = await fixture(mode === 'outer-only' ? 'root' : 'nested')
    execution.name = 'project_fixture_effect'
    approval.toolName = mode === 'different-tool' ? 'write' : execution.name
    if (mode === 'old-decision') session.seq = 4
    await expect(prepare()).resolves.toMatchObject({ kind: 'ask' })
    if (mode === 'different-input') execution.arguments = { ...execution.arguments, step: 1 }
    if (mode === 'different-revision') revise()
    const body = vi.fn(async () => ({ isError: false as const, value: null, content: [] }))
    const result = ctx.waterfall('tools/execute', execution as never, body)
    if (mode === 'matched') {
      await expect(result).resolves.toMatchObject({ isError: false })
      expect(body).toHaveBeenCalledOnce()
    } else {
      await expect(result).rejects.toMatchObject({ code: 'PROJECT_REVIEW_APPROVAL_REQUIRED' })
      expect(body).not.toHaveBeenCalled()
    }
  },
)
