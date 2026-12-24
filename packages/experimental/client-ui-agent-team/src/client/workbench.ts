/** Workbench data from the Host's opt-in Session projections. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  WorkbenchEvent, WorkbenchProjection, WorkbenchRead, WorkbenchSnapshot, WorkbenchSource,
} from '@deepseek-ai/dsh-client-ui-workspace/client'

/**
 * Provide the read-only Workspace projection without polling or opening member Sessions.
 * @param ctx - Browser plugin context with workspace and session snapshots.
 */
export function registerProjectWorkbench(ctx: Context): void {
  const { sessions, workspaces } = ctx
  const snapshot = createSnapshotStore<WorkbenchSnapshot>({ enabled: false, projects: new Map() })
  let selected: WorkspaceId | undefined
  const formerMembers = new Map<WorkspaceId, Set<string>>()
  const workspaceLeads = new Map<WorkspaceId, SessionId>()
  const refresh = (): void => {
    const catalog = sessions.list.getSnapshot()
    const archived = new Set(workspaces.list.getSnapshot().archivedSessionIds)
    const projects = new Map<WorkspaceId, WorkbenchRead>()
    workspaceLeads.clear()
    let enabled = false
    for (const lead of catalog.ids) {
      const row = catalog.byId[lead]
      const current = catalog.projectionsBySession[lead]
      const timeline = current?.values.teamWorkbench ?? row?.projectionValues?.teamWorkbench
      if (timeline?.enabled !== true || timeline.workspaceId === undefined || archived.has(lead)) continue
      enabled = true
      workspaceLeads.set(timeline.workspaceId, lead)
      if (selected !== timeline.workspaceId) {
        projects.set(timeline.workspaceId, { status: 'loading' })
        continue
      }
      const team = current?.values.agentTeam ?? row?.projectionValues?.agentTeam
      if (team === undefined) {
        projects.set(timeline.workspaceId, { status: current?.state === 'error' ? 'error' : 'loading' })
        continue
      }
      const removed = formerMembers.get(timeline.workspaceId)
      const target = (id: SessionId): SessionTarget | undefined => {
        if (archived.has(id) || removed?.has(id)) return undefined
        if (id === lead) return lead
        if (!Object.hasOwn(catalog.byId, id) || !team.members.some(member => member.id === id && member.phase === 'active')) return undefined
        return { parentSessionId: lead, childSessionId: id, mode: 'continuable' }
      }
      const projection: WorkbenchProjection = {
        members: team.members.filter(member => !removed?.has(member.id)).map((member) => {
          const session = target(member.id)
          return {
            id: member.id, name: member.name,
            ...(member.description === undefined ? {} : { description: member.description }),
            phase: member.phase === 'active' ? catalog.byId[member.id]?.running === true ? 'running' : 'idle' : member.phase,
            ...(session === undefined ? {} : { session }),
          }
        }),
        tasks: team.tasks.map((task) => {
          const owner = team.members.find(member => member.name === task.ownerName)
          const projectTaskId = timeline.projectTasks?.[task.id]
          return {
            id: task.id, title: task.subject, description: task.description,
            status: task.status === 'completed' || task.status === 'deleted' ? 'completed'
              : task.status === 'in_progress' ? 'in_progress' : task.ready ? 'open' : 'blocked',
            blockedBy: task.blockedBy, writeScopes: task.writeScopes,
            ...(projectTaskId === undefined ? {} : { projectTaskId }),
            ...(owner === undefined ? {} : { ownerId: owner.id }),
            ...(task.writeScopeWarnings.length === 0 ? {} : { conflict: task.writeScopeWarnings.join('\n') }),
          }
        }),
        teamEvents: timeline.events.map((event) => {
          const origin = event.messageId === undefined && event.kind === 'message' ? event.senderId : event.targetId
          const session = origin === undefined ? undefined : target(origin)
          const reference: WorkbenchEvent['reference'] = event.taskId !== undefined ? { kind: 'task', id: event.taskId }
            : session !== undefined ? { kind: 'session', session, ...(origin === lead ? { seq: event.seq } : {}) }
              : event.messageId === undefined ? undefined : { kind: 'unavailable' }
          return {
            id: String(event.seq), seq: event.seq, kind: event.kind, title: event.title, at: event.at, recordedAt: event.at,
            ...(event.summary === undefined ? {} : { summary: event.summary }),
            ...(event.messageId === undefined ? {} : { messageId: event.messageId }),
            ...(event.senderId === undefined ? {} : { from: event.senderId }),
            ...(event.targetId === undefined ? {} : { to: event.targetId }),
            ...(reference === undefined ? {} : { reference }),
          }
        }),
        projectEvents: [],
      }
      projects.set(timeline.workspaceId, team.failure === undefined && current?.state !== 'error'
        ? { status: 'ready', projection } : { status: 'error', projection })
    }
    snapshot.set({ enabled, projects })
  }
  ctx.provide('projectWorkbench', {
    snapshot,
    selectRoom(workspaceId) {
      if (workspaceId === selected) return
      selected = workspaceId
      refresh()
    },
    isRemoved: (workspaceId, id) => formerMembers.get(workspaceId)?.has(id) === true,
    excludeMembers(workspaceId, memberIds) {
      const removed = formerMembers.get(workspaceId) ?? new Set<string>()
      const before = removed.size
      for (const id of memberIds) removed.add(id)
      if (before === removed.size) return
      formerMembers.set(workspaceId, removed)
      refresh()
    },
    retry(workspaceId) {
      const lead = workspaceLeads.get(workspaceId)
      if (lead !== undefined) sessions.refreshProjections(lead)
    },
  } satisfies WorkbenchSource)
  ctx.effect(() => {
    const stopSessions = sessions.list.subscribe(refresh)
    const stopWorkspaces = workspaces.list.subscribe(refresh)
    refresh()
    return () => { stopSessions(); stopWorkspaces() }
  })
}
