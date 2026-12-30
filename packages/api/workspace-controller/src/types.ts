/**
 * Browser-safe request, result, and state-stream vocabulary for the Workspace
 * and directory-picking Remote namespaces this package owns. The picking seam
 * declares its own listing types, so they are re-exported here rather than
 * restated: a browser consumer reads the very declaration the backend answers.
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ProjectArtifactId, ProjectArtifactStatus, ProjectRunId, ProjectRunStatus, ProjectTaskId, ProjectTaskStatus, SessionActivity, WorkspaceId,
  ProjectRoomView, PeerCommand, ProjectTeamCommand, WorkspaceProjectRecovery,
} from '@deepseek-ai/dsh-workspace/types'

/** Wire request for a collaboration command in one project. */
export interface WorkspaceTeamCommandRequest {
  readonly workspaceId: WorkspaceId
  readonly command: ProjectTeamCommand | PeerCommand
}

export type { ProjectTeamCommand, ProjectTeamCommandResult, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
export type {
  SessionActivity, SessionActivityItem, SessionActivityKind, SessionActivityKindMap,
} from '@deepseek-ai/dsh-workspace/types'
export type { DirectoryEntry, DirectoryListing } from '@deepseek-ai/dsh-host-directory-picker/types'

/** One durable Workspace projected for browser consumers. */
export interface WorkspaceView {
  readonly workspaceId: WorkspaceId
  /** Canonical host directory path. */
  readonly path: string
  /** User-visible title. */
  readonly title: string
  /** Sessions accounted to this Workspace in manual order. */
  readonly sessionIds: readonly SessionId[]
  /** Local primary eligible for the optional read-only question drawer, omitted for all other callers. */
  readonly sideQuestionSessionId?: SessionId
  /** ISO-8601 creation instant. */
  readonly createdAt: string
  /** ISO-8601 last-mutation instant. */
  readonly updatedAt: string
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The requested directory cannot back a Workspace. */
    'workspace/invalid-path': { readonly path: string }
    /** Another Workspace already uses the requested name. */
    'workspace/name-conflict': { readonly name: string }
    /**
     * The Session still has running work — its own turn, a subagent, a
     * background job, or an active schedule — so archiving was refused
     * without a write; `activity` names what must stop first.
     */
    'workspace/session-active': {
      readonly sessionId: SessionId
      readonly activity: readonly SessionActivity[]
    }
    /** The Session or its anchor is not in the Workspace's manual order. */
    'workspace/move-invalid': {
      readonly workspaceId: WorkspaceId
      readonly sessionId: SessionId
      readonly beforeSessionId?: SessionId
    }
    /** The verb needs an interaction the composed backend does not serve. */
    'directory-picker/unavailable': { readonly capability: string }
    /** The target is not fully qualified, or the backend cannot list it. */
    'directory-picker/unreadable': { readonly path: string }
    /** A child of that name is already there. */
    'directory-picker/exists': { readonly path: string }
    /** The parent is not fully qualified, the name is not one segment, or creation failed. */
    'directory-picker/create-failed': { readonly path: string }
  }
}

/** Existing directory requested for Workspace adoption. */
export interface WorkspaceCreateRequest {
  readonly path: string
}

/** Created or previously registered Workspace. */
export interface WorkspaceCreateValue {
  readonly workspace: WorkspaceView
  readonly created: boolean
}

/** Workspace title mutation. */
export interface WorkspaceRenameRequest {
  readonly workspaceId: WorkspaceId
  readonly title: string
}

/** Workspace mutation returning the complete changed row. */
export interface WorkspaceValue {
  readonly workspace: WorkspaceView
}

/** Workspace registration deletion. */
export interface WorkspaceDeleteRequest {
  readonly workspaceId: WorkspaceId
}

/** Receipt after one Workspace registration is deleted. */
export interface WorkspaceDeleteValue {
  readonly deleted: true
}

/** DOM-insertBefore-like Workspace order mutation. */
export interface WorkspaceInsertBeforeRequest {
  readonly workspaceId: WorkspaceId
  readonly beforeWorkspaceId?: WorkspaceId
}

/** Complete Workspace registry order after a mutation. */
export interface WorkspaceOrderValue {
  readonly workspaceIds: readonly WorkspaceId[]
}

/** DOM-insertBefore-like Session membership order mutation. */
export interface WorkspaceInsertSessionBeforeRequest {
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
  readonly beforeSessionId?: SessionId
}

/** Session requested for archival from Workspace grouping surfaces. */
export interface WorkspaceArchiveSessionRequest {
  readonly sessionId: SessionId
  /**
   * Stop the Session's running work — its turn, subagent descendants, owned
   * background jobs, and active schedules — instead of refusing the archive
   * as `workspace/session-active`. The stops are requested before the
   * archive write and are not awaited; the response arrives once the archive
   * set is durable.
   */
  readonly stopActivity?: boolean
}

/** Session requested for restoration from the archived Session list. */
export interface WorkspaceUnarchiveSessionRequest {
  readonly sessionId: SessionId
}

/** Complete archived Session set after a mutation. */
export interface WorkspaceArchiveValue {
  readonly archivedSessionIds: readonly SessionId[]
}

/** Session requested for pinning ahead of unpinned Sessions on grouping surfaces. */
export interface WorkspacePinSessionRequest {
  readonly sessionId: SessionId
}

/** Session requested for removal from the pin set. */
export interface WorkspaceUnpinSessionRequest {
  readonly sessionId: SessionId
}

/** Complete pinned Session set after a mutation, most recently pinned first. */
export interface WorkspacePinValue {
  readonly pinnedSessionIds: readonly SessionId[]
}

/** Complete reconnect baseline for Workspace browser state. */
export interface WorkspaceBaseline {
  readonly items: readonly WorkspaceView[]
  readonly archivedSessionIds: readonly SessionId[]
  /** Registry-global pin set, most recently pinned first. */
  readonly pinnedSessionIds: readonly SessionId[]
}

/**
 * One ordered Workspace change after a generation's baseline. `replace`
 * carries the complete state that supersedes everything delivered before it
 * in the generation; it is a change, not a new generation's opening frame.
 */
export type WorkspaceFollowIncrement =
  | { readonly type: 'replace'; readonly value: WorkspaceBaseline }
  | { readonly type: 'upsert'; readonly workspace: WorkspaceView }
  | { readonly type: 'remove'; readonly workspaceId: WorkspaceId }
  | { readonly type: 'order'; readonly workspaceIds: readonly WorkspaceId[] }
  | { readonly type: 'archived'; readonly archivedSessionIds: readonly SessionId[] }
  | { readonly type: 'pinned'; readonly pinnedSessionIds: readonly SessionId[] }

/** Workspace state stream; every generation starts with exactly one baseline. */
export type WorkspaceFollowFrame =
  | { readonly type: 'baseline'; readonly value: WorkspaceBaseline }
  | WorkspaceFollowIncrement
/** A durable task or legacy plan step as shown in the project graph. */
export interface WorkspaceProjectGraphTask {
  readonly routing?: import('@deepseek-ai/dsh-workspace/types').ProjectRouting
  /** Identity and status are absent on plan steps written before task records existed. */
  readonly id?: ProjectTaskId
  readonly status?: ProjectTaskStatus
  readonly runId?: ProjectRunId
  readonly title: string
  readonly acceptance: string
  /** Individual criteria on a durable task, including multiline text. */
  readonly criteria?: readonly string[]
  readonly role?: string
  readonly blockedBy?: readonly ProjectTaskId[]
  readonly missing?: readonly string[]
  readonly updatedAt?: number
  readonly evidenceCount?: number
  /** Recorded checks addressable in the current primary conversation. */
  readonly evidenceItems?: readonly { readonly seq: number; readonly tool: string }[]
  readonly evidence?: { readonly seq: number; readonly tool: string }
  /** Most recent automatic review for this task, when one exists. */
  readonly review?: WorkspaceProjectGraphReview
}

/** Read-only projection of one persisted automatic review. */
export interface WorkspaceProjectGraphReview {
  readonly id: string
  readonly taskId: ProjectTaskId
  readonly round: number
  readonly reviewLevel: 'quick' | 'standard' | 'deep'
  readonly rulesVersion?: string
  readonly inspected?: readonly string[]
  readonly rejectedCount?: number
  readonly resolution?: string
  readonly stale?: boolean
  readonly state: string
  readonly verdict: 'pass' | 'needs-fix' | 'uncertain'
  readonly baseCommit: string
  readonly diffHash: string
  readonly files: readonly string[]
  readonly reviewerCount: number
  readonly verifierCount: number
  readonly findings: readonly {
    readonly id: string
    readonly severity: 'blocker' | 'major' | 'minor' | 'nit'
    readonly origin: 'introduced' | 'pre-existing'
    readonly confidence: 'high' | 'medium' | 'low'
    readonly file: string
    readonly line: number | null
    readonly title: string
    readonly evidence: string
    readonly impact: string
    readonly suggestion: string
    readonly lens: string
    readonly lenses?: readonly string[] | undefined
    readonly verification: 'confirmed' | 'rejected' | 'uncertain'
    readonly status: 'open' | 'fixed' | 'dismissed'
  }[]
  readonly elapsedMs: number
  readonly usage: {
    readonly calls: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedTokens?: number | undefined
  }
  readonly createdAt: number
}

/** An unsettled effect, with metadata when recorded in the execution ledger. */
export interface WorkspaceProjectGraphPending {
  readonly id: string
  readonly tool: string
  readonly startedAt?: number
  readonly target?: string
  readonly reason?: string
}

/** Project state projected onto the workspace graph. */
export interface WorkspaceProjectGraph {
  /** The owner's latest refusal still blocks this project's plan. No proposal text or approval is carried. */
  readonly planDeclined?: true
  /** Present only on the local owner's connection when collaboration is enabled. */
  readonly room?: ProjectRoomView
  readonly revision?: number
  readonly sourceSeq?: number
  readonly goal?: string
  readonly constraints: readonly string[]
  readonly tasks: readonly WorkspaceProjectGraphTask[]
  /** Present when the project has task records, even if no run has started. */
  readonly runs?: readonly {
    readonly id: ProjectRunId
    readonly taskId: ProjectTaskId
    readonly status: ProjectRunStatus
    readonly steps?: number
    readonly executor?: string
    readonly startedAt?: number
    readonly endedAt?: number
    /** Reason recorded when the attempt stopped. */
    readonly reason?: string
    /** Existing versions reused by this Run, in registration order. */
    readonly artifactIds?: readonly ProjectArtifactId[]
  }[]
  /** Project-relative artifact versions. The graph never resolves or reads their paths. */
  readonly artifacts?: readonly {
    readonly id: ProjectArtifactId
    readonly runId: ProjectRunId
    /** Task that originally recorded the version. */
    readonly taskId?: ProjectTaskId
    readonly path: string
    readonly version: number
    readonly sha256: string
    readonly bytes?: number
    readonly status: ProjectArtifactStatus
    /** Primary Session result that checked the latest report after its write. */
    readonly deliveryReadSeq?: number
    /** An owner decision still to be acknowledged after reconnecting. */
    readonly deliveryPending?: true
  }[]
  /** Standard automatic review rounds, newest first. */
  readonly reviews?: readonly WorkspaceProjectGraphReview[]
  readonly decisions: readonly { readonly key: string; readonly value: string; readonly sourceSeq: number }[]
  readonly pending: readonly WorkspaceProjectGraphPending[]
  readonly recovery?: WorkspaceProjectRecovery
  /** A local transfer whose result still needs owner review. Never includes imported text or an authorization. */
  readonly historyReview?: { readonly action: 'import' | 'remove'; readonly at: number }
}
