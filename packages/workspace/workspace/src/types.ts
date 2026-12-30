/**
 * Public type vocabulary of the workspace entity: the `WorkspaceId` brand and
 * the `Workspace` consumer interface. Types only — the `WorkspaceId` factory
 * lives in `index.ts` (this file carries no runtime code).
 * @module @deepseek-ai/dsh-workspace/src/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertResource } from '@deepseek-ai/dsh-typert-protocol'

/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
export type WorkspaceId = Branded<'WorkspaceId'>

/** Owner-only questions use a fixed, project-bound cut of the primary Session. */
export interface SideTarget {
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
}

/** Identity of one independent question thread. */
export type SideThreadId = Branded<'SideThreadId'>
/** Identity of one explicit preview, invalidated on confirmation or cancellation. */
export type SidePreviewId = Branded<'SidePreviewId'>

/** Read-only views available to the side model. */
export type SideSection = 'task' | 'decisions' | 'recent' | 'artifacts'

/** Result of a bounded question. Failed attempts carry no model content. */
export type SideOutcome = 'answer' | 'stopped' | 'timeout' | 'limit' | 'denied' | 'unavailable' | 'interrupted'

/** Individual entries are ordered within the thread, never in the primary timeline. */
export interface SideMessage {
  readonly seq: number
  readonly role: 'user' | 'assistant'
  readonly content: string
  readonly stale?: boolean
  readonly promotedAt?: number
  readonly outcome?: SideOutcome
  readonly steps?: number
  readonly inputTokens?: number
  readonly outputTokens?: number
}

/** Only an owner-confirmed preview can cross the thread boundary. */
export interface SidePreview {
  readonly id: SidePreviewId
  readonly seq: number
  readonly note: string
  readonly state: 'pending' | 'uncertain'
}

/** Owner display projection. Excludes the model transcript, raw snapshot and audit details. */
export interface SideThreadView {
  readonly id: SideThreadId
  readonly title: string
  readonly version: string
  readonly createdAt: number
  readonly baseEventSeq: number
  readonly state: 'idle' | 'answering' | 'archived'
  readonly seen: number
  readonly messages: readonly SideMessage[]
  readonly preview?: SidePreview
}

/** State transitions that cannot start a model request or deliver a note. */
export type SideEdit =
  | { readonly kind: 'archive' | 'delete'; readonly threadId: SideThreadId }
  | { readonly kind: 'preview' | 'seen'; readonly threadId: SideThreadId; readonly seq: number }
  | { readonly kind: 'cancel'; readonly threadId: SideThreadId; readonly previewId: SidePreviewId }

export type { ProjectRouting } from './project-model.ts'

/** Project-local goal identity. */
export type ProjectGoalId = Branded<'ProjectGoalId'>
/** Project-local task identity. */
export type ProjectTaskId = Branded<'ProjectTaskId'>
/** Project-local run identity. */
export type ProjectRunId = Branded<'ProjectRunId'>
/** Project-local artifact version identity. */
export type ProjectArtifactId = Branded<'ProjectArtifactId'>
/** Project-local automatic review identity. */
export type ProjectReviewId = Branded<'ProjectReviewId'>

/** Trusted project role derived from the Team roster and the Session's parent. */
export interface ProjectTeamActor {
  readonly sessionId: SessionId
  readonly teamId: SessionId
  readonly role: 'lead' | 'member'
}

/** Cancel cause for closing a child after its Agent and jobs have drained. */
export const projectChildClosure = 'project-child-closure'

/** Execution presets supported by the project workbench. */
export type ProjectTeamPermission = 'workspace-write' | 'danger-full-access'

/** Display-only registration from an existing local room or machine configuration. */
export interface LocalRoomAgent {
  readonly id: string
  readonly name: string
  readonly status: 'registered' | 'offline'
}

/** One local invitation, bound to its original project and audit position. */
export interface ProjectRoomInvite {
  readonly position: number
  readonly name: string
  readonly role: string
}

/** Owner-only projection of room actions in the current project's audit. */
export interface ProjectRoomView {
  readonly leadId: SessionId
  readonly readThrough: number
  readonly replies: readonly {
    readonly position: number
    readonly seq: number
    readonly excerpt: string
    readonly text: string
    readonly at: number
    readonly mention?: string
  }[]
  readonly mentions: readonly {
    readonly position: number
    readonly member: string
    readonly text: string
    readonly at: number
  }[]
  readonly invites: readonly ProjectRoomInvite[]
  readonly removed: readonly SessionId[]
  /** Historical labels for delivered messages, never navigation or delivery targets. */
  readonly formerNames: Readonly<Record<string, string>>
  /** Project artifacts currently shared into this room, pinned to their recorded version. */
  readonly sharedFiles: readonly {
    readonly position: number
    readonly artifactId: ProjectArtifactId
    readonly path: string
    readonly version: number
    readonly sha256: string
    readonly bytes?: number
    readonly status: ProjectArtifactStatus
  }[]
}

/** A local peer has a workspace mailbox independent of the project Session. */
export interface PeerSnapshot {
  readonly agents: readonly {
    readonly id: string
    readonly name: string
    readonly canReview?: boolean
    readonly status: 'available' | 'idle' | 'busy' | 'offline'
  }[]
  readonly messages: readonly {
    readonly id: string
    readonly from: string
    readonly to: string
    readonly type: string
    readonly at: number
    readonly text: string
    readonly correlationId: string
    readonly reviewer?: string
  }[]
}

/** Only the owner can register installed adapters or submit a task. */
export type PeerCommand =
  | { readonly kind: 'review-peer'; readonly peer: string; readonly reviewer: string; readonly text: string }
  | { readonly kind: 'forward-peer'; readonly peer: string; readonly messageId: string }
  | { readonly kind: 'register-peer'; readonly peer: string }
  | { readonly kind: 'disconnect-peer'; readonly peer: string }
  | { readonly kind: 'message-peer'; readonly peer: string; readonly text: string; readonly persistent: boolean }

/** Project owner actions supported by the collaboration workbench. */
export type ProjectTeamCommand =
  | {
    readonly kind: 'create-member'
    readonly name: string
    readonly role: string
    readonly preset: ProjectTeamPermission
    readonly acknowledged: boolean
  }
  | {
    readonly kind: 'assign-task'
    readonly memberId: SessionId
    readonly parentId: ProjectTaskId
    readonly title: string
    readonly description: string
    /** Explicit child criterion. Omit to inherit the parent's criteria. */
    readonly acceptance?: string
  }
  | { readonly kind: 'invite-member'; readonly name: string; readonly role: string }
  | { readonly kind: 'accept-invite'; readonly leadId: SessionId; readonly position: number }
  | { readonly kind: 'revoke-invite'; readonly leadId: SessionId; readonly position: number }
  | { readonly kind: 'resolve-mention'; readonly leadId: SessionId; readonly position: number }
  | { readonly kind: 'remove-member'; readonly memberId: SessionId }
  | { readonly kind: 'read-room'; readonly leadId: SessionId; readonly seq: number }
  | { readonly kind: 'reply-message'; readonly leadId: SessionId; readonly seq: number; readonly text: string; readonly memberId?: SessionId }
  | { readonly kind: 'route-message'; readonly text: string }
  | { readonly kind: 'send-message'; readonly memberId: SessionId; readonly text: string }
  | { readonly kind: 'share-file'; readonly artifactId: ProjectArtifactId }
  | { readonly kind: 'unshare-file'; readonly artifactId: ProjectArtifactId }

/** Outcome for a project-owner command. A pending task remains available on the board. */
export type ProjectTeamCommandResult =
  | { readonly kind: 'member-created'; readonly memberId: SessionId }
  | { readonly kind: 'task-assigned' | 'message-accepted' | 'room-updated' }
  | { readonly kind: 'task-pending' | 'task-assigned-message-pending' | 'rejected'; readonly reason: string }

/** Host provider for the optional project's Team membership. */
export interface ProjectTeamIdentity {
  /** Configured per-Team capacity caps shown by the project workbench. */
  readonly limits: { readonly maxMembers: number; readonly maxTasks: number }
  /**
   * Execute a team command after the Host authenticates the project owner.
   * @param leadId - Primary Session of the target project.
   * @param command - Owner action and its validated wire parameters.
   * @param signal - Caller lifetime before command admission.
   * @returns The committed outcome or an expected denial.
   */
  executeOwnerCommand(leadId: SessionId, command: ProjectTeamCommand, signal: AbortSignal): Promise<ProjectTeamCommandResult>
  /**
   * Resolve the actor from the live Lead roster.
   * @param sessionId - Exact Session id published by the Host Agent registry.
   * @param leadId - Candidate Lead from the immutable parent, or the Session itself.
   * @returns The actor, if the enabled Team recognizes the Session.
   */
  actorOf(sessionId: SessionId, leadId: SessionId): ProjectTeamActor | undefined
  /**
   * Read the preset enforced by the currently composed Team runtime.
   * @param sessionId - Exact live member session.
   * @param leadId - Its owning project Lead.
   * @returns The enforced execution preset.
   */
  permissionOf(sessionId: SessionId, leadId: SessionId): ProjectTeamPermission
  /**
   * Select a preset on behalf of the authenticated project owner.
   * @param leadId - Primary session of the target project.
   * @param memberId - Exact active member, or undefined to update future members.
   * @param preset - Selected member execution preset.
   * @param acknowledged - Owner acknowledgement of the Full access risk.
   * @returns The committed selection.
   */
  setPermission(leadId: SessionId, memberId: SessionId | undefined, preset: ProjectTeamPermission,
    acknowledged: boolean): Promise<ProjectTeamPermission>
  /**
   * Drain active owners and settle the mapped child tasks before parent closure.
   * @param leadId - Primary Session authorizing child cleanup.
   * @param parentId - Project task whose child work must close.
   * @param reason - The owner approved cancellation or a replacement plan.
   */
  closeChildren(leadId: SessionId, parentId: ProjectTaskId, reason: 'cancelled' | 'superseded'): Promise<void>
}

/** Durable project task state. */
export type ProjectTaskStatus =
  | 'backlog' | 'ready' | 'assigned' | 'running' | 'waiting_input' | 'verifying' | 'done' | 'blocked' | 'cancelled' | 'failed'

/** Durable project run state. */
export type ProjectRunStatus =
  | 'queued' | 'provisioning' | 'running' | 'paused' | 'succeeded' | 'failed' | 'limit_stopped' | 'cancelled' | 'timed_out'

/** Durable project artifact state. */
export type ProjectArtifactStatus = 'draft' | 'candidate' | 'verified' | 'delivered' | 'rejected'

/** Owner-only summary of a recoverable project attempt. */
export interface WorkspaceProjectRecovery {
  readonly run?: {
    readonly id: ProjectRunId
    readonly taskId: ProjectTaskId
    readonly status: ProjectRunStatus
    readonly reason: string
    readonly limit?: {
      readonly turn: number
      readonly step: number
      readonly admittedSteps: number
      readonly retainedArtifacts: number
    }
    readonly checkpoint?: {
      readonly turn: number
      readonly step: number
      readonly lastTool?: { readonly callId: string; readonly seq: number }
    }
  }
  readonly outstanding: readonly { readonly id: string; readonly tool: string; readonly state: string }[]
  readonly review?: {
    readonly operationId: string
    readonly approvalId: string
    readonly findings: string
    readonly actor: string
    readonly at: number
  }
  readonly next: 'inspect-and-review' | 'resume-task' | 'retry-task-after-inspection'
    | 'inspect-attempt-limit' | 'continue-with-reviewed-evidence'
}


declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertResourceMap {
    /** One Workspace; the Workspace Controller registers its default `workspaceId` wire field. */
    workspace: TypertResource<WorkspaceId>
  }

  interface RemoteErrorDetailsMap {
    /** No registration carries that Workspace identity. */
    'workspace/not-found': { readonly workspaceId: WorkspaceId }
  }
}

/**
 * Activity families a `workspace/session-activity` listener may report. This
 * package declares none: each provider merges its own key from a module both
 * its Host and Client faces import, so a consumer that renders the families
 * sees exactly the keys its program compiled and falls through to a generic
 * description for any other. The shipped providers merge `turn` (the Agent
 * registry), `job` (the job registry seam), `subagent` (the Subagent
 * runtime), and `schedule` (the Schedule plugin).
 */
export interface SessionActivityKindMap {}

declare module '@deepseek-ai/cordis' {
  interface Context {
    projectTeamIdentity: ProjectTeamIdentity
  }
}

/** One activity family key. */
export type SessionActivityKind = keyof SessionActivityKindMap

/** One active item of a family that has per-item identity. */
export interface SessionActivityItem {
  /** Family-specific identity: a session id, a job id, or a schedule id. */
  readonly id: string
  /** Display label when the family carries one (a job label, a subagent label). */
  readonly label?: string
}

/**
 * One reason a session counts as active for archive admission. Families with
 * per-item identity list their items so a caller can name what must stop.
 */
export interface SessionActivity {
  readonly kind: SessionActivityKind
  /** Active items of the family; absent for a family without per-item identity (`turn`). */
  readonly items?: readonly SessionActivityItem[]
}

/**
 * One workspace: a stable id over an existing directory, a display title, and
 * an ordered candidate account of sessions. Membership validates header cwd
 * against the workspace path, but preserves an existing account when its
 * fully qualified cwd is missing. Consumers only see this interface; the
 * implementation stays private.
 */
export interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Never rewritten
   * afterwards, even when the directory disappears (see {@link status}).
   */
  readonly path: string

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously: missing headers, invalid cwd values,
   * and canonical cwd mismatches are never returned. A fully qualified cwd
   * whose realpath or directory stat fails with ENOENT preserves an existing
   * candidate, including a dangling symlink; other filesystem failures do not.
   * A subsequent mutation prunes filtered candidates, not missing-directory
   * candidates. This does not admit new sessions or recreate directories.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. A new id's
   * live or persisted
   * header cwd must resolve to an existing directory equal to {@link path};
   * unknown ids, missing or invalid cwd values, and mismatches reject without
   * writing.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}
