import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { registerProjectWorkbench } from '../src/client/workbench.ts'
import { registerTeamAddressing } from '../src/client/addressing.ts'

const LEAD = 'lead-session' as SessionId
const MEMBER = 'member-session' as SessionId
const WORKSPACE = 'project-workspace' as WorkspaceId

async function fixture(enabled = true) {
  const ctx = new Context()
  let source: InputTriggerSource | undefined
  const teamCommand = vi.fn(async () => ({ ok: true as const, value: { kind: 'message-accepted' as const } }))
  ctx.provide('workspaces', {
    list: { subscribe: () => () => {}, getSnapshot: () => ({ archivedSessionIds: [] }) },
  } as never)
  ctx.provide('sessions', {
    list: { subscribe: () => () => {}, getSnapshot: () => ({
      ids: [LEAD, MEMBER],
      byId: { [LEAD]: { running: false }, [MEMBER]: { running: true } },
      projectionsBySession: { [LEAD]: { values: {
        teamWorkbench: { enabled, workspaceId: WORKSPACE, events: [] },
        agentTeam: { tasks: [], members: [{ id: MEMBER, name: 'Researcher', role: 'teammate', phase: 'active' }] },
      } } },
    }) },
  } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('inputTriggers', { registerSource: (value: InputTriggerSource) => { source = value; return () => {} } })
  ctx.provide('remote.workspace', { teamCommand } as never)
  const fiber = ctx.plugin({ inject: [], apply(child) {
    registerProjectWorkbench(child)
    registerTeamAddressing(child, { teamCommand } as never)
  } })
  await fiber.await()
  return { source: () => source!, teamCommand, workbench: ctx.projectWorkbench, ctx }
}

describe('team member addressing source', () => {
  it('lists the Lead and active project members with live turn status', async () => {
    const f = await fixture()
    const candidates = await f.source().candidates({ sessionId: LEAD }, {
      position: 'leading', query: '', drilled: false, signal: AbortSignal.timeout(1000),
    })
    expect(candidates).toEqual([
      { name: 'auto:team', value: 'auto:team', label: 'Auto-route', section: 'Member' },
      { name: 'Lead', value: LEAD, label: 'Lead', section: 'Lead', description: 'Idle' },
      { name: 'Researcher', value: MEMBER, label: 'Researcher', section: 'Member', description: 'Running' },
    ])
  })

  it('routes a selected member through the owner command and preserves attachment-free text', async () => {
    const f = await fixture()
    const outcome = f.source().onPick({
      candidate: { name: 'Researcher', value: MEMBER }, session: { sessionId: LEAD },
      position: 'leading', via: 'menu', action: 'pick', span: { start: 0, end: 2, draftRev: 0 },
    })
    if (outcome === undefined || typeof outcome === 'string' || !('claim' in outcome)) throw new Error('member pick did not claim the draft')
    await expect(outcome.claim.submit('please review this', new Context(), [])).resolves.toEqual({ kind: 'success' })
    expect(f.teamCommand).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      command: { kind: 'send-message', memberId: MEMBER, text: 'please review this' },
    }, expect.any(AbortSignal))
  })

  it('drops removed members from the projection, suggestions and typed addresses without another request', async () => {
    const f = await fixture()
    const read = () => f.workbench.snapshot.getSnapshot().projects.get(WORKSPACE)
    expect(read()).toEqual({ status: 'loading' })
    f.workbench.selectRoom?.(WORKSPACE)
    expect(read()).toMatchObject({ status: 'ready', projection: { members: [{ id: MEMBER }] } })
    f.workbench.excludeMembers?.(WORKSPACE, [MEMBER])
    expect(read()).toMatchObject({ status: 'ready', projection: { members: [] } })
    f.workbench.selectRoom?.()
    expect(read()).toEqual({ status: 'loading' })
    const signal = AbortSignal.timeout(1000)
    await expect(f.source().candidates({ sessionId: LEAD }, {
      position: 'leading', query: 'Researcher', drilled: false, signal,
    })).resolves.toEqual([])
    await expect(f.source().matchClaim?.({ sessionId: LEAD }, '@Researcher', signal)).resolves.toBeUndefined()
    expect(f.teamCommand).not.toHaveBeenCalled()
  })

  it('asks the Host to select one member without forwarding the address token', async () => {
    const f = await fixture()
    const claim = await f.source().matchClaim?.({ sessionId: LEAD }, '@auto:team', AbortSignal.timeout(1000))
    expect(claim?.token).toBe('@auto:team ')
    await expect(claim?.submit('Draft a report.', new Context(), [])).resolves.toEqual({ kind: 'success' })
    expect(f.teamCommand).toHaveBeenCalledWith({
      workspaceId: WORKSPACE, command: { kind: 'route-message', text: 'Draft a report.' },
    }, expect.any(AbortSignal))
  })

  it.each(['peer', 'once'])('sends a %s request without routing through a project member', async (mode) => {
    const f = await fixture()
    const claim = await f.source().matchClaim?.({ sessionId: LEAD }, '@' + mode + ':codex', AbortSignal.timeout(1000))
    await expect(claim?.submit('Read this', new Context(), [])).resolves.toEqual({ kind: 'success' })
    expect(f.teamCommand).toHaveBeenCalledWith({
      workspaceId: WORKSPACE, command: { kind: 'message-peer', peer: 'codex', persistent: mode === 'peer', text: 'Read this' },
    }, expect.any(AbortSignal))
  })

  it('keeps a single authorized reviewer on the composer claim', async () => {
    const f = await fixture()
    const claim = await f.source().matchClaim?.({ sessionId: LEAD }, '@review:codex:dsh', AbortSignal.timeout(1000))
    expect(claim?.token).toBe('@review:codex:dsh ')
    await expect(claim?.submit('Plan', new Context(), [])).resolves.toEqual({ kind: 'success' })
    expect(f.teamCommand).toHaveBeenCalledWith({
      workspaceId: WORKSPACE, command: { kind: 'review-peer', peer: 'codex', reviewer: 'dsh', text: 'Plan' },
    }, expect.any(AbortSignal))
  })

  it('offers only online peers in the current workspace and drops disconnected addresses', async () => {
    const f = await fixture()
    const choices = () => f.source().candidates({ sessionId: LEAD }, {
      position: 'leading', query: 'codex', drilled: false, signal: AbortSignal.timeout(1000),
    })
    const peer = { id: 'codex', name: 'Codex', status: 'idle' }
    f.ctx.emit('workspace/peer-roster', WORKSPACE, [peer])
    expect(await choices()).toEqual([expect.objectContaining({ name: 'peer:codex' })])
    f.ctx.emit('workspace/peer-roster', WORKSPACE, [{ ...peer, status: 'offline' }])
    expect(await choices()).toEqual([])
  })

  it('does not offer members when the project workbench is disabled', async () => {
    const f = await fixture(false)
    await expect(f.source().candidates({ sessionId: LEAD }, {
      position: 'leading', query: '', drilled: false, signal: AbortSignal.timeout(1000),
    })).resolves.toEqual([])
  })
})
