/** Exercise the project limit policy through the existing Agent and tool hooks. */
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installProjectConversation } from '../src/project-conversation.ts'

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const id = WorkspaceId('project')
  const controller = new AbortController()
  const cancel = vi.fn<Agent['cancel']>((reason) => { controller.abort(reason) })
  const live: Pick<Agent, 'id' | 'ctx' | 'status' | 'cancel'> = {
    id: SessionId('primary'), ctx, status: 'running', cancel,
  }
  const agent = live as Agent
  const guardRun = vi.fn(async () => false)
  ctx.provide('workspaceRegistry', {
    get: () => ({ path: 'project' }),
    projects: {
      ownerOf: () => id, readProject: () => undefined, pending: () => [],
      interruptRuns: async () => {}, guardRun,
    },
  } as never)
  const register = () => () => {}
  ctx.provide('tools', { register, guard: register } as never)
  ctx.provide('systemPrompt', {
    section: register, context: register,
    getSectionOrder: () => 0, getContextOrder: () => 0,
  } as never)
  ctx.provide('sessionQuery', {} as never)
  ctx.provide('sessionProjections', { snapshot: () => ({ values: {} }) } as never)
  ctx.provide('fs', {} as never)
  ctx.provide('workingDirectory', {} as never)
  await installProjectConversation(ctx, agent)
  const enter = () => agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'fixture', model: 'model' },
    messages: [], turn: 3, step: 2, signal: controller.signal,
  }, async () => ({ kind: 'enter', messages: [] }))
  return { ctx, controller, agent, id, enter, guardRun, cancel }
}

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
