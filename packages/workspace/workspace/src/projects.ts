/** Persistent project data associated with a Workspace and its primary conversation. */

import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { ProjectArtifactId, ProjectGoalId, ProjectReviewId, ProjectRunId, ProjectTaskId, ProjectTeamPermission, ProjectRoomView, WorkspaceId, WorkspaceProjectRecovery } from './types.ts'

import {
  ARTIFACT_EDGES, REVIEW_LEVEL_LENSES, RUN_EDGES, TASK_EDGES, ProjectCommandError, artifact as artifactSchema, auditEntry,
  codeReview as codeReviewSchema, codeReviewVerdict, decision, draftPlan, evidence, invalidDependencies, isActiveRun, operation,
  project, projectArchive, projectModelEvent, roomAction, routing, run as runSchema, sessionId as sessionIdSchema,
  sourceEvidence, task as taskSchema, text,
} from './project-model.ts'
import type {
  ProjectArchive, ProjectArtifact, ProjectArtifactInput, ProjectAudit, ProjectCommand,
  ProjectCodeReview, ProjectCodeReviewInput, ProjectEvidence, ProjectGoal, ProjectPlan, ProjectPosition, ProjectRecord,
  ProjectRouting, ProjectRun,
  ProjectRunOutcome, ProjectTask, ProjectTaskInput, ProjectTaskTransition, ProjectToolReference,
  ReviewLevel,
} from './project-model.ts'

import { ProjectSideThreads, sidePolicy, sideRows } from './project-side.ts'
import { roomView } from './project-room.ts'
import {
  artifactSources, decodeHistory, encodeHistory, validateArchive, type ProjectHistory, type ProjectHistoryLimits, type ProjectHistorySource,
} from './project-history.ts'

/** Project tool execution record. A pending operation can have applied an effect. */
export type ProjectOperation = z.infer<typeof operation>

/** Validates project plan input submitted by the conversation tool. */
export const projectPlanInput = draftPlan

/** Validates explicit user decisions or revocations entered in a project conversation. */
export const projectDecisionInput = decision.pick({ key: true, value: true })

const deletionEntry = auditEntry.extend({ hiddenSessionIds: z.array(sessionIdSchema).optional() })
type DeletionEntry = z.infer<typeof deletionEntry>

// Old v1 readers require top-level sessionId and createdAt. A wrapped record must fail closed there.
const localProject = z.strictObject({
  format: z.literal('pcs.project-local'),
  version: z.literal(1),
  live: project,
  importedHistory: z.strictObject({
    destination: z.string().min(1), owner: sessionIdSchema, sha256: z.string().regex(/^[0-9a-f]{64}$/u), text: z.string().min(1),
  }).optional(),
  memoryPaused: z.literal(true).optional(),
}).refine(row => row.memoryPaused || row.importedHistory !== undefined)
const storedProject = z.union([
  localProject,
  project.extend({ format: z.never().optional(), importedHistory: z.never().optional(), memoryPaused: z.never().optional() }),
])
type StoredProject = z.infer<typeof storedProject>

function liveProject(row: StoredProject): ProjectRecord {
  return 'live' in row ? row.live : row
}

const domainSpec = defineDomain({
  name: 'project',
  version: 1,
  tables: {
    projects: domainTable<WorkspaceId, StoredProject>(storedProject),
    deletions: domainTable<WorkspaceId, DeletionEntry>(deletionEntry),
    side: domainTable<WorkspaceId, z.infer<typeof sideRows>>(sideRows),
  },
})

/** Version used by both local project layouts. */
export const projectUnitVersion = domainSpec.version

type ProjectPreview =
  | { deleted: true }
  | { deleted: false; owner: SessionId; paused: boolean; imported: boolean; artifacts: number; audit: number; needsSession: boolean }

/**
 * Check a closed project row against the current reader without opening a writable registry.
 * @param id - The workspace key in the storage unit.
 * @param table - The original record table.
 * @param value - Decoded storage data.
 * @param maxBytes - Offline parser ceiling for the document and embedded text.
 * @returns Owner and inventory counts, or a deletion marker without its original content.
 */
export function previewProjectRecord(id: WorkspaceId, table: string, value: unknown, maxBytes: number): ProjectPreview {
  if (table === 'deletions') {
    const row = deletionEntry.parse(value)
    if (row.action !== 'project.deleted' || row.target !== id) throw new ProjectCommandError('project', 'inspect', 'invalid-deletion')
    return { deleted: true as const }
  }
  if (table !== 'projects') throw new ProjectCommandError('project', 'inspect', 'invalid-table')
  const row = storedProject.parse(value)
  const { operations, ...current } = liveProject(row)
  validateArchive({ ...current, projectId: id, version: 1, brief: { name: '', constraints: [] } })
  const attempts = new Set(current.runs.map(run => run.id))
  if (!current.sessionId || operations.some(item => item.runId && !attempts.has(item.runId))) {
    throw new ProjectCommandError('project', 'inspect', 'invalid-reference')
  }
  const history = 'live' in row ? row.importedHistory : undefined
  if (history && (history.destination !== id || history.owner !== current.sessionId
    || decodeHistory(history.text, { maxBytes, maxTextBytes: maxBytes }).sha256 !== history.sha256)) {
    throw new ProjectCommandError('project', 'inspect', 'invalid-history')
  }
  return {
    deleted: false as const, owner: current.sessionId, paused: 'live' in row && row.memoryPaused === true,
    imported: Boolean(history), artifacts: current.artifacts.length, audit: current.audit.length,
    needsSession: current.plans.some(item => item.sourceSessionId === undefined)
      || current.decisions.some(item => item.sourceSessionId === undefined)
      || current.artifacts.some(item => item.sessionId === current.sessionId) || operations.some(item => item.resultRef !== undefined),
  }
}

function currentPlanOf(record: ProjectRecord | undefined): ProjectPlan | undefined {
  return record?.plans.findLast(item => item.sourceSessionId === undefined || item.sourceSessionId === record.sessionId)
}

type Draft = z.infer<typeof draftPlan>
type ReviewOutcome = 'approved' | 'declined' | 'cancelled'
type Review = { key: string; revision: number; expiresAt: number; signal: AbortSignal }

function lastReview(record: ProjectRecord) {
  return record.audit.findLast(row => row.action.startsWith('plan-review.') && row.sessionId === record.sessionId)
}

function hasActivePlanRun(record: ProjectRecord): boolean {
  return record.runs.some(run => isActiveRun(run.status) && requireTask(record, run.taskId, 'revise').plan !== undefined)
}

function planKey(id: WorkspaceId, revision: number, seq: number, draft: Draft): string {
  return createHash('sha256').update(JSON.stringify([id, revision, seq, draftPlan.parse(draft)])).digest('hex')
}

// A promotion snapshot can arrive after a live event. Session sequence, not arrival time, orders mode changes.
function latestPlanMode(record: ProjectRecord): { seq: number; active: boolean } | undefined {
  let latest: { seq: number; active: boolean } | undefined
  const prefix = record.sessionId + ':'
  for (const row of record.audit) {
    if (row.action !== 'plan.mode' || row.sessionId !== record.sessionId || row.actor !== 'host'
      || !row.commandId.startsWith(prefix)) continue
    const seq = Number(row.commandId.slice(prefix.length))
    if (Number.isSafeInteger(seq) && seq > (latest?.seq ?? -1)) latest = { seq, active: row.to === 'active' }
  }
  return latest
}

function reviewBlock(id: WorkspaceId, record: ProjectRecord, now: number, task?: ProjectTask): string | undefined {
  const plan = currentPlanOf(record)
  if (latestPlanMode(record)?.active) return 'plan-mode-active'
  const parent = task?.teamTask === undefined ? task : requireTask(record, task.teamTask.parentTaskId, 'running')
  if (parent?.plan !== undefined && parent.plan.revision !== plan?.revision) return 'review-against-current-plan'
  const row = lastReview(record)
  if (row === undefined) {
    if (plan !== undefined && record.tasks.some(item => item.plan?.revision === plan.revision
      && item.sessionId === record.sessionId && item.status !== 'done')) return 'plan-review.required'
    return
  }
  if (row.action !== 'plan-review.approved') return row.action
  if (plan === undefined || row.actor !== 'local-owner' || row.target !== planKey(id, plan.revision, plan.fromSeq, plan)) return 'plan-review.changed'
  const steps = record.tasks.filter(item => item.plan?.revision === plan.revision)
  if (steps.length !== plan.steps.length || !steps.every((item, index) => item.plan?.step === index
    && item.projectId === id && item.sessionId === record.sessionId && item.commandId === row.commandId
    && item.id === ['plan', plan.revision, index].join('-') && item.title === plan.steps[index]?.title
     && item.acceptance.length === 1 && item.acceptance[0] === plan.steps[index].acceptance)) return 'plan-review.changed'
  const standalone = task?.routing && !task.plan && !task.teamTask && task.sessionId === record.sessionId
  if ((task === undefined || standalone) && steps.every(item => item.status === 'done')) return
  if (now < row.at || !(now < Number(row.reason))) return 'plan-review.expired'
  if (parent !== undefined && parent.plan === undefined) return 'plan-task-required'
}

type ChildClosure = (parentId: ProjectTaskId) => Promise<void>
type ChildCheck = typeof requireClosedChildren

interface RunLimits {
  readonly maxStepsPerRun: number
  readonly maxRunDurationMs: number
  readonly maxRoutingAdviceMs: number
  readonly maxRetriesPerTask: number
  readonly maxReviewRounds: number
  readonly maxReviewBytes: number
  readonly automaticCodeReview: boolean
  readonly defaultReviewLevel: ReviewLevel
}

/** Owns project state, task attempts, and the primary Session identity of each registered Workspace. */
export class ProjectRegistry {
  /** Dedicated read-only questions outside the project archive and primary model context. */
  readonly side: ProjectSideThreads
  private readonly reservations = new Map<WorkspaceId, Promise<SessionId>>()
  private readonly deleting = new Map<WorkspaceId, Promise<boolean>>()
  private readonly prepared = new Map<WorkspaceId, { operationId: string; permission: string | undefined }>()
  private readonly liveWriteGrants = new Map<WorkspaceId, Set<ProjectAudit['commandId']>>()
  private records!: KvTable<WorkspaceId, StoredProject>
  private deletions!: KvTable<WorkspaceId, DeletionEntry>
  private readonly hiddenSessions = new Set<SessionId>()

  /**
   * @param ctx - Workspace registry context and storage lifecycle owner.
   * @param workspace - Lookup of durable Workspace registrations and display names.
   * @param limits - Deployment limits when a task leaves a field unspecified.
   * @param now - Wall-clock time in epoch milliseconds.
   * @param questions - Independent side limits and opt-in policy.
   */
  constructor(private readonly ctx: Context, private readonly workspace: (id: WorkspaceId) => { title: string } | undefined,
    private readonly limits: RunLimits, private readonly now: () => number, questions = sidePolicy.parse({})) {
    this.side = new ProjectSideThreads(questions, (id) => {
      const project = this.visibleRecord(id)
      if (!project) return
      const { plan, decisions } = this.context(id)
      return { project, context: {
        goal: plan?.goal ?? project.goals.at(-1)?.description ?? this.workspace(id)?.title ?? '',
        criteria: plan?.steps.map(step => step.acceptance) ?? [],
        constraints: plan?.constraints ?? [],
        decisions: decisions.map(item => item.key + ': ' + String(item.value)),
      } }
    })
  }

  /** Pending reviews only, without cloning unrelated project history on each heartbeat.
   * @param id - Owning workspace.
   * @returns Detached attempts awaiting mailbox settlement.
   */
  pendingPeerReviews(id: WorkspaceId): ProjectRun[] {
    const current = this.visibleRecord(id)
    if (!current) return []
    return structuredClone(current.runs.filter(run => run.status === 'running' && run.executor.startsWith('peer:')
      && current.audit.some(item => item.action === 'peer.review_authorized' && item.target === run.id)))
  }

  /** Reserve a project task and attempt before any review payload can leave the Host.
   * @param id - Owner's workspace.
   * @param grant - Fresh correlation and the two allowed addresses.
   * @returns The new project attempt.
   */
  startPeerReview(id: WorkspaceId, grant: {
    group: string
    author: string
    reviewer: string
    title: string
    manual?: boolean
  }): Promise<ProjectRun> {
    const command = { actor: 'local-owner', commandId: randomUUID(), correlationId: grant.group }
    const taskId = brandString<ProjectTaskId>(randomUUID())
    return this.change(id, command, 'task', taskId, (current) => {
      if (current.runs.some(item => item.correlationId === grant.group)) {
        throw new ProjectCommandError('present', 'running', 'duplicate-review')
      }
      const at = this.now()
      const goal = current.goals.find(item => item.status === 'active')
        ?? current.goals.find(item => item.status === 'draft' && item.description === 'Local peer reviews')
      let record = current
      const goalId = goal?.id ?? brandString<ProjectGoalId>(randomUUID())
      if (!goal) {
        const draft: ProjectGoal = { ...command, id: goalId, projectId: id, description: 'Local peer reviews', status: 'draft' }
        record = appendAudit({ ...record, goals: [...record.goals, draft] }, command, 'goal.created', goalId, undefined, 'draft')
      }
      const executor = 'peer:' + (grant.manual ? grant.reviewer : grant.author)
      const task = taskSchema.parse({
        ...command, id: taskId, projectId: id, goalId, title: grant.title.trim().slice(0, 200),
        acceptance: [grant.manual ? 'Review the forwarded answer from ' + grant.author
          : 'Return a read-only answer with at most one review by ' + grant.reviewer],
        status: 'backlog', role: executor, blockedBy: [], evidence: [], createdAt: at, updatedAt: at,
      })
      record = appendAudit({ ...record, tasks: [...record.tasks, task] }, command, 'task.created', taskId, undefined, 'backlog')
      const ready = moveTask(record, task, { to: 'ready' }, command)
      const run = runSchema.parse({
        ...command, id: randomUUID(), taskId, executor, status: 'running', startedAt: at, steps: 0,
      })
      record = appendAudit({ ...ready.record, runs: [...ready.record.runs, run] }, command, 'run.created', run.id, undefined, 'running')
      record = moveTask(record, { ...ready.task, runId: run.id }, { to: 'running' }, command).record
      return [appendAudit(record, command, 'peer.review_authorized', run.id, 'peer:' + grant.author, 'peer:' + grant.reviewer,
        grant.manual ? 'read-only-handoff' : 'read-only'), run]
    })
  }

  /** Import the terminal mailbox receipt once. A result awaits project verification.
   * @param id - Owner's workspace.
   * @param run - Reserved attempt.
   * @param result - Source mailbox sequence, content digest and delivering actor, or a failure.
   */
  async finishPeerReview(id: WorkspaceId, run: ProjectRun, result: {
    actor: string
    eventId: string
    seq: number
    sha256: string
    feedback?: { actor: string; id: string }
  } | { actor: string; failure: string }): Promise<void> {
    const command = { commandId: 'failure' in result ? randomUUID() : result.eventId,
      actor: result.actor, correlationId: run.correlationId }
    await this.change(id, command, 'run', run.id, (current) => {
      const saved = requireRun(current, run.id, 'peer-review')
      if (saved.status !== 'running' || saved.correlationId !== run.correlationId
        || !current.audit.some(item => item.action === 'peer.review_authorized' && item.target === saved.id
          && item.correlationId === run.correlationId)) return [current, undefined]
      const task = requireTask(current, saved.taskId, 'peer-review')
      if ('failure' in result) {
        const ended = moveRun(current, saved, 'failed', command, result.failure)
        return [moveTask(ended.record, task, { to: 'failed' }, command).record, undefined]
      }
      if (saved.executor !== result.actor) throw new ProjectCommandError('running', 'succeeded', 'invalid-reference')
      const receipt = sourceEvidence.parse({
        sessionId: 'peer:' + saved.correlationId, seq: result.seq, sha256: result.sha256, tool: 'peer_review',
      })
      const feedback = result.feedback
      const reviewed = feedback ? appendAudit(current, {
        ...command, actor: feedback.actor, commandId: feedback.id,
      }, 'peer.feedback_received', saved.id) : current
      const ended = moveRun(reviewed, saved, 'succeeded', command)
      const verified = moveTask(ended.record, { ...task, evidence: [...task.evidence, receipt] }, { to: 'verifying' }, command)
      return [appendAudit(verified.record, command, 'peer.review_received', saved.id, undefined, 'verifying', result.sha256), undefined]
    })
  }

  /**
   * Record a denied command without creating a pending side effect.
   * @param id - Project Workspace identity.
   * @param command - Durable position and actor of the rejected command.
   * @param action - Tool or command rejected by the Host.
   * @param reason - Stable authorization denial code.
   */
  async recordDenial(id: WorkspaceId, command: ProjectCommand, action: string, reason: string): Promise<void> {
    await this.change(id, command, 'authority', action, current => [
      appendAudit(current, command, 'authority.denied', action, undefined, undefined, reason), undefined,
    ])
  }

  /**
   * Mirror settled refusals without retaining approval identifiers, arguments or free-text explanations.
   * @param id - Current project.
   * @param owner - Primary Session at observation time.
   * @param session - Project conversation whose own decisions were observed.
   * @param rows - Classified tools and durable event positions. A missing decision grants no authority.
   */
  async recordApprovalDenials(id: WorkspaceId, owner: SessionId, session: SessionId, rows: readonly {
    seq: number
    at: number
    name: string
    outcome: 'rejected' | 'cancelled' | 'unavailable'
  }[]): Promise<void> {
    const saved = this.visibleRecord(id)
    if (!saved || saved.sessionId !== owner) throw new ProjectCommandError('inactive', 'approval', 'owner-changed')
    const prior = new Set(saved.audit.filter(item => item.action === 'authority.denied').map(item => item.commandId))
    const missing = rows.filter(row => !prior.has(session + ':' + String(row.seq)))
    if (!missing.length) return
    await this.updateLive(id, (current) => {
      this.assertRegistered(id)
      if (this.deleting.has(id) || current.sessionId !== owner) throw new ProjectCommandError('inactive', 'approval', 'owner-changed')
      const seen = new Set(current.audit.filter(item => item.action === 'authority.denied').map(item => item.commandId))
      const audit = [...current.audit]
      for (const row of missing) {
        const commandId = session + ':' + String(row.seq)
        if (row.at < current.createdAt || seen.has(commandId)) continue
        seen.add(commandId)
        audit.push(auditEntry.parse({
          commandId, correlationId: session, sessionId: session, actor: 'host',
          action: 'authority.denied', target: row.name, at: row.at, reason: 'approval-' + row.outcome,
        }))
      }
      return { ...current, audit }
    })
  }

  /**
   * Append a Host observation to the owner's audit without giving a child permission to change its Run.
   * @param id - Owning Workspace.
   * @param owner - Primary Session at request admission.
   * @param event - Bounded request counters or the selected recovery route.
   */
  async recordModelEvent(id: WorkspaceId, owner: SessionId, event: z.infer<typeof projectModelEvent>): Promise<void> {
    const model = projectModelEvent.parse(event)
    const command = { ...localCommand(model.sessionId), actor: 'host', sessionId: owner, turn: model.turn, step: model.step }
    await this.change(id, command, 'model', model.sessionId, (current) => {
      if (current.sessionId !== owner) throw new ProjectCommandError('inactive', 'model', 'owner-changed')
      const run = current.runs.findLast(item => item.sessionId === model.sessionId && isActiveRun(item.status))
      const row = auditEntry.parse({
        ...command, model, action: 'model/' + model.kind, target: run?.id ?? model.sessionId, at: this.now(),
      })
      return [{ ...current, audit: [...current.audit, row] }, undefined]
    })
  }

  /**
   * Record one controlled Worker test attempt and its bounded result summary.
   * @param id - Project Workspace identity.
   * @param runId - Active Worker Run that owns the test.
   * @param command - Durable Session position for the Worker.
   * @param summary - Bounded command, status and output summary.
   */
  async recordWorkerTest(id: WorkspaceId, runId: ProjectRunId, command: ProjectCommand, summary: string): Promise<void> {
    await this.change(id, command, 'run', runId, (current) => {
      const run = requireRun(current, runId, 'worker.test')
      const task = requireTask(current, run.taskId, 'worker.test')
      if (!task.routing?.worker) throw new ProjectCommandError(task.status, 'worker.test', 'worker-required')
      const detail = summary.trim().slice(0, 600)
      if (!detail) throw new ProjectCommandError(task.status, 'worker.test', 'test-summary-required')
      return [appendAudit(current, command, 'worker.test', runId, undefined, undefined, detail), undefined]
    })
  }

  /**
   * Select code writes from every attempt of the same task and its completed children.
   * @param id - Owning Workspace.
   * @param taskId - Author task awaiting verification.
   * @returns The operation binding and file targets, or undefined for read-only work and disabled review.
   */
  reviewScope(id: WorkspaceId, taskId: ProjectTaskId): {
    scopeHash: string
    writes: ProjectOperation[]
    baseCommit: string | undefined
  } | undefined {
    const current = this.visibleRecord(id)
    return !this.automaticCodeReview || current === undefined ? undefined : structuredClone(reviewWrites(current, taskId))
  }

  /**
   * Admit a one-step read-only reviewer within the author's remaining limits.
   * @param id - Owning Workspace.
   * @param parentRunId - Active author attempt.
   * @param child - Reserved fresh reviewer Session.
   * @param role - Independent Find or Verify role.
   * @param lens - Review perspective.
   * @param diffHash - Frozen review identity.
   * @returns The durable child Run. The task keeps its author.
   */
  startReviewRun(id: WorkspaceId, parentRunId: ProjectRunId, child: SessionId, role: 'reviewer' | 'verifier',
    lens: string, diffHash: string): Promise<ProjectRun> {
    const command = { ...localCommand(parentRunId), actor: 'host' }
    return this.change(id, command, 'review', parentRunId, (current) => {
      const parent = requireRun(current, parentRunId, 'review')
      const task = requireTask(current, parent.taskId, 'review')
      const now = this.now()
      const blocked = reviewBlock(id, current, now, task)
      if (blocked) throw new ProjectCommandError(task.status, 'review', blocked)
      if (!this.automaticCodeReview || parent.review || parent.status !== 'running' || task.runId !== parent.id
        || task.status !== 'running' || !child.startsWith('pcs-review-') || current.runs.some(item => item.executor === child)
        || !reviewWrites(current, task.id)) throw new ProjectCommandError(task.status, 'review', 'inactive-review')
      const steps = (parent.steps ?? 0) + 1
      if (steps > (task.limits?.steps ?? this.limits.maxStepsPerRun)
        || now - parent.startedAt >= (task.limits?.durationMs ?? this.limits.maxRunDurationMs)
        || current.reviews.filter(item => item.taskId === task.id).length >= this.limits.maxReviewRounds) {
        throw new ProjectCommandError(parent.status, 'review', 'review-limit')
      }
      const run = runSchema.parse({
        ...command, sessionId: child, id: randomUUID(), taskId: task.id, executor: child, status: 'running', startedAt: now,
        steps: 0, review: { parentRunId, role, lens, diffHash },
      })
      const runs = [...current.runs.map(item => item.id === parent.id ? { ...item, steps } : item), run]
      return [appendAudit({ ...current, runs }, command, 'review.started', run.id, undefined, role, lens, now), run]
    })
  }

  /**
   * Close a reviewer without advancing author or task state.
   * @param id - Owning Workspace.
   * @param runId - Reviewer or verifier Run identity.
   * @param outcome - Final activation outcome.
   * @param steps - Model steps observed before disposal.
   */
  async finishReviewRun(id: WorkspaceId, runId: ProjectRunId, outcome: ProjectRunOutcome, steps: 0 | 1): Promise<void> {
    const command = { ...localCommand(runId), actor: 'host' }
    await this.change(id, command, 'review', runId, (current) => {
      const run = requireRun(current, runId, outcome)
      if (!run.review) throw new ProjectCommandError(run.status, outcome, 'review-run-required')
      if (!isActiveRun(run.status)) return [current, undefined]
      return [moveRun(current, { ...run, steps }, outcome, command, undefined, this.now()).record, undefined]
    })
  }

  /**
   * Persist one complete Standard automatic code review round.
   * @param id - Project Workspace identity.
   * @param input - Frozen snapshot and Find/Verify/Rank/Report result.
   * @param command - Durable command attribution.
   * @returns The stored review, or the existing identical round on retry.
   */
  recordCodeReview(id: WorkspaceId, input: ProjectCodeReviewInput, command: ProjectCommand): Promise<ProjectCodeReview> {
    const reviewId = brandString<ProjectReviewId>(randomUUID())
    return this.change(id, command, 'review', reviewId, (current) => {
      const task = requireTask(current, input.taskId, 'review')
      const run = input.runId && requireRun(current, input.runId, 'review')
      const scope = reviewWrites(current, task.id)
      if (!this.automaticCodeReview || command.actor !== 'host' || !run || run.review || task.runId !== run.id
        || run.sessionId !== command.sessionId || !scope || input.scopeHash !== scope.scopeHash
        || input.baseCommit !== (scope.baseCommit ?? 'unavailable') || input.resolution) {
        throw new ProjectCommandError(task.status, 'review', 'review-binding-required')
      }
      const history = current.reviews.filter(item => item.taskId === task.id)
      const previous = history.at(-1)
      if (previous && previous.runId === run.id && previous.scopeHash === input.scopeHash && previous.diffHash === input.diffHash
        && previous.round === input.round && previous.rulesVersion === input.rulesVersion) return [current, previous]
      if (run.status !== 'running' || task.status !== 'running' || input.round !== history.length + 1
        || input.round > this.limits.maxReviewRounds || input.verdict !== codeReviewVerdict(input.findings)
        || input.reviewers.some((agent) => {
          const child = current.runs.find(item => item.id === agent.runId)
          return child?.review?.parentRunId !== run.id || child.review.role !== agent.role || child.review.lens !== agent.lens
            || child.executor !== agent.id || child.review.diffHash !== input.diffHash || isActiveRun(child.status)
            || (input.verdict !== 'uncertain' && child.status !== 'succeeded'
              && !input.candidates.some(candidate => candidate.verifier !== agent.id && candidate.verification !== 'uncertain'
                && candidate.checks?.some(check => check.verifier === agent.id && check.verdict === 'uncertain')))
        }) || input.candidates.some(candidate => !input.reviewers.some(agent => agent.id === candidate.reviewer && agent.role === 'reviewer')
          || (candidate.verification !== 'uncertain' && !input.reviewers.some(agent => agent.id === candidate.verifier && agent.role === 'verifier')))
        || (input.verdict !== 'uncertain' && (!scope.baseCommit || !completeReview(input, previous)))) {
        throw new ProjectCommandError(task.status, 'review', 'invalid-review')
      }
      const parsed = codeReviewSchema.safeParse({ ...input, ...command, id: reviewId, projectId: id, createdAt: this.now() })
      if (!parsed.success) throw new ProjectCommandError(task.status, 'review', 'invalid-review')
      const item = parsed.data
      let next = appendAudit({ ...current, reviews: [...current.reviews, item] }, command, 'review.reported', item.id, undefined, item.verdict)
      const at = this.now()
      const expired = at - run.startedAt >= (task.limits?.durationMs ?? this.limits.maxRunDurationMs)
      const exhausted = (run.steps ?? 0) >= (task.limits?.steps ?? this.limits.maxStepsPerRun)
      if (expired || (exhausted && item.verdict === 'uncertain')) {
        const reason = expired ? 'duration-limit' : 'step-limit'
        next = moveRun(next, run, 'limit_stopped', command, reason, at).record
        return [moveTask(next, task, { to: 'failed' }, command, { at, reason }).record, item]
      }
      if (item.verdict === 'uncertain' || (item.verdict === 'needs-fix' && item.round === this.limits.maxReviewRounds)) {
        const reason = item.findings.find(finding => finding.status === 'open')?.evidence ?? 'Review evidence is incomplete.'
        const question = 'Code review needs a decision. Supply corrected criteria or cancel this task.'
        const detail: ProjectRouting = {
          kind: 'clarify', reviewId: item.id, reason, question, checks: item.candidates.flatMap(candidate =>
            candidate.checks?.map(check => check.rationale) ?? [candidate.rationale]).slice(-8),
          elapsedMs: item.elapsedMs, options: [
            { label: 'Recheck the evidence', reason: 'Use a fresh inspection and review within the remaining limit.' },
            { label: 'Revise the plan', reason: 'Keep this task incomplete and agree on new acceptance criteria.' },
          ],
        }
        next = moveRun(next, run, 'paused', command, 'review-decision').record
        next = moveTask(next, { ...task, routing: detail }, { to: 'waiting_input', missing: [question] }, command).record
      }
      return [next, item]
    })
  }

  /**
   * List persisted code review rounds for one task, newest first.
   * @param id - Project Workspace identity.
   * @param taskId - Optional task filter.
   * @param snapshot - Match the exact base commit, diff hash or both.
   * @returns Durable review rounds in reverse creation order.
   */
  listCodeReviews(id: WorkspaceId, taskId?: ProjectTaskId,
    snapshot?: { baseCommit?: string; diffHash?: string }): readonly ProjectCodeReview[] {
    return (this.readProject(id)?.reviews ?? []).filter(item => (taskId === undefined || item.taskId === taskId)
      && (snapshot?.baseCommit === undefined || snapshot.baseCommit === item.baseCommit)
      && (snapshot?.diffHash === undefined || snapshot.diffHash === item.diffHash)).toReversed()
  }

  /**
   * Record an accepted workbench command on the owning project.
   * @param id - Project Workspace identity.
   * @param command - Authenticated owner and command identity.
   * @param action - Owner command name.
   * @param target - Durable Team member, work item or message identity.
   */
  async recordTeamCommand(id: WorkspaceId, command: ProjectCommand, action: string, target: string): Promise<void> {
    await this.change(id, command, 'team-command', target, current => [
      appendAudit(current, command, `team-command.${action}`, target, undefined, 'accepted', undefined, this.now()), undefined,
    ])
  }

  /**
   * Read collaboration controls against the active Lead only.
   * @param id - Registered project.
   * @returns Outstanding invitations, mentions, replies, removals and the read cursor.
   */
  roomView(id: WorkspaceId): ProjectRoomView {
    const current = this.visibleRecord(id)
    if (!current) throw new ProjectCommandError('absent', 'room', 'project-unavailable')
    return roomView(current)
  }

  /**
   * Commit a local owner action. The Team provider resolves message and member identities first.
   * @param id - Registered project.
   * @param command - Authenticated command bound to the active Lead.
   * @param action - Control-plane data to retain in the project audit.
   * @param target - Associated Team message, member or Lead.
   * @returns The original invitation when it was consumed for provisioning.
   */
  async recordRoomAction(id: WorkspaceId, command: ProjectCommand, action: z.infer<typeof roomAction>, target: string):
  Promise<ProjectRoomView['invites'][number] | undefined> {
    return this.change<ProjectRoomView['invites'][number] | undefined>(id, command, 'room', target, (current) => {
      if (command.actor !== 'local-owner' || command.sessionId !== current.sessionId) {
        throw new ProjectCommandError('room', 'control', 'owner-required')
      }
      const parsed = roomAction.safeParse(action)
      if (!parsed.success) throw new ProjectCommandError('room', 'control', 'invalid-room-action')
      const value = parsed.data
      const view = roomView(current)
      if (value.kind === 'share-file') {
        if (!current.artifacts.some(item => item.id === value.artifactId)) {
          throw new ProjectCommandError('room', value.kind, 'artifact-unavailable')
        }
        if (view.sharedFiles.some(item => item.artifactId === value.artifactId)) {
          throw new ProjectCommandError('room', value.kind, 'file-already-shared')
        }
      }
      if (value.kind === 'unshare-file' && !view.sharedFiles.some(item => item.artifactId === value.artifactId)) {
        throw new ProjectCommandError('room', value.kind, 'room-item-unavailable')
      }
      if (value.kind === 'invite-member' && view.invites.some(item => item.name === value.name)) {
        throw new ProjectCommandError('room', value.kind, 'duplicate-invite')
      }
      const invitation = value.kind === 'accept-invite' || value.kind === 'revoke-invite'
        ? view.invites.find(item => item.position === value.position) : undefined
      if (((value.kind === 'accept-invite' || value.kind === 'revoke-invite') && !invitation)
        || (value.kind === 'resolve-mention' && !view.mentions.some(item => item.position === value.position))
        || (value.kind === 'remove-member' && (value.memberId === current.sessionId || view.removed.includes(value.memberId)))) {
        throw new ProjectCommandError('room', value.kind, 'room-item-unavailable')
      }
      if (value.kind === 'remove-member' && current.runs.some(run => run.sessionId === value.memberId && isActiveRun(run.status))) {
        throw new ProjectCommandError('room', value.kind, 'member-busy')
      }
      if (value.kind === 'read-room' && value.seq <= view.readThrough) return [current, undefined]
      const row = auditEntry.parse({ ...command, action: 'team-command.' + (value.kind === 'mention' ? 'send-message' : value.kind),
        target, at: this.now(), to: 'accepted', room: value })
      return [{ ...current, audit: [...current.audit, row] }, invitation]
    })
  }

  /**
   * Attribute one owner decision to the member command and its Run.
   * @param id - Project Workspace.
   * @param runId - Run that requested approval.
   * @param command - Member operation identity and source tool position.
   * @param outcome - Outcome of the owner's decision window.
   */
  async recordTeamApproval(id: WorkspaceId, runId: ProjectRunId, command: ProjectCommand,
    outcome: 'allowed-once' | 'rejected' | 'timed-out' | 'cancelled' | 'unavailable'): Promise<void> {
    await this.change(id, command, 'approval', runId, current => [
      appendAudit(current, { ...command, actor: 'local-owner' }, 'approval.decided', runId, undefined, outcome), undefined,
    ])
  }

  /**
   * Read the workspace's local preset for new Team members or one existing member.
   * @param id - Project Workspace identity.
   * @param member - Member session; omit for the team's default.
   * @returns The selected preset, defaulting to workspace confinement.
   */
  teamPermission(id: WorkspaceId, member?: SessionId): ProjectTeamPermission {
    return teamPermissionOf(this.visibleRecord(id), member)
  }

  /**
   * Check whether the local project granted Full access to this member.
   * @param id - Project Workspace identity.
   * @param member - Session whose saved policy may contain Full access.
   * @returns Whether activation requires the project workbench guard.
   */
  hasGrantedTeamFullAccess(id: WorkspaceId, member: SessionId): boolean {
    const record = this.visibleRecord(id)
    return record?.audit.some(row => row.action === 'team-permission.selected' && row.actor === 'local-owner'
      && row.sessionId === record.sessionId && row.target === member && row.to === 'danger-full-access') === true
  }

  /**
   * Commit the local owner's confirmed Team permission selection and its audit record.
   * @param id - Project Workspace identity.
   * @param lead - Primary session of the local project at command admission.
   * @param member - Validated member session, or undefined for the team's default.
   * @param preset - Execution preset selected by the owner.
   * @param confirmed - Whether the owner acknowledged the Full access risk.
   * @returns The committed preset.
   */
  setTeamPermission(id: WorkspaceId, lead: SessionId, member: SessionId | undefined,
    preset: ProjectTeamPermission, confirmed: boolean): Promise<ProjectTeamPermission> {
    const target = member ?? lead
    const command = { ...localCommand(lead), sessionId: lead }
    return this.change(id, command, 'team-permission', target, (current) => {
      if (current.sessionId !== lead || member === lead) {
        throw new ProjectCommandError('unavailable', preset, 'team-permission-target-invalid')
      }
      const previous = teamPermissionOf(current, member)
      if (preset === 'danger-full-access' && !confirmed) {
        throw new ProjectCommandError(previous, preset, 'team-permission-confirmation-required')
      }
      if (previous === preset) return [current, preset]
      return [appendAudit(current, command, 'team-permission.selected', target, previous, preset,
        preset === 'danger-full-access' ? 'full-access-acknowledged' : undefined, this.now()), preset]
    })
  }

  /**
   * Save the local owner's existing Team default for a newly reserved member.
   * @param id - Project Workspace identity.
   * @param lead - Primary session of the project whose roster reserves the member.
   * @param member - Newly reserved member session.
   */
  async inheritTeamPermission(id: WorkspaceId, lead: SessionId, member: SessionId): Promise<void> {
    const command = { ...localCommand(lead), sessionId: lead }
    await this.change(id, command, 'team-permission', member, (current) => {
      if (current.sessionId !== lead || member === lead) {
        throw new ProjectCommandError('unavailable', 'inherit', 'team-permission-target-invalid')
      }
      const preset = teamPermissionOf(current)
      if (preset === 'workspace-write') return [current, undefined]
      return [appendAudit(current, command, 'team-permission.selected', member, 'workspace-write', preset,
        'inherited-confirmed-team-preset', this.now()), undefined]
    })
  }

  /**
   * Authorize a specific workspace-relative file for the current member Run.
   * @param id - Project Workspace identity.
   * @param runId - Assigned member Run that owns the write.
   * @param path - Confirmed workspace-relative file with slash separators.
   */
  async grantTeamWrite(id: WorkspaceId, runId: ProjectRunId, path: string): Promise<void> {
    const command = localCommand(id)
    const granted = await this.change(id, command, 'team-write', runId, (current) => {
      const run = requireRun(current, runId, 'grant-write')
      const task = requireTask(current, run.taskId, 'grant-write')
      if (!activeTeamRun(current, run, task)) {
        throw new ProjectCommandError(run.status, 'grant-write', 'active-team-run-required')
      }
      if (!teamWritePath.safeParse(path).success) throw new ProjectCommandError(run.status, 'grant-write', 'invalid-write-path')
      const at = this.now()
      if (this.expired(run, task, at)) throw new ProjectCommandError(run.status, 'grant-write', 'grant-expired')
      if (this.teamWriteGranted(id, current, run, path)) return [current, false]
      return [appendAudit(current, { ...command, sessionId: current.sessionId },
        'team-write.granted', runId, undefined, path, undefined, at), true]
    })
    if (granted) {
      const live = this.liveWriteGrants.get(id) ?? new Set<string>()
      live.add(command.commandId)
      this.liveWriteGrants.set(id, live)
    }
  }

  private expired(run: ProjectRun, task: ProjectTask, at: number): boolean {
    return at - run.startedAt >= (task.limits?.durationMs ?? this.limits.maxRunDurationMs)
  }

  private teamWriteGranted(id: WorkspaceId, record: ProjectRecord, run: ProjectRun, path: string): boolean {
    const latest = record.audit.findLast(row => row.actor === 'local-owner' && row.sessionId === record.sessionId
      && ((row.action === 'team-permission.selected' && row.target === run.sessionId)
        || (row.action === 'team-write.granted' && row.target === run.id && row.to === path)))
    return latest?.action === 'team-write.granted' && this.liveWriteGrants.get(id)?.has(latest.commandId) === true
  }

  /**
   * Check the local owner grant for this exact file and active member attempt.
   * @param id - Project Workspace identity.
   * @param member - Exact member session executing the write.
   * @param path - Canonical path relative to the project workspace.
   * @returns The authorized Run or undefined if no current grant applies.
   */
  teamWriteRun(id: WorkspaceId, member: SessionId, path: string): ProjectRunId | undefined {
    const record = this.visibleRecord(id)
    if (record === undefined) return undefined
    const active = record.runs.filter(run => run.status === 'running' && run.sessionId === member)
    if (active.length !== 1) return undefined
    const run = active[0]
    if (run === undefined) return undefined
    const task = record.tasks.find(item => item.id === run.taskId)
    return task && activeTeamRun(record, run, task) && !this.expired(run, task, this.now())
      && this.teamWriteGranted(id, record, run, path) ? run.id : undefined
  }

  /**
   * Bind a Team task to an existing project task before exposing it to members.
   * @param id - Project Workspace identity.
   * @param binding - Team-local id, parent task, initial work label, and optional child criterion.
   * @param command - Command attribution.
   * @returns The child project task that owns the Team task's Runs.
   */
  bindTeamTask(id: WorkspaceId, binding: { teamTaskId: string; parentTaskId: ProjectTaskId; title: string; acceptance?: string },
    command: ProjectCommand): Promise<ProjectTask> {
    return this.change(id, command, 'team-task', binding.teamTaskId, (current) => {
      const criterion = binding.acceptance === undefined ? undefined : text.safeParse(binding.acceptance)
      if (criterion?.success === false) throw new ProjectCommandError('ready', 'bind', 'invalid-acceptance')
      const existing = current.tasks.find(item => item.teamTask?.id === binding.teamTaskId)
      if (existing !== undefined) {
        if (existing.teamTask?.parentTaskId !== binding.parentTaskId || existing.title !== binding.title
          || (criterion !== undefined && (existing.acceptance.length !== 1 || existing.acceptance[0] !== criterion.data))) {
          throw new ProjectCommandError(existing.status, 'bind', 'team-task-already-bound')
        }
        return [current, existing]
      }
      const parent = requireTask(current, binding.parentTaskId, 'bind')
      if (parent.teamTask !== undefined || parent.status === 'done' || parent.status === 'cancelled') {
        throw new ProjectCommandError(parent.status, 'bind', 'team-task-parent-unavailable')
      }
      const at = this.now()
      const child = taskSchema.parse({
        ...command, id: randomUUID(), projectId: id, goalId: parent.goalId, title: binding.title,
        status: 'ready', acceptance: criterion === undefined ? parent.acceptance : [criterion.data], blockedBy: [], evidence: [], createdAt: at, updatedAt: at,
        teamTask: { id: binding.teamTaskId, parentTaskId: parent.id },
      })
      return [appendAudit({ ...current, tasks: [...current.tasks, child] }, command, 'team-task.bound', child.id), child]
    })
  }

  /**
   * Close a Team child after its owner's work has stopped and settled.
   * @param id - Project Workspace identity.
   * @param childId - Mapped project child.
   * @param reason - Durable resolution of the Team child.
   * @param command - Command attribution.
   * @param receipt - Saved member result required for completion.
   */
  async closeTeamTask(id: WorkspaceId, childId: ProjectTaskId,
    reason: 'completed' | 'superseded' | 'cancelled' | 'deleted', command: ProjectCommand,
    receipt?: ProjectEvidence): Promise<void> {
    await this.change(id, command, 'team-task', childId, (current) => {
      const task = requireTask(current, childId, reason)
      const link = task.teamTask
      if (link === undefined) throw new ProjectCommandError(task.status, reason, 'team-task-mapping-required')
      if (link.closeReason === reason) return [current, undefined]
      if (link.closeReason !== undefined) throw new ProjectCommandError(task.status, reason, 'team-task-already-closed')
      const attempts = current.runs.filter(item => item.taskId === task.id)
      if (current.operations.some(item => outstandingOperation(item) && attempts.some(run => run.id === item.runId))) {
        throw new ProjectCommandError(task.status, reason, 'unresolved-child-operation')
      }
      const active = attempts.find(item => isActiveRun(item.status))
      let record = current
      let closed = task
      if (reason === 'completed') {
        if (active?.status !== 'running' || receipt === undefined || receipt.sessionId !== active.sessionId) {
          throw new ProjectCommandError(task.status, reason, 'team-completion-evidence-required')
        }
        record = moveRun(record, active, 'succeeded', command).record
        const verified = moveTask(record, { ...task, evidence: [...task.evidence, sourceEvidence.parse(receipt)] },
          { to: 'verifying' }, command)
        const done = moveTask(verified.record, verified.task, { to: 'done' }, command)
        record = done.record
        closed = done.task
      } else {
        if (active !== undefined) record = moveRun(record, active, 'cancelled', command, reason).record
        if (task.status !== 'cancelled') {
          const cancelled = moveTask(record, task, { to: 'cancelled' }, command)
          record = cancelled.record
          closed = cancelled.task
        }
      }
      return [appendAudit(replaceTask(record, { ...closed, teamTask: { ...link, closeReason: reason } }), command,
        'team-task.closed', childId, undefined, undefined, reason), undefined]
    })
  }

  /**
   * Release the current or most recent Team attempt while keeping the work item open.
   * @param id - Project Workspace identity.
   * @param childId - Mapped project child.
   * @param command - Command attribution.
   * @param stopOwner - Drain the current executor before releasing its assignment.
   */
  async releaseTeamTask(id: WorkspaceId, childId: ProjectTaskId, command: ProjectCommand,
    stopOwner?: () => Promise<void>): Promise<void> {
    const release = (current: ProjectRecord): [ProjectRecord, void] => [this.releaseTeamAttempt(current, childId, command), undefined]
    return this.changeAfterPreparation(id, command, 'team-task', childId, release, stopOwner)
  }

  private releaseTeamAttempt(current: ProjectRecord, childId: ProjectTaskId, command: ProjectCommand): ProjectRecord {
    const task = requireTask(current, childId, 'release')
    const run = current.runs.find(item => item.id === task.runId)
    if (task.teamTask === undefined || task.teamTask.closeReason !== undefined || run === undefined) {
      throw new ProjectCommandError(task.status, 'release', 'team-run-required')
    }
    if (current.operations.some(item => item.runId === run.id && outstandingOperation(item))) {
      throw new ProjectCommandError(task.status, 'release', 'unresolved-child-operation')
    }
    const record = isActiveRun(run.status) ? moveRun(current, run, 'cancelled', command, 'released').record : current
    const ready = { ...task, status: 'ready' as const, updatedAt: this.now() }
    return appendAudit(replaceTask(record, ready), command, 'team-task.released', childId, task.status, ready.status)
  }

  /** Open the registry before Workspace consumers can dispatch commands. */
  async initialize(): Promise<void> {
    const domain = await this.ctx.storageDomain.open(domainSpec)
    this.ctx.effect(() => () => domain.close(), 'project.domainClose')
    this.records = domain.table('projects')
    this.deletions = domain.table('deletions')
    await this.side.initialize(domain.table('side'), [...this.deletions.keys()])
    this.ctx.effect(() => () => this.side.close(), 'project.sideClose')
    for (const [id, entry] of this.deletions.entries()) {
      for (const session of entry.hiddenSessionIds ?? []) this.hiddenSessions.add(session)
      const pending = this.records.get(id)
      if (pending !== undefined && entry.hiddenSessionIds === undefined) {
        await this.commitRemoval(id, liveProject(pending).sessionId, entry)
      }
    }
    this.ctx.on('session/is-hidden', id => this.hiddenSessions.has(id) ? true : undefined, { global: true })
    await this.records.deleteMany([...this.deletions.keys()])
  }

  /**
   * Reserve a primary identity before any caller creates its Session. A process
   * interrupted during creation will reopen the reserved identity on retry.
   * @param workspaceId - registered Workspace identity.
   * @param selectExisting - optional selection of a validated Session from this Workspace's history.
   * @returns the existing or freshly persisted primary Session identity.
   */
  async reserve(workspaceId: WorkspaceId, selectExisting?: () => Promise<SessionId | undefined>): Promise<SessionId> {
    const pending = this.reservations.get(workspaceId)
    if (pending !== undefined) return pending
    this.assertRegistered(workspaceId)
    if (this.deleting.has(workspaceId)) throw new ProjectCommandError('present', 'reserve', 'project-deleting')
    const existing = this.records.get(workspaceId)
    if (existing !== undefined) return liveProject(existing).sessionId
    return this.reserveNew(workspaceId, () => this.persistReservation(workspaceId, selectExisting))
  }

  private async persistReservation(
    workspaceId: WorkspaceId,
    selectExisting: (() => Promise<SessionId | undefined>) | undefined,
  ): Promise<SessionId> {
    const candidate = await selectExisting?.()
    this.assertRegistered(workspaceId)
    const id = candidate !== undefined && !this.hiddenSessions.has(candidate) && this.ownerOf(candidate) === undefined
      ? candidate
      : brandString<SessionId>(`session-${randomUUID()}`)
    await this.records.put(workspaceId, project.parse({ sessionId: id, createdAt: Date.now() }))
    return id
  }

  /**
   * Locate a project by its exact primary Session identity.
   * @param id - Session identity from the Host Agent registry.
   * @returns its Workspace identity, if it has a primary conversation.
   */
  ownerOf(id: SessionId): WorkspaceId | undefined {
    for (const [workspaceId, record] of this.records.entries()) {
      if (liveProject(record).sessionId === id && this.visibleRecord(workspaceId) !== undefined) return workspaceId
    }
  }

  /**
   * Capture the primary conversation's plan revision before requesting a proposal.
   * @param id - Workspace identity.
   * @returns Current revision, or zero when there is no plan.
   */
  planRevision(id: WorkspaceId): number {
    return currentPlanOf(this.visibleRecord(id))?.revision ?? 0
  }

  /**
   * Load current context from storage. A superseded or revoked decision is excluded.
   * @param id - Workspace identity.
   * @returns the latest plan and currently effective decisions in the project.
   */
  context(id: WorkspaceId): {
    plan: ProjectPlan | undefined
    decisions: z.infer<typeof decision>[]
    pendingOperations: Pick<ProjectOperation, 'id' | 'tool'>[]
    recentOperations: Pick<ProjectOperation, 'id' | 'tool' | 'state' | 'expectedFile'>[]
  } {
    const project = this.visibleRecord(id)
    const local = (item: { sourceSessionId?: SessionId | undefined }) =>
      item.sourceSessionId === undefined || item.sourceSessionId === project?.sessionId
    const latest = new Map(project?.decisions.filter(local).map(item => [item.key, { ...item }]))
    return {
      plan: structuredClone(currentPlanOf(project)),
      decisions: [...latest.values()].filter(item => item.value !== null),
      pendingOperations: this.pending(id).map(({ id, tool }) => ({ id, tool })),
      recentOperations: (project?.operations ?? []).filter(item => !outstandingOperation(item)).slice(-5)
        .map(({ id, tool, state, expectedFile }) => ({
          id, tool, state, ...(expectedFile === undefined ? {} : { expectedFile: { ...expectedFile } }),
        })),
    }
  }

  /**
   * List calls whose external outcome still needs reconciliation.
   * @param id - Workspace identity.
   * @param executor - Optional Session whose pending operations are being reconciled.
   * @returns persisted pending operations in invocation order.
   */
  pending(id: WorkspaceId, executor?: SessionId): ProjectOperation[] {
    const current = this.visibleRecord(id)
    if (current === undefined) return []
    return structuredClone(current.operations.filter(item => outstandingOperation(item) && (executor === undefined
      || operationSession(current, item) === executor)))
  }

  /**
   * Check whether cold reconciliation previously verified the same desired file contents.
   * @param id - Workspace identity.
   * @param expected - canonical path and desired content hash.
   * @returns whether a recovery record matches; callers still verify current file state.
   */
  verifiedWrite(id: WorkspaceId, expected: NonNullable<ProjectOperation['expectedFile']>): boolean {
    return this.visibleRecord(id)?.operations.some(item =>
      (item.state === 'verified-file' || (item.state === 'committed' && item.reason === 'verified-file'))
      && item.expectedFile?.path === expected.path && item.expectedFile.sha256 === expected.sha256) ?? false
  }

  /**
   * Register an intent before dispatch. Block additional effects while one remains unresolved.
   * @param id - Workspace identity.
   * @param intent - Effect identity and optional postcondition.
   * @param executor - If supplied, associate an unattributed operation with this executor's sole running attempt.
   */
  async begin(id: WorkspaceId, intent: Omit<ProjectOperation, 'state'>, executor?: string): Promise<void> {
    let permission: string | undefined
    await this.updateLive(id, (current) => {
      this.assertRegistered(id)
      if (current.operations.some(outstandingOperation)) {
        throw new Error('inspect the unresolved project operation and request human review before writing again')
      }
      if (current.operations.some(item => item.id === intent.id
        || (intent.idempotencyKey !== undefined && item.idempotencyKey === intent.idempotencyKey))) {
        throw new ProjectCommandError('recorded', 'pending', 'operation-already-recorded')
      }
      if (intent.authorization !== undefined) requireUnusedApproval(current, intent.authorization)
      if (executor && current.runs.some(run => run.review && run.executor === executor)) {
        throw new ProjectCommandError('review', 'pending', 'read-only-review')
      }
      const matching = executor === undefined || intent.runId !== undefined ? []
        : current.runs.filter(run => run.executor === executor && run.status === 'running')
      if (matching.length > 1) throw new ProjectCommandError('running', 'pending', 'run-attribution-ambiguous')
      const runId = intent.runId ?? matching[0]?.id
      if (lastReview(current) !== undefined && runId !== undefined && executor !== undefined
        && requireRun(current, runId, 'pending').executor !== executor) {
        throw new ProjectCommandError('inactive', 'pending', 'run-executor-mismatch')
      }
      if (intent.teamActor?.role === 'member') {
        const run = runId === undefined ? undefined : requireRun(current, runId, 'pending')
        if (run === undefined || run.sessionId !== intent.teamActor.sessionId || intent.teamActor.teamId !== current.sessionId
          || (executor !== undefined && executor !== run.executor)) {
          throw new ProjectCommandError('inactive', 'pending', 'active-team-run-required')
        }
        this.requireMemberRun(current, run, 'pending')
        permission = teamPermissionEntry(current, intent.teamActor.sessionId)?.commandId
      }
      if (runId !== undefined && requireRun(current, runId, 'pending').status !== 'running') {
        throw new ProjectCommandError('inactive', 'pending', 'run-not-executing')
      }
      // Recovery imports a pre-existing receipt without a live dispatch identity.
      if (intent.callId !== undefined || executor !== undefined || runId !== undefined || intent.expectedFile === undefined) {
        this.requireReviewedRun(id, current, runId)
      }
      const operation = { ...structuredClone(intent), ...(runId === undefined ? {} : { runId }), state: 'pending' as const }
      return { ...current, operations: [...current.operations, operation] }
    })
    if (intent.callId !== undefined) this.prepared.set(id, { operationId: intent.id, permission })
  }

  /**
   * Settle the named pending operation after a return, file check, or approved review.
   * @param id - Workspace identity.
   * @param operationId - the pending operation to settle.
   * @param state - the type of evidence that settled it.
   */
  async settle(id: WorkspaceId, operationId: string, state: 'returned' | 'verified-file' | 'reviewed'): Promise<void> {
    await this.updateLive(id, (current) => {
      this.assertRegistered(id)
      if (!current.operations.some(item => item.id === operationId && item.state === 'pending')) {
        throw new Error('project operation is no longer pending')
      }
      return { ...current, operations: current.operations.map(item => item.id === operationId ? { ...item, state } : item) }
    })
  }

  /**
   * Persist the dispatch boundary before control reaches an effectful tool.
   * @param id - Project Workspace identity.
   * @param operationId - Pending operation in that project.
   */
  async dispatchOperation(id: WorkspaceId, operationId: string): Promise<void> {
    this.assertRegistered(id)
    await this.updateLive(id, (current) => {
      this.assertRegistered(id)
      if (this.deleting.has(id)) throw new ProjectCommandError('present', 'executing', 'project-deleting')
      const operation = current.operations.find(item => item.id === operationId)
      if (operation?.state !== 'pending' || operation.callId === undefined) {
        throw new ProjectCommandError(operation?.state ?? 'absent', 'executing', 'intent-required')
      }
      const prepared = this.prepared.get(id)
      if (prepared?.operationId !== operationId) {
        throw new ProjectCommandError('pending', 'executing', 'live-intent-required')
      }
      this.requireReviewedRun(id, current, operation.runId)
      const run = operation.runId === undefined ? undefined : requireRun(current, operation.runId, 'executing')
      const at = this.now()
      if (run && run.status !== 'running') throw new ProjectCommandError(run.status, 'executing', 'run-not-executing')
      if (operation.teamActor?.role === 'member') {
        if (run === undefined || operation.teamActor.sessionId !== run.sessionId || operation.teamActor.teamId !== current.sessionId) {
          throw new ProjectCommandError('inactive', 'executing', 'active-team-run-required')
        }
        this.requireMemberRun(current, run, 'executing')
        if (prepared.permission !== teamPermissionEntry(current, operation.teamActor.sessionId)?.commandId) {
          throw new ProjectCommandError('pending', 'executing', 'permission-changed')
        }
      } else if (run && this.expired(run, requireTask(current, run.taskId, 'executing'), at)) {
        throw new ProjectCommandError(run.status, 'executing', 'duration-limit')
      }
      return replaceOperation(current, { ...operation, state: 'executing', startedAt: at })
    })
    if (this.prepared.get(id)?.operationId === operationId) this.prepared.delete(id)
  }

  /**
   * Settle an interrupted or undispatched operation using the Host's cold evidence.
   * @param id - Project Workspace identity.
   * @param operationId - Outstanding operation.
   * @param state - Outcome established by current evidence.
   * @param reason - Classification recorded with the decision.
   * @param resultRef - Durable Session result, if one was recovered. Omit for filesystem or pre-dispatch checks.
   * @param commandFailed - The recovered foreground command result reported failure.
   */
  async reconcileOperation(id: WorkspaceId, operationId: string, state: 'committed' | 'failed' | 'unknown', reason: string,
    resultRef?: ProjectToolReference, commandFailed: boolean = false): Promise<void> {
    await this.updateExecution(id, (current) => {
      const operation = current.operations.find(item => item.id === operationId)
      if (operation === undefined || !outstandingOperation(operation)) return current
      if (operation.state === 'unknown' && state !== 'committed') return current
      return replaceOperation(current, { ...operation, state, reason,
        ...(state === 'committed' ? { committedAt: Date.now() } : {}), ...(resultRef === undefined ? {} : { resultRef }),
        ...(commandFailed ? { commandFailed: true as const } : {}),
      })
    })
  }

  /**
   * Clear a reviewed effect without executing it again.
   * @param id - Project Workspace identity.
   * @param operationId - Outstanding operation.
   * @param findings - Inspection summary presented to the approver.
   * @param approvalId - Existing allowed-once Session approval for this review.
   * @param source - Review command attribution.
   */
  async reviewOperation(id: WorkspaceId, operationId: string, findings: string, approvalId: string,
    source: ProjectCommand): Promise<void> {
    await this.change(id, source, 'operation', operationId, (current) => {
      const item = current.operations.find(operation => operation.id === operationId)
      if (item === undefined || !outstandingOperation(item) || item.state === 'executing') {
        throw new ProjectCommandError(item?.state ?? 'absent', 'reviewed', 'operation-not-reviewable')
      }
      const summary = findings.trim()
      if (!summary || summary.length > 2000 || !approvalId) {
        throw new ProjectCommandError(item.state, 'reviewed', 'findings-and-approval-required')
      }
      requireUnusedApproval(current, approvalId)
      const next = replaceOperation(current, { ...item, state: 'reviewed',
        review: { ...source, approvalId, findings: summary, at: Date.now() },
      })
      return [appendAudit(next, source, 'operation.reviewed', item.id, item.state, 'reviewed'), undefined]
    })
  }

  /**
   * Summarize the latest attempt that still needs recovery in the current plan or a standalone task.
   * @param id - Project Workspace identity.
   * @returns Bounded references and the latest approved review, or undefined when there is no recovery information.
   */
  recoverySummary(id: WorkspaceId): WorkspaceProjectRecovery | undefined {
    const current = this.visibleRecord(id)
    if (current === undefined) return undefined
    const revision = currentPlanOf(current)?.revision
    const tasks = new Map(current.tasks.filter(task => task.plan === undefined || task.plan.revision === revision)
      .map(task => [task.id, task]))
    const last = current.runs.findLast((run) => {
      const task = tasks.get(run.taskId)
      if (task === undefined || (task.runId !== undefined && task.runId !== run.id)) return false
      if (task.status === 'waiting_input') return run.status === 'paused'
      return task.status === 'failed'
        && (run.status === 'failed' || run.status === 'limit_stopped' || run.status === 'timed_out' || run.reason === 'interrupted')
    })
    const checkpoint = last?.checkpoint
    const recoveredTask = last === undefined ? undefined : tasks.get(last.taskId)
    const run = last !== undefined
      ? {
        id: last.id, taskId: last.taskId, status: last.status,
        reason: last.reason ?? (last.status === 'paused' ? 'waiting-input' : last.status),
        ...(last.status === 'limit_stopped' && last.turn !== undefined && last.step !== undefined ? {
          limit: {
            turn: last.turn, step: last.step, admittedSteps: last.steps ?? 0,
            retainedArtifacts: current.artifacts.filter(item => item.runId === last.id || last.artifactIds?.includes(item.id)).length,
          },
        } : {}),
        ...(checkpoint === undefined ? {} : {
          checkpoint: { turn: checkpoint.turn, step: checkpoint.step,
            ...(checkpoint.lastTool === undefined ? {} : { lastTool: { ...checkpoint.lastTool } }),
          },
        }),
      } : undefined
    const outstanding = current.operations.filter(outstandingOperation).slice(0, 3)
      .map(({ id: operationId, tool, state }) => ({ id: operationId, tool, state }))
    const reviewed = current.operations.findLast(item => item.review !== undefined)
    const review = reviewed?.review === undefined ? undefined : { operationId: reviewed.id,
      approvalId: reviewed.review.approvalId, findings: reviewed.review.findings,
      actor: reviewed.review.actor, at: reviewed.review.at,
    }
    if (run === undefined && outstanding.length === 0 && review === undefined) return undefined
    return {
      ...(run === undefined ? {} : { run }), outstanding, ...(review === undefined ? {} : { review }),
      next: outstanding.length > 0 ? 'inspect-and-review'
        : recoveredTask?.status === 'waiting_input' ? 'resume-task'
          : recoveredTask === undefined ? 'continue-with-reviewed-evidence'
            : this.attemptsRemaining(current, recoveredTask) === 0 ? 'inspect-attempt-limit' : 'retry-task-after-inspection',
    }
  }


  /**
   * Save a Worker refusal once per durable tool call on its active Run.
   * @param id - Owning workspace.
   * @param runId - Worker Run that received the request.
   * @param source - Position of the original call in the Worker's Session.
   * @param name - Tool name reduced to a fixed category before storage.
   */
  async recordWorkerDenial(id: WorkspaceId, runId: ProjectRunId, source: {
    sessionId: SessionId
    seq: number
    turn: number
    step: number
  }, name: string): Promise<void> {
    const { sessionId, seq, turn, step } = source
    const commandId = sessionId + ':' + String(seq)
    const command = { commandId, actor: 'host', sessionId, turn, step, correlationId: runId }
    const target = ['read', 'write', 'edit', 'project_test'].includes(name) ? name : 'other-tool'
    await this.change(id, command, 'authority', target, (current) => {
      const run = requireRun(current, runId, 'authority')
      const task = requireTask(current, run.taskId, 'authority')
      if (!task.routing?.worker || task.runId !== runId || run.sessionId !== sessionId || run.status !== 'running') {
        throw new ProjectCommandError(run.status, 'authority', 'invalid-reference')
      }
      if (current.audit.some(row => row.action === 'authority.denied' && row.commandId === commandId)) return [current, undefined]
      return [appendAudit(current, command, 'authority.denied', target, undefined, undefined, 'worker-scope-denied'), undefined]
    })
  }

  /**
   * Save the final tool receipt and advance the active attempts' checkpoints.
   * @param id - Project Workspace identity.
   * @param position - Session, turn and step containing the durable result.
   * @param ref - Exact tool call and result event position.
   * @param outcome - Result classification; an aborted or synthetic result remains unknown.
   * @param value - Bounded canonical value for exact replay, absent when only a durable reference is available.
   * @param commandFailed - The returned foreground command did not complete successfully.
   */
  async recordToolResult(id: WorkspaceId, position: ProjectPosition, ref: ProjectToolReference,
    outcome: 'committed' | 'failed' | 'unknown', value?: ProjectOperation['resultValue'], commandFailed: boolean = false): Promise<void> {
    await this.updateExecution(id, (current) => {
      const operation = current.operations.findLast(item => (item.state === 'executing' || item.state === 'pending') && item.callId === ref.callId
        && operationSession(current, item) === position.sessionId
        && (item.turn === undefined || item.turn === position.turn) && (item.step === undefined || item.step === position.step))
      const next = operation === undefined ? current : replaceOperation(current, {
        ...operation, resultRef: ref,
        ...(operation.state === 'pending' ? { state: 'failed' as const, reason: 'not-dispatched' } : { state: outcome }),
        ...(operation.state !== 'pending' && outcome === 'committed' ? {
          committedAt: Date.now(), ...(value === undefined ? {} : { resultValue: value }),
          ...(commandFailed ? { commandFailed: true as const } : {}),
        } : {}),
      })
      return checkpointRuns(next, position, ref)
    })
  }

  /**
   * Save changed checkpoint references before a model step or a turn close.
   * @param id - Project Workspace identity.
   * @param position - Exact Session turn and step.
   */
  async checkpoint(id: WorkspaceId, position: ProjectPosition): Promise<void> {
    await this.updateExecution(id, current => checkpointRuns(current, position))
  }

  /**
   * Admit a step or check elapsed time at a model or tool boundary, settling breached Runs in one write.
   * @param id - Project Workspace identity.
   * @param position - Exact Session turn and step requesting admission.
   * @param boundary - Only step admission consumes a step. A model deadline stops the in-flight request at expiry.
   * @returns Whether the current turn must stop.
   */
  async guardRun(id: WorkspaceId, position: ProjectPosition, boundary: 'step' | 'tool' | 'model'): Promise<boolean> {
    const record = this.visibleRecord(id)
    const teamTasks = new Set(record?.tasks.filter(task => task.teamTask !== undefined || task.routing?.worker).map(task => task.id))
    const matches = (run: ProjectRun) => !run.review && run.sessionId === position.sessionId && (run.turn === position.turn
      || (run.status === 'running' && teamTasks.has(run.taskId)))
    const stopped = (run: ProjectRun) => run.status === 'limit_stopped'
      && (run.reason === 'step-limit' || run.reason === 'duration-limit')
    const newStep = (run: ProjectRun) => run.checkpoint?.turn !== position.turn || run.checkpoint.step !== position.step
    if (!record?.runs.some(run => matches(run) && (run.status === 'running' || stopped(run)))) return false
    let stop = false
    await this.updateExecution(id, (current) => {
      if (current.runs.some(run => matches(run) && stopped(run))) {
        stop = true
        return current
      }
      const at = this.now()
      const active = current.runs.filter(run => matches(run) && run.status === 'running')
      const exceeded = active.flatMap((run) => {
        const task = requireTask(current, run.taskId, 'guard')
        const remaining = (task.limits?.durationMs ?? this.limits.maxRunDurationMs) - (at - run.startedAt)
        if (remaining < 0 || (boundary === 'model' && remaining === 0)) {
          return [{ run, task, reason: 'duration-limit' }]
        }
        if (boundary === 'step' && newStep(run)
          && (run.steps ?? 0) + 1 > (task.limits?.steps ?? this.limits.maxStepsPerRun)) {
          return [{ run, task, reason: 'step-limit' }]
        }
        return []
      })
      if (exceeded.length > 0) {
        stop = true
        const command = { ...localCommand(position.sessionId), ...position, actor: position.sessionId }
        let record = current
        for (const { run, task, reason } of exceeded) {
          record = moveRun(record, { ...run, step: position.step }, 'limit_stopped', command, reason, at).record
          record = moveTask(record, task, { to: 'failed' }, command, { at, reason }).record
        }
        return record
      }
      if (boundary !== 'step' || active.length === 0) return current
      const runs = current.runs.map(run => matches(run) && run.status === 'running' && newStep(run)
        ? { ...run, turn: position.turn, steps: (run.steps ?? 0) + 1 } : run)
      return runs.some((run, index) => run !== current.runs[index])
        ? checkpointRuns({ ...current, runs }, position) : current
    })
    return stop
  }

  /**
   * Find a previously settled operation by the same durable call identity.
   * @param id - Project Workspace identity.
   * @param key - Idempotency key derived from the Session and call event.
   * @returns A detached operation or undefined.
   */
  operationByKey(id: WorkspaceId, key: string): ProjectOperation | undefined {
    return structuredClone(this.visibleRecord(id)?.operations.find(item => item.idempotencyKey === key))
  }

  private async updateExecution(id: WorkspaceId, transform: (current: ProjectRecord) => ProjectRecord): Promise<void> {
    if (this.visibleRecord(id) === undefined) return
    try {
      await this.updateLive(id, (current) => {
        this.assertRegistered(id)
        const next = transform(current)
        if (next === current) throw noProjectWrite
        return next
      })
    } catch (error) {
      if (error !== noProjectWrite) throw error
    }
  }


  /**
   * Accept only newer primary Session mode selections, independently of proposal consent.
   * @param id - Workspace identity.
   * @param sessionId - Primary conversation.
   * @param seq - Durable mode selection.
   * @param active - Whether project effects must wait.
   */
  async setPlanning(id: WorkspaceId, sessionId: SessionId, seq: number, active: boolean): Promise<void> {
    const command = { commandId: sessionId + ':' + String(seq), actor: 'host', correlationId: sessionId, sessionId }
    await this.updateExecution(id, (current) => {
      if (current.sessionId !== sessionId || seq <= (latestPlanMode(current)?.seq ?? -1)) return current
      return appendAudit(current, command, 'plan.mode', id, undefined, active ? 'active' : 'inactive')
    })
  }

  /**
   * Require an owner decision before any effect in an eligible planning batch.
   * @param id - Workspace identity.
   * @param sessionId - Primary conversation.
   * @param seq - Proposal event number or claimed owner message id.
   */
  async requirePlanReview(id: WorkspaceId, sessionId: SessionId, seq: number | string): Promise<void> {
    const command = { commandId: sessionId + ':' + String(seq), actor: 'host', correlationId: sessionId, sessionId }
    await this.change(id, command, 'plan', id, (current) => {
      const prior = lastReview(current)
      if (current.sessionId !== sessionId || prior?.action === 'plan-review.pending' || hasActivePlanRun(current)
        || current.audit.some(row => row.action === 'plan-review.required' && row.commandId === command.commandId)) return [current, undefined]
      return [appendAudit(current, command, 'plan-review.required', id, undefined, prior?.to ?? '0'), undefined]
    })
  }

  /**
   * Close a review whose live question disappeared with the primary Host.
   * @param id - Workspace identity.
   */
  async recoverPlanReview(id: WorkspaceId): Promise<void> {
    await this.updateExecution(id, (current) => {
      const row = lastReview(current)
      if (row?.action !== 'plan-review.pending') return current
      return appendAudit(current, { ...localCommand(row.commandId), actor: 'host', sessionId: current.sessionId },
        'plan-review.interrupted', row.target, row.from, row.to, 'review-again-after-restart', this.now())
    })
  }

  /**
   * Return the persistent reason a project effect cannot run.
   * @param id - Workspace identity.
   * @param executor - Session about to act.
   * @returns A rejection code, or undefined for admitted work.
   */
  planBlock(id: WorkspaceId, executor: SessionId): string | undefined {
    const current = this.visibleRecord(id)
    if (current === undefined) return 'project-unavailable'
    const reason = reviewBlock(id, current, this.now())
    if (reason !== undefined || lastReview(current) === undefined) return reason
    const revision = currentPlanOf(current)?.revision
    if (!current.tasks.some(task => task.plan?.revision === revision && task.status !== 'done')) return
    const run = current.runs.find(item => item.sessionId === executor && item.status === 'running')
    if (run === undefined) return 'start-confirmed-task-first'
    return reviewBlock(id, current, this.now(), requireTask(current, run.taskId, 'running'))
  }

  /**
   * Reserve a unique review before asking the owner. Commit only its captured draft.
   * @param id - Workspace identity.
   * @param draft - Ordered titles, checks and constraints presented together.
   * @param fromSeq - Durable tool call in the primary Session.
   * @param command - Proposing Agent and step.
   * @param base - Revision at model request time.
   * @param signal - Cancellation of the originating tool.
   * @param ask - Existing owner question channel.
   * @param closeChildren - Optional approved child closure.
   * @returns The atomically confirmed plan and task revision.
   */
  async reviewPlan(id: WorkspaceId, draft: Draft, fromSeq: number, command: ProjectCommand, base: number,
    signal: AbortSignal, ask: (proposal: Draft, revision: number, deadline: number) => Promise<ReviewOutcome>,
    closeChildren?: ChildClosure): Promise<ProjectPlan> {
    const snapshot = draftPlan.parse(draft)
    const review = await this.change(id, command, 'plan', id, (current) => {
      if (current.sessionId !== command.sessionId || command.actor !== current.sessionId
        || base !== (currentPlanOf(current)?.revision ?? 0)) {
        throw new ProjectCommandError('stale', 'revise', 'review-against-current-plan')
      }
      const last = lastReview(current)
      if (last?.action === 'plan-review.pending' || current.audit.some(row => row.action === 'plan-review.pending'
        && row.sessionId === current.sessionId && row.commandId === command.commandId)
        || current.plans.some(plan => plan.fromSeq === fromSeq && plan.sourceSessionId === undefined)) {
        throw new ProjectCommandError('pending', 'revise', 'request-new-proposal')
      }
      if (hasActivePlanRun(current)) {
        throw new ProjectCommandError('running', 'revise', 'finish-active-plan-runs')
      }
      const revision = Math.max(current.plans.at(-1)?.revision ?? 0, Number(last?.to ?? 0)) + 1
      const key = planKey(id, revision, fromSeq, snapshot)
      const at = this.now()
      const expiresAt = at + this.limits.maxRunDurationMs
      return [appendAudit(current, command, 'plan-review.pending', key, String(base), String(revision), String(expiresAt), at),
        { key, revision, expiresAt }]
    })
    let outcome: ReviewOutcome = 'cancelled'
    try {
      signal.throwIfAborted()
      outcome = await ask(structuredClone(snapshot), review.revision, review.expiresAt)
      if (outcome !== 'approved') throw new ProjectCommandError('pending', 'revise', 'plan-review.' + outcome)
      return await this.savePlan(id, snapshot, fromSeq, command, closeChildren, base, { ...review, signal })
    } catch (error) {
      await this.updateExecution(id, (current) => {
        const row = lastReview(current)
        if (row?.action !== 'plan-review.pending' || row.target !== review.key) return current
        const at = this.now()
        const state = at >= review.expiresAt ? 'expired' : signal.aborted ? 'cancelled' : outcome === 'approved' ? 'invalid' : outcome
        const actor = state === 'declined' ? 'local-owner' : 'host'
        return appendAudit(current, { ...command, actor }, 'plan-review.' + state, row.target, row.from, row.to,
          error instanceof ProjectCommandError ? error.reason : state, at)
      })
      throw error
    }
  }

  /**
   * Save a plan and append one goal and ordered tasks as a single project write.
   * @param id - Workspace identity.
   * @param draft - Validated objective, constraints, and ordered tasks.
   * @param fromSeq - The primary Session's tool call position; replay returns the same plan.
   * @param command - Attribution; omit for trusted local callers without a Session command.
   * @param closeChildren - Approved closure to run after plan validation, if required.
   * @param baseRevision - Expected current revision before review, or 0 for no plan; omit for trusted unreviewed writes.
   * @returns the saved revision.
   */
  plan(id: WorkspaceId, draft: z.infer<typeof draftPlan>, fromSeq: number,
    command: ProjectCommand = localCommand(id), closeChildren?: ChildClosure, baseRevision?: number): Promise<ProjectPlan> {
    if (command.sessionId !== undefined) return Promise.reject(new ProjectCommandError('absent', 'plan', 'owner-review-required'))
    return this.savePlan(id, draft, fromSeq, command, closeChildren, baseRevision)
  }

  private savePlan(id: WorkspaceId, draft: Draft, fromSeq: number, command: ProjectCommand,
    closeChildren?: ChildClosure, baseRevision?: number, review?: Review): Promise<ProjectPlan> {
    return this.changeWithChildClosure(id, command, 'plan', id, closeChildren, (current, checkChildren) => {
      const pending = lastReview(current)
      if (review !== undefined) {
        review.signal.throwIfAborted()
        if (pending?.action !== 'plan-review.pending' || pending.target !== review.key || pending.commandId !== command.commandId
          || review.key !== planKey(id, review.revision, fromSeq, draft)) {
          throw new ProjectCommandError('stale', 'revise', 'review-against-current-plan')
        }
        if (this.now() < pending.at || this.now() >= review.expiresAt) {
          throw new ProjectCommandError('expired', 'revise', 'plan-review.expired')
        }
      }
      const same = current.plans.find(item => item.sourceSessionId === undefined && item.fromSeq === fromSeq)
      if (same !== undefined) return [current, same]
      const active = new Set(current.runs.filter(run => isActiveRun(run.status)).map(run => run.taskId))
      const currentRevision = currentPlanOf(current)?.revision
      if (baseRevision !== undefined && baseRevision !== (currentRevision ?? 0)) {
        throw new ProjectCommandError('stale', 'revise', 'review-against-current-plan')
      }
      for (const task of current.tasks.filter(item => item.plan !== undefined && item.plan.revision === currentRevision)) {
        checkChildren(current, task, 'revise')
      }
      if (current.tasks.some(task => task.plan !== undefined && active.has(task.id))) {
        throw new ProjectCommandError('running', 'revise', 'finish-active-plan-runs')
      }
      const revision = review?.revision ?? ((current.plans.at(-1)?.revision ?? 0) + 1)
      const next = { ...draftPlan.parse(draft), fromSeq, revision }
      const goal: ProjectGoal = {
        ...command, id: brandString<ProjectGoalId>(randomUUID()), projectId: id, description: draft.goal, status: 'active',
      }
      const now = Date.now()
      let last: ProjectTaskId | undefined
      const tasks = draft.steps.map((step, index) => {
        const task: ProjectTask = {
          ...command, id: brandString<ProjectTaskId>(['plan', revision, index].join('-')), projectId: id,
          goalId: goal.id, title: step.title, acceptance: [step.acceptance], plan: { revision, step: index },
          blockedBy: last === undefined ? [] : [last], status: 'backlog', evidence: [], createdAt: now, updatedAt: now,
        }
        last = task.id
        return task
      })
      let record = appendAudit({ ...current, plans: [...current.plans, next], goals: [...current.goals, goal],
        tasks: [...current.tasks, ...tasks] }, command, 'goal.created', goal.id, undefined, goal.status)
      if (review !== undefined) record = appendAudit(record, { ...command, actor: 'local-owner' },
        'plan-review.approved', review.key, String(baseRevision), String(revision), String(review.expiresAt), this.now())
      for (const task of tasks) record = appendAudit(record, command, 'task.created', task.id, undefined, task.status)
      const first = tasks[0]
      if (first === undefined) throw new Error('A validated project plan must have a task')
      return [moveTask(record, first, { to: 'ready' }, command).record, next]
    })
  }

  /**
   * Attach a successful inspection to the current ordered task and complete verification.
   * @param id - Workspace identity.
   * @param revision - Current revision of the primary Session's plan.
   * @param step - Zero-based position in the ordered plan.
   * @param receipt - Validated Session result with inspection call position for a conversation-driven Run.
   * @param command - Attribution; omit for trusted local callers without a Session command.
   * @param closeChildren - Approved closure to run after verification validation, if required.
   * @param reviewId - Current scoped report rechecked immediately before committing verification.
   */
  async verify(id: WorkspaceId, revision: number, step: number, receipt: z.infer<typeof evidence> & { callSeq?: number },
    command: ProjectCommand = localCommand(id), closeChildren?: ChildClosure, reviewId?: ProjectReviewId): Promise<void> {
    await this.changeWithChildClosure(id, command, 'verification', id, closeChildren, (current, checkChildren) => {
      const { callSeq, ...savedEvidence } = receipt
      const latest = current.plans.at(-1)
      const stepToVerify = latest?.steps[step]
      if (latest?.revision !== revision || latest.sourceSessionId !== undefined || receipt.seq <= latest.fromSeq) {
        throw new ProjectCommandError('absent', 'done', 'cite-evidence-after-current-plan')
      }
      if (stepToVerify === undefined || latest.steps.slice(0, step).some(item => item.evidence === undefined)) {
        throw new ProjectCommandError('backlog', 'done', 'complete-earlier-tasks')
      }
      if (latest.steps.some((item, index) => index !== step && item.evidence?.seq === receipt.seq)) {
        throw new ProjectCommandError('verifying', 'done', 'result-already-assigned')
      }
      const task = current.tasks.find(item => item.plan?.revision === revision && item.plan.step === step)
      let record = current
      if (task !== undefined) {
        checkChildren(current, task, 'done')
        if (task.status === 'done' && stepToVerify.evidence?.seq === receipt.seq && stepToVerify.evidence.sha256 === receipt.sha256) {
          return [current, undefined]
        }
        if (task.status !== 'running' && task.status !== 'verifying') {
          throw new ProjectCommandError(task.status, 'done', 'start-task-before-verification')
        }
        const run = task.runId === undefined ? undefined : requireRun(record, task.runId, 'succeeded')
        if (run?.startSeq !== undefined && (callSeq === undefined || callSeq <= run.startSeq || callSeq >= receipt.seq)) {
          throw new ProjectCommandError(task.status, 'done', 'cite-inspection-after-run-start')
        }
        if (run && current.operations.some(item => item.runId === run.id && (item.tool === 'write' || item.tool === 'edit')
          && item.state === 'committed' && item.resultRef && (callSeq ?? -1) <= item.resultRef.seq)) {
          throw new ProjectCommandError(task.status, 'done', 'inspect-after-latest-write')
        }
        const scope = this.automaticCodeReview ? reviewWrites(record, task.id) : undefined
        if (scope) {
          const blocked = reviewBlock(id, current, this.now(), task)
          if (blocked) throw new ProjectCommandError(task.status, 'done', blocked)
          if (scope.writes.some(item => item.runId === run?.id && item.resultRef && (callSeq ?? -1) <= item.resultRef.seq)) {
            throw new ProjectCommandError(task.status, 'done', 'inspect-after-latest-write')
          }
          const review = record.reviews.findLast(item => item.taskId === task.id)
          if (review?.verdict !== 'pass' || review.scopeHash !== scope.scopeHash || review.runId !== run?.id || review.id !== reviewId) {
            throw new ProjectCommandError(task.status, 'done', 'current-code-review-required')
          }
        }
        const withEvidence = { ...task, evidence: [...task.evidence, { ...savedEvidence, sessionId: current.sessionId }] }
        if (task.status === 'running') {
          if (run === undefined) throw new ProjectCommandError(task.status, 'done', 'run-required')
          if (record.operations.some(item => item.runId === run.id && outstandingOperation(item))) {
            throw new ProjectCommandError(task.status, 'done', 'operation-requires-reconciliation')
          }
          record = moveRun(record, run, 'succeeded', command).record
          const verifying = moveTask(record, withEvidence, { to: 'verifying' }, command)
          record = moveTask(verifying.record, verifying.task, { to: 'done' }, command).record
        } else {
          record = moveTask(record, withEvidence, { to: 'done' }, command).record
        }
      }
      const steps = latest.steps.map((task, index) => index === step ? { ...task, evidence: savedEvidence } : task)
      return [appendAudit({ ...record, plans: [...current.plans.slice(0, -1), { ...latest, steps }] },
        command, 'verification.recorded', task?.id ?? id), undefined]
    })
  }

  /**
   * Save or revoke an explicitly stated project decision and retain its source.
   * @param id - Workspace identity.
   * @param entry - validated decision key and value, or null for revocation.
   * @param sourceSeq - user Session event that requested the change.
   */
  async remember(id: WorkspaceId, entry: z.infer<typeof projectDecisionInput>, sourceSeq: number): Promise<void> {
    const recordedAt = Date.now()
    await this.updateLive(id, (current) => {
      this.assertRegistered(id)
      if (current.decisions.some(item => item.sourceSessionId === undefined && item.key === entry.key
        && item.sourceSeq === sourceSeq)) return current
      const decisions = [...current.decisions, { ...entry, sourceSeq, recordedAt }]
      const keys = new Map(decisions.filter(item => item.sourceSessionId === undefined).map(item => [item.key, item.value]))
      if ([...keys.values()].filter(value => value !== null).length > 12) {
        throw new Error('project decision capacity reached; revoke a superseded decision first')
      }
      return { ...current, decisions }
    })
  }

  /**
   * Read the registered project without exposing mutable storage objects.
   * @param id - Workspace identity.
   * @returns a detached record, or undefined for an absent or deleted project.
   */
  readProject(id: WorkspaceId): ProjectRecord | undefined {
    const current = this.visibleRecord(id)
    if (current === undefined) return
    return structuredClone(current)
  }

  /**
   * Reserve the primary reply after a successful handoff, before any model call.
   * @param id - Project workspace.
   * @param taskId - Task holding the child receipt.
   * @param command - Primary Host turn consuming the receipt.
   */
  async claimWorkerReply(id: WorkspaceId, taskId: ProjectTaskId, command: ProjectCommand): Promise<void> {
    await this.change(id, command, 'router', taskId, (current) => {
      const task = requireTask(current, taskId, 'reply')
      const route = task.routing
      if (command.actor !== 'host' || command.sessionId !== current.sessionId || command.turn === undefined
        || task.sessionId !== current.sessionId || task.status !== 'verifying' || !route?.worker?.output
        || route.replyTurn !== undefined || !current.runs.some(run => run.id === task.runId && run.status === 'succeeded')) {
        throw new ProjectCommandError(task.status, 'reply', 'receipt-unavailable')
      }
      const updated = { ...task, routing: { ...route, replyTurn: command.turn } }
      return [appendAudit(replaceTask(current, updated), command, 'router.reply', task.id), undefined]
    })
  }

  /** P-005 ceilings also bound routing checks. */
  get routingLimits(): Readonly<RunLimits> { return this.limits }

  /** Whether Worker file writes should enter the Standard automatic review gate. */
  get automaticCodeReview(): boolean { return this.limits.automaticCodeReview }

  /** Review depth used when a verification does not select Quick, Standard or Deep. */
  get defaultReviewLevel(): ReviewLevel { return this.limits.defaultReviewLevel }

  /**
   * Atomically audit selection and create at most one task for the owner request.
   * @param id - Project workspace.
   * @param command - Host attribution and stable request id.
   * @param route - Path, exclusions and optional task details.
   * @returns Task, null for an ordinary turn, undefined for a replay.
   */
  routeRequest(id: WorkspaceId, command: ProjectCommand, route: {
    kind: 'answer' | 'local' | 'plan' | 'worker' | 'room' | 'clarify' | 'refuse'
    reason: string
    title: string
    detail?: ProjectRouting
  }): Promise<ProjectTask | null | undefined> {
    return this.change<ProjectTask | null | undefined>(id, command, 'router', id, (current) => {
      if (command.actor !== 'host' || command.sessionId !== current.sessionId) {
        throw new ProjectCommandError('absent', route.kind, 'primary-required')
      }
      if (current.audit.some(row => row.action === 'router.selected' && row.commandId === command.commandId
        && row.sessionId === current.sessionId)) return [current, undefined]
      const at = this.now()
      const excluded = ['answer', 'local', 'plan', 'worker', 'room', 'clarify', 'refuse'].filter(key => key !== route.kind)
      const detail = route.detail === undefined ? undefined : routing.parse(route.detail)
      const taskId = brandString<ProjectTaskId>(randomUUID())
      let next = appendAudit(current, command, 'router.selected', detail ? taskId : id, excluded.join(','),
        route.kind, route.reason, at)
      if (!detail) return [next, null]
      const blocked = reviewBlock(id, current, at)
      if (blocked !== undefined) throw new ProjectCommandError('plan', route.kind, blocked)
      if (detail.worker && current.tasks.some(item => item.routing?.worker && (item.status === 'ready' || item.status === 'running'))) {
        throw new ProjectCommandError('running', route.kind, 'single-worker-required')
      }
      const goal: ProjectGoal = { ...command, id: brandString<ProjectGoalId>(randomUUID()), projectId: id,
        description: text.parse(route.title), status: 'draft' }
      const waiting = detail.kind === 'clarify'
      const task = taskSchema.parse({
        ...command, id: taskId, projectId: id, goalId: goal.id, title: goal.description,
        status: waiting ? 'waiting_input' : 'ready', acceptance: [detail.question ?? goal.description],
        blockedBy: [], evidence: [], createdAt: at, updatedAt: at, routing: detail,
        ...(waiting ? { missing: [detail.question] } : {}),
        ...(detail.worker ? { role: detail.worker.role, limits: {
          steps: this.limits.maxStepsPerRun, durationMs: this.limits.maxRunDurationMs,
        } } : {}),
      })
      next = appendAudit({ ...next, goals: [...next.goals, goal], tasks: [...next.tasks, task] },
        command, 'goal.created', goal.id, undefined, goal.status, undefined, at)
      next = appendAudit(next, command, 'task.created', task.id, undefined, task.status, undefined, at)
      if (detail.question) next = appendAudit(next, command, waiting ? 'router.escalated' : 'router.decided',
        task.id, undefined, task.status, detail.decision?.value ?? detail.reason, at)
      return [next, task]
    })
  }

  /**
   * Record an owner decision without authorizing tools.
   * @param id - Workspace containing the waiting task.
   * @param taskId - Task addressed by the owner.
   * @param command - Authenticated owner and primary conversation.
   * @param action - Judgment action.
   * @param value - Selected answer or clarification.
   * @returns Updated project task.
   */
  judge(id: WorkspaceId, taskId: ProjectTaskId, command: ProjectCommand,
    action: 'answer' | 'defer' | 'cancel' | 'revoke', value?: string): Promise<ProjectTask> {
    return this.change(id, command, 'router', taskId, (current) => {
      const task = requireTask(current, taskId, action)
      const detail = task.routing
      if (!detail?.question || command.actor !== 'local-owner' || command.sessionId !== current.sessionId
        || task.sessionId !== current.sessionId) throw new ProjectCommandError(task.status, action, 'owner-required')
      const at = this.now()
      let updated: ProjectTask
      if (detail.reviewId && (action === 'answer' || action === 'cancel')) {
        const run = task.runId && requireRun(current, task.runId, action)
        const report = current.reviews.findLast(item => item.taskId === task.id)
        if (task.status !== 'waiting_input' || !run || run.status !== 'paused' || report?.id !== detail.reviewId
          || report.resolution) throw new ProjectCommandError(task.status, action, 'not-waiting')
        if (action === 'cancel') {
          const closed = moveRun(current, run, 'cancelled', command, 'owner-cancelled', at)
          const cancelled = moveTask(closed.record, task, { to: 'cancelled' }, command)
          return [appendAudit(cancelled.record, command, 'router.cancel', task.id), cancelled.task]
        }
        const answer = text.parse(value)
        const { routing: _routing, ...rest } = task
        updated = { ...rest, updatedAt: at, missing: [answer] }
        const reviews = current.reviews.map(item => item.id === report.id ? {
          ...item, state: 'resolved' as const, resolution: { actor: 'local-owner' as const, answer, at },
        } : item)
        if (report.round >= this.limits.maxReviewRounds || answer === 'Revise the plan') {
          const closed = moveRun({ ...current, reviews }, run, 'failed', command, 'review-revision-required', at)
          const blocked = moveTask(closed.record, updated, { to: 'blocked', missing: [answer] }, command)
          return [appendAudit(blocked.record, command, 'router.answer', task.id, task.status, 'blocked', answer, at), blocked.task]
        }
        return [appendAudit(replaceTask({ ...current, reviews }, updated), command, 'router.answer',
          task.id, task.status, updated.status, answer, at), updated]
      }
      if (action === 'revoke') {
        const decision = detail.decision
        if (!decision?.reversible || decision.revokedAt !== undefined || decision.source !== 'router') {
          throw new ProjectCommandError(task.status, action, 'not-reversible')
        }
        updated = { ...task, updatedAt: at, routing: { ...detail, decision: { ...decision, revokedAt: at } } }
      } else {
        if (task.status !== 'waiting_input' || detail.decision || (detail.deferred && action === 'defer')) {
          throw new ProjectCommandError(task.status, action, 'not-waiting')
        }
        if (action === 'answer') {
          const blocked = reviewBlock(id, current, at, task)
          if (blocked !== undefined) throw new ProjectCommandError(task.status, action, blocked)
          const { missing: _missing, ...rest } = task
          updated = { ...rest, status: 'ready', updatedAt: at, routing: { ...detail, deferred: false,
            decision: { source: 'owner', at, value: text.parse(value), confidence: 1, reversible: false } } }
        } else updated = { ...task, status: action === 'cancel' ? 'cancelled' : task.status, updatedAt: at,
          routing: { ...detail, deferred: action === 'defer' } }
      }
      const next = appendAudit(replaceTask(current, updated), command, 'router.' + action,
        task.id, task.status, updated.status, updated.routing?.decision?.value, at)
      return [next, updated]
    })
  }

  /**
   * List durable project tasks in creation order.
   * @param id - Workspace identity.
   * @returns a detached list, empty for an absent project.
   */
  listTasks(id: WorkspaceId): ProjectTask[] {
    return this.readProject(id)?.tasks ?? []
  }

  /**
   * Create a goal in an existing project.
   * @param id - Workspace identity.
   * @param input - Goal description.
   * @param command - Command attribution.
   * @returns the created goal.
   */
  createGoal(id: WorkspaceId, input: { description: string }, command: ProjectCommand): Promise<ProjectGoal> {
    const goalId = brandString<ProjectGoalId>(randomUUID())
    const item: ProjectGoal = { ...command, id: goalId, projectId: id, description: text.parse(input.description), status: 'draft' }
    return this.change(id, command, 'goal', item.id, current => [
      appendAudit({ ...current, goals: [...current.goals, item] }, command, 'goal.created', item.id, undefined, item.status),
      item,
    ])
  }

  /**
   * Create a backlog task. Missing criteria are allowed until readiness is requested.
   * @param id - Workspace identity.
   * @param input - Task goal, criteria, dependencies and optional assignment fields.
   * @param command - Command attribution.
   * @returns the created task.
   */
  createTask(id: WorkspaceId, input: ProjectTaskInput, command: ProjectCommand): Promise<ProjectTask> {
    const taskId = brandString<ProjectTaskId>(randomUUID())
    return this.change(id, command, 'task', taskId, (current) => {
      if (!current.goals.some(item => item.id === input.goalId)) throw new ProjectCommandError('absent', 'backlog', 'invalid-reference')
      const now = Date.now()
      const item = taskSchema.parse({
        ...input, ...command, id: taskId, projectId: id, status: 'backlog',
        blockedBy: input.blockedBy ?? [], evidence: [], createdAt: now, updatedAt: now,
      })
      const tasks = [...current.tasks, item]
      const reason = invalidDependencies(tasks)
      if (reason !== undefined) throw new ProjectCommandError('absent', 'backlog', reason)
      return [appendAudit({ ...current, tasks }, command, 'task.created', item.id, undefined, item.status), item]
    })
  }

  /**
   * Move a task through an allowed edge. Block or cancel closes its active run.
   * @param id - Workspace identity.
   * @param taskId - Task in that project.
   * @param request - Requested state, optional readiness dependencies, and required missing items for waiting or blocking.
   * @param command - Command attribution.
   * @param closeChildren - Approved closure to run after transition validation, if required.
   * @returns the updated task.
   */
  transitionTask(id: WorkspaceId, taskId: ProjectTaskId, request: ProjectTaskTransition, command: ProjectCommand,
    closeChildren?: ChildClosure): Promise<ProjectTask> {
    return this.changeWithChildClosure(id, command, 'task', taskId, closeChildren, (current, checkChildren) => {
      const task = requireTask(current, taskId, request.to)
      if (task.routing && (task.status === 'waiting_input' || request.to === 'ready')) {
        throw new ProjectCommandError(task.status, request.to, 'router-control-required')
      }
      if (request.to === 'done' || request.to === 'cancelled') checkChildren(current, task, request.to)
      const active = current.runs.find(run => run.taskId === taskId && isActiveRun(run.status))
      if (request.to === 'running' && active?.status !== 'running') {
        throw new ProjectCommandError(task.status, request.to, 'run-required')
      }
      if (active !== undefined && (request.to === 'verifying' || request.to === 'failed')) {
        throw new ProjectCommandError(task.status, request.to, 'end-run-first')
      }
      if (request.to === 'ready' && (task.status === 'failed' || task.status === 'blocked')) {
        this.requireAttempt(current, task, request.to)
      }
      const next = moveTask(current, task, request, command)
      const record = active !== undefined && (request.to === 'blocked' || request.to === 'cancelled')
        ? moveRun(next.record, active, 'cancelled', command).record : next.record
      return [record, next.task]
    })
  }

  /**
   * Record a new attempt and reserve the task's active run slot.
   * @param id - Workspace identity.
   * @param taskId - Ready task for immediate execution, or assigned task for queuing.
   * @param input - Executor, optional model, queue state, and primary Session start-call event position.
   * @param command - Command attribution.
   * @param reassign - For a Team reassignment, attribute the release and drain the old executor after validating the replacement.
   * @returns the durable run. This command does not execute tools.
   */
  startRun(id: WorkspaceId, taskId: ProjectTaskId, input: {
    executor: string
    model?: string
    initial?: 'queued' | 'running'
    startSeq?: number
    reviewBase?: string
  }, command: ProjectCommand, reassign?: { stopOwner: () => Promise<void>; command: ProjectCommand }): Promise<ProjectRun> {
    return this.changeAfterPreparation(id, command, 'task', taskId, (before) => {
      const current = reassign === undefined ? before : this.releaseTeamAttempt(before, taskId, reassign.command)
      const state = input.initial ?? 'running'
      const task = requireTask(current, taskId, state)
      const blocked = reviewBlock(id, current, this.now(), task)
      if (blocked !== undefined) throw new ProjectCommandError(task.status, state, blocked)
      if (task.routing?.reviewId) throw new ProjectCommandError(task.status, state, 'review-decision-required')
      if (task.routing && (task.sessionId !== current.sessionId || (task.runId !== undefined && task.status === 'ready'))) {
        throw new ProjectCommandError(task.status, state, 'dispatch-unavailable')
      }
      if (task.routing?.decision && (task.routing.decision.revokedAt !== undefined || command.actor !== 'host'
        || command.sessionId !== current.sessionId || input.executor !== current.sessionId)) {
        throw new ProjectCommandError(task.status, state, 'decision-inactive')
      }
      if (task.routing?.worker && (command.actor !== 'host' || !command.sessionId || command.sessionId === current.sessionId
        || input.executor !== command.sessionId || current.runs.some(run => isActiveRun(run.status)
          && run.taskId !== taskId && current.tasks.some(item => item.id === run.taskId && item.routing?.worker)))) {
        throw new ProjectCommandError(task.status, state, 'single-worker-required')
      }
      if (task.plan !== undefined && lastReview(current) !== undefined
        && (input.executor !== current.sessionId || command.sessionId !== current.sessionId || command.actor !== current.sessionId)) {
        throw new ProjectCommandError(task.status, state, 'plan-session-mismatch')
      }
      const active = current.runs.find(run => run.taskId === taskId && isActiveRun(run.status))
      if (task.teamTask !== undefined && (task.teamTask.closeReason !== undefined
        || current.runs.some(run => run.sessionId === command.sessionId && run.taskId !== taskId && isActiveRun(run.status)))) {
        throw new ProjectCommandError(task.status, state, 'team-executor-unavailable')
      }
      if (state === 'running' && active?.status === 'paused' && task.status === 'waiting_input'
        && input.executor === active.executor && command.sessionId === active.sessionId) {
        const resumed = moveRun(current, active, 'running', command)
        return [moveTask(resumed.record, task, { to: 'running' }, command).record, resumed.run]
      }
      if (active !== undefined) {
        throw new ProjectCommandError(task.status, state, 'active-run')
      }
      this.requireAttempt(current, task, state)
      if (state === 'queued' ? task.status !== 'assigned' : task.status !== 'ready') {
        throw new ProjectCommandError(task.status, state, 'task-not-ready')
      }
      const run = runSchema.parse({
        ...command, id: randomUUID(), taskId, executor: input.executor, status: state, startedAt: this.now(), steps: 0,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.startSeq === undefined ? {} : { startSeq: input.startSeq }),
        reviewBase: current.runs.find(item => item.taskId === taskId && !item.review)?.reviewBase ?? input.reviewBase,
      })
      let next = appendAudit({ ...current, runs: [...current.runs, run] }, command, 'run.created', run.id, undefined, state)
      const assigned = { ...task, runId: run.id }
      if (state === 'running') next = moveTask(next, assigned, { to: 'running' }, command).record
      else next = replaceTask(next, assigned)
      return [next, run]
    }, reassign?.stopOwner)
  }

  private attemptsRemaining(current: ProjectRecord, task: ProjectTask): number {
    const limit = task.limits?.attempts ?? this.limits.maxRetriesPerTask
    const used = current.runs.filter(run => run.taskId === task.id && !run.review).length
    return Math.max(0, limit - used)
  }

  private requireMemberRun(current: ProjectRecord, run: ProjectRun, phase: 'pending' | 'executing'): void {
    const task = requireTask(current, run.taskId, phase)
    if (!activeTeamRun(current, run, task)) throw new ProjectCommandError('inactive', phase, 'active-team-run-required')
    if (this.expired(run, task, this.now())) throw new ProjectCommandError(run.status, phase, 'grant-expired')
  }

  private requireReviewedRun(id: WorkspaceId, current: ProjectRecord, runId?: ProjectRunId): void {
    const run = runId === undefined ? undefined : requireRun(current, runId, 'executing')
    const task = run && requireTask(current, run.taskId, 'executing')
    if (run?.review) throw new ProjectCommandError('plan', 'executing', 'read-only-review')
    if (task?.routing) throw new ProjectCommandError('plan', 'executing', 'text-only-response')
    const blocked = reviewBlock(id, current, this.now(), task)
    if (blocked !== undefined) throw new ProjectCommandError('plan', 'executing', blocked)
    if (lastReview(current) !== undefined && run?.status !== 'running' && current.tasks.some(task =>
      task.plan?.revision === currentPlanOf(current)?.revision && task.status !== 'done')) {
      throw new ProjectCommandError('plan', 'executing', 'start-confirmed-task-first')
    }
  }

  private requireAttempt(current: ProjectRecord, task: ProjectTask, to: string): void {
    if (this.attemptsRemaining(current, task) === 0) throw new ProjectCommandError(task.status, to, 'retry-limit-reached')
  }

  /**
   * Close attempts owned by this exact Session turn. A disposed Host leaves
   * its attempt open for cold reconciliation.
   * @param id - Project Workspace identity.
   * @param command - Durable end-event attribution and Session turn.
   * @param reason - Normalized turn outcome.
   */
  async finishTurn(id: WorkspaceId, command: ProjectCommand & { sessionId: SessionId; turn: number },
    reason: 'completed' | 'user' | 'disposed' | 'error' | 'interrupted' | 'project-limit'): Promise<void> {
    if (reason === 'disposed') return
    await this.settleRuns(id, command, run => run.sessionId === command.sessionId && run.turn === command.turn,
      reason === 'project-limit' ? 'error' : reason)
  }

  /**
   * Reconcile the primary Session before a freshly opened Agent can run.
   * Queued, provisioning and running attempts are interrupted; a deliberate
   * pause stays resumable.
   * @param id - Project Workspace identity.
   * @param sessionId - Fresh Agent's primary Session identity.
   */
  async interruptRuns(id: WorkspaceId, sessionId: SessionId): Promise<void> {
    await this.settleRuns(id, { ...localCommand(sessionId), sessionId }, run => (run.sessionId ?? run.executor) === sessionId,
      'interrupted')
  }

  private async settleRuns(id: WorkspaceId, command: ProjectCommand, matches: (run: ProjectRun) => boolean,
    reason: 'completed' | 'user' | 'error' | 'interrupted'): Promise<void> {
    const workers = new Set(this.visibleRecord(id)?.tasks.filter(task => task.routing?.worker).map(task => task.id))
    const outstanding = (run: ProjectRun) => isActiveRun(run.status) && matches(run)
      && (reason === 'user' || run.status !== 'paused' || (reason === 'interrupted' && workers.has(run.taskId)))
    if (!this.visibleRecord(id)?.runs.some(outstanding)) return
    await this.change(id, command, 'run', command.correlationId, (current) => {
      let record = current
      for (const run of current.runs.filter(outstanding)) {
        if (run.review) {
          record = moveRun(record, run, 'cancelled', command, reason).record
          continue
        }
        const task = requireTask(record, run.taskId, reason)
        const lastEffect = record.operations.findLast(item => item.runId === run.id && item.turn === run.turn
          && item.tool !== 'job_list' && item.tool !== 'job_output')
        const failedWrite = lastEffect?.state === 'failed' && lastEffect.reason !== 'not-dispatched'
          && (lastEffect.tool === 'write' || lastEffect.tool === 'edit')
        const cause = reason !== 'completed' ? reason : failedWrite ? 'file-write-failed'
          : lastEffect?.state === 'failed' || lastEffect?.state === 'unknown' || lastEffect?.commandFailed === true
            ? 'tool-error' : reason
        const outcome = cause === 'completed' ? 'paused' : cause === 'user' ? 'cancelled' : 'failed'
        const taskStatus = task.routing && cause === 'interrupted' ? 'blocked' : outcome === 'paused' ? 'waiting_input' : outcome
        const source = { ...command, ...(command.step === undefined && run.step !== undefined ? { step: run.step } : {}) }
        if (run.sessionId !== undefined && run.turn !== undefined) {
          record = checkpointRuns(record, { sessionId: run.sessionId, turn: run.turn, step: run.step ?? 0 })
        }
        const saved = requireRun(record, run.id, outcome)
        record = moveRun(record, saved, outcome, source, cause).record
        if (task.status !== taskStatus) {
          const change: ProjectTaskTransition = taskStatus === 'blocked'
            ? { to: 'blocked', missing: ['Interrupted dispatch. Inspect the receipt before retrying.'] }
            : taskStatus === 'waiting_input'
              ? { to: taskStatus, missing: ['Continue the task or provide verification in the next turn.'] }
              : { to: taskStatus }
          record = moveTask(record, task, change, source).record
        }
      }
      return [record, undefined]
    })
  }


  /**
   * Move an active run through queue, provisioning, execution or pause.
   * @param id - Workspace identity.
   * @param runId - Run in that project.
   * @param to - Requested active state. Use endRun for an outcome.
   * @param command - Command attribution.
   * @returns the updated attempt.
   */
  transitionRun(id: WorkspaceId, runId: ProjectRunId, to: Extract<ProjectRun['status'],
    'queued' | 'provisioning' | 'running' | 'paused'>, command: ProjectCommand): Promise<ProjectRun> {
    return this.change(id, command, 'run', runId, (current) => {
      const run = requireRun(current, runId, to)
      if (run.review) throw new ProjectCommandError(run.status, to, 'read-only-review')
      const task = requireTask(current, run.taskId, to)
      const blocked = reviewBlock(id, current, this.now(), task)
      if (to !== 'paused' && blocked !== undefined) throw new ProjectCommandError(run.status, to, blocked)
      if (task.routing?.worker && (command.actor !== 'local-owner' || command.sessionId !== current.sessionId)) {
        throw new ProjectCommandError(run.status, to, 'owner-required')
      }
      const next = moveRun(current, run, to, command)
      return [to === 'running' && task.status === 'assigned'
        ? moveTask(next.record, task, { to: 'running' }, command).record : next.record, next.run]
    })
  }

  /**
   * Stop an in-flight or paused handoff when its P-005 deadline elapses between steps.
   * @param id - Workspace.
   * @param runId - Worker attempt.
   * @param command - Host attribution.
   */
  async stopWorker(id: WorkspaceId, runId: ProjectRunId, command: ProjectCommand): Promise<void> {
    await this.change(id, command, 'run', runId, (current) => {
      const run = requireRun(current, runId, 'limit_stopped')
      const task = requireTask(current, run.taskId, 'limit_stopped')
      if (!task.routing?.worker || command.sessionId !== run.sessionId || command.actor !== 'host') {
        throw new ProjectCommandError(run.status, 'limit_stopped', 'worker-required')
      }
      const at = this.now()
      const reason = 'duration-limit'
      const next = moveRun(current, run, 'limit_stopped', command, reason, at)
      return [moveTask(next.record, task, { to: 'failed' }, command, { at, reason }).record, undefined]
    })
  }

  /**
   * End a Worker run while keeping its task blocked for owner inspection.
   * @param id - Workspace identity.
   * @param runId - Worker attempt.
   * @param command - Command attribution.
   * @param missing - Bounded explanation that must be resolved before retry.
   * @returns the ended attempt.
   */
  endRunBlocked(id: WorkspaceId, runId: ProjectRunId, command: ProjectCommand, missing: string): Promise<ProjectRun> {
    const detail = missing.trim().slice(0, 600)
    if (!detail) throw new ProjectCommandError('running', 'blocked', 'missing-reason-required')
    return this.change(id, command, 'run', runId, (current) => {
      const run = requireRun(current, runId, 'failed')
      if (run.review) throw new ProjectCommandError(run.status, 'failed', 'read-only-review')
      const task = requireTask(current, run.taskId, 'failed')
      const next = moveRun(current, run, 'failed', command, 'verification-unknown')
      const blocked = moveTask(next.record, task, { to: 'blocked', missing: [detail] }, command)
      return [blocked.record, next.run]
    })
  }

  /**
   * End a run and publish its task result in the same write. Success enters verification.
   * @param id - Workspace identity.
   * @param runId - Run in that project.
   * @param outcome - Terminal run status.
   * @param command - Command attribution.
   * @param receipt - Source evidence for this attempt. Required for success.
   * @param workerOutput - Bounded text from the attested child message.
   * @returns the ended attempt.
   */
  endRun(id: WorkspaceId, runId: ProjectRunId, outcome: ProjectRunOutcome, command: ProjectCommand,
    receipt?: ProjectEvidence, workerOutput?: string): Promise<ProjectRun> {
    return this.change(id, command, 'run', runId, (current) => {
      const run = requireRun(current, runId, outcome)
      if (run.review) throw new ProjectCommandError(run.status, outcome, 'read-only-review')
      const task = requireTask(current, run.taskId, outcome)
      if (outcome === 'succeeded' && this.automaticCodeReview && reviewWrites(current, task.id)) {
        throw new ProjectCommandError(task.status, outcome, 'current-code-review-required')
      }
      const next = moveRun(current, run, outcome, command)
      if (outcome === 'succeeded' && receipt === undefined) {
        throw new ProjectCommandError(run.status, outcome, 'verification-required')
      }
      if (receipt !== undefined && receipt.sessionId !== (task.routing?.worker ? run.sessionId : current.sessionId)) {
        throw new ProjectCommandError(run.status, outcome, 'invalid-reference')
      }
      const to = outcome === 'succeeded' ? 'verifying' : outcome === 'cancelled' ? 'cancelled' : 'failed'
      const withEvidence = receipt === undefined ? task : { ...task, evidence: [...task.evidence, sourceEvidence.parse(receipt)] }
      if (workerOutput !== undefined && withEvidence.routing?.worker && outcome === 'succeeded') {
        withEvidence.routing = { ...withEvidence.routing, worker: { ...withEvidence.routing.worker, output: workerOutput.slice(0, 4000) } }
      }
      const moved = moveTask(next.record, withEvidence, { to }, command)
      if (to === 'verifying' && task.routing && !task.routing.worker && !task.plan && !task.teamTask && receipt?.tool === 'assistant/message') {
        return [moveTask(moved.record, moved.task, { to: 'done' }, command).record, next.run]
      }
      return [moved.record, next.run]
    })
  }

  /**
   * Append a version of a project-relative artifact, never editing an older one.
   * @param id - Workspace identity.
   * @param input - The run, location, hash, status and evidence for the new version.
   * @param command - Command attribution.
   * @returns the stored version.
   */
  recordArtifact(id: WorkspaceId, input: ProjectArtifactInput, command: ProjectCommand): Promise<ProjectArtifact> {
    const artifactId = brandString<ProjectArtifactId>(randomUUID())
    return this.change(id, command, 'artifact', artifactId, current => appendArtifact(current, id, artifactId, input, command))
  }

  /**
   * Show available decisions and outstanding receipts without opening any files.
   * @param id - Project Workspace identity.
   * @returns Per-version hints. Only the write command confirms that evidence is still available.
   */
  reportReviews(id: WorkspaceId): ReadonlyMap<ProjectArtifactId, ReportHint> {
    const record = this.visibleRecord(id)
    const result = new Map<ProjectArtifactId, ReportHint>()
    if (!record?.artifacts.length) return result
    for (const [key, { inspection, pending }] of reportState(id, record, this.now())) {
      result.set(key, {
        ...(inspection ? { deliveryReadSeq: inspection.seq } : {}),
        ...(pending ? { deliveryPending: true } : {}),
      })
    }
    return result
  }

  /**
   * Apply a local decision to the exact version inspected. Nothing is written to the project directory.
   * @param id - Owner Workspace identity.
   * @param request - Selected version, digest and one explicit transition.
   * @param source - Host ownership check and independent Session and working file inspection.
   * @returns The appended version or a receipt acknowledgement.
   */
  async reviewArtifact(id: WorkspaceId, request: {
    artifactId: ProjectArtifactId
    sha256: string
    to: Exclude<ProjectArtifact['status'], 'draft'> | 'checked'
  }, source: {
    authorize: () => boolean
    inspect: (file: ProjectArtifact, receipt: ProjectEvidence) => Promise<'ready' | 'changed' | 'unavailable'>
  }): Promise<ReportReceipt> {
    const { artifactId, sha256, to } = request
    const before = this.visibleRecord(id)
    if (!before || !source.authorize()) throw new ProjectCommandError('absent', to, 'history-unavailable')
    const file = before.artifacts.find(item => item.id === artifactId)
    if (!file || file.sha256 !== sha256 || file.projectId !== id) throw new ProjectCommandError('stale', to, 'history-changed')
    const review = reportState(id, before, this.now()).get(artifactId)
    if (to === 'checked') {
      if (!review?.pending) throw new ProjectCommandError(file.status, to, 'history-changed')
    } else {
      if (before.artifacts.findLast(item => item.path === file.path)?.id !== artifactId) {
        throw new ProjectCommandError(file.status, to, 'history-changed')
      }
      if (!ARTIFACT_EDGES[file.status].includes(to)) throw new ProjectCommandError(file.status, to, 'invalid-transition')
      if (!review?.inspection) throw new ProjectCommandError(file.status, to, 'history-busy')
      const inspected = await source.inspect(structuredClone(file), structuredClone(review.inspection))
      if (inspected !== 'ready') {
        throw new ProjectCommandError(file.status, to, inspected === 'changed' ? 'history-changed' : 'history-unavailable')
      }
    }
    const command = { ...localCommand(review.origin), sessionId: before.sessionId, turn: file.turn, step: file.step }
    return this.change<ReportReceipt>(id, command, 'artifact', artifactId, (current) => {
      if (!source.authorize()) throw new ProjectCommandError(file.status, to, 'history-unavailable')
      if (this.visibleRecord(id) !== before) throw new ProjectCommandError(file.status, to, 'history-changed')
      if (to === 'checked') return [appendAudit(current, command, 'artifact.checked', artifactId), { kind: 'checked' }]
      const { runId, path, bytes, evidence } = file
      const [record, item] = appendArtifact(current, id, brandString<ProjectArtifactId>(randomUUID()),
        { runId, path, bytes, sha256, evidence, status: to }, command)
      return [record, { kind: 'recorded', artifactId: item.id, status: item.status, version: item.version }]
    })
  }

  /**
   * Register a measured file from the primary Session's active turn.
   * Repeating an unchanged file returns its existing version.
   * @param id - Project Workspace identity.
   * @param file - Canonical project-relative path and measured content.
   * @param source - Artifact tool call attribution and Session position.
   * @returns The current immutable artifact version.
   */
  registerFileArtifact(id: WorkspaceId, file: {
    path: string
    sha256: string
    bytes: number
    seq: number
  },
  source: ProjectCommand & ProjectPosition): Promise<ProjectArtifact> {
    const artifactId = brandString<ProjectArtifactId>(randomUUID())
    return this.change(id, source, 'artifact', artifactId, (current) => {
      const active = current.runs.filter(run => run.status === 'running' && run.sessionId === source.sessionId && run.turn === source.turn)
      const run = active.length === 1 ? active[0] : undefined
      if (run === undefined || (current.sessionId !== source.sessionId && requireTask(current, run.taskId, 'artifact').teamTask === undefined)) {
        throw new ProjectCommandError('absent', 'draft', 'active-run-required')
      }
      const previous = current.artifacts.findLast(item => item.path === file.path)
      if (previous?.sha256 === file.sha256) {
        if (previous.runId === run.id || run.artifactIds?.includes(previous.id)) return [current, previous]
        const runs = current.runs.map(item => item.id === run.id
          ? { ...item, artifactIds: [...(item.artifactIds ?? []), previous.id] } : item)
        return [appendAudit({ ...current, runs }, source, 'artifact.reused', previous.id), previous]
      }
      const parsed = artifactSchema.safeParse({
        ...source, id: artifactId, projectId: id, runId: run.id,
        path: file.path, sha256: file.sha256, bytes: file.bytes, status: 'draft',
        version: (previous?.version ?? 0) + 1, createdAt: Date.now(),
        evidence: { tool: 'project_artifact', sessionId: source.sessionId, seq: file.seq, sha256: file.sha256 },
      })
      if (!parsed.success) throw new ProjectCommandError(previous?.status ?? 'absent', 'draft', 'invalid-artifact')
      const item = parsed.data
      return [appendAudit({ ...current, artifacts: [...current.artifacts, item] },
        source, 'artifact.recorded', item.id, previous?.status ?? 'absent', item.status), item]
    })
  }


  /**
   * Gather a complete local copy without reading the current working files or importing earlier history.
   * @param id - Source Workspace identity.
   * @param source - Owner-bound facts, version reader and deployment limits.
   * @returns A compact file if the project and its confirmed facts stayed unchanged.
   */
  async exportHistory(id: WorkspaceId, source: ProjectHistorySource): Promise<string> {
    const current = this.visibleRecord(id)
    const archive = this.exportProject(id)
    if (!current || !archive || this.deleting.has(id)) throw new ProjectCommandError('absent', 'history', 'history-unavailable')
    if (current.operations.some(outstandingOperation) || current.runs.some(item => isActiveRun(item.status))) {
      throw new ProjectCommandError('project', 'history', 'history-busy')
    }
    const memories = source.facts(current.sessionId)
    const text = await encodeHistory(archive, memories, source)
    if (this.deleting.has(id) || this.visibleRecord(id) !== current
      || JSON.stringify(archive) !== JSON.stringify(this.exportProject(id))
      || JSON.stringify(memories) !== JSON.stringify(source.facts(current.sessionId))) {
      throw new ProjectCommandError('project', 'history', 'history-changed')
    }
    return text
  }

  /**
   * Read the local owner's memory choice. Imported decisions never change this project's access.
   * @param id - Workspace identity.
   * @returns The current choice and its comparison token while the project is available.
   */
  memoryMode(id: WorkspaceId): { paused: boolean; revision: string } | undefined {
    const row = this.visibleRow(id)
    if (!row || this.deleting.has(id)) return
    return memoryModeOf(row, id)
  }

  /**
   * Save the pause and its audit entry together, preserving any separate read-only history.
   * @param id - Workspace identity.
   * @param owner - Current primary Session.
   * @param revision - Revision observed by the local owner before changing the choice.
   * @param paused - Whether to disallow new memory reads and writes.
   */
  async setMemoryPaused(id: WorkspaceId, owner: SessionId, revision: string, paused: boolean): Promise<void> {
    this.assertRegistered(id)
    let added: ProjectAudit[] = []
    await this.records.update(id, (row) => {
      this.assertRegistered(id)
      const record = liveProject(row)
      const mode = memoryModeOf(row, id)
      if (this.deleting.has(id) || record.sessionId !== owner || mode.revision !== revision || mode.paused === paused) {
        throw new ProjectCommandError('project', 'memory', 'memory-changed')
      }
      const live = appendAudit(record, localCommand(id), paused ? 'memory.paused' : 'memory.resumed', owner)
      added = live.audit.slice(record.audit.length)
      const history = 'live' in row ? row.importedHistory : undefined
      if (!paused && !history) return live
      return {
        format: 'pcs.project-local', version: 1, live,
        ...(paused ? { memoryPaused: true as const } : {}),
        ...(history ? { importedHistory: history } : {}),
      }
    })
    this.emitAudit(id, added)
  }

  /**
   * Distinguish a registered directory with no project from a reservation whose write has not settled.
   * @param id - Owner-selected destination.
   * @returns The current registration state, or a refusal while changing or after deletion.
   */
  historyDestination(id: WorkspaceId): 'unclaimed' | 'present' {
    this.assertRegistered(id)
    if (this.reservations.has(id) || this.deleting.has(id)) throw new ProjectCommandError('present', 'history', 'history-busy')
    return this.records.get(id) ? 'present' : 'unclaimed'
  }

  /**
   * Return the last local transfer without a matching owner acknowledgement.
   * @param id - Exact Workspace identity. Imported audit metadata cannot create a local receipt.
   * @returns A reference for the owner inbox, without exposing the imported content.
   */
  pendingHistory(id: WorkspaceId): { id: string; action: 'import' | 'remove'; at: number } | undefined {
    const record = this.visibleRecord(id)
    if (!record || this.deleting.has(id)) return
    const row = latestHistoryChange(record, id)
    if (!row || row.action === 'history.checked') return
    return { id: row.commandId, action: row.action === 'history.imported' ? 'import' : 'remove', at: row.at }
  }

  /**
   * Close one inbox item after its exact result was displayed and checked by the owner.
   * @param id - Destination workspace.
   * @param receipt - The transfer command the owner reviewed.
   */
  async confirmHistory(id: WorkspaceId, receipt: string): Promise<void> {
    this.assertRegistered(id)
    await this.updateLive(id, (record) => {
      this.assertRegistered(id)
      const row = latestHistoryChange(record, id)
      if (this.deleting.has(id) || !row || row.action === 'history.checked' || row.commandId !== receipt) {
        throw new ProjectCommandError('project', 'history', 'history-changed')
      }
      return appendAudit(record, { ...localCommand(id), sessionId: record.sessionId }, 'history.checked', receipt)
    })
  }

  /**
   * Read the separately held history of this destination only.
   * @param id - Destination Workspace identity.
   * @param limits - Current deployment limits for the file and its versions.
   * @returns Validated history, or undefined after removal.
   */
  readHistory(id: WorkspaceId, limits: ProjectHistoryLimits): ProjectHistory | undefined {
    const record = this.visibleRow(id)
    if (!record || !('live' in record) || this.deleting.has(id)) return
    const history = record.importedHistory
    if (!history) return
    if (history.destination !== id || history.owner !== record.live.sessionId) {
      throw new ProjectCommandError('project', 'history', 'invalid-history')
    }
    const file = decodeHistory(history.text, limits)
    if (file.sha256 !== history.sha256) throw new ProjectCommandError('project', 'history', 'invalid-history')
    return file
  }

  /**
   * Reserve a fresh primary and save the historical file with its receipt in one project write.
   * @param id - Registered destination without a project or active reservation.
   * @param text - Complete file selected by the owner.
   * @param limits - Deployment limits for the file and each version.
   * @param expected - When supplied, require the exact checksum from the owner's preview.
   * @returns Stored payload checksum. Inspect the destination after a missing reply.
   */
  async importHistory(id: WorkspaceId, text: string, limits: ProjectHistoryLimits, expected?: string): Promise<string> {
    this.requireEmptyDestination(id)
    const file = decodeHistory(text, limits)
    if (expected !== undefined && expected !== file.sha256) throw new ProjectCommandError('absent', 'history', 'history-changed')
    const owner = brandString<SessionId>(`session-${randomUUID()}`)
    const current = project.parse({ sessionId: owner, createdAt: this.now() })
    const fresh = appendAudit(current, { ...localCommand(id), sessionId: owner }, 'history.imported', file.sha256)
    await this.reserveNew(id, async () => {
      this.assertRegistered(id)
      await this.records.put(id, {
        format: 'pcs.project-local', version: 1, live: fresh,
        importedHistory: { destination: id, owner, sha256: file.sha256, text },
      })
      return owner
    })
    this.emitAudit(id, fresh.audit.slice(-1))
    return file.sha256
  }

  /**
   * Remove only the selected history while preserving the new project's work.
   * @param id - Destination Workspace identity.
   * @param sha256 - Checksum confirmed by the owner.
   */
  async forgetHistory(id: WorkspaceId, sha256: string): Promise<void> {
    this.assertRegistered(id)
    if (!this.records.get(id)) throw new ProjectCommandError('absent', 'history', 'history-unavailable')
    let added: ProjectAudit[] = []
    await this.records.update(id, (row) => {
      this.assertRegistered(id)
      if (!('live' in row) || this.deleting.has(id) || row.importedHistory?.sha256 !== sha256
        || row.importedHistory.destination !== id || row.importedHistory.owner !== row.live.sessionId) {
        throw new ProjectCommandError('project', 'history', 'history-changed')
      }
      const live = appendAudit(row.live, { ...localCommand(id), sessionId: row.live.sessionId }, 'history.removed', sha256)
      added = live.audit.slice(row.live.audit.length)
      return row.memoryPaused ? { format: 'pcs.project-local', version: 1, live, memoryPaused: true } : live
    })
    this.emitAudit(id, added)
  }

  private requireEmptyDestination(id: WorkspaceId): void {
    if (this.reservations.has(id) || this.visibleRecord(id) !== undefined || this.deletions.get(id) !== undefined) {
      throw new ProjectCommandError('present', 'import', 'destination-has-project')
    }
  }

  /**
   * Export project metadata without files, operation approvals, the ledger or Session logs.
   * @param id - Workspace identity.
   * @returns JSON data, or undefined for a missing project.
   */
  exportProject(id: WorkspaceId): ProjectArchive | undefined {
    const current = this.readProject(id)
    const workspace = this.workspace(id)
    if (current === undefined || workspace === undefined) return undefined
    const { operations: _operations, ...data } = current
    const plan = current.plans.at(-1)
    return {
      ...data, runs: portableRuns(data.runs), version: 1, projectId: id,
      brief: { name: workspace.title, ...(plan === undefined ? {} : { goal: plan.goal }), constraints: plan?.constraints ?? [] },
    }
  }

  /**
   * Import project metadata to a registered directory without a project.
   * Imported receipts retain their original Session and cannot verify new work.
   * @param id - Destination Workspace identity.
   * @param input - Parsed JSON supplied by the caller.
   * @returns the detached project assigned to the destination.
   */
  async importProject(id: WorkspaceId, input: unknown): Promise<ProjectRecord> {
    const parsed = projectArchive.safeParse(input)
    if (!parsed.success) throw new ProjectCommandError('absent', 'import', 'invalid-archive')
    const archive = parsed.data
    this.requireEmptyDestination(id)
    validateArchive(archive)
    const { version: _version, projectId, brief: _brief, ...source } = archive
    const record: ProjectRecord = {
      ...source, sessionId: brandString<SessionId>(`session-${randomUUID()}`), operations: [], runs: portableRuns(source.runs),
      plans: source.plans.map(item => ({ ...item, sourceSessionId: item.sourceSessionId ?? source.sessionId })),
      decisions: source.decisions.map(item => ({ ...item, sourceSessionId: item.sourceSessionId ?? source.sessionId })),
      goals: source.goals.map(item => ({ ...item, projectId: id })),
      tasks: source.tasks.map(item => ({ ...item, projectId: id })),
      artifacts: source.artifacts.map(item => ({ ...item, projectId: id })),
      reviews: source.reviews.map(item => ({ ...item, projectId: id })),
      audit: source.audit.map(item => item.target === projectId ? { ...item, target: id } : item),
    }
    await this.reserveNew(id, async () => {
      this.assertRegistered(id)
      await this.records.put(id, record)
      return record.sessionId
    })
    return structuredClone(record)
  }

  /**
   * Delete all project data while retaining only the deletion command metadata.
   * @param id - Workspace identity. Workspace deletion invokes this even after removing its registration.
   * @param command - Audit attribution. Omit for a registry-driven deletion.
   * @returns whether a project record was removed.
   */
  deleteProject(id: WorkspaceId, command?: ProjectCommand): Promise<boolean> {
    const previous = this.deleting.get(id)
    if (previous !== undefined) return previous
    const deletion = this.deleteKnown(id, command ?? localCommand(id))
    this.deleting.set(id, deletion)
    return deletion.finally(() => { this.deleting.delete(id) })
  }

  /**
   * Read the content-free deletion receipt.
   * @param id - Deleted project identity.
   * @returns the detached receipt, or undefined.
   */
  deletionAudit(id: WorkspaceId): ProjectAudit | undefined {
    const entry = this.deletions.get(id)
    if (entry === undefined) return undefined
    const { hiddenSessionIds: _ids, ...receipt } = entry
    return structuredClone(receipt)
  }

  /**
   * Collect current and stored subagents by parent, excluding independent forks.
   * @param primary - Project conversation to check before removal.
   * @returns The primary and its subagent descendants, each exactly once.
   */
  async removalSessions(primary: SessionId): Promise<ReadonlySet<SessionId>> {
    const children = new Map<SessionId, SessionId[]>()
    const stored = await this.ctx.sessionPersistence.list()
    const live = this.ctx.get('sessions')?.list() ?? []
    for (const { header } of [...stored, ...live]) {
      if (header.origin !== 'subagent' || header.parentSession === undefined) continue
      const group = children.get(header.parentSession) ?? []
      group.push(header.id)
      children.set(header.parentSession, group)
    }
    const removed = new Set([primary])
    for (const parent of removed) {
      for (const child of children.get(parent) ?? []) removed.add(child)
    }
    return removed
  }

  private async commitRemoval(id: WorkspaceId, primary: SessionId, receipt: ProjectAudit): Promise<void> {
    const removed = await this.removalSessions(primary)
    await this.deletions.put(id, { ...receipt, hiddenSessionIds: [...removed] })
    for (const session of removed) this.hiddenSessions.add(session)
    for (const session of removed) this.ctx.emit('session/hidden', session)
  }

  private async deleteKnown(id: WorkspaceId, command: ProjectCommand): Promise<boolean> {
    const pending = this.reservations.get(id)
    if (pending !== undefined) {
      try {
        await pending
      } catch (error) {
        if (!(error instanceof ProjectCommandError) || error.reason !== 'project-unavailable') throw error
      }
    }
    const record = this.records.get(id)
    if (record === undefined) return false
    if (this.deletions.get(id) === undefined) {
      await this.commitRemoval(id, liveProject(record).sessionId, { ...command, action: 'project.deleted', target: id, at: Date.now() })
    }
    this.liveWriteGrants.delete(id)
    this.prepared.delete(id)
    await this.side.removeProject(id)
    await this.ctx.parallel('workspace/project-deleted', id)
    return this.records.delete(id)
  }

  private async updateLive(id: WorkspaceId, change: (current: ProjectRecord) => ProjectRecord): Promise<void> {
    let added: ProjectAudit[] = []
    await this.records.update(id, (row) => {
      const prior = liveProject(row)
      const next = change(prior)
      added = next.audit.slice(prior.audit.length)
      return 'live' in row ? { ...row, live: next } : next
    })
    this.emitAudit(id, added)
  }

  private emitAudit(id: WorkspaceId, entries: readonly ProjectAudit[]): void {
    for (const entry of entries) {
      try {
        this.ctx.emit('workspace/project-audit', { workspaceId: id, entry })
      } catch (error) {
        this.ctx.logger.warn('Project audit observer failed (%s)', error instanceof Error ? error.name : 'unknown')
      }
    }
  }

  private visibleRecord(id: WorkspaceId): ProjectRecord | undefined {
    const row = this.visibleRow(id)
    return row === undefined ? undefined : liveProject(row)
  }

  private visibleRow(id: WorkspaceId): StoredProject | undefined {
    return this.workspace(id) === undefined || this.deletions.get(id) !== undefined ? undefined : this.records.get(id)
  }

  private assertRegistered(id: WorkspaceId): void {
    if (this.workspace(id) === undefined || this.deletions.get(id) !== undefined) {
      throw new ProjectCommandError('absent', 'write', 'project-unavailable')
    }
  }

  private async reserveNew(id: WorkspaceId, persist: () => Promise<SessionId>): Promise<SessionId> {
    this.assertRegistered(id)
    if (this.deleting.has(id)) throw new ProjectCommandError('present', 'write', 'project-deleting')
    const reservation = persist()
    this.reservations.set(id, reservation)
    try {
      return await reservation
    } finally {
      this.reservations.delete(id)
    }
  }

  private async changeWithChildClosure<T>(id: WorkspaceId, command: ProjectCommand, entity: string, target: string,
    closeChildren: ChildClosure | undefined, transform: (current: ProjectRecord, check: ChildCheck) => [ProjectRecord, T]): Promise<T> {
    const apply = (current: ProjectRecord) => transform(current, requireClosedChildren)
    if (closeChildren === undefined) return this.change(id, command, entity, target, apply)
    const parents = new Set<ProjectTaskId>()
    const collect: ChildCheck = (current, task, to) => {
      try {
        requireClosedChildren(current, task, to)
      } catch (error) {
        if (!(error instanceof ProjectCommandError) || error.reason !== 'open-team-tasks') throw error
        parents.add(task.id)
      }
    }
    await this.change(id, command, entity, target, (current) => {
      transform(current, collect)
      return [current, undefined]
    })
    for (const parent of parents) await closeChildren(parent)
    return this.change(id, command, entity, target, apply)
  }

  private async changeAfterPreparation<T>(id: WorkspaceId, command: ProjectCommand, entity: string, target: string,
    transform: (current: ProjectRecord) => [ProjectRecord, T], prepare?: () => Promise<void>): Promise<T> {
    if (prepare !== undefined) {
      await this.change(id, command, entity, target, (current) => {
        transform(current)
        return [current, undefined]
      })
      await prepare()
    }
    return this.change(id, command, entity, target, transform)
  }

  private async change<T>(id: WorkspaceId, command: ProjectCommand, entity: string, target: string,
    transform: (current: ProjectRecord) => [ProjectRecord, T]): Promise<T> {
    this.assertRegistered(id)
    if (this.records.get(id) === undefined) throw new ProjectCommandError('absent', 'write', 'project-unavailable')
    let result: { kind: 'changed'; value: T } | { kind: 'rejected'; error: ProjectCommandError } | undefined
    await this.updateLive(id, (current) => {
      this.assertRegistered(id)
      if (this.deleting.has(id)) throw new ProjectCommandError('present', 'write', 'project-deleting')
      try {
        if (command.sessionId && current.runs.some(run => run.review && run.sessionId === command.sessionId)) {
          throw new ProjectCommandError('review', entity, 'read-only-review')
        }
        const [record, value] = transform(current)
        result = { kind: 'changed', value }
        return record
      } catch (error) {
        if (!(error instanceof ProjectCommandError)) throw error
        result = { kind: 'rejected', error }
        return appendAudit(current, command, `${entity}.rejected`, target, error.from, error.to, error.reason)
      }
    })
    if (result === undefined) throw new Error('project update returned without an outcome')
    if (result.kind === 'rejected') throw result.error
    return structuredClone(result.value)
  }
}

type ReportHint = { deliveryReadSeq?: number; deliveryPending?: true }
type ReportReceipt = { kind: 'checked' } | {
  kind: 'recorded'
  artifactId: ProjectArtifactId
  version: number
  status: ProjectArtifact['status']
}
type ReportState = {
  origin: ProjectArtifactId
  pending?: true
  inspection?: ProjectEvidence
}

function reportState(id: WorkspaceId, record: ProjectRecord, now: number): Map<ProjectArtifactId, ReportState> {
  const status = new Map<ProjectArtifactId, ReportState>()
  const sources = artifactSources(record)
  const latest = new Map<string, ProjectArtifact>()
  const decisions = new Map<string, ProjectArtifact>()
  for (const item of record.artifacts) {
    latest.set(item.path, item)
    if (item.status !== 'draft' && sources.has(item.id)) decisions.set(item.path, item)
  }
  const checked = new Set(record.audit.filter(entry => entry.action === 'artifact.checked' && entry.actor === 'local-owner'
    && entry.sessionId === record.sessionId).map(entry => entry.target))
  for (const item of decisions.values()) {
    const origin = sources.get(item.id)
    if (origin && !checked.has(item.id)) status.set(item.id, { origin: origin.id, pending: true })
  }
  const plan = currentPlanOf(record)
  if (!plan || lastReview(record)?.action !== 'plan-review.approved' || reviewBlock(id, record, now)
    || record.runs.some(run => isActiveRun(run.status)) || record.operations.some(outstandingOperation)) return status
  const tasks = record.tasks.filter(task => task.plan?.revision === plan.revision)
  if (tasks.length !== plan.steps.length || tasks.some(task => task.status !== 'done' || reviewWrites(record, task.id))) return status
  const runs = new Map(record.runs.map(run => [run.id, run]))
  for (const item of latest.values()) {
    const source = sources.get(item.id)
    const run = runs.get(item.runId)
    if (!source || item.projectId !== id || !item.bytes || !/\.(?:md|txt|rst)$/iu.test(item.path)
      || !ARTIFACT_EDGES[item.status].length || run?.status !== 'succeeded' || run.review || run.sessionId !== record.sessionId) continue
    const task = tasks.find(entry => entry.id === run.taskId && entry.runId === run.id)
    const result = task?.plan && plan.steps[task.plan.step]?.evidence
    if (result?.tool !== 'read' || result.seq <= source.evidence.seq) continue
    const inspection = task?.evidence.find(entry => entry.sessionId === record.sessionId && entry.seq === result.seq
      && entry.tool === result.tool && entry.sha256 === result.sha256)
    if (inspection) status.set(item.id, { ...status.get(item.id), origin: source.id, inspection })
  }
  return status
}

function appendArtifact(current: ProjectRecord, id: WorkspaceId, artifactId: ProjectArtifactId,
  input: ProjectArtifactInput & Pick<ProjectArtifact, 'bytes'>, command: ProjectCommand): [ProjectRecord, ProjectArtifact] {
  if (requireRun(current, input.runId, input.status).review) {
    throw new ProjectCommandError('review', input.status, 'read-only-review')
  }
  const previous = current.artifacts.findLast(item => item.path === input.path)
  const from = previous?.status ?? 'absent'
  const newContents = previous === undefined || previous.sha256 !== input.sha256
  if (newContents ? input.status !== 'draft' : !ARTIFACT_EDGES[previous.status].includes(input.status)) {
    throw new ProjectCommandError(from, input.status, 'invalid-transition')
  }
  if (input.evidence.sessionId !== current.sessionId) {
    throw new ProjectCommandError(from, input.status, 'invalid-reference')
  }
  const parsed = artifactSchema.safeParse({
    ...input, ...command, id: artifactId, projectId: id, version: (previous?.version ?? 0) + 1, createdAt: Date.now(),
  })
  if (!parsed.success) throw new ProjectCommandError(from, input.status, 'invalid-artifact')
  const item = parsed.data
  const record = { ...current, artifacts: [...current.artifacts, item] }
  return [appendAudit(record, command, 'artifact.recorded', item.id, from, item.status), item]
}

const teamWritePath = z.string().min(1).max(600).refine(value => !/[\x00-\x1f\\:]/u.test(value)
    && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..'
      && !/^\.(?:git$|ssh$|env(?:\.|$))/iu.test(part)))

function completeReview(input: ProjectCodeReviewInput, previous?: ProjectCodeReview): boolean {
  const { digests, files, inspected, reviewers } = input
  if (!digests?.length || !inspected || files.length !== digests.length || new Set(files).size !== files.length
    || inspected.some(path => !files.includes(path)) || new Set(inspected).size !== inspected.length) return false
  const incremental = previous?.runId === input.runId && previous?.rulesVersion === input.rulesVersion
    && !previous.resolution && previous.verdict !== 'uncertain'
  if (digests.some((item, i) => item.path !== files[i] || (item.changed !== false && !inspected.includes(item.path)
    && !(incremental && previous.digests?.some(old => old.path === item.path && old.sha256 === item.sha256))))) return false
  const lenses = reviewers.filter(agent => agent.role === 'reviewer').map(agent => agent.lens)
  const expected = REVIEW_LEVEL_LENSES[input.reviewLevel]
  const planned = input.lenses
  return inspected.length === 0 ? reviewers.length === 0 && input.candidates.length === 0
    : lenses.length === expected.length && expected.every(lens => lenses.includes(lens))
      && (planned === undefined || (planned.length === expected.length && expected.every(lens => planned.includes(lens))))
}

function reviewWrites(current: ProjectRecord, taskId: ProjectTaskId) {
  const included = new Set([taskId, ...current.tasks.filter(item => item.teamTask?.parentTaskId === taskId
    && item.teamTask.closeReason === 'completed').map(item => item.id)])
  const authors = current.runs.filter(item => !item.review && included.has(item.taskId))
  const ids = new Set(authors.map(item => item.id))
  const writes = current.operations.filter(item => item.runId && ids.has(item.runId)
    && (item.state === 'committed' || item.state === 'verified-file')
    && (item.tool === 'write' || item.tool === 'edit' || item.tool === 'shell' || item.tool === 'bash' || item.tool === 'powershell')
    && !/(?:^|[/\\])(?:dist|build|coverage|generated|node_modules)(?:[/\\]|$)|(?:^|[/\\])(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$|\.(?:md|mdx|txt|rst|lock|png|jpe?g|gif|webp|woff2?|pdf|zip|bin)$/iu.test(item.target ?? ''))
  if (!writes.length) return undefined
  const scopeHash = createHash('sha256').update(JSON.stringify(writes.map(item => [
    item.id, item.runId, item.tool, item.argsHash, item.target, item.expectedFile?.sha256, item.resultRef?.seq,
  ]))).digest('hex')
  return { scopeHash, writes, baseCommit: authors.find(item => item.taskId === taskId)?.reviewBase }
}

function activeTeamRun(record: ProjectRecord, run: ProjectRun, task: ProjectTask): boolean {
  return run.status === 'running' && run.sessionId !== undefined && run.sessionId !== record.sessionId
    && run.executor === run.sessionId && task.teamTask !== undefined && task.runId === run.id && task.status === 'running'
}

function requireUnusedApproval(current: ProjectRecord, approvalId: string): void {
  if (current.operations.some(item => item.authorization === approvalId || item.review?.approvalId === approvalId)) {
    throw new ProjectCommandError('recorded', 'authorization', 'approval-already-used')
  }
}

function teamPermissionEntry(record: ProjectRecord | undefined, member?: SessionId): ProjectAudit | undefined {
  return record?.audit.findLast(row => row.action === 'team-permission.selected'
    && row.actor === 'local-owner' && row.sessionId === record.sessionId
    && row.target === (member ?? record.sessionId))
}

function teamPermissionOf(record: ProjectRecord | undefined, member?: SessionId): ProjectTeamPermission {
  const selected = teamPermissionEntry(record, member)
  return selected?.to === 'danger-full-access'
    && (selected.reason === 'full-access-acknowledged' || selected.reason === 'inherited-confirmed-team-preset')
    ? 'danger-full-access' : 'workspace-write'
}

function memoryModeOf(row: StoredProject, id: WorkspaceId) {
  const live = liveProject(row)
  const last = live.audit.findLast(entry => entry.actor === 'local-owner' && entry.correlationId === id
    && entry.target === live.sessionId && (entry.action === 'memory.paused' || entry.action === 'memory.resumed'))
  return { paused: 'live' in row && row.memoryPaused === true, revision: last?.commandId ?? live.sessionId }
}

function latestHistoryChange(record: ProjectRecord, id: WorkspaceId) {
  return record.audit.findLast(row => row.correlationId === id && row.actor === 'local-owner'
    && row.sessionId === record.sessionId && (row.action === 'history.imported' || row.action === 'history.removed' || row.action === 'history.checked'))
}

function localCommand(correlationId: string): ProjectCommand {
  return { commandId: randomUUID(), correlationId, actor: 'local-owner' }
}

function appendAudit(current: ProjectRecord, command: ProjectCommand, action: string, target: string,
  from?: string, to?: string, reason?: string, at = Date.now()): ProjectRecord {
  return { ...current, audit: [...current.audit, { ...command, action, target, at,
    ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }), ...(reason === undefined ? {} : { reason }),
  }] }
}

function requireTask(current: ProjectRecord, taskId: ProjectTaskId, to: string): ProjectTask {
  const task = current.tasks.find(item => item.id === taskId)
  if (task === undefined) throw new ProjectCommandError('absent', to, 'task-not-found')
  return task
}

function requireClosedChildren(current: ProjectRecord, task: ProjectTask, to: string): void {
  const children = current.tasks.filter(item => item.teamTask?.parentTaskId === task.id
    && (item.teamTask.closeReason === undefined || current.runs.some(run => run.taskId === item.id && isActiveRun(run.status))))
  if (children.length > 0) throw new ProjectCommandError(task.status, to, 'open-team-tasks',
    children.map(({ id, status, runId }) => ({ id, status, runId })))
}

function requireRun(current: ProjectRecord, runId: ProjectRunId, to: string): ProjectRun {
  const run = current.runs.find(item => item.id === runId)
  if (run === undefined) throw new ProjectCommandError('absent', to, 'run-not-found')
  return run
}

function replaceTask(current: ProjectRecord, task: ProjectTask): ProjectRecord {
  return { ...current, tasks: current.tasks.map(item => item.id === task.id ? task : item) }
}

function moveTask(current: ProjectRecord, task: ProjectTask, { to, blockedBy, missing }: ProjectTaskTransition,
  command: ProjectCommand, detail?: { at: number; reason: string }): { record: ProjectRecord; task: ProjectTask } {
  const reject = (reason: string): never => { throw new ProjectCommandError(task.status, to, reason) }
  if (!TASK_EDGES[task.status].includes(to)) reject('invalid-transition')
  if (blockedBy !== undefined && to !== 'ready') reject('dependencies-only-at-readiness')
  const { missing: _previousMissing, ...previous } = task
  const next: ProjectTask = {
    ...previous, status: to, updatedAt: detail?.at ?? Date.now(),
    blockedBy: blockedBy === undefined ? task.blockedBy : [...new Set(blockedBy)],
  }
  let record = replaceTask(current, next)
  if (to === 'ready') {
    if (task.acceptance.length === 0) reject('missing-acceptance')
    const reason = invalidDependencies(record.tasks)
    if (reason !== undefined) reject(reason)
    if (!next.blockedBy.every(dep => current.tasks.some(item => item.id === dep && item.status === 'done'))) {
      reject('dependencies-incomplete')
    }
  }
  if (to === 'assigned' && (task.role === undefined || task.limits === undefined
    || Object.values(task.limits).every(value => value === undefined))) reject('missing-assignment')
  if (to === 'waiting_input' || to === 'blocked') {
    const items = missing?.map(value => value.trim()).filter(Boolean)
    if (items === undefined || items.length === 0 || items.length > 12 || items.some(item => item.length > 600)) {
      throw new ProjectCommandError(task.status, to, 'missing-blockers')
    }
    next.missing = items
  }
  if ((to === 'done' || to === 'verifying') && task.evidence.length === 0) reject('verification-required')
  record = appendAudit(record, command, 'task.state_changed', task.id, task.status, to, detail?.reason, detail?.at)
  if (to === 'done') {
    for (const item of record.tasks) {
      if (item.plan === undefined || item.status !== 'backlog' || !item.blockedBy.includes(task.id)) continue
      if (item.blockedBy.every(dep => record.tasks.some(other => other.id === dep && other.status === 'done'))) {
        record = moveTask(record, item, { to: 'ready' }, command).record
      }
    }
  }
  return { record, task: next }
}

function moveRun(current: ProjectRecord, run: ProjectRun, to: ProjectRun['status'], command: ProjectCommand, reason?: string, at = Date.now()):
{ record: ProjectRecord; run: ProjectRun } {
  if (!RUN_EDGES[run.status].includes(to)) throw new ProjectCommandError(run.status, to, 'invalid-transition')
  const { reason: _reason, ...previous } = run
  const next = {
    ...previous, status: to, ...(isActiveRun(to) ? {} : { endedAt: at }),
    ...(reason === undefined ? {} : { reason }),
    ...(to !== 'running' || command.turn === undefined ? {} : { turn: command.turn, step: command.step }),
  }
  let record = { ...current, runs: current.runs.map(item => item.id === run.id ? next : item) }
  if (!run.review && to !== 'running') {
    for (const child of current.runs.filter(item => item.review?.parentRunId === run.id && isActiveRun(item.status))) {
      record = moveRun(record, child, 'cancelled', command, 'author-stopped', at).record
    }
  }
  return { record: appendAudit(record, command, isActiveRun(to) ? 'run.state_changed' : 'run.ended', run.id, run.status, to, reason, at), run: next }
}

// Execution approval references belong to the source ledger, including in older v1 exports.
function portableRuns(runs: ProjectRun[]): ProjectRun[] {
  return runs.map(run => run.checkpoint === undefined ? run : {
    ...run, checkpoint: { ...run.checkpoint, approvals: [] },
  })
}

const noProjectWrite = new Error('project record unchanged')

function operationSession(current: ProjectRecord, operation: ProjectOperation): SessionId {
  return operation.teamActor?.sessionId ?? current.runs.find(run => run.id === operation.runId)?.sessionId ?? current.sessionId
}

function outstandingOperation(operation: ProjectOperation): boolean {
  return operation.state === 'pending' || operation.state === 'executing' || operation.state === 'unknown'
}

function replaceOperation(current: ProjectRecord, operation: ProjectOperation): ProjectRecord {
  return { ...current, operations: current.operations.map(item => item.id === operation.id ? operation : item) }
}

function checkpointRuns(current: ProjectRecord, position: ProjectPosition, lastTool?: ProjectToolReference): ProjectRecord {
  const runs = current.runs.map((run) => {
    if (run.status !== 'running' || run.sessionId !== position.sessionId || run.turn !== position.turn) return run
    const task = requireTask(current, run.taskId, 'checkpoint')
    const previous = run.checkpoint
    const last = lastTool ?? previous?.lastTool
    const operations = current.operations.filter(item => item.runId === run.id)
    const checkpoint = {
      runId: run.id, taskId: task.id, ...(task.plan === undefined ? {} : { planRevision: task.plan.revision }),
      turn: position.turn, step: position.step,
      ...(last === undefined ? {} : { lastTool: last }),
      outstanding: operations.filter(outstandingOperation).map(item => item.id),
      artifacts: [...current.artifacts.filter(item => item.runId === run.id).map(item => item.id), ...(run.artifactIds ?? [])],
      approvals: operations.flatMap(item => item.authorization === undefined ? [] : [{
        id: item.authorization, outcome: 'allowed' as const,
      }]),
    }
    if (previous !== undefined) {
      const { at: _at, ...refs } = previous
      if (JSON.stringify(refs) === JSON.stringify(checkpoint)) return run
    }
    return { ...run, step: position.step, checkpoint: { ...checkpoint, at: Date.now() } }
  })
  return runs.some((run, index) => run !== current.runs[index]) ? { ...current, runs } : current
}
