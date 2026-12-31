/** Local-owner project file transfers. Session observations resolve only committed source versions. */

import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import {
  decodeHistory, displayableArtifact, ProjectCommandError, type ProjectHistory, type ProjectHistoryLimits, type WorkspaceId,
} from '@deepseek-ai/dsh-workspace'
import { verifyMemoryExcerpts } from './memory.ts'
import type { ProjectHistoryChange, ProjectHistoryDownload, ProjectHistoryRead, ProjectHistoryRequest,
  ProjectHistoryView, ProjectMemoryEdit, ProjectMemoryRead, ProjectMemoryResult, ProjectReportRequest, ProjectReportResult,
  ProjectTransferIssue, ProjectUsageEvent, ProjectUsageRead } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Local project history transfer operations. */
    projectTransfer: ProjectTransferController
  }
}

function publicLabel(value: string): boolean {
  return /^[\p{L}\p{N}_.+/-]+$/u.test(value) && displayableArtifact('model.txt', value.normalize('NFKC'))
}

function view({ sha256, payload: { project, versions, memories } }: ProjectHistory): ProjectHistoryView {
  return {
    kind: 'history', sha256, name: project.brief.name,
    ...(project.brief.goal === undefined ? {} : { goal: project.brief.goal }),
    counts: {
      plans: project.plans.length, decisions: project.decisions.length, tasks: project.tasks.length,
      runs: project.runs.length, audit: project.audit.length,
    },
    sourceSession: project.sessionId,
    plans: project.plans.map(({ revision, goal, constraints, fromSeq, steps }) => ({
      revision, goal, constraints, fromSeq, steps: steps.map(({ title, acceptance }) => ({ title, acceptance })),
    })),
    decisions: project.decisions.map(({ key, value, sourceSeq, recordedAt }) => ({ key, value, seq: sourceSeq, at: recordedAt })),
    tasks: project.tasks.map(({ id, title, status, acceptance, runId, evidence }) => ({
      id, title, status, acceptance, ...(runId === undefined ? {} : { runId }), evidence,
    })),
    runs: project.runs.map(({ id, taskId, executor, status, startedAt }) => ({ id, taskId, executor, status, startedAt })),
    reviews: project.reviews.map(({ taskId, round, diffHash, verdict, findings }) => ({
      taskId, round, diffHash, verdict, findings: findings.map(({ title, file, evidence, suggestion }) => ({
        title, file, evidence, suggestion,
      })),
    })),
    audit: project.audit.map(({ at, actor, action, target }) => ({ at, actor, action, target })),
    versions: project.artifacts.map((item, index) => {
      const version = versions[index]
      if (!version || item.bytes === undefined) throw new ProjectCommandError('project', 'history', 'invalid-history')
      return {
        path: item.path, runId: item.runId, status: item.status, version: item.version,
        sha256: item.sha256, bytes: item.bytes, text: version.text,
        sessionId: item.evidence.sessionId, seq: item.evidence.seq,
      }
    }),
    memories: memories.map(({ summary, pinned, evidence }) => ({
      summary, pinned, quote: evidence.quote, sessionId: evidence.session, seq: evidence.seq,
    })),
  }
}

function failure(error: unknown, signal: AbortSignal, writing: boolean): ProjectTransferIssue {
  signal.throwIfAborted()
  if (error instanceof Error && 'reason' in error && error.reason === 'sensitive') return { kind: 'sensitive' }
  if (error instanceof ProjectCommandError) {
    switch (error.reason) {
      case 'history-too-large': return { kind: 'too-large' }
      case 'history-changed': return { kind: 'changed' }
      case 'history-busy': return { kind: 'busy' }
      case 'history-sensitive': return { kind: 'sensitive' }
      case 'history-unavailable':
      case 'project-unavailable': return { kind: 'unavailable' }
      case 'destination-has-project': return { kind: 'occupied' }
      default: return { kind: 'invalid' }
    }
  }
  return { kind: writing ? 'unknown' : 'unavailable' }
}

function memoryFailure(error: unknown, pending: false): Exclude<ProjectMemoryRead, { kind: 'memory' }>
function memoryFailure(error: unknown, pending: boolean): ProjectMemoryResult
function memoryFailure(error: unknown, pending: boolean): ProjectMemoryResult {
  if (error instanceof Error && 'reason' in error) {
    if (error.reason === 'busy') return { kind: 'busy' }
    if (error.reason === 'memory-changed' || error.reason === 'missing') return { kind: 'changed' }
  }
  return { kind: pending ? 'unknown' : 'unavailable' }
}

/** Only the local owner can inspect, transfer and manage private project data. */
export class ProjectTransferController extends TypertRemoteService {
  static inject = ['typert', 'remoteAccess', 'workspaceRegistry', 'sessionController', 'sessionQuery']

  /**
   * @param ctx - Host with the existing project and verified Session readers.
   * @param limits - Resolved Session controller policy.
   */
  constructor(ctx: Context, private readonly limits: ProjectHistoryLimits) {
    super(ctx, 'projectTransfer', { namespace: 'projectTransfer' })
  }

  private allowed(workspaceId: WorkspaceId): boolean {
    return principalOf(this.ctx.invocation) === undefined && this.ctx.remoteAccess.allows({ kind: 'workspace', id: workspaceId })
  }

  private readable(workspaceId: WorkspaceId): boolean {
    if (!this.allowed(workspaceId)) return false
    const primary = this.ctx.workspaceRegistry.projects.readProject(workspaceId)?.sessionId
    return primary !== undefined && this.ctx.remoteAccess.allows({ kind: 'session', id: primary })
  }

  /**
   * Record a local report decision after checking the saved version and the current file.
   * @param request - Project, version, digest and one owner action.
   * @param signal - Request lifetime. A lost reply is reconciled from the board.
   * @returns The stored decision or a content-free reason to stop.
   */
  @Remote
  async reviewArtifact(request: ProjectReportRequest, signal: AbortSignal): Promise<ProjectReportResult> {
    signal.throwIfAborted()
    const { workspaceId } = request
    if (!this.allowed(workspaceId)) return { kind: 'denied' }
    if (!['candidate', 'verified', 'delivered', 'rejected', 'checked'].includes(request.to)
      || !/^[a-f0-9]{64}$/u.test(request.sha256)) return { kind: 'invalid' }
    let writing = false
    try {
      const { workspaceRegistry: registry } = this.ctx
      const workspace = registry.get(workspaceId)
      const owner = registry.projects.readProject(workspaceId)?.sessionId
      if (!workspace || !owner) return { kind: 'unavailable' }
      const authorize = () => !signal.aborted && this.allowed(workspaceId)
        && registry.get(workspaceId) === workspace && registry.projects.ownerOf(owner) === workspaceId
        && this.ctx.remoteAccess.allows({ kind: 'session', id: owner })
      if (!authorize()) return { kind: 'denied' }
      writing = request.to === 'checked'
      const result = await registry.projects.reviewArtifact(workspaceId, request, {
        authorize,
        inspect: async (file, receipt) => {
          if (!await this.ctx.sessionController.checkProjectReport(request, receipt, signal) || !authorize()) return 'unavailable'
          const fs = this.ctx.get('fs')
          const root = fs?.processPathFromHostPath(workspace.path)
          if (!fs || !root || file.bytes === undefined || file.bytes > this.limits.maxTextBytes) return 'unavailable'
          const absolute = resolve(root, file.path)
          const base = await fs.resolve(root, { signal })
          const target = await fs.resolve(absolute, { signal })
          if (!authorize() || fs.processPath(base) !== root || fs.processPath(target) !== absolute
            || !fs.contains(base, target)) return 'unavailable'
          const before = await fs.stat(target, signal)
          if (before?.type !== 'file' || before.size !== file.bytes) return 'changed'
          const bytes = await fs.readByteRange(target, { offset: 0, length: file.bytes }, signal)
          const after = await fs.stat(target, signal)
          if (bytes.length !== file.bytes || !after || before.version !== after.version
            || createHash('sha256').update(bytes).digest('hex') !== file.sha256) return 'changed'
          writing = true
          return 'ready'
        },
      })
      signal.throwIfAborted()
      return authorize() ? result : { kind: 'unknown' }
    } catch (error) {
      return failure(error, signal, writing)
    }
  }

  /**
   * Show a page of transport counters from the current project only. Never expose endpoint or request text.
   * @param request - Owner workspace, exclusive event cursor and bounded page length.
   * @param signal - Modal lifetime.
   * @returns Detached counters for local requests and route changes, or a refusal.
   */
  @Remote
  usage(request: ProjectHistoryRequest & { before?: number; limit: number }, signal: AbortSignal): ProjectUsageRead {
    signal.throwIfAborted()
    const { workspaceId, limit, before } = request
    if (!this.allowed(workspaceId)) return { kind: 'denied' }
    if (!this.readable(workspaceId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 128) return { kind: 'unavailable' }
    const project = this.ctx.workspaceRegistry.projects.readProject(workspaceId)
    if (!project) return { kind: 'unavailable' }
    const records = project.audit.filter(row => row.actor === 'host' && row.sessionId === project.sessionId && row.model)
    const end = before ?? records.length
    if (!Number.isSafeInteger(end) || end < 0 || end > records.length) return { kind: 'unavailable' }
    let requests = 0
    let unmetered = 0
    let inputTokens = 0
    let outputTokens = 0
    let cacheTokens = 0
    for (const { model } of records) {
      if (model?.kind !== 'request') continue
      requests++
      if (model.usage === undefined) unmetered++
      else {
        inputTokens += model.usage.inputTokens
        outputTokens += model.usage.outputTokens
        cacheTokens += (model.usage.cacheReadTokens ?? 0) + (model.usage.cacheWriteTokens ?? 0)
      }
    }
    const start = Math.max(0, end - limit)
    const events: ProjectUsageEvent[] = []
    for (const { at, model: event } of records.slice(start, end).reverse()) {
      if (!event) continue
      const { role, turn, step, attempt, provider, model } = event
      const info = {
        at, role, turn, step, attempt,
        ...(publicLabel(provider) ? { provider } : {}), ...(publicLabel(model) ? { model } : {}),
      }
      if (event.kind === 'fallback') {
        events.push({
          ...info, kind: event.kind, cause: event.cause, ...(publicLabel(event.nextModel) ? { nextModel: event.nextModel } : {}),
        })
      } else {
        const usage = event.usage
        events.push({
          ...info, kind: event.kind, outcome: event.outcome, elapsedMs: event.elapsedMs,
          ...(usage === undefined ? {} : { usage: {
            inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
            ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
            ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
          } }),
        })
      }
    }
    return { kind: 'usage', requests, unmetered, inputTokens, outputTokens, cacheTokens, events, ...(start > 0 ? { next: start } : {}) }
  }

  /**
   * Read one page of the selected project's confirmed memories and their saved source excerpts.
   * @param request - Local project and a nonnegative page offset.
   * @param signal - Current modal lifetime.
   * @returns A bounded view, including the access revision, or a content-free refusal.
   */
  @Remote
  memory(request: ProjectHistoryRequest & { start: number }, signal: AbortSignal): ProjectMemoryRead {
    const { workspaceId, start } = request
    signal.throwIfAborted()
    if (!this.allowed(workspaceId)) return { kind: 'denied' }
    try {
      const owner = this.ctx.workspaceRegistry.projects.readProject(workspaceId)?.sessionId
      if (!owner || !this.readable(workspaceId)) return { kind: 'unavailable' }
      const memory = this.ctx.get('memory')
      if (!memory?.enabled) return { kind: 'disabled' }
      if (!Number.isSafeInteger(start) || start < 0) return { kind: 'changed' }
      const view = memory.inspect(workspaceId, owner, start)
      if (start > 0 && start >= view.total) return { kind: 'changed' }
      return {
        kind: 'memory', revision: view.revision, paused: view.mode.paused, inject: !view.mode.paused && memory.injectionEnabled,
        ...(!view.mode.paused && memory.shadowEnabled ? { shadow: memory.shadowReport(workspaceId, owner) } : {}),
        start, total: view.total,
        ...(view.previous === undefined ? {} : { previous: view.previous }),
        ...(view.next === undefined ? {} : { next: view.next }),
        items: view.page,
      }
    } catch (error) {
      return memoryFailure(error, false)
    }
  }

  /**
   * Apply one explicit memory choice after re-reading the project and the displayed page.
   * @param request - Action and comparison token from the local owner.
   * @param signal - Caller lifetime. Cancellation after a commit requires reading the page again.
   * @returns A receipt without content, or a refusal.
   */
  @Remote
  async changeMemory(request: ProjectMemoryEdit, signal: AbortSignal): Promise<ProjectMemoryResult> {
    const { workspaceId, start, action } = request
    signal.throwIfAborted()
    if (!this.allowed(workspaceId)) return { kind: 'denied' }
    let pending = false
    try {
      const owner = this.ctx.workspaceRegistry.projects.readProject(workspaceId)?.sessionId
      if (!owner || !this.readable(workspaceId)) return { kind: 'unavailable' }
      const memory = this.ctx.get('memory')
      if (!memory?.enabled) return { kind: 'disabled' }
      if (!Number.isSafeInteger(start) || start < 0) return { kind: 'changed' }
      const view = memory.inspect(workspaceId, owner, start)
      if (request.revision !== view.revision) return { kind: 'changed' }
      if ('id' in request) {
        const item = view.page.find(fact => fact.id === request.id)
        if (view.mode.paused || !item || (action !== 'forget' && (item.hidden || item.pinned === (action === 'pin')))) {
          return { kind: 'changed' }
        }
        pending = true
        if (action === 'forget') await memory.forget(workspaceId, owner, item.id)
        else await memory.pin(workspaceId, owner, item.id, action === 'pin')
      } else {
        if (view.mode.paused === (action === 'pause')) return { kind: 'changed' }
        pending = true
        await memory.setPaused(workspaceId, owner, view.mode.revision, action === 'pause')
      }
      signal.throwIfAborted()
      return { kind: this.readable(workspaceId) ? 'updated' : 'unknown' }
    } catch (error) {
      signal.throwIfAborted()
      return memoryFailure(error, pending)
    }
  }

  /**
   * Bound the browser read before it decodes an owner-selected file.
   * @returns The Host file limit for a local selection, or zero for any other principal.
   */
  @Remote
  maxFileBytes(): number {
    return principalOf(this.ctx.invocation) === undefined ? this.limits.maxBytes : 0
  }

  /**
   * Collect verified versions and confirmed facts, or return the separately stored original.
   * @param request - Selected workspace. Set history to true to download the imported copy.
   * @param signal - Caller lifetime for all Session observations.
   * @returns Complete file or a fixed refusal without any partial text.
   */
  @Remote
  async download(request: ProjectHistoryRequest & { history?: boolean }, signal: AbortSignal): Promise<ProjectHistoryDownload> {
    signal.throwIfAborted()
    const { workspaceId } = request
    if (!this.allowed(workspaceId)) return { kind: 'denied' }
    try {
      const { projects } = this.ctx.workspaceRegistry
      if (!this.readable(workspaceId)) return { kind: 'unavailable' }
      if (request.history) {
        const file = projects.readHistory(workspaceId, this.limits)
        return file ? { kind: 'file', text: JSON.stringify(file), sha256: file.sha256 } : { kind: 'unavailable' }
      }
      const primary = projects.readProject(workspaceId)?.sessionId
      const service = this.ctx.get('memory')
      if (!service?.enabled || !primary || projects.ownerOf(primary) !== workspaceId) return { kind: 'unavailable' }
      const revision = service.activeRevision(workspaceId)
      if (revision === undefined) return { kind: 'unavailable' }
      const approved = service.exportFacts(workspaceId, primary)
      if (!await verifyMemoryExcerpts(this.ctx, primary, approved, signal)) return { kind: 'unavailable' }
      if (!this.readable(workspaceId) || projects.ownerOf(primary) !== workspaceId) return { kind: 'denied' }
      const text = await projects.exportHistory(workspaceId, {
        ...this.limits,
        facts: (owner) => {
          signal.throwIfAborted()
          const memory = this.ctx.get('memory')
          if (memory?.activeRevision(workspaceId) !== revision) {
            throw new ProjectCommandError('project', 'history', 'history-unavailable')
          }
          const active = memory.exportFacts(workspaceId, owner)
          if (owner !== primary || JSON.stringify(approved) !== JSON.stringify(active)) {
            throw new ProjectCommandError('project', 'history', 'history-changed')
          }
          return active
        },
        readVersion: async (artifactId) => {
          const result = await this.ctx.sessionController.projectArtifact({ workspaceId, artifactId }, signal)
          return result.kind === 'ready' ? result.text : undefined
        },
      })
      signal.throwIfAborted()
      if (!this.readable(workspaceId)) return { kind: 'denied' }
      if (this.ctx.get('memory')?.activeRevision(workspaceId) !== revision) return { kind: 'unavailable' }
      return { kind: 'file', text, sha256: decodeHistory(text, this.limits).sha256 }
    } catch (error) {
      return failure(error, signal, false)
    }
  }

  /**
   * Validate a selected file without allocating a workspace or resolving its references on this Host.
   * @param request - Compact file bytes decoded as UTF-8.
   * @param signal - Caller lifetime.
   * @returns A plain text preview or a content-free refusal.
   */
  @Remote
  inspect(request: { text: string }, signal: AbortSignal): Promise<ProjectHistoryRead> {
    return this.preview(signal, () => {
      if (principalOf(this.ctx.invocation) !== undefined) return { kind: 'denied' }
      return view(decodeHistory(request.text, this.limits))
    })
  }

  private preview(signal: AbortSignal, read: () => ProjectHistoryRead): Promise<ProjectHistoryRead> {
    return Promise.resolve().then(() => {
      signal.throwIfAborted()
      try {
        return read()
      } catch (error) {
        return failure(error, signal, false)
      }
    })
  }

  /**
   * Look up the selected destination after import, restart or a missing reply.
   * @param request - Exact local destination.
   * @param signal - Caller lifetime.
   * @returns Only the separate history, never live instructions or Session events.
   */
  @Remote
  read(request: ProjectHistoryRequest & { receipt?: boolean }, signal: AbortSignal): Promise<ProjectHistoryRead> {
    return this.preview(signal, () => {
      if (!this.allowed(request.workspaceId)) return { kind: 'denied' }
      const { projects } = this.ctx.workspaceRegistry
      if (projects.historyDestination(request.workspaceId) === 'unclaimed') return { kind: 'empty', unclaimed: true }
      if (!this.readable(request.workspaceId)) return { kind: 'unavailable' }
      const file = projects.readHistory(request.workspaceId, this.limits)
      const receipt = request.receipt ? projects.pendingHistory(request.workspaceId) : undefined
      if (receipt && (receipt.action === 'import') !== Boolean(file)) return { kind: 'invalid' }
      return { ...(file ? view(file) : { kind: 'empty' as const }), ...(receipt && { receipt }) }
    })
  }

  /**
   * Acknowledge the receipt shown to the owner without repeating the underlying operation.
   * @param request - Destination and the specific local receipt selected by the owner.
   * @param signal - Caller lifetime. Read back before acting again after a lost reply.
   * @returns A content-free acknowledgement or refusal.
   */
  @Remote
  async confirm(request: ProjectHistoryRequest & { receipt: string }, signal: AbortSignal): Promise<ProjectHistoryChange> {
    signal.throwIfAborted()
    if (!this.allowed(request.workspaceId)) return { kind: 'denied' }
    try {
      if (!this.readable(request.workspaceId)) return { kind: 'unavailable' }
      await this.ctx.workspaceRegistry.projects.confirmHistory(request.workspaceId, request.receipt)
      signal.throwIfAborted()
      return { kind: 'checked' }
    } catch (error) {
      return failure(error, signal, true)
    }
  }

  /**
   * Import only into an unclaimed workspace, with the exact digest from the preview.
   * @param request - File, checksum and selected destination.
   * @param signal - Caller lifetime. A lost reply must be reconciled by reading the destination.
   * @returns The committed checksum or a refusal.
   */
  @Remote
  async restore(request: ProjectHistoryRequest & { text: string; sha256: string }, signal: AbortSignal): Promise<ProjectHistoryChange> {
    signal.throwIfAborted()
    if (!this.allowed(request.workspaceId)) return { kind: 'denied' }
    try {
      const { projects } = this.ctx.workspaceRegistry
      const sha256 = await projects.importHistory(request.workspaceId, request.text, this.limits, request.sha256)
      signal.throwIfAborted()
      return this.allowed(request.workspaceId) ? { kind: 'saved', sha256 } : { kind: 'unknown' }
    } catch (error) {
      return failure(error, signal, true)
    }
  }

  /**
   * Remove an imported copy without changing current decisions, files or active memory.
   * @param request - Exact destination and checksum selected by the owner.
   * @param signal - Caller lifetime.
   * @returns Removal receipt or a refusal. No removal is retried automatically.
   */
  @Remote
  async forget(request: ProjectHistoryRequest & { sha256: string }, signal: AbortSignal): Promise<ProjectHistoryChange> {
    signal.throwIfAborted()
    if (!this.allowed(request.workspaceId)) return { kind: 'denied' }
    try {
      if (!this.readable(request.workspaceId)) return { kind: 'unavailable' }
      await this.ctx.workspaceRegistry.projects.forgetHistory(request.workspaceId, request.sha256)
      signal.throwIfAborted()
      return { kind: 'removed' }
    } catch (error) {
      return failure(error, signal, true)
    }
  }
}
