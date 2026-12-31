/** Browser-safe request, result, and lifecycle vocabulary for the Session Remote service. */

import type {} from '@deepseek-ai/dsh-agent/types'
import type { NativeFileApplication } from '@deepseek-ai/dsh-native-command/types'
import type {
  AttachmentIdType, ImageAttachmentLimits, ImageAttachmentRef, ImageMediaType,
} from '@deepseek-ai/dsh-attachment'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { LlmAttemptId, MessageId } from '@deepseek-ai/dsh-llm/brand'
import type { TextBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId, SessionSeqCursor } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionMap, SessionProjectionSummaryExcluded, SessionProjectionSummaryValues } from '@deepseek-ai/dsh-session-projection/types'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  LocalRoomAgent, PeerSnapshot, ProjectArtifactId, ProjectArtifactStatus, ProjectRunId, ProjectRunStatus, ProjectTaskId,
  ProjectTaskStatus, ProjectTeamPermission, SideEdit, SidePreviewId, SideTarget, SideThreadId, SideThreadView, WorkspaceId,
} from '@deepseek-ai/dsh-workspace/types'

/** Local side questions always target the displayed project and its primary Session together. */
export interface ProjectSideRequest extends SideTarget {
  readonly action: SideEdit
    | { readonly kind: 'list' | 'create' }
    | { readonly kind: 'stop'; readonly threadId: SideThreadId }
    | { readonly kind: 'ask'; readonly threadId: SideThreadId; readonly after: number; readonly question: string }
    | { readonly kind: 'confirm'; readonly threadId: SideThreadId; readonly previewId: SidePreviewId }
}

/** Failures are content-free. Unknown outcomes must be read back before another attempt. */
export type ProjectSideResult =
  | { readonly kind: 'ready'; readonly threads: readonly SideThreadView[] }
  | { readonly kind: 'unavailable' | 'denied' | 'busy' | 'limit' | 'unknown' }

/** An owner-selected project on the local Host. */
export interface ProjectHistoryRequest {
  readonly workspaceId: WorkspaceId
}

/** Failures are content-free. An unknown write outcome requires an explicit read before further action. */
export type ProjectTransferIssue = {
  kind: 'unavailable' | 'changed' | 'busy' | 'sensitive' | 'too-large' | 'denied' | 'invalid' | 'occupied' | 'unknown'
}

/** Public counters only. A route choice never counts as a successful request. */
export type ProjectUsageEvent = {
  at: number
  provider?: string
  model?: string
  role: 'lead' | 'verifier' | 'reviewer' | 'builder' | 'worker' | 'researcher' | 'writer'
  turn: number
  step: number
  attempt: number
} & ({
  kind: 'request'
  outcome: 'completed' | 'truncated' | 'failed' | 'cancelled' | 'refused'
  elapsedMs: number
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }
} | {
  kind: 'fallback'
  nextModel?: string
  cause: 'timeout' | 'rate-limit' | 'transient' | 'escalation'
})

/** Owner-only project request page, newest first. Missing counters are reported separately. */
export type ProjectUsageRead = { kind: 'denied' | 'unavailable' } | {
  kind: 'usage'
  requests: number
  unmetered: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  next?: number
  events: readonly ProjectUsageEvent[]
}

/** Content-free counts for a seven-day comparison. Missing days and unmatched observations remain visible. */
export interface ProjectShadowReport {
  version: 1
  timeZone: string
  policy: string
  current?: number | undefined
  observedDays: number
  observations: number
  compared: number
  days: readonly {
    date: string
    observations: number
    compared: number
    withCandidates: number
    facts: number
    bytes: number
  }[]
  variants: readonly { threshold: number; withCandidates: number; facts: number; bytes: number }[]
}

/** A bounded page of current facts. Each quote is the owner's saved excerpt, never a whole Session. */
export type ProjectMemoryRead =
  | { kind: 'denied' | 'disabled' | 'busy' | 'unavailable' | 'changed' }
  | {
    kind: 'memory'
    revision: string
    paused: boolean
    inject: boolean
    shadow?: ProjectShadowReport
    start: number
    total: number
    previous?: number
    next?: number
    items: readonly ({
      hidden: false
      id: Branded<'MemoryId'>
      summary: string
      pinned: boolean
      quote: string
      sessionId: SessionId
      seq: number
    } | { hidden: true; id: Branded<'MemoryId'>; at: number })[]
  }

/** A deliberate local-owner edit, bound to a previous page and its content revision. */
export type ProjectMemoryEdit = ProjectHistoryRequest & { revision: string; start: number } & (
  | { action: 'pause' | 'resume' }
  | { action: 'forget' | 'pin' | 'unpin'; id: Branded<'MemoryId'> }
)

/** Unknown edits must be reconciled by reading again. */
export type ProjectMemoryResult = { kind: 'updated' | 'denied' | 'disabled' | 'busy' | 'unavailable' | 'changed' | 'unknown' }

/** A verified download contains the original compact bytes, without any live Session log. */
export type ProjectHistoryDownload = ProjectTransferIssue | { kind: 'file'; text: string; sha256: string }

/** Plain text and counts for an explicit, owner-only inspection of an imported file. */
export interface ProjectHistoryView {
  readonly kind: 'history'
  readonly name: string
  readonly goal?: string
  readonly sha256: string
  readonly counts: { plans: number; decisions: number; tasks: number; runs: number; audit: number }
  readonly sourceSession: string
  readonly plans: readonly {
    revision: number
    goal: string
    constraints: readonly string[]
    fromSeq: number
    steps: readonly { title: string; acceptance: string }[]
  }[]
  readonly decisions: readonly { key: string; value: string | null; seq: number; at: number }[]
  readonly tasks: readonly {
    id: string
    title: string
    status: ProjectTaskStatus
    acceptance: readonly string[]
    runId?: string
    evidence: readonly { tool: string; sessionId: string; seq: number; sha256: string }[]
  }[]
  readonly runs: readonly { id: string; taskId: string; executor: string; status: ProjectRunStatus; startedAt: number }[]
  readonly reviews: readonly {
    taskId: string
    round: number
    diffHash: string
    verdict: 'pass' | 'needs-fix' | 'uncertain'
    findings: readonly { title: string; file: string; evidence: string; suggestion: string }[]
  }[]
  readonly audit: readonly { at: number; actor: string; action: string; target: string }[]
  readonly versions: readonly {
    path: string
    runId: string
    status: ProjectArtifactStatus
    version: number
    sha256: string
    bytes: number
    text: string
    sessionId: string
    seq: number
  }[]
  readonly memories: readonly { summary: string; quote: string; sessionId: string; seq: number; pinned: boolean }[]
}

/** An absent history is distinct from an unreadable record. */
export type ProjectHistoryRead = ProjectTransferIssue | ((ProjectHistoryView | { kind: 'empty'; unclaimed?: true }) & {
  /** Only present on a destination read that requested the owner's outstanding receipt. */
  receipt?: { id: string; action: 'import' | 'remove'; at: number }
})

/** A write receipt never returns stored content. */
export type ProjectHistoryChange = ProjectTransferIssue | { kind: 'saved'; sha256: string } | { kind: 'removed' } | { kind: 'checked' }

/** Local owner lookup of one version by project and artifact identity. */
export interface ProjectArtifactRequest {
  readonly workspaceId: WorkspaceId
  readonly artifactId: ProjectArtifactId
}

/** Owner action on one immutable report version. No destination path is accepted. */
export type ProjectReportRequest = ProjectArtifactRequest & {
  readonly sha256: string
  readonly to: 'candidate' | 'verified' | 'delivered' | 'rejected' | 'checked'
}

/** A new state version or acknowledgement of a previously recorded result. */
export type ProjectReportResult = ProjectTransferIssue | { kind: 'checked' } | {
  kind: 'recorded'
  version: number
  artifactId: ProjectArtifactId
  status: ProjectArtifactStatus
}

/** Only verified text from a committed write may cross the Session history boundary. */
export type ProjectArtifactValue = { kind: 'ready'; text: string } | { kind: 'unavailable' }

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Persisted facts used to summarize a Session without activating it. */
    sessionListMetadata: SessionListMetadata
    /**
     * Image-intake limits enforced by the Session prompt endpoint. Boot
     * constant, excluded from Session summary payloads: every Session shares
     * it, so a list row would repeat one host-wide fact.
     */
    imageLimits: SessionProjectionSummaryExcluded<ImageAttachmentLimits>
  }
}

/** An attributable project ledger entry or audit record shown in the optional workbench. */
export interface SessionWorkbenchRecord {
  readonly id: string
  readonly kind: 'task' | 'approval' | 'artifact' | 'recovery' | 'limit'
  readonly severity?: 'attention' | 'failed'
  readonly at: number
  readonly action: string
  readonly detail?: string
  readonly taskId?: ProjectTaskId
  readonly sessionId?: SessionId
  readonly seq?: number
}

/** Owner selection for new members or an existing idle member in this project. */
export interface SessionWorkbenchPermissionRequest {
  readonly workspaceId: WorkspaceId
  readonly memberId?: SessionId
  readonly preset: ProjectTeamPermission
  readonly acknowledged: boolean
}

/** Owner grants one exact workspace file to the selected member Run. */
export interface SessionWorkbenchWriteGrantRequest {
  readonly workspaceId: WorkspaceId
  readonly runId: ProjectRunId
  readonly path: string
}

/** Recorded project events and member checks, available to the project owner. */
export interface SessionWorkbenchRecords {
  /** Present on entry only. Null indicates an unreadable local registration. */
  readonly localAgents?: readonly LocalRoomAgent[] | null
  readonly peers?: PeerSnapshot
  readonly limits: { readonly maxMembers: number; readonly maxTasks: number }
  readonly lead: SessionId
  readonly defaultPermission: ProjectTeamPermission
  readonly memberPermissions: Readonly<Record<string, ProjectTeamPermission>>
  readonly events: readonly SessionWorkbenchRecord[]
  readonly evidence: readonly {
    readonly taskId: ProjectTaskId
    readonly sessionId: SessionId
    readonly seq: number
    readonly tool: string
  }[]
}

/** Persisted hints used to summarize a cold Session. */
export interface SessionListMetadata {
  /** Whether the folded prefix contains no turn. */
  readonly blank: boolean
  /** Latest human-authored prompt time in the folded prefix. */
  readonly lastPromptAt: number | null
}

/**
 * Every available summary wire value a Session-list row carries as partial,
 * possibly stale hints. The block omits the keys whose unit declares
 * `summary: false`. `kind` and `asOfSeq` are independent facts: `kind` says
 * which sequence space `asOfSeq` belongs to, and therefore how a client may
 * merge the block; `asOfSeq` is the producer's watermark in that space.
 */
export interface SessionProjectionHints {
  /**
   * `sequenced`: the Host's live registry produced the block for an attached
   * Session, so `asOfSeq` is comparable with baselines and frames of the same
   * connection. `cached`: a header-only listing viewed the block from the
   * persisted projection cache, so `asOfSeq` is the stored record's own
   * watermark and must not be compared with the connected Session's values.
   */
  readonly kind: 'cached' | 'sequenced'
  /** Watermark of the block in the sequence space named by `kind`. */
  readonly asOfSeq: number
  /** Provider-validated summary values present in the block; omitted keys remain unknown. */
  readonly values: Partial<SessionProjectionSummaryValues>
}

/** Complete projection values at an exact Session event cursor. */
export interface SessionProjectionBaseline {
  readonly asOfSeq: number
  /** Provider-validated values; omitted keys are absent capabilities at this cut. */
  readonly values: SessionProjectionValues
}

/** Typed known projections plus JSON-safe values contributed outside this compilation face. */
export type SessionProjectionValues = Partial<SessionProjectionMap>
  & Readonly<Record<string, SessionProjectionValue>>

/**
 * Browser-submitted prompt content; the Host promotes image bytes to durable
 * references. File parts carry the opaque receipt returned by a preceding
 * upload on the same Session; the receipt of an image upload enters the
 * message as that image.
 */
export type PromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | {
    readonly type: 'image'
    readonly mediaType: ImageMediaType
    readonly data: string
    readonly name?: string
  }
  | { readonly type: 'file'; readonly receiptId: Branded<'file-upload-receipt-id'> }

/** Complete model selection for one Session. */
export interface ModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** One adapter-owned reasoning effort for an exact model route. */
export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** Selectable reasoning metadata for one exact model route. */
export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort?: string
}

/** One model displayed inside its provider group. */
export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: ModelReasoning
}

/** One provider and its successfully loaded model catalog. */
export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

/** One provider whose model catalog lookup failed. */
export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** Host-generation model catalog and the default used by unconfigured Sessions. */
export interface ModelCatalog {
  readonly default: ModelSelection
  /** Provider routes with at least one currently available catalog model. */
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}

/** One client-requested mutation of a still-pending queue item. */
export type QueueAction =
  | {
    readonly kind: 'edit'
    /** Non-empty text-only replacement content. */
    readonly content: readonly TextBlock[]
  }
  | { readonly kind: 'remove' }
  | { readonly kind: 'steer' }

/** One Session list entry. */
export interface SessionSummary {
  /** Whether this Session currently owns a live Agent. */
  readonly agentAvailable: boolean
  /** Current for attached Sessions; otherwise the persistence format status when reported. */
  readonly formatStatus?: 'current' | 'migration-required'
  readonly sessionId: SessionId
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly parentSessionId?: SessionId
  readonly origin?: 'subagent'
  readonly cwd?: string
  readonly projections?: SessionProjectionHints
}

/** One session-content search result. */
export interface SessionSearchItem {
  readonly sessionId: SessionId
  readonly snippet: string
}

/** Maximum number of Sessions returned by one search. */
export const SESSION_SEARCH_RESULT_LIMIT = 20

/** Maximum search snippet length in Unicode code points. */
export const SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS = 240

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'session/provider-credentials-unavailable': Record<string, never>
    'session/provider-models-unavailable': { readonly provider: string }
    'session/model-unavailable': { readonly provider: string; readonly model: string }
    'session/conflict': {
      readonly sessionId: SessionId
      readonly requestedCwd: string
      readonly existingCwd?: string
    }
    'session/projections-unavailable': Record<string, never>
    'session/writer-held': { readonly sessionId: SessionId }
    'session/agent-busy': { readonly reason: string }
    'session/invalid-time-zone': { readonly value: string }
    'session/workspace-attach-failed': { readonly sessionId: SessionId; readonly workspaceId: string }
    'agent-preset/conflict': {
      readonly sessionId: SessionId
      readonly requestedPreset: string
    }
    'session/attachment-invalid': { readonly reason: string }
    'session/queue-item-not-found': { readonly itemId: MessageId }
    'session/steer-unavailable': { readonly itemId: MessageId }
    'session/title-invalid': { readonly sessionId: SessionId }
    'session/fork-unavailable': { readonly sessionId: SessionId }
    'session/migration-required': { readonly sessionId: SessionId }
    'subagent/not-found': {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
    }
    'subagent/catalog-diagnostic': {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
      readonly reason: 'corrupt' | 'unsupported' | 'unavailable'
    }
  }
}

/** Session-addressed request for the human-invocable skill catalog. */
export interface SkillListRequest {
  readonly sessionId: SessionId
}

/** One skill available to the Session's human-facing composer. */
export interface SkillEntry {
  /** Absolute SKILL.md path when supplied by a filesystem provider. */
  readonly path?: string
  /** Kebab-case identifier referenced as `/name`. */
  readonly name: string
  /** Short routing description. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Whether the same skill is also advertised to the model. */
  readonly modelInvocable: boolean
}

/** Human-invocable skills visible through one Session's composition. */
export interface SkillListValue {
  readonly skills: readonly SkillEntry[]
}

/** Session list request. */
export interface SessionListRequest {
  readonly cursor?: string
}

/** Session list response value. */
export interface SessionListValue {
  readonly items: readonly SessionSummary[]
}

/** Session search request. */
export interface SessionSearchRequest {
  readonly query: string
}

/** Session search response value. */
export interface SessionSearchValue {
  readonly items: readonly SessionSearchItem[]
  readonly hasMore: boolean
}

/** Request for a Session for a new conversation. */
export interface SessionCreateRequest {
  /** Workspace the Session joins; exclusive with `cwd`. */
  readonly workspaceId?: WorkspaceId
  /** Open the Workspace's permanent project conversation. Requires `workspaceId`; rejects a caller-chosen Session id or preset. */
  readonly projectConversation?: true
  /** Directory the Session owns when no Workspace is named. */
  readonly cwd?: string
  /** Blank Session to reuse while it is reusable, or the identity of a new Session when none is stored under it. */
  readonly sessionId?: SessionId
  /** Preset the Session runs, replacing a reused Session's recorded preset; the configured default when omitted. */
  readonly agentPreset?: string
}

/** Session creation response value. */
export interface SessionCreateValue {
  /** The created or reused Session, which may differ from the requested `sessionId`. */
  readonly sessionId: SessionId
  /** Preset the Session runs, when the deployment composes a preset roster. */
  readonly agentPreset?: string
}

/** Session model-selection request. */
export interface SessionSelectModelRequest extends ModelSelection {
  readonly sessionId: SessionId
}

/** Accepted model selection after Host resolution. */
export interface SessionSelectModelValue {
  readonly selected: ModelSelection
}

/** Session rename request. */
export interface SessionRenameRequest {
  readonly sessionId: SessionId
  readonly title: string
}

/** Normalized title and the durable event position that committed it. */
export interface SessionRenameValue {
  readonly title: string
  readonly seq: number
}

/** Session fork request. */
export interface SessionForkRequest {
  readonly sessionId: SessionId
  /** Exact inclusive source event seq; omission selects the latest completed-turn prefix. */
  readonly atSeq?: number
  /** False asks the Host to check for required migration before forking. Defaults to true. */
  readonly allowMigration?: boolean
}

/** Identity of a newly forked Session. */
export interface SessionForkValue {
  readonly sessionId: SessionId
}

/** Session prompt request. */
export interface SessionPromptRequest {
  /** Client-minted identity persisted on the exact accepted user message. */
  readonly requestId: SessionRequestId
  readonly sessionId: SessionId
  readonly mode: 'queue' | 'steer'
  /** At least one non-whitespace text part or attachment. */
  readonly content: readonly PromptContentPart[]
  readonly clientTimeZone?: string
}

/** Local owner action; a judgment never changes permissions. */
export interface RouterActionRequest {
  readonly workspaceId: WorkspaceId
  readonly taskId: ProjectTaskId
  readonly action: 'answer' | 'defer' | 'cancel' | 'revoke' | 'pause' | 'resume' | 'append'
  readonly value?: string
}

/** Receipt after one prompt enters the target Agent inbox. */
export interface SessionPromptValue {
  readonly routed?: { readonly kind: 'room' | 'task' | 'duplicate'; readonly workspaceId: WorkspaceId }
  readonly accepted: true
}

/** Durable image read request. */
export interface SessionAttachmentRequest {
  readonly sessionId: SessionId
  readonly attachmentId: AttachmentIdType
}

/** Durable image read response value. */
export interface SessionAttachmentValue {
  readonly attachment: ImageAttachmentRef
  readonly data: string
}

/** Pending queue mutation request. */
export interface SessionUpdateQueueRequest {
  readonly sessionId: SessionId
  readonly itemId: MessageId
  readonly action: QueueAction
}

/** Receipt after one pending queue mutation commits. */
export interface SessionUpdateQueueValue {
  readonly accepted: true
}

/** Active-turn cancellation request. */
export interface SessionCancelRequest {
  readonly sessionId: SessionId
}

/** Receipt after cancellation is admitted to the live Agent. */
export interface SessionCancelValue {
  readonly accepted: true
}

/** Request to open one path prepared by a Session-aware caller on the Host desktop. */
export interface SessionOpenWorkspacePathRequest {
  /** File-manager navigation when requested; omission uses the default application. */
  readonly action?: 'reveal'
  /** Registered application identifier; ignored for reveal. Omission preserves the operating system default. */
  readonly application?: string
  /** Path after best-effort Session workspace resolution, in Host filesystem syntax. */
  readonly path: string
}

/** Confirmation that the Host handed a workspace path to its native opener. */
export interface SessionOpenWorkspacePathValue {
  readonly opened: true
}

/** Client-minted prompt identity used to reconcile optimistic and durable messages. */
export type SessionRequestId = Branded<'session-request-id'>

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Single note promoted by the local owner. It carries no execution authority. */
    'project-side-note': {
      kind: 'project-side-note'
      version: string
      threadId: SideThreadId
      seq: number
      confirmedBy: 'local-owner'
    }
    /**
     * Browser prompt correlation, optional Host-validated time zone, and the
     * caller that submitted the prompt. `principal` is written only for a
     * caller other than the owner, so an absent `principal` means the owner.
     */
    'user-rpc': { kind: 'user'; rpcId: SessionRequestId; clientTimeZone?: string; principal?: Principal }
  }
}

/** Durable identity selecting an ordinary Session or one direct subagent child. */
export type SessionAddress =
  | { readonly kind: 'session'; readonly sessionId: SessionId }
  | {
    readonly kind: 'subagent'
    readonly parentSessionId: SessionId
    readonly childSessionId: SessionId
    readonly mode: 'one-shot' | 'continuable' | 'unknown'
  }

/** One non-activating Session projection read. */
export interface SessionProjectionsRequest {
  readonly sessionId: SessionId
}

/** Exact projections carry their event cut; required migration returns sequence-free cache hints. Null means absent. */
export type SessionProjectionsValue =
  | (SessionProjectionBaseline & { readonly kind: 'sequenced' })
  | { readonly kind: 'migration-required'; readonly values: SessionProjectionValues }
  | null

/** One raw Session event in the Remote journal. */
export interface SessionEventEntry {
  readonly type: 'event'
  readonly event: SessionWireEvent
}

/** Current logical Session metadata carried on the browser wire. */
export interface SessionWireHeader {
  readonly version: number
  readonly id: SessionId
  readonly createdAt: number
  readonly cwd?: string
  readonly parentSession?: SessionId
  /** Whether the Session contains a fork-inherited prefix. */
  readonly isSeeded: boolean
  readonly origin?: 'subagent'
  readonly delegationDepth?: number
  readonly agentPreset?: string
}

/** Browser wire surface operation; replacement endpoints are earlier event seqs in surface order. */
export type SessionWireSurfaceOp =
  | 'append'
  | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number }

/** One history-page record with compact Assistant streams embedded inside events. */
export type SessionHistoryRecord = SessionEventEntry

/**
 * Exact Session event envelope accepted by the Client journal adapter.
 * Surface events require surfaceOp; only non-Assistant surface events may cite earlier sources.
 * Durable readers own recognition of merge-extensible event names.
 */
export interface SessionWireEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: JsonValue
  readonly ignorable?: true
  /** Earlier sources on current surface events; opaque JSON on unknown ignorable events. */
  readonly sourceEventSeqs?: JsonValue
  /** Canonical placement on current surface events; opaque JSON on unknown ignorable events. */
  readonly surfaceOp?: JsonValue
}

/** One message-aligned backwards-history request. */
export interface SessionPageRequest {
  readonly address: SessionAddress
  /** Inclusive log cut obtained from the corresponding follow opening frame. */
  readonly throughSeq: number
  readonly beforeSeq?: number
  readonly maxMessages?: number
  /** Stop at a Turn start after both minima, unless maxMessages or history exhaustion wins. */
  readonly turnWindow?: {
    /** Minimum append-origin user/assistant messages; must not exceed maxMessages. */
    readonly minMessages: number
    /** Minimum Turn starts crossed, including the partial Turn at beforeSeq. */
    readonly minTurns: number
  }
}

/** One live event request for a durable Session address. */
export interface SessionFollowRequest extends Pick<SessionPageRequest, 'maxMessages' | 'turnWindow'> {
  readonly address: SessionAddress
  /** Include process-local assistant presentation frames for the Web client. */
  readonly assistantStream?: true
}

/** One active assistant attempt in a reconnect opening snapshot. */
export interface SessionAssistantStreamAttempt {
  readonly attemptId: LlmAttemptId
  /** Last durable Session seq observed when this attempt started. */
  readonly startedAfterSeq: SessionSeqCursor
  readonly turn: number
  readonly step: number
  /** Dense position expected for the next live chunk frame. */
  readonly nextIndex: number
  /** Compact detached stream accumulated at this opening revision. */
  readonly stream: readonly JsonValue[]
}

/** Complete process-local assistant state at one follow opening. */
export interface SessionAssistantStreamBaseline {
  readonly revision: number
  readonly activeAttempt?: SessionAssistantStreamAttempt
}

/** Browser wire form of one process-local assistant frame. */
export type SessionAssistantStreamFrame =
  | {
    readonly type: 'start'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    readonly startedAfterSeq: SessionSeqCursor
    readonly turn: number
    readonly step: number
  }
  | {
    readonly type: 'chunk'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    readonly index: number
    readonly time: number
    readonly chunk: JsonValue
  }
  | {
    readonly type: 'end'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    /** Number of chunk frames represented by this terminal marker. */
    readonly index: number
    readonly outcome:
      | {
        readonly kind: 'committed'
        readonly eventType: 'assistant/message' | 'assistant/attempt'
        readonly seq: number
      }
      | { readonly kind: 'abandoned' }
  }

/** One contiguous backwards page of a Session log. */
export interface SessionPage {
  readonly records: readonly SessionHistoryRecord[]
  readonly hasMore: boolean
}

/** Complete opening window followed by ordered durable events and opted-in assistant frames. */
export type SessionFollowFrame =
  | {
    readonly type: 'snapshot'
    readonly header: SessionWireHeader
    readonly cursor: number
    readonly records: readonly SessionHistoryRecord[]
    readonly hasMore: boolean
    readonly projections: SessionProjectionBaseline
    readonly assistantStream?: SessionAssistantStreamBaseline
  }
  | SessionEventEntry
  | { readonly type: 'assistant-stream'; readonly frame: SessionAssistantStreamFrame }

/** Complete live control baseline emitted once per control stream generation. */
export interface SessionControlBaseline {
  readonly projections: Readonly<Record<SessionId, SessionProjectionBaseline>>
}

/** One finished projection value and its durable watermark. */
export interface SessionProjectionUpdate {
  readonly sessionId: SessionId
  readonly key: string
  readonly value: JsonValue
  readonly seq: number
}

/** Host-wide live state stream. Each generation starts with exactly one baseline. */
export type SessionControlFrame =
  | { readonly type: 'baseline'; readonly value: SessionControlBaseline }
  | ({ readonly type: 'projection' } & SessionProjectionUpdate)

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A Session became visible or its Agent was created or disposed.
     * Consumers upsert the summary and replace its current running and availability state.
     * @mode emit
     * @param summary - current list row for the Session.
     */
    'api-session/added'(summary: SessionSummary): void
    /**
     * A Session left the live Host registry.
     * @mode emit
     * @param sessionId - removed Session identity.
     */
    'api-session/removed'(sessionId: SessionId): void
    /**
     * One Agent changed running state.
     * @mode emit
     * @param sessionId - Agent and Session identity.
     * @param running - whether the Agent is running.
     */
    'api-session/status'(sessionId: SessionId, running: boolean): void
    /**
     * One user-authored durable message advanced Session list activity.
     * @mode emit
     * @param sessionId - addressed Session identity.
     * @param updatedAt - durable message time used for list ordering.
     */
    'api-session/activity'(sessionId: SessionId, updatedAt: number): void
    /**
     * One Agent failed outside a durable turn position.
     * @mode emit
     * @param sessionId - Agent and Session identity.
     * @param message - user-safe failure chain.
     */
    'api-session/error'(sessionId: SessionId, message: string): void
  }
}

/** JSON-compatible projection value accepted by list consumers. */
export type SessionProjectionValue = JsonValue

/** Application metadata returned by the serving desktop for one file. */
export type SessionWorkspacePathApplication = NativeFileApplication
