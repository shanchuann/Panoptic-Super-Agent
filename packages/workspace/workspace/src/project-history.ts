/** Portable, read-only project evidence. No imported field becomes a live task, grant or model input. */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ARTIFACT_EDGES, ProjectCommandError, invalidDependencies, isActiveRun, projectArchive } from './project-model.ts'
import type { ProjectArchive, ProjectArtifact } from './project-model.ts'
import type { ProjectArtifactId, ProjectTaskId } from './types.ts'
import { displayableArtifact } from './project-content.ts'

/** Deployment limits for the complete UTF-8 envelope and one unescaped version. */
export interface ProjectHistoryLimits {
  readonly maxBytes: number
  readonly maxTextBytes: number
}

const time = z.int().nonnegative()
const identity = z.string().min(1)
const excerpt = z.string().min(1).max(512)
const memory = z.strictObject({
  id: z.uuid(), project: identity, at: time, state: z.literal('active'),
  kind: z.enum(['fact', 'preference', 'constraint', 'decision', 'procedure']),
  summary: excerpt, pinned: z.boolean(), source: z.literal('user_explicit'),
  evidence: z.strictObject({ evidence_id: z.uuid(), seq: time, session: identity, quote: excerpt }),
})
const payload = z.strictObject({
  project: projectArchive, versions: z.array(z.strictObject({ artifactId: identity, text: z.string() })),
  memories: z.array(memory),
})
const envelope = z.strictObject({
  format: z.literal('pcs.project-history'), version: z.literal(1), sha256: z.string().regex(/^[0-9a-f]{64}$/u), payload,
})

/** Validated contents, with source identities retained only inside the history. */
export type ProjectHistory = z.infer<typeof envelope>

/** Source reads must check the current owner and recover immutable text from committed receipts. */
export interface ProjectHistorySource extends ProjectHistoryLimits {
  /** Read all active facts for the primary Session, or refuse if a write is in progress. */
  readonly facts: (owner: SessionId) => readonly z.infer<typeof memory>[]
  /** Resolve one verified UTF-8 version, or return undefined for missing evidence. */
  readonly readVersion: (key: ProjectArtifactId) => Promise<string | undefined>
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function refuse(reason: string): never {
  throw new ProjectCommandError('project', 'history', reason)
}

function requirePublicText(value: unknown): void {
  if (typeof value === 'string' && !displayableArtifact('metadata.txt', value.normalize('NFKC'))) refuse('history-sensitive')
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) requirePublicText(child)
  }
}

/**
 * Bind immutable owner decisions to the original tool receipt for the same bytes.
 * @param project - Live or archived versions and their audit trail.
 * @returns Each readable version's source draft. Broken chains have no entry.
 */
export function artifactSources(
  project: Pick<ProjectArchive, 'artifacts' | 'audit' | 'sessionId'>,
): ReadonlyMap<ProjectArtifactId, ProjectArtifact> {
  const { sessionId, artifacts, audit } = project
  const recorded = new Map<string, number>()
  const duplicated = new Set<string>()
  for (const [index, row] of audit.entries()) {
    if (row.action !== 'artifact.recorded') continue
    if (recorded.has(row.target)) duplicated.add(row.target)
    recorded.set(row.target, index)
  }
  const latest = new Map<string, ProjectArtifact>()
  const sources = new Map<ProjectArtifactId, ProjectArtifact>()
  const commands = new Set<string>()
  for (const item of artifacts) {
    const prior = latest.get(item.path)
    latest.set(item.path, item)
    if (sources.has(item.id) || commands.has(item.commandId)) return new Map()
    commands.add(item.commandId)
    if (item.sessionId !== sessionId || item.evidence.sessionId !== sessionId || item.evidence.tool !== 'project_artifact'
      || item.evidence.sha256 !== item.sha256) continue
    if (item.status === 'draft') {
      if (item.commandId === sessionId + ':' + String(item.evidence.seq)) sources.set(item.id, item)
      continue
    }
    if (!prior || prior.version + 1 !== item.version || !ARTIFACT_EDGES[prior.status].includes(item.status)) continue
    const source = sources.get(prior.id)
    const before = recorded.get(prior.id)
    const index = recorded.get(item.id)
    if (!source || before === undefined || index === undefined || before >= index || duplicated.has(prior.id) || duplicated.has(item.id)
      || item.actor !== 'local-owner' || item.correlationId !== source.id || item.teamActor !== undefined
      || item.projectId !== source.projectId || item.runId !== source.runId || item.sha256 !== source.sha256 || item.bytes !== source.bytes
      || item.turn !== source.turn || item.step !== source.step || item.evidence.seq !== source.evidence.seq) continue
    const row = audit[index]
    if (!row || row.commandId !== item.commandId || row.actor !== item.actor || row.correlationId !== source.id
      || row.teamActor !== undefined || row.sessionId !== sessionId || row.turn !== source.turn || row.step !== source.step
      || row.from !== prior.status || row.to !== item.status) continue
    sources.set(item.id, source)
  }
  return sources
}

function validateContents(data: ProjectHistory['payload'], limits: ProjectHistoryLimits): void {
  const { project, versions, memories } = data
  validateArchive(project)
  const owner = project.sessionId
  const sessions = new Set([owner])
  const attempts = new Map(project.runs.map(item => [item.id, item]))
  const tasks = new Map(project.tasks.map(item => [item.id, item]))
  if (!owner || project.brief.name.trim() === '' || !Number.isSafeInteger(project.createdAt)
    || project.artifacts.length !== versions.length) refuse('invalid-history')
  for (const run of project.runs) {
    if (isActiveRun(run.status)) refuse('history-busy')
    if (run.checkpoint?.approvals.length || run.checkpoint?.outstanding.length) refuse('invalid-history')
    if (run.sessionId !== undefined && run.sessionId !== owner) {
      const task = tasks.get(run.taskId)
      if ((!run.review && !task?.routing?.worker && !task?.teamTask) || run.executor !== run.sessionId) refuse('invalid-history')
      sessions.add(run.sessionId)
    }
  }
  const latest = project.plans.at(-1)
  if (project.brief.goal !== latest?.goal || JSON.stringify(project.brief.constraints) !== JSON.stringify(latest?.constraints ?? [])) {
    refuse('invalid-history')
  }
  const advice = new Set(project.tasks.flatMap(task => task.routing?.advice ? [task.routing.advice.sessionId] : []))
  const revisions = new Set(project.plans.map(item => item.revision))
  if (revisions.size !== project.plans.length
    || project.plans.some(item => item.sourceSessionId !== undefined && item.sourceSessionId !== owner)
    || project.decisions.some(item => item.sourceSessionId !== undefined && item.sourceSessionId !== owner)
    || project.tasks.some(item => item.evidence.some(ref => !sessions.has(ref.sessionId)))
    || project.audit.some(({ actor, correlationId, sessionId, action, target, model }) => model
      && (actor !== 'host' || sessionId !== owner || action !== 'model/' + model.kind || correlationId !== model.sessionId
        || (!sessions.has(model.sessionId) && !(model.role === 'lead' && target === model.sessionId
          && model.sessionId.startsWith('pcs-triage-') && advice.has(model.sessionId)))))) refuse('invalid-history')
  for (const items of [project.goals, project.tasks, project.audit, project.reviews]) {
    if (items.some(item => item.sessionId !== undefined && !sessions.has(item.sessionId))) refuse('invalid-history')
  }
  const sources = artifactSources(project)
  for (const [index, artifact] of project.artifacts.entries()) {
    const version = versions[index]
    if (!version || version.artifactId !== artifact.id || artifact.evidence.sha256 !== artifact.sha256
      || artifact.sessionId !== owner || artifact.evidence.sessionId !== owner
      || attempts.get(artifact.runId)?.sessionId !== owner || artifact.evidence.tool !== 'project_artifact'
      || !sources.has(artifact.id)) refuse('invalid-history')
    const bytes = Buffer.byteLength(version.text)
    if (bytes > limits.maxTextBytes) refuse('history-too-large')
    if (bytes !== artifact.bytes || digest(version.text) !== artifact.sha256) refuse('invalid-history')
    if (!displayableArtifact(artifact.path.normalize('NFKC'), version.text.normalize('NFKC'))) refuse('history-sensitive')
  }
  if (new Set(project.artifacts.map(item => item.commandId)).size !== project.artifacts.length) refuse('invalid-history')
  if (new Set(memories.map(item => item.id)).size !== memories.length
    || new Set(memories.map(item => item.evidence.evidence_id)).size !== memories.length
    || memories.some(row => row.project !== project.projectId || row.evidence.session !== owner)) refuse('invalid-history')
  requirePublicText(project)
  requirePublicText(memories)
}

/**
 * Build a deterministic file from a settled project and complete source reads.
 * @param project - Metadata with source approval references removed.
 * @param memories - Active source facts at the start of the read.
 * @param source - Deployment limits and verified version reader.
 * @returns A complete file. A missing or inconsistent reference rejects the entire request.
 */
export async function encodeHistory(project: ProjectArchive, memories: ReturnType<ProjectHistorySource['facts']>,
  source: ProjectHistorySource): Promise<string> {
  let bytes = Buffer.byteLength(JSON.stringify([project, memories]))
  if (bytes > source.maxBytes) refuse('history-too-large')
  const versions: ProjectHistory['payload']['versions'] = []
  for (const artifact of project.artifacts) {
    if (artifact.bytes === undefined) refuse('history-unavailable')
    bytes += artifact.bytes
    if (artifact.bytes > source.maxTextBytes || bytes > source.maxBytes) refuse('history-too-large')
    const text = await source.readVersion(artifact.id)
    if (text === undefined) refuse('history-unavailable')
    versions.push({ artifactId: artifact.id, text })
  }
  const result = payload.safeParse({ project, versions, memories })
  if (!result.success) refuse('invalid-history')
  validateContents(result.data, source)
  const file: ProjectHistory = {
    format: 'pcs.project-history', version: 1, sha256: digest(JSON.stringify(result.data)), payload: result.data,
  }
  const text = JSON.stringify(file)
  if (Buffer.byteLength(text) > source.maxBytes) refuse('history-too-large')
  return text
}

/**
 * Check a history before import and again on durable reads. Exact encoding excludes silent field loss.
 * @param text - Original, compact PCS file.
 * @param limits - Current read limits in UTF-8 bytes.
 * @returns Validated source history. A checksum detects corruption and does not authenticate its author.
 */
export function decodeHistory(text: string, limits: ProjectHistoryLimits): ProjectHistory {
  if (Buffer.byteLength(text) > limits.maxBytes) refuse('history-too-large')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) refuse('invalid-history')
    throw error
  }
  const result = envelope.safeParse(raw)
  if (!result.success || JSON.stringify(result.data) !== text
    || digest(JSON.stringify(result.data.payload)) !== result.data.sha256) refuse('invalid-history')
  validateContents(result.data.payload, limits)
  return result.data
}

/**
 * Check references shared by metadata imports and read-only history files.
 * @param archive - Parsed v1 metadata.
 */
export function validateArchive(archive: ProjectArchive): void {
  const reject = (reason: string): never => { throw new ProjectCommandError('absent', 'import', reason) }
  for (const items of [archive.goals, archive.tasks, archive.runs, archive.artifacts, archive.reviews]) {
    if (new Set(items.map(item => item.id)).size !== items.length) reject('duplicate-identity')
  }
  const reason = invalidDependencies(archive.tasks)
  if (reason !== undefined) reject(reason)
  const completed = new Set(archive.tasks.filter(item => item.status === 'done').map(item => item.id))
  const goals = new Set(archive.goals.map(item => item.id))
  const tasks = new Set(archive.tasks.map(item => item.id))
  const attempts = new Map(archive.runs.map(item => [item.id, item]))
  const teamIds = new Set<string>()
  const tasksById = new Map(archive.tasks.map(item => [item.id, item]))
  const artifactRuns = new Map(archive.artifacts.map(item => [item.id, item.runId]))
  const active = new Set<ProjectTaskId>()
  if (archive.goals.some(item => item.projectId !== archive.projectId)) reject('invalid-reference')
  for (const run of archive.runs) {
    if (!tasks.has(run.taskId)) reject('invalid-reference')
    const checkpoint = run.checkpoint
    if (checkpoint && (checkpoint.runId !== run.id || checkpoint.taskId !== run.taskId
      || (checkpoint.planRevision !== undefined && checkpoint.planRevision !== tasksById.get(run.taskId)?.plan?.revision)
      || checkpoint.artifacts.some(id => artifactRuns.get(id) !== run.id && !run.artifactIds?.includes(id)))) reject('invalid-reference')
    if (run.review) {
      const parent = attempts.get(run.review.parentRunId)
      if (!parent || parent.review || parent.taskId !== run.taskId || parent.executor === run.executor
        || (isActiveRun(run.status) && parent.status !== 'running')
        || isActiveRun(run.status) !== (run.endedAt === undefined)) reject('invalid-review-run')
      continue
    }
    if (isActiveRun(run.status)) {
      if (run.endedAt !== undefined || active.has(run.taskId)) reject('invalid-run-state')
      active.add(run.taskId)
    } else if (run.endedAt === undefined) reject('invalid-run-state')
  }
  for (const report of archive.reviews) {
    const author = report.runId && attempts.get(report.runId)
    if (report.projectId !== archive.projectId || !tasks.has(report.taskId)
      || (report.runId && (!author || author.review || author.taskId !== report.taskId))
      || report.reviewers.some((agent) => {
        if (!agent.runId) return report.scopeHash !== undefined
        const child = attempts.get(agent.runId)
        return !child?.review || child.review.parentRunId !== report.runId || child.review.diffHash !== report.diffHash
          || child.executor !== agent.id || child.review.role !== agent.role || child.review.lens !== agent.lens
      })) reject('invalid-reference')
  }
  for (const task of archive.tasks) {
    if (task.routing?.reviewId && !archive.reviews.some(report => report.id === task.routing?.reviewId
      && report.taskId === task.id && report.runId === task.runId)) reject('invalid-reference')
    if (task.projectId !== archive.projectId || !goals.has(task.goalId)
      || (task.runId !== undefined && (attempts.get(task.runId)?.taskId !== task.id || attempts.get(task.runId)?.review))) reject('invalid-reference')
    const link = task.teamTask
    if (link !== undefined) {
      const parent = tasksById.get(link.parentTaskId)
      if (parent === undefined || parent.teamTask !== undefined || teamIds.has(link.id)) reject('invalid-team-task-mapping')
      teamIds.add(link.id)
      if ((link.closeReason === 'completed' && task.status !== 'done')
        || (link.closeReason !== undefined && link.closeReason !== 'completed' && task.status !== 'cancelled')
        || (link.closeReason !== undefined && active.has(task.id))) reject('invalid-team-task-state')
    }
    const activeRun = task.runId === undefined ? undefined : attempts.get(task.runId)
    if (active.has(task.id) && (activeRun === undefined || !isActiveRun(activeRun.status))) reject('invalid-run-state')
    if ((task.status === 'running' || task.status === 'waiting_input') && !active.has(task.id)) reject('invalid-task-state')
    if ((task.status === 'ready' || task.status === 'assigned' || task.status === 'running')
      && (task.acceptance.length === 0 || !task.blockedBy.every(id => completed.has(id)))) reject('invalid-task-state')
    if ((task.status === 'done' || task.status === 'verifying') && task.evidence.length === 0) reject('invalid-task-state')
    if ((task.status === 'blocked' || task.status === 'waiting_input') && !task.missing?.length) reject('invalid-task-state')
    const planRef = task.plan
    if (planRef !== undefined && archive.plans.find(plan => plan.revision === planRef.revision)?.steps[planRef.step] === undefined) {
      reject('invalid-reference')
    }
  }
  const lastVersions = new Map<string, ProjectArtifact>()
  if (archive.runs.some(run => run.artifactIds?.some(id => !artifactRuns.has(id)))) reject('invalid-reference')
  for (const artifact of archive.artifacts) {
    if (artifact.projectId !== archive.projectId || !attempts.has(artifact.runId)) reject('invalid-reference')
    const last = lastVersions.get(artifact.path)
    const newContents = last === undefined || last.sha256 !== artifact.sha256
    if (artifact.version !== (last?.version ?? 0) + 1
      || (newContents ? artifact.status !== 'draft' : !ARTIFACT_EDGES[last.status].includes(artifact.status))) {
      reject('invalid-artifact-history')
    }
    lastVersions.set(artifact.path, artifact)
  }
}
