/** Data read by the workbench from team and project projections. */
import type { WorkspaceProjectGraphTask } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'

/** A member identity that can open its existing session. */
export interface WorkbenchMember {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly phase: 'idle' | 'running' | 'inactive' | 'provisioning' | 'failed'
  readonly session?: SessionTarget
}

/** A team task and the read-only facts displayed in its detail. */
export interface WorkbenchTask {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status: 'open' | 'in_progress' | 'completed' | 'blocked' | 'cancelled'
  readonly ownerId?: string
  readonly projectTaskId?: NonNullable<WorkspaceProjectGraphTask['id']>
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly conflict?: string
}

/** Event kinds selectable in the workbench. */
export const workbenchEventKinds = ['message', 'task', 'member', 'approval', 'artifact', 'recovery', 'limit'] as const

type WorkbenchEventKind = typeof workbenchEventKinds[number]

/** A bounded event excerpt and its optional navigation target. */
export interface WorkbenchEvent {
  readonly id: string
  readonly at: number
  readonly recordedAt: number
  readonly kind: WorkbenchEventKind
  readonly title: string
  readonly summary?: string
  readonly from?: string
  readonly to?: string
  readonly messageId?: string
  readonly severity?: 'attention' | 'failed'
  readonly reference?: { readonly kind: 'session'; readonly session: SessionTarget; readonly seq?: number }
    | { readonly kind: 'task'; readonly id: string }
    | { readonly kind: 'project'; readonly position: number; readonly seq?: number }
    | { readonly kind: 'unavailable' }
}

/** The two event sources and team read model for the selected project. */
export interface WorkbenchProjection {
  readonly members: readonly WorkbenchMember[]
  readonly tasks: readonly WorkbenchTask[]
  readonly teamEvents: readonly (WorkbenchEvent & { readonly seq: number })[]
  readonly projectEvents: readonly WorkbenchEvent[]
}

/** A workbench read can retain its last projection during a transient failure. */
export type WorkbenchRead =
  | { readonly status: 'loading' | 'unavailable' }
  | { readonly status: 'ready'; readonly projection: WorkbenchProjection }
  | { readonly status: 'error' | 'offline'; readonly projection?: WorkbenchProjection }

/** Read-only availability and per-workspace collaboration data. */
export interface WorkbenchSnapshot {
  readonly enabled: boolean
  readonly projects: ReadonlyMap<WorkspaceId, WorkbenchRead>
}

/** Optional provider; a Host-composed plugin supplies the client projection. */
export interface WorkbenchSource {
  readonly snapshot: HostObservable<WorkbenchSnapshot>
  /**
   * Request another read after a projection failure.
   * @param workspaceId - Workspace whose snapshot can be retried.
   */
  retry(workspaceId: WorkspaceId): void
  /**
   * Materialize the active roster only while its room is open.
   * @param workspaceId - Active room, absent on exit.
   */
  selectRoom?(workspaceId?: WorkspaceId): void
  /**
   * Check a former member without opening the room from the composer.
   * @param workspaceId - Project owning the current roster.
   * @param id - Session selected for addressing.
   * @returns Whether the owner has removed this member.
   */
  isRemoved?(workspaceId: WorkspaceId, id: string): boolean
  /**
   * Hide former members on both the workbench and the shared composer.
   * @param workspaceId - Project whose active Lead owns the roster.
   * @param memberIds - Removed Session identities in the project audit.
   */
  excludeMembers?(workspaceId: WorkspaceId, memberIds: readonly string[]): void
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Refresh the shared composer's local recipients from an owner-authorized read.
     * @param workspaceId - Workspace being displayed.
     * @param agents - Current local address list, or undefined for legacy teams.
     * @mode emit
     */
    'workspace/peer-roster'(workspaceId: WorkspaceId, agents: readonly {
      id: string
      name: string
      status: string
    }[] | undefined): void
    /**
     * Reveal a successful owner handoff in the current project's chat.
     * @param workspaceId - Workspace that accepted the message.
     * @mode emit
     */
    'workspace/team-message-sent'(workspaceId: WorkspaceId): void
  }
  interface Context {
    /** Collaboration data and availability from the optional provider. */
    projectWorkbench: WorkbenchSource
  }
}

/** Hidden workbench when the Host has composed no provider. */
export const disabledWorkbench: WorkbenchSnapshot = { enabled: false, projects: new Map() }

/** Projection for a project with no connected team. */
export const emptyWorkbench: WorkbenchProjection = { members: [], tasks: [], teamEvents: [], projectEvents: [] }

/**
 * Merge both event sources without reordering either source.
 * @param projection - project records and Lead events with append sequences.
 * @returns up to 200 unique events in chronological display order.
 */
export function workbenchFeed(projection: WorkbenchProjection): readonly WorkbenchEvent[] {
  const team = [...projection.teamEvents].sort((a, b) => a.seq - b.seq)
  const project = [...projection.projectEvents].sort((a, b) => a.recordedAt - b.recordedAt
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const feed: WorkbenchEvent[] = []
  const seen = new Set<string>()
  let teamIndex = 0
  let projectIndex = 0
  while (teamIndex < team.length || projectIndex < project.length) {
    const teamEvent = team[teamIndex]
    const projectEvent = project[projectIndex]
    if (teamEvent !== undefined && (projectEvent === undefined || teamEvent.recordedAt <= projectEvent.recordedAt)) {
      if (!seen.has(teamEvent.id)) feed.push(teamEvent)
      seen.add(teamEvent.id)
      teamIndex++
    } else if (projectEvent !== undefined) {
      if (!seen.has(projectEvent.id)) feed.push(projectEvent)
      seen.add(projectEvent.id)
      projectIndex++
    }
  }
  return feed.slice(-200)
}
