/** Host Workspace Remote owner: explicit commands and reconnect-safe state. */

import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WorkspaceCommands } from './commands.ts'
import { DirectoryPickerController } from './directory-picker.ts'
import { WorkspaceFeed, workspaceView } from './feed.ts'
import { defaultWorkspaceDirectory, validateDocumentsDirectory } from './default-directory.ts'
import type {
  WorkspaceArchiveSessionRequest,
  WorkspaceArchiveValue,
  WorkspaceBaseline,
  WorkspaceView,
  WorkspaceCreateRequest,
  WorkspaceCreateValue,
  WorkspaceDeleteRequest,
  WorkspaceDeleteValue,
  WorkspaceFollowFrame,
  ProjectTeamCommandResult,
  WorkspaceTeamCommandRequest,
  WorkspaceId,
  WorkspaceInsertBeforeRequest,
  WorkspaceInsertSessionBeforeRequest,
  WorkspaceOrderValue,
  WorkspacePinSessionRequest,
  WorkspacePinValue,
  WorkspaceProjectGraph,
  WorkspaceRenameRequest,
  WorkspaceUnarchiveSessionRequest,
  WorkspaceUnpinSessionRequest,
  WorkspaceValue,
} from './types.ts'

export type * from './types.ts'
export { DirectoryPickerController } from './directory-picker.ts'

/** First-use directory policy for the Host account. */
export interface Config {
  /** Override the system Documents directory with a fully qualified path. */
  documentsDirectory?: string
  /** Maximum duration of the operating system's Documents lookup. */
  documentsLookupTimeoutMs?: number
}

/** Directory policy after schema defaults have been applied. */
type ResolvedConfig = Config & { documentsLookupTimeoutMs: number }

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Workspace business API and Remote namespace owner. */
    workspaceController: WorkspaceController
  }
}

/** Host service backing the generated `ctx.remote.workspace` namespace. */
export class WorkspaceController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'workspaceRegistry']

  static Config: z<Config, ResolvedConfig> = z.object({
    documentsDirectory: z.string(),
    documentsLookupTimeoutMs: z.natural().min(1).default(10_000),
  })

  private readonly config: ResolvedConfig
  private readonly commands: WorkspaceCommands
  private readonly feed: WorkspaceFeed

  /**
   * @param ctx - Host context containing the Workspace registry.
   * @param config - first-use directory policy.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'workspaceController', { namespace: 'workspace' })
    ctx.typert.resources.register('workspace', { field: 'workspaceId' })
    this.config = WorkspaceController.Config(config)
    if (this.config.documentsDirectory !== undefined) validateDocumentsDirectory(this.config.documentsDirectory)
    this.commands = new WorkspaceCommands(ctx)
    this.feed = new WorkspaceFeed(ctx)
    // This package is the Loader entry for both Remote owners it hosts: the
    // directory-picking seam is abstract and never an entry itself. The child
    // stays pending until a picking backend is composed, so a host without one
    // registers no picking namespace instead of answering an unservable verb.
    ctx.plugin(DirectoryPickerController)
  }

  /**
   * Create or idempotently resolve one Workspace over an existing directory.
   * @param request - directory path to register.
   * @returns the Workspace and whether this call created it.
   */
  @Remote('create')
  create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue> {
    return this.commands.create(request)
  }

  /**
   * Read the current project graph without opening or changing a conversation.
   * @param workspaceId - workspace whose graph belongs to the local owner.
   * @param signal - caller lifetime.
   * @returns current plan, task states, run and artifact metadata, and evidence references.
   */
  @Remote('projectGraph')
  projectGraph(workspaceId: WorkspaceId, signal: AbortSignal): WorkspaceProjectGraph {
    signal.throwIfAborted()
    if (principalOf(this.ctx.invocation) !== undefined || this.ctx.workspaceRegistry.get(workspaceId) === undefined) {
      throw new RemoteError('workspace/not-found', 'Project workspace is unavailable', { workspaceId })
    }
    const projects = this.ctx.workspaceRegistry.projects
    const { plan, decisions } = projects.context(workspaceId)
    const state = projects.readProject(workspaceId)
    const recovery = projects.recoverySummary(workspaceId)
    const transfer = projects.pendingHistory(workspaceId)
    const reports = projects.reportReviews(workspaceId)
    const declined = state && projects.planBlock(workspaceId, state.sessionId) === 'plan-review.declined'
    const tasks = state?.tasks ?? []
    const reviews = state?.reviews.toReversed().map(review => ({
      id: review.id, taskId: review.taskId, round: review.round, reviewLevel: review.reviewLevel,
      state: review.state, verdict: review.verdict, baseCommit: review.baseCommit, diffHash: review.diffHash,
      rulesVersion: review.rulesVersion, rejectedCount: review.candidates.filter(item => item.verification === 'rejected').length,
      ...(review.inspected === undefined ? {} : { inspected: review.inspected }),
      ...(review.resolution ? { resolution: review.resolution.answer } : {}),
      files: review.files, reviewerCount: review.reviewers.filter(item => item.role === 'reviewer').length,
      verifierCount: review.reviewers.filter(item => item.role === 'verifier').length, findings: review.findings,
      elapsedMs: review.elapsedMs, usage: review.usage, createdAt: review.createdAt,
    }))
    const latestReview = new Map<string, NonNullable<typeof reviews>[number]>()
    for (const review of reviews ?? []) if (!latestReview.has(review.taskId)) latestReview.set(review.taskId, review)
    const byStep = new Map(tasks.filter(task => task.plan?.revision === plan?.revision && task.plan !== undefined)
      .map(task => [task.plan?.step, task]))
    const taskFields = (task: typeof tasks[number]) => {
      const latest = latestReview.get(task.id)
      const review = latest && task.status !== 'done' && state?.reviews.findLast(item => item.taskId === task.id)?.scopeHash
        !== projects.reviewScope(workspaceId, task.id)?.scopeHash ? { ...latest, stale: true } : latest
      return {
        id: task.id, status: task.status, ...(task.runId === undefined ? {} : { runId: task.runId }),
        ...(task.routing ? { routing: task.routing } : {}),
        criteria: task.acceptance, blockedBy: task.blockedBy, updatedAt: task.updatedAt,
        ...(task.role === undefined ? {} : { role: task.role }),
        ...(task.missing === undefined ? {} : { missing: task.missing }),
        ...(review === undefined ? {} : { review }),
        evidenceCount: task.evidence.length,
        evidenceItems: task.evidence.filter(item => item.sessionId === state?.sessionId).map(({ seq, tool }) => ({ seq, tool })),
      }
    }
    const steps = (plan?.steps ?? []).map(({ title, acceptance, evidence }, index) => {
      const task = byStep.get(index)
      return {
        title, acceptance, ...(task === undefined ? {} : taskFields(task)),
        ...(evidence === undefined ? {} : { evidence: { seq: evidence.seq, tool: evidence.tool } }),
      }
    })
    const standalone = tasks.filter(task => task.plan === undefined || plan === undefined).map((task) => {
      const evidence = task.evidence.findLast(item => item.sessionId === state?.sessionId)
      return {
        title: task.title, acceptance: task.acceptance.join('\n'), ...taskFields(task),
        ...(evidence === undefined ? {} : { evidence: { seq: evidence.seq, tool: evidence.tool } }),
      }
    })
    const tasksByRun = new Map(state?.runs.map(run => [run.id, run.taskId]))
    const standaloneGoal = tasks.length === 0 ? undefined : state?.goals.findLast(goal => goal.status === 'active')?.description
    return {
      ...(plan === undefined ? standaloneGoal === undefined ? {} : { goal: standaloneGoal }
        : { revision: plan.revision, goal: plan.goal, sourceSeq: plan.fromSeq }),
      ...(declined ? { planDeclined: true } : {}),
      ...(transfer && { historyReview: { action: transfer.action, at: transfer.at } }),
      constraints: plan?.constraints ?? [],
      tasks: [...steps, ...standalone],
      ...(state && this.ctx.get('projectTeamIdentity')
        ? { room: projects.roomView(workspaceId) } : {}),
      ...(state === undefined || tasks.length === 0 ? {} : {
        runs: state.runs.filter(run => !run.review).map(({
          id, taskId, status, executor, startedAt, endedAt, reason, artifactIds, steps: count,
        }) => ({
          ...(count === undefined ? {} : { steps: count }),
          id, taskId, status, executor, startedAt, ...(endedAt === undefined ? {} : { endedAt }),
          ...(reason === undefined ? {} : { reason }),
          ...(artifactIds === undefined ? {} : { artifactIds }),
        })),
        artifacts: state.artifacts.map(({ id, runId, path, version, sha256, bytes, status }) => {
          const taskId = tasksByRun.get(runId)
          return { id, runId, path, version, sha256, status, ...reports.get(id), ...(bytes === undefined ? {} : { bytes }),
            ...(taskId === undefined ? {} : { taskId }) }
        }),
        reviews: reviews ?? [],
      }),
      decisions: decisions.flatMap(({ key, value, sourceSeq }) => value === null ? [] : [{ key, value, sourceSeq }]),
      pending: (state?.operations ?? []).flatMap(({ id, tool, state, startedAt, target, reason }) =>
        state === 'pending' || state === 'executing' || state === 'unknown' ? [{
          id, tool, ...(startedAt === undefined ? {} : { startedAt }),
          ...(target === undefined ? {} : { target }), ...(reason === undefined ? {} : { reason }),
        }] : []),
      ...(recovery === undefined ? {} : { recovery }),
    }
  }

  /**
   * Execute a collaboration command in the project's owner scope.
   * @param request - Project identity and requested team action.
   * @param signal - Caller lifetime before command admission.
   * @returns The committed result or an expected rejection.
   */
  @Remote('teamCommand')
  async teamCommand(request: WorkspaceTeamCommandRequest, signal: AbortSignal): Promise<ProjectTeamCommandResult> {
    signal.throwIfAborted()
    const { workspaceId, command } = request
    const projects = this.ctx.workspaceRegistry.projects
    const project = projects.readProject(workspaceId)
    const principal = principalOf(this.ctx.invocation)
    if (project === undefined) {
      return { kind: 'rejected', reason: principal === undefined ? 'project-unavailable' : 'owner-required' }
    }
    const leadId = project.sessionId
    const identity = this.ctx.get('projectTeamIdentity')
    const lookup = identity === undefined ? undefined : this.ctx.typert.lookups.get('agent')
    const deny = async (reason: string): Promise<ProjectTeamCommandResult> => {
      await projects.recordDenial(workspaceId, {
        commandId: randomUUID(), correlationId: leadId, actor: principal?.kind ?? 'local-owner',
      }, command.kind, reason)
      return { kind: 'rejected', reason }
    }
    if (principal !== undefined) return await deny('owner-required')
    if (identity === undefined || lookup === undefined) return await deny('workbench-unavailable')
    if (command.kind === 'review-peer' || command.kind === 'forward-peer' || command.kind === 'register-peer'
      || command.kind === 'message-peer' || command.kind === 'disconnect-peer') {
      const registry = this.ctx.workspaceRegistry
      const workspace = registry.get(workspaceId)
      if (!workspace) return await deny('project-unavailable')
      return await registry.peers.execute(workspaceId, workspace.path, command, signal)
    }
    await lookup.resolve(leadId)
    signal.throwIfAborted()
    if (this.ctx.get('projectTeamIdentity') !== identity) return await deny('workbench-unavailable')
    return await identity.executeOwnerCommand(leadId, command, signal)
  }

  /**
   * Initialize or reuse the default Workspace during first-use startup. The
   * directory name is fixed, so the Host never renames or relocates an
   * existing default; its initial title is that same name, which browser
   * consumers label in the reader's language.
   * @param signal - caller lifetime; cancels native directory lookup.
   * @returns the durable Workspace, or undefined when first-use initialization is ineligible; creates no Session or message.
   */
  @Remote('initializeDefault')
  async initializeDefault(signal: AbortSignal): Promise<WorkspaceValue | undefined> {
    const workspace = await this.ctx.workspaceRegistry.initializeDefault(async () => {
      const timeout = AbortSignal.timeout(this.config.documentsLookupTimeoutMs)
      return await defaultWorkspaceDirectory(
        this.config.documentsDirectory, AbortSignal.any([signal, timeout]),
      )
    })
    return workspace === undefined ? undefined : { workspace: workspaceView(workspace) }
  }

  /**
   * Rename one Workspace to a unique non-blank title.
   * @param request - Workspace identity and proposed title.
   * @returns the updated Workspace projection.
   */
  @Remote('rename')
  rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue> {
    return this.commands.rename(request)
  }

  /**
   * Remove one Workspace registration while retaining files and Sessions.
   * @param request - Workspace identity to remove.
   * @returns deletion confirmation.
   */
  @Remote('delete')
  delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue> {
    return this.commands.delete(request)
  }

  /**
   * Move one Workspace within the registry display order.
   * @param request - moved Workspace and optional anchor.
   * @returns the complete resulting Workspace order.
   */
  @Remote('insertBefore')
  insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue> {
    return this.commands.insertBefore(request)
  }

  /**
   * Move one accounted Session within a Workspace.
   * @param request - Workspace, Session, and optional anchor identities.
   * @returns the updated Workspace projection.
   */
  @Remote('insertSessionBefore')
  insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue> {
    return this.commands.insertSessionBefore(request)
  }

  /**
   * Hide one known Session from Workspace grouping surfaces.
   * @param request - Session identity to archive.
   * @returns the complete resulting archive set.
   */
  @Remote('archiveSession')
  archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    return this.commands.archiveSession(request)
  }

  /**
   * Restore one archived Session to Workspace grouping surfaces.
   * @param request - Session identity to unarchive.
   * @returns the complete resulting archive set.
   */
  @Remote('unarchiveSession')
  unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    return this.commands.unarchiveSession(request)
  }

  /**
   * Surface one known unarchived Session ahead of unpinned Sessions.
   * @param request - Session identity to pin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  @Remote('pinSession')
  pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue> {
    return this.commands.pinSession(request)
  }

  /**
   * Remove one Session's pin without changing its saved Session order.
   * @param request - Session identity to unpin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  @Remote('unpinSession')
  unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue> {
    return this.commands.unpinSession(request)
  }

  /**
   * Stream a complete Workspace baseline followed by ordered increments. A
   * non-owner receives only the Workspaces and Sessions `allows()` admits.
   * When a delivered Workspace is no longer admitted at its next change or
   * the next order change, the stream sends a `replace` frame with the
   * complete filtered state instead of a `remove`, because a Client never
   * resurrects a removed Workspace; a `remove` frame reports a deletion and
   * reaches only a Client that received that Workspace.
   * @param signal - generation cancellation.
   * @returns baseline followed by ordered Workspace increments.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame> {
    const access = this.ctx.remoteAccess
    const visible = (workspaceId: WorkspaceId): boolean => access.allows({ kind: 'workspace', id: workspaceId })
    const sessions = (sessionIds: readonly SessionId[]): SessionId[] =>
      sessionIds.filter(sessionId => access.allows({ kind: 'session', id: sessionId }))
    const workspace = (item: WorkspaceView): WorkspaceView => {
      const sessionIds = sessions(item.sessionIds)
      const projects = this.ctx.workspaceRegistry.projects
      const primary = projects.side.enabled && principalOf(this.ctx.invocation) === undefined
        ? projects.readProject(item.workspaceId)?.sessionId : undefined
      return { ...item, sessionIds, ...(primary && sessionIds.includes(primary) ? { sideQuestionSessionId: primary } : {}) }
    }
    /** Workspaces this generation has delivered and not yet removed. */
    const delivered = new Set<WorkspaceId>()
    /** The admitted part of `value`; it becomes the delivered set. */
    const filtered = (value: WorkspaceBaseline): WorkspaceBaseline => {
      const items = value.items.filter(item => visible(item.workspaceId))
      delivered.clear()
      for (const item of items) delivered.add(item.workspaceId)
      return {
        items: items.map(workspace),
        archivedSessionIds: sessions(value.archivedSessionIds),
        pinnedSessionIds: sessions(value.pinnedSessionIds),
      }
    }
    for await (const frame of this.feed.follow(signal)) {
      switch (frame.type) {
        case 'baseline':
          yield { type: 'baseline', value: filtered(frame.value) }
          break
        case 'upsert': {
          const workspaceId = frame.workspace.workspaceId
          if (visible(workspaceId)) {
            delivered.add(workspaceId)
            yield { type: 'upsert', workspace: workspace(frame.workspace) }
          } else if (delivered.has(workspaceId)) {
            yield { type: 'replace', value: filtered(this.feed.baseline()) }
          }
          break
        }
        case 'remove':
          if (delivered.delete(frame.workspaceId)) yield frame
          break
        case 'order':
          if (frame.workspaceIds.some(workspaceId => delivered.has(workspaceId) && !visible(workspaceId))) {
            yield { type: 'replace', value: filtered(this.feed.baseline()) }
          } else {
            yield { type: 'order', workspaceIds: frame.workspaceIds.filter(visible) }
          }
          break
        case 'archived':
          yield { type: 'archived', archivedSessionIds: sessions(frame.archivedSessionIds) }
          break
        case 'pinned':
          yield { type: 'pinned', pinnedSessionIds: sessions(frame.pinnedSessionIds) }
          break
        /* v8 ignore next -- closed follow-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

/* v8 ignore next 3 -- closed-union backstop. */
function assertNever(value: never): never {
  throw new Error(`unreachable Workspace follow frame: ${JSON.stringify(value)}`)
}

export default WorkspaceController
