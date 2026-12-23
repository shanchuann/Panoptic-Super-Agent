/** Exercise the project limit policy through the existing Agent and tool hooks. */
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
  const closeChildren = vi.fn(async () => {})
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const id = WorkspaceId('project')
  const controller = new AbortController()
  const cancel = vi.fn<Agent['cancel']>((reason) => { controller.abort(reason) })
  const live: Pick<Agent, 'id' | 'ctx' | 'status' | 'cancel'> = {
    id: SessionId('primary'), ctx, status: 'running', cancel,
  }
  const agent = live as Agent
  const setPlanning = promotion?.setPlanning ?? vi.fn(async () => {})
  const planBlock = vi.fn<() => string | undefined>(() => undefined)
  const recordDenial = vi.fn(async () => {})
  const guardRun = vi.fn(async () => false)
  ctx.provide('workspaceRegistry', {
    get: () => ({ path: 'project' }),
    projects: {
      context: () => ({ plan: { revision: 1 } }),
      listTasks: () => [{ id: 'parent', plan: { revision: 1, step: 0 } }],
      transitionTask: async (_id: string, taskId: string, _input: object, _source: object, close: (task: string) => Promise<void>) => {
        await close(taskId)
        return { id: taskId, status: 'cancelled' }
      },
      setPlanning, planBlock, recordDenial, recoverPlanReview: async () => {}, ownerOf: () => id,
      planRevision: () => 0, readProject: () => undefined, pending: () => [],
      interruptRuns: async () => {}, guardRun,
    },
  } as never)
  const register = () => () => {}
  if (approvedCall !== undefined) ctx.provide('projectTeamIdentity', { actorOf: () => undefined, closeChildren } as never)
  ctx.provide('tools', { register(tool: ToolDefinition) {
    tools.set(tool.name, tool)
    return () => tools.delete(tool.name)
  }, executable: () => ({}) } as never)
  ctx.provide('systemPrompt', {
    section: register, context: register,
    getSectionOrder: () => 0, getContextOrder: () => 0,
  } as never)
  ctx.provide('sessionQuery', { observeSession: async () => ({
    events: [
      { type: 'plan/mode', seq: 0, data: { active: true } },
      { type: 'tool/call', seq: 1, data: { turn: 3, step: 2, callId: 'root' } },
      { type: 'approval/asked', seq: 2, data: { id: 'a', callId: approvedCall } },
      { type: 'approval/decided', seq: 3, data: { id: 'a', outcome: 'allowed-once' } },
      ...(promotion ? [] : [{ type: 'plan/mode', seq: 4, data: { active: false } }]),
    ], [Symbol.dispose]() {},
  }) } as never)
  ctx.provide('sessions', { flush: promotion?.flush ?? (async () => true) } as never)
  ctx.provide('fs', {} as never)
  ctx.provide('workingDirectory', {} as never)
  await installProjectConversation(ctx, agent)
  const enter = () => agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'fixture', model: 'model' },
    messages: [], turn: 3, step: 2, signal: controller.signal,
  }, async () => ({ kind: 'enter', messages: [] }))
  return { tools, closeChildren, setPlanning, planBlock, recordDenial, ctx, controller, agent, id, enter, guardRun, cancel }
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

it('requires the nested PTC task approval for forced closure even when the root was approved', async () => {
  for (const approved of ['root', 'nested']) {
    const { tools, closeChildren, agent, controller } = await fixture(approved)
    const result = tools.get('project_task')!.execute({ action: 'cancel', revision: 1, step: 0, force_children: true },
      { agent, signal: controller.signal, callId: 'nested', rootCallId: 'root' } as never)
    if (approved === 'root') {
      await expect(result).rejects.toMatchObject({ code: 'PROJECT_REVIEW_APPROVAL_REQUIRED' })
      expect(closeChildren).not.toHaveBeenCalled()
    } else {
      await expect(result).resolves.toMatchObject({ status: 'cancelled' })
      expect(closeChildren).toHaveBeenCalledExactlyOnceWith(agent.id, 'parent', 'cancelled')
    }
  }
})
