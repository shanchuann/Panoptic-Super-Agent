/** Durable v1 project entities and state transitions. */
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ProjectArtifactId, ProjectArtifactStatus, ProjectGoalId, ProjectRunId, ProjectRunStatus, ProjectTaskId, ProjectTaskStatus, WorkspaceId,
  ProjectReviewId,
} from './types.ts'

/** Validates a persisted primary or evidence Session reference. */
export const sessionId = z.string().transform(value => brandString<SessionId>(value))
/** Validates a nonblank task label, criterion, or transition reason. */
export const text = z.string().trim().min(1).max(600)
const workspaceId = z.string().min(1).transform(value => brandString<WorkspaceId>(value))
const goalId = z.string().min(1).transform(value => brandString<ProjectGoalId>(value))
const taskId = z.string().min(1).transform(value => brandString<ProjectTaskId>(value))
const runId = z.string().min(1).transform(value => brandString<ProjectRunId>(value))
const artifactId = z.string().min(1).transform(value => brandString<ProjectArtifactId>(value))
const reviewId = z.string().min(1).transform(value => brandString<ProjectReviewId>(value))
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const timestamp = z.int().nonnegative()
const teamActor = z.object({ sessionId, teamId: sessionId, role: z.enum(['lead', 'member']) })
const command = z.object({
  commandId: text, correlationId: text, actor: text, teamActor: teamActor.optional(),
  sessionId: sessionId.optional(), turn: timestamp.optional(), step: timestamp.optional(),
})
const taskStates = z.enum([
  'backlog', 'ready', 'assigned', 'running', 'waiting_input', 'verifying', 'done', 'blocked', 'cancelled', 'failed',
]) satisfies z.ZodType<ProjectTaskStatus>
const runStates = z.enum([
  'queued', 'provisioning', 'running', 'paused', 'succeeded', 'failed', 'limit_stopped', 'cancelled', 'timed_out',
]) satisfies z.ZodType<ProjectRunStatus>
const artifactStates = z.enum(['draft', 'candidate', 'verified', 'delivered', 'rejected']) satisfies z.ZodType<ProjectArtifactStatus>
const relativePath = z.string().min(1).max(4096).refine(value =>
  !value.includes('\\') && !value.includes(':') && Array.from(value).every(char => char.charCodeAt(0) >= 32) && value.split('/').every(part => part !== '' && part !== '.' && part !== '..'),
{ message: 'Use a project-relative path with slash separators' })

/** Validates the ordered plan accepted by the project conversation. */
export const draftPlan = z.object({
  goal: text,
  constraints: z.array(text).max(12),
  steps: z.array(z.object({ title: text, acceptance: text })).min(2).max(12),
})
/** Validates the existing plan evidence fields. */
export const evidence = z.object({ seq: z.int().nonnegative(), tool: z.string(), sha256: z.string() })
/** Validates a receipt tied to its source Session. */
export const sourceEvidence = evidence.extend({ sessionId })
/** Validates a saved plan revision. */
export const plan = draftPlan.extend({
  revision: z.int().positive(), fromSeq: z.int().nonnegative(), sourceSessionId: sessionId.optional(),
  steps: z.array(draftPlan.shape.steps.element.extend({ evidence: evidence.optional() })).min(2).max(12),
})
/** Validates explicit user decisions and revocations. */
export const decision = z.object({
  key: z.string().trim().min(1).max(80), value: text.nullable(),
  sourceSeq: z.int().nonnegative(), recordedAt: z.number(), sourceSessionId: sessionId.optional(),
})
/** Validates execution ledger entries without requiring newer metadata. */
export const operation = z.object({
  id: z.string(), tool: z.string(), argsHash: z.string(),
  state: z.enum(['pending', 'returned', 'verified-file', 'reviewed', 'executing', 'committed', 'failed', 'unknown']),
  callId: z.string().optional(), target: z.string().optional(), inputHash: z.string().nullable().optional(),
  authorization: z.string().optional(), startedAt: timestamp.optional(), committedAt: timestamp.optional(),
  teamActor: teamActor.optional(), approver: z.literal('local-owner').optional(),
  turn: timestamp.optional(), step: timestamp.optional(), reason: text.optional(),
  commandFailed: z.literal(true).optional(),
  resultRef: z.object({ callId: z.string(), seq: timestamp }).optional(), resultValue: z.json().optional(),
  review: command.extend({ findings: z.string().trim().min(1).max(2000), at: timestamp, approvalId: z.string() }).optional(),
  expectedFile: z.object({ path: z.string(), sha256: z.string(), bytes: z.int().nonnegative() }).optional(),
  runId: runId.optional(),
  idempotencyKey: text.optional(),
})
/** Validates a project goal and its creation metadata. */
export const goal = command.extend({
  id: goalId, projectId: workspaceId, description: text,
  status: z.enum(['draft', 'active', 'achieved', 'failed', 'superseded']),
})
/** Task-scoped choices and inspection results confer no execution authority. */
export const routing = z.object({
  kind: z.enum(['worker', 'clarify', 'answer']),
  reason: text, checks: z.array(text).max(8), elapsedMs: timestamp,
  options: z.array(z.object({ label: text, reason: text })).max(6),
  advice: z.object({
    sessionId, reason: text, confidence: z.number().min(0).max(1),
    preferred: z.enum(['analyze', 'compare']), alternative: z.enum(['analyze', 'compare']),
  }).optional(),
  reviewId: reviewId.optional(),
  replyTurn: timestamp.optional(), question: text.optional(), deferred: z.boolean().optional(),
  decision: z.object({
    source: z.enum(['owner', 'router']), value: text, at: timestamp, confidence: z.number().min(0).max(1),
    reversible: z.boolean(), revokedAt: timestamp.optional(),
  }).optional(),
  worker: z.object({
    role: text, tools: z.array(z.union([z.literal('read'), z.literal('test')])).max(2),
    source: z.object({ path: relativePath, sha256 }).optional(), writeScope: z.tuple([]), approval: z.literal('no-effects'),
    context: z.array(text).max(8), output: z.string().max(4000).optional(),
  }).optional(),
})
/** Project routing data shared with the owner projection. */
export type ProjectRouting = z.infer<typeof routing>

/** Validates a project task and its dependency references. */
export const task = command.extend({
  id: taskId, projectId: workspaceId, goalId, title: text, status: taskStates,
  acceptance: z.array(text).max(12), blockedBy: z.array(taskId),
  role: text.optional(), limits: z.object({
    steps: z.int().positive().optional(), durationMs: z.int().positive().optional(),
    attempts: z.int().positive().optional(),
  }).optional(),
  runId: runId.optional(), evidence: z.array(sourceEvidence),
  routing: routing.optional(),
  teamTask: z.object({
    id: text, parentTaskId: taskId, closeReason: z.enum(['completed', 'superseded', 'cancelled', 'deleted']).optional(),
  }).optional(),
  missing: z.array(text).optional(),
  plan: z.object({ revision: z.int().positive(), step: z.int().nonnegative() }).optional(),
  createdAt: timestamp, updatedAt: timestamp,
})
const checkpoint = z.object({
  runId, taskId, planRevision: timestamp.optional(), turn: timestamp, step: timestamp, at: timestamp,
  lastTool: z.object({ callId: z.string(), seq: timestamp }).optional(),
  outstanding: z.array(z.string()), artifacts: z.array(artifactId),
  approvals: z.array(z.object({ id: z.string(), outcome: z.literal('allowed') })),
})

/** Session position for checkpoints and tool receipts. */
export interface ProjectPosition {
  readonly sessionId: SessionId
  readonly turn: number
  readonly step: number
}

/** Durable tool result reference in the Run's owning Session. */
export interface ProjectToolReference {
  readonly callId: string
  readonly seq: number
}

/** Validates a task attempt and its lifecycle state. */
export const run = command.extend({
  id: runId, taskId, executor: text, model: text.optional(), status: runStates,
  reviewBase: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
  review: z.object({ parentRunId: runId, role: z.enum(['reviewer', 'verifier']), lens: text, diffHash: sha256 }).optional(),
  startedAt: timestamp, endedAt: timestamp.optional(), startSeq: timestamp.optional(),
  steps: z.int().nonnegative().optional(),
  reason: text.optional(), checkpoint: checkpoint.optional(), artifactIds: z.array(artifactId).optional(),
})
/** Validates an artifact version and its source receipt. */
export const artifact = command.extend({
  id: artifactId, projectId: workspaceId, runId,
  path: relativePath, status: artifactStates, version: z.int().positive(),
  sha256, bytes: timestamp.optional(), evidence: sourceEvidence, createdAt: timestamp,
})
/** Review depths selectable for the automatic code review. */
export const REVIEW_LEVELS = ['quick', 'standard', 'deep'] as const
/** Review depth recorded with one automatic code review round. */
export type ReviewLevel = (typeof REVIEW_LEVELS)[number]
/** Independent perspectives required to report a conclusive Standard review of changed code. */
export const STANDARD_REVIEW_LENSES = ['correctness', 'boundaries', 'concurrency/resources', 'input validation', 'compatibility/tests'] as const
/** Two high-signal perspectives for a small, low-risk Quick review. */
export const QUICK_REVIEW_LENSES = ['correctness', 'compatibility/tests'] as const
/** Standard perspectives plus dedicated security review for a Deep review. */
export const DEEP_REVIEW_LENSES = [...STANDARD_REVIEW_LENSES, 'security'] as const
/** Independent review perspectives selected by each review depth. */
export const REVIEW_LEVEL_LENSES: Readonly<Record<ReviewLevel, readonly string[]>> = {
  quick: QUICK_REVIEW_LENSES, standard: STANDARD_REVIEW_LENSES, deep: DEEP_REVIEW_LENSES,
}
const reviewLevel = z.enum(REVIEW_LEVELS)

const reviewSeverity = z.enum(['blocker', 'major', 'minor', 'nit'])
const reviewFinding = z.object({
  id: text, severity: reviewSeverity, origin: z.enum(['introduced', 'pre-existing']),
  confidence: z.enum(['high', 'medium', 'low']), file: relativePath, line: z.int().positive().nullable(),
  title: text, evidence: text, impact: text, suggestion: text, lens: text,
  verification: z.enum(['confirmed', 'rejected', 'uncertain']),
  lenses: z.array(text).optional(), cause: text.optional(),
  status: z.enum(['open', 'fixed', 'dismissed']),
})
const reviewCandidate = z.object({
  id: text, reviewer: text, verifier: text.optional(), lens: text, file: text, line: z.int().positive().nullable(),
  title: text, evidence: text, confidence: z.enum(['high', 'medium', 'low']),
  verification: z.enum(['confirmed', 'rejected', 'uncertain']),
  checks: z.array(z.object({ verifier: text, verdict: z.enum(['confirmed', 'rejected', 'uncertain']), rationale: text })).max(2).optional(),
  origin: z.enum(['introduced', 'pre-existing']).optional(), severity: reviewSeverity.optional(), rationale: text,
})
const reviewUsage = z.object({
  calls: timestamp, inputTokens: timestamp, outputTokens: timestamp, cachedTokens: timestamp.optional(),
})
const reviewAgent = z.object({
  id: text, role: z.enum(['reviewer', 'verifier']), lens: text, runId: runId.optional(), usage: reviewUsage.optional(),
})
const reviewStates = z.enum(['pending', 'finding', 'verifying', 'ranking', 'reported', 'passed', 'needs-fix', 'uncertain', 'resolved'])
const reviewVerdicts = z.enum(['pass', 'needs-fix', 'uncertain'])
/** Validates one durable automatic code review round. */
export const codeReview = command.extend({
  id: reviewId, projectId: workspaceId, taskId, runId: runId.optional(), baseCommit: text, diffHash: sha256,
  round: z.int().positive(), reviewLevel, state: reviewStates,
  verdict: reviewVerdicts, rulesVersion: text, files: z.array(relativePath).max(200),
  levelReason: text.optional(), lenses: z.array(text).max(16).optional(), scopeHash: sha256.optional(),
  digests: z.array(z.object({ path: relativePath, sha256, changed: z.boolean().optional() })).max(200).optional(),
  inspected: z.array(relativePath).max(200).optional(),
  resolution: z.object({ actor: z.literal('local-owner'), answer: text, at: timestamp }).optional(),
  reviewers: z.array(reviewAgent).max(32), candidates: z.array(reviewCandidate).max(200),
  findings: z.array(reviewFinding).max(200), elapsedMs: timestamp,
  usage: reviewUsage,
  createdAt: timestamp,
})
const roomName = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).refine(value => value !== 'lead')
/** Room controls are scoped to the current Lead and never grant execution privileges. */
export const roomAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('invite-member'), name: roomName, role: text.max(200) }),
  z.object({ kind: z.enum(['accept-invite', 'revoke-invite', 'resolve-mention']), position: timestamp }),
  z.object({ kind: z.literal('remove-member'), memberId: sessionId, name: roomName }),
  z.object({ kind: z.literal('read-room'), seq: timestamp }),
  z.object({ kind: z.literal('reply-message'), seq: timestamp, text, excerpt: text, mention: roomName.optional() }),
  z.object({ kind: z.literal('mention'), member: roomName, text }),
  z.object({ kind: z.literal('share-file'), artifactId }),
  z.object({ kind: z.literal('unshare-file'), artifactId }),
])
/** Transport results recorded by the Host without prompt text, headers or exception messages. */
export const projectModelEvent = z.object({
  sessionId, provider: text, model: text, role: z.enum(['lead', 'verifier', 'reviewer', 'builder', 'worker', 'researcher', 'writer']),
  turn: timestamp, step: timestamp, attempt: z.int().positive(),
}).and(z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('request'), elapsedMs: timestamp,
    outcome: z.enum(['completed', 'truncated', 'failed', 'cancelled', 'refused']),
    usage: z.object({ inputTokens: timestamp, outputTokens: timestamp,
      cacheReadTokens: timestamp.optional(), cacheWriteTokens: timestamp.optional() }).optional(),
  }),
  z.object({ kind: z.literal('fallback'), nextModel: text, cause: z.enum(['timeout', 'rate-limit', 'transient', 'escalation']) }),
]))
/** Validates metadata retained for a project command. */
export const auditEntry = command.extend({
  action: text, target: text, at: timestamp, room: roomAction.optional(), model: projectModelEvent.optional(),
  from: text.optional(), to: text.optional(), reason: text.optional(),
})
/** Reads original and extended v1 project records. */
export const project = z.object({
  sessionId, createdAt: z.number(),
  plans: z.array(plan).default([]), decisions: z.array(decision).default([]), operations: z.array(operation).default([]),
  goals: z.array(goal).default([]), tasks: z.array(task).default([]), runs: z.array(run).default([]),
  artifacts: z.array(artifact).default([]), reviews: z.array(codeReview).default([]), audit: z.array(auditEntry).default([]),
})
/** Validates the portable v1 project data envelope. */
export const projectArchive = project.omit({ operations: true }).extend({
  version: z.literal(1), projectId: workspaceId,
  brief: z.object({ name: z.string(), goal: z.string().optional(), constraints: z.array(text) }),
})

/** Correlates one service command and the audit entries it appends. */
export type ProjectCommand = z.infer<typeof command>
/** Parsed project record, including defaults for fields absent in older v1 files. */
export type ProjectRecord = z.infer<typeof project>
/** Project archive. Session receipts refer to their original conversation. */
export type ProjectArchive = z.infer<typeof projectArchive>
/** Durable plan revision. */
export type ProjectPlan = z.infer<typeof plan>
/** Durable project goal. */
export type ProjectGoal = z.infer<typeof goal>
/** Durable task. */
export type ProjectTask = z.infer<typeof task>
/** Durable execution attempt. */
export type ProjectRun = z.infer<typeof run>
/** Immutable artifact version and its receipt. */
export type ProjectArtifact = z.infer<typeof artifact>
/** Durable automatic code review round. */
export type ProjectCodeReview = z.infer<typeof codeReview>
/** One normalized finding emitted by Find, Verify and Rank. */
export type ProjectReviewFinding = z.infer<typeof reviewFinding>
/** One unverified candidate emitted by a Find reviewer. */
export type ProjectReviewCandidate = z.infer<typeof reviewCandidate>

const REVIEW_SEVERITY_RANK: Readonly<Record<ProjectReviewFinding['severity'], number>> = {
  blocker: 0, major: 1, minor: 2, nit: 3,
}

/**
 * Merge repeated findings by file, line and verified expression or title, retaining the
 * strongest severity and all distinct evidence sources.
 * @param findings - Findings from independent verifiers.
 * @returns Stable severity-ranked findings.
 */
export function rankCodeReviewFindings(findings: readonly ProjectReviewFinding[]): ProjectReviewFinding[] {
  const merged = new Map<string, ProjectReviewFinding>()
  const weight = (item: ProjectReviewFinding) => item.status !== 'open' ? 0 : item.verification === 'uncertain' ? 4
    : item.verification !== 'confirmed' ? 1 : codeReviewVerdict([item]) === 'needs-fix' ? 3 : 2
  for (const finding of findings) {
    const title = finding.title.toLowerCase().replace(/\s+/gu, ' ').trim()
    const expression = finding.cause?.trim().replace(/^return\s+/u, '').replace(/;$/u, '').trim()
    const key = JSON.stringify([finding.file, finding.line, expression || title, finding.status])
    const previous = merged.get(key)
    if (previous === undefined) {
      merged.set(key, finding)
      continue
    }
    const difference = weight(finding) - weight(previous)
    const stronger = difference > 0
      || (difference === 0 && REVIEW_SEVERITY_RANK[finding.severity] < REVIEW_SEVERITY_RANK[previous.severity])
      ? finding : previous
    const weaker = stronger === finding ? previous : finding
    const combined = [...new Set([stronger.evidence, weaker.evidence])].join('\n')
    const evidence = combined.length <= 600 ? combined : stronger.evidence
    const lenses = [...new Set([...(previous.lenses ?? [previous.lens]), ...(finding.lenses ?? [finding.lens])])]
    merged.set(key, { ...stronger, evidence, lenses })
  }
  return [...merged.values()].sort((left, right) => REVIEW_SEVERITY_RANK[left.severity] - REVIEW_SEVERITY_RANK[right.severity]
    || left.file.localeCompare(right.file) || (left.line ?? 0) - (right.line ?? 0) || left.id.localeCompare(right.id))
}

/**
 * Compute the report verdict after Verify and Rank.
 * @param findings - Ranked findings for one frozen snapshot.
 * @returns A blocking verdict only for introduced blocker or major findings.
 */
export function codeReviewVerdict(findings: readonly ProjectReviewFinding[]): 'pass' | 'needs-fix' | 'uncertain' {
  if (findings.some(finding => finding.verification === 'uncertain' && finding.status === 'open')) return 'uncertain'
  return findings.some(finding => finding.origin === 'introduced'
    && (finding.severity === 'blocker' || finding.severity === 'major')
    && finding.verification === 'confirmed' && finding.status === 'open') ? 'needs-fix' : 'pass'
}
/** Immutable audit entry for a command or a rejected transition. */
export type ProjectAudit = z.infer<typeof auditEntry>
/** Session result with its original session identity. */
export type ProjectEvidence = z.infer<typeof sourceEvidence>
/** Requested artifact fields; the service assigns identity, version, and audit metadata. */
export type ProjectArtifactInput = Pick<ProjectArtifact, 'runId' | 'path' | 'status' | 'sha256' | 'evidence'>
/** Input for a Standard automatic code review round. */
export type ProjectCodeReviewInput = Omit<ProjectCodeReview, 'id' | 'projectId' | 'commandId' | 'correlationId' | 'actor' | 'sessionId' | 'turn' | 'step' | 'createdAt'>
/** Task creation fields owned by the project service. */
export type ProjectTaskInput = Pick<ProjectTask, 'goalId' | 'title' | 'acceptance' | 'role' | 'limits'> & {
  blockedBy?: ProjectTaskId[]
}
/** Task transition with optional dependency replacement and reasons for waiting. */
export type ProjectTaskTransition = {
  to: ProjectTask['status']
  blockedBy?: ProjectTaskId[]
  missing?: string[]
}
/** Terminal outcome of a run. */
export type ProjectRunOutcome = Exclude<ProjectRun['status'], 'queued' | 'provisioning' | 'running' | 'paused'>

/**
 * Classify attempts that still hold the task's single active Run.
 * @param status - durable run state.
 * @returns Whether another live attempt for the same task must be rejected.
 */
export function isActiveRun(status: ProjectRun['status']): boolean {
  return status === 'queued' || status === 'provisioning' || status === 'running' || status === 'paused'
}

/** Allowed task state changes before command-specific guards. */
export const TASK_EDGES: Readonly<Record<ProjectTask['status'], readonly ProjectTask['status'][]>> = {
  backlog: ['ready', 'blocked', 'cancelled'],
  ready: ['assigned', 'running', 'blocked', 'cancelled'],
  assigned: ['running', 'blocked', 'cancelled', 'failed'],
  running: ['waiting_input', 'verifying', 'blocked', 'cancelled', 'failed'],
  waiting_input: ['running', 'blocked', 'cancelled', 'failed'],
  verifying: ['done', 'running', 'blocked', 'cancelled', 'failed'],
  done: [],
  blocked: ['ready', 'cancelled'],
  cancelled: [],
  failed: ['ready', 'cancelled'],
}

/** Allowed run state changes before command-specific guards. */
export const RUN_EDGES: Readonly<Record<ProjectRun['status'], readonly ProjectRun['status'][]>> = {
  queued: ['provisioning', 'failed', 'cancelled', 'timed_out'],
  provisioning: ['running', 'failed', 'cancelled', 'timed_out'],
  running: ['paused', 'succeeded', 'failed', 'limit_stopped', 'cancelled', 'timed_out'],
  paused: ['running', 'failed', 'limit_stopped', 'cancelled', 'timed_out'],
  succeeded: [], failed: [], limit_stopped: [], cancelled: [], timed_out: [],
}

/** Allowed status changes for successive artifact versions. */
export const ARTIFACT_EDGES: Readonly<Record<ProjectArtifact['status'], readonly ProjectArtifact['status'][]>> = {
  draft: ['candidate', 'rejected'],
  candidate: ['verified', 'rejected'],
  verified: ['delivered', 'rejected'],
  delivered: [], rejected: [],
}

/** Project command refusal; the affected record is unchanged except for a rejection audit. */
export class ProjectCommandError extends Error {
  /** Stable error identity for tool diagnostics. */
  readonly code = 'PROJECT_COMMAND_REJECTED'

  /** @param from - Current entity state or absence.
   * @param to - Requested entity state or command.
   * @param reason - Machine-readable reason the change was refused.
   * @param children - Open child tasks that prevent the command, when applicable.
   */
  constructor(readonly from: string, readonly to: string, readonly reason: string,
    readonly children?: readonly Pick<ProjectTask, 'id' | 'status' | 'runId'>[]) {
    super(`Project command refused (${from} to ${to}): ${reason}`)
    this.name = 'ProjectCommandError'
  }
}

/** Check references and cycles without treating a dangling dependency as complete.
 * @param tasks - Tasks in one project.
 * @returns The first invalid dependency condition, if any.
 */
export function invalidDependencies(tasks: readonly ProjectTask[]): 'invalid-reference' | 'dependency-cycle' | undefined {
  const remaining = new Map(tasks.map(task => [task.id, task.blockedBy.length]))
  const dependents = new Map<ProjectTaskId, ProjectTaskId[]>()
  const ready: ProjectTaskId[] = []
  for (const task of tasks) {
    if (task.blockedBy.length === 0) ready.push(task.id)
    for (const dependency of task.blockedBy) {
      if (!remaining.has(dependency)) return 'invalid-reference'
      const list = dependents.get(dependency)
      if (list === undefined) dependents.set(dependency, [task.id])
      else list.push(task.id)
    }
  }
  for (const complete of ready) {
    for (const dependent of dependents.get(complete) ?? []) {
      const count = (remaining.get(dependent) ?? 0) - 1
      remaining.set(dependent, count)
      if (count === 0) ready.push(dependent)
    }
  }
  return ready.length === tasks.length ? undefined : 'dependency-cycle'
}
