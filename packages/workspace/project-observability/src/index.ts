/**
 * Opt-in, redacted OpenTelemetry spans for project, Run, tool, and verification
 * activity. Disabled by default; when enabled it projects traced activity onto
 * the existing project audit stream without changing project state.
 *
 * @module @deepseek-ai/dsh-project-observability
 */
import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'
import type { TraceExporterOptions, TraceProcessorOptions, TraceReporter, TraceSpan } from '@deepseek-ai/dsh-otel'
import { WorkspaceId, type ProjectAudit, type ProjectAuditEvent } from '@deepseek-ai/dsh-workspace'

declare module '@deepseek-ai/cordis' {
  interface Context {
    projectObservability: ProjectObservability
  }
}

/** Default outer allowance for complete trace delivery shutdown. */
export const DEFAULT_SHUTDOWN_TIMEOUT_MILLIS = 3_000

/** Node timer protocol limit; larger delays clamp at runtime. */
const MAX_TIMER_DELAY_MILLIS = 2_147_483_647

/** Deployment configuration for redacted project tracing. */
export interface Config {
  /** Defaults to false: false constructs no tracer, HTTP transport, or listeners. */
  enabled?: boolean
  /** Explicit SDK HTTP transport settings; url is required while enabled. No ambient credentials are read. */
  exporter?: Omit<TraceExporterOptions, 'url'> & {
    /** Full traces endpoint (for example `https://collector.example.com/v1/traces`). Validated at load when enabled. */
    url?: string
  }
  /** Count-based batching over ended spans. */
  processor?: TraceProcessorOptions
  /** Maximum time spent awaiting the trace provider's complete shutdown path. */
  shutdownTimeoutMillis?: number
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  enabled: z.boolean().default(false),
  exporter: z.any(),
  processor: z.any(),
  shutdownTimeoutMillis: z.number(),
})

/** Attribute names this package may export; no prompt, result, key, or body field exists. */
export const SAFE_ATTRIBUTE_NAMES: readonly string[] = [
  'pcs.span.kind', 'pcs.project.id', 'pcs.run.id', 'pcs.task.id', 'pcs.session.id',
  'pcs.tool.name', 'pcs.tool.outcome', 'pcs.audit.action', 'pcs.audit.command_id',
  'pcs.audit.correlation_id', 'pcs.audit.actor', 'pcs.audit.target', 'pcs.audit.from', 'pcs.audit.to',
  'pcs.verification.kind', 'pcs.verification.outcome',
]

const IDENT = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/u

const VERIFICATION_KINDS: Readonly<Record<string, string>> = {
  'worker.test': 'worker-test',
  'review.reported': 'review',
  'artifact.checked': 'artifact-check',
}

function safeToken(value: string | undefined, pattern: RegExp): string | undefined {
  return value !== undefined && pattern.test(value) ? value : undefined
}

function bounded(value: string): string {
  return value.length <= 128 ? value : value.slice(0, 128)
}

interface RunTrace {
  readonly span: TraceSpan
  readonly workspaceId: string
  readonly taskId: string | undefined
  readonly sessionId: string | undefined
}

interface ToolTrace {
  readonly span: TraceSpan
}

interface VerificationDetails {
  kind: string
  outcome: string
  taskId?: string
  runId?: string
}

function toolKey(sessionId: string, callId: string): string {
  return sessionId + '\u0000' + callId
}

/**
 * Project observability plugin. When enabled it sends OTLP/JSON spans carrying
 * only opaque identifiers, statuses, tool names, and audit action names. A
 * parent project span groups Run, verification, tool, and audit spans.
 */
export class ProjectObservability extends Service {
  static inject = ['otel', 'workspaceRegistry']
  static Config = Config

  private readonly enabled: boolean
  private readonly exporterUrl: string | undefined
  private readonly exporterTransport: Omit<TraceExporterOptions, 'url'> | undefined
  private readonly processor: TraceProcessorOptions | undefined
  private readonly shutdownTimeoutMillis: number
  private reporter: TraceReporter | undefined
  private readonly projectSpans = new Map<string, TraceSpan>()
  private readonly runSpans = new Map<string, RunTrace>()
  private readonly activeRuns = new Map<string, Set<string>>()
  private readonly toolSpans = new Map<string, ToolTrace>()

  /**
   * @param ctx - Host providing the shared OTel service and workspace registry.
   * @param config - Validated tracing controls; disabled by default.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'projectObservability')
    this.enabled = config.enabled === true
    this.shutdownTimeoutMillis = config.shutdownTimeoutMillis ?? DEFAULT_SHUTDOWN_TIMEOUT_MILLIS
    if (this.enabled) {
      if (!Number.isFinite(this.shutdownTimeoutMillis) || this.shutdownTimeoutMillis <= 0
        || this.shutdownTimeoutMillis > MAX_TIMER_DELAY_MILLIS) {
        throw new Error('project-observability: shutdownTimeoutMillis must be a positive finite number no greater than 2147483647')
      }
      const url = config.exporter?.url
      if (url === undefined || url.length === 0) {
        throw new Error('project-observability: exporter.url is required while enabled (the full OTLP traces endpoint)')
      }
      let parsed: URL
      try { parsed = new URL(url) } catch {
        throw new Error(`project-observability: exporter.url is not a valid URL: ${JSON.stringify(url)}`)
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`project-observability: exporter.url must be http(s), got ${parsed.protocol}`)
      }
      this.exporterUrl = url
      const { url: _url, ...transport } = config.exporter ?? {}
      this.exporterTransport = transport
      this.processor = config.processor
      if (this.processor !== undefined) validateProcessor(this.processor)
    }
  }

  /** Create the trace channel and subscribe to read-only project and Session feeds. */
  // oxlint-disable-next-line typescript/require-await -- Cordis Service.init must return a promise.
  protected async [Service.init](): Promise<void> {
    if (!this.enabled || this.exporterUrl === undefined) return
    const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
    this.reporter = this.ctx.otel.createTraceReporter({
      exporter: { ...this.exporterTransport, url: this.exporterUrl },
      resourceAttributes: { 'service.name': APP_IDENTITY.product, 'service.version': APP_IDENTITY.version },
      scope: { name: '@deepseek-ai/dsh-project-observability', version },
      ...(this.processor === undefined ? {} : { processor: this.processor }),
      onFailure: (message, error) => { this.ctx.logger.warn(message, error) },
    })
    this.ctx.on('session/event', (session, event) => { this.observeSession(session.id, event) })
    this.ctx.on('workspace/project-audit', (event) => { this.observeAudit(event) })
    this.ctx.effect(() => async () => { await this.shutdown() }, 'projectObservability.shutdown')
  }

  /**
   * End open spans and flush the trace channel within the configured deadline.
   * @returns completion after delivery settles or the cancellation deadline aborts it.
   */
  async shutdown(): Promise<void> {
    const reporter = this.reporter
    if (reporter === undefined) return
    this.reporter = undefined
    const endedAt = new Date()
    for (const tool of this.toolSpans.values()) tool.span.end(endedAt)
    this.toolSpans.clear()
    for (const run of this.runSpans.values()) run.span.end(endedAt)
    this.runSpans.clear()
    this.activeRuns.clear()
    for (const project of this.projectSpans.values()) project.end(endedAt)
    this.projectSpans.clear()
    const cancellation = new AbortController()
    const timer = setTimeout(() => {
      cancellation.abort(new Error('project-observability: trace shutdown deadline exceeded'))
    }, this.shutdownTimeoutMillis)
    timer.unref()
    try {
      await reporter.shutdown(cancellation.signal)
    } finally {
      clearTimeout(timer)
    }
  }

  private observeSession(sessionId: SessionId, event: SessionEvent): void {
    if (this.reporter === undefined) return
    try {
      if (event.type === 'tool/call') this.observeToolCall(sessionId, event)
      else if (event.type === 'tool/result') this.observeToolResult(sessionId, event)
    } catch (error) {
      this.ctx.logger.warn('Project observability failed to record a session event (%s)', error instanceof Error ? error.name : 'unknown')
    }
  }

  private observeToolCall(sessionId: SessionId, event: SessionEvent<'tool/call'>): void {
    const reporter = this.reporter
    if (reporter === undefined) return
    const callId = bounded(event.data.callId)
    const toolName = safeToken(event.data.name, TOOL_NAME) ?? 'unknown'
    const owner = this.ctx.workspaceRegistry.projects.ownerOf(sessionId)
    const active = this.activeRunForSession(sessionId)
    if (active === undefined && owner === undefined) return
    const parent = active?.span ?? this.ensureProject(owner)
    if (parent === undefined) return
    const attributes: Record<string, string> = {
      'pcs.span.kind': 'tool', 'pcs.tool.name': toolName, 'pcs.session.id': bounded(sessionId),
      ...(active === undefined ? {} : { 'pcs.project.id': bounded(active.workspaceId), 'pcs.run.id': bounded(active.runId) }),
      ...(active === undefined && owner !== undefined ? { 'pcs.project.id': bounded(owner) } : {}),
    }
    const span = reporter.startSpan('tool.' + toolName, {
      attributes, parent, startTime: new Date(event.time),
    })
    this.toolSpans.set(toolKey(sessionId, callId), { span })
  }

  private observeToolResult(sessionId: SessionId, event: SessionEvent<'tool/result'>): void {
    const key = toolKey(sessionId, bounded(event.data.message.toolCallId))
    const state = this.toolSpans.get(key)
    if (state === undefined) return
    this.toolSpans.delete(key)
    const failed = event.data.message.isError === true
    state.span.setAttributes({ 'pcs.tool.outcome': failed ? 'error' : 'ok' })
    if (failed) state.span.setError()
    state.span.end(new Date(event.time))
  }

  private observeAudit(event: ProjectAuditEvent): void {
    const reporter = this.reporter
    if (reporter === undefined) return
    try {
      const workspaceId = String(event.workspaceId)
      const entry = event.entry
      const project = this.ensureProject(workspaceId)
      if (project === undefined) return
      const action = safeToken(entry.action, IDENT)
      const auditAttributes = this.auditAttributes(workspaceId, entry)
      if (action === 'run.created') {
        const run = this.runSpanFor(reporter, workspaceId, entry.target, entry.at, project)
        this.emitAuditSpan(auditAttributes, action, entry.at, run.span)
        return
      }
      if (action === 'run.state_changed' || action === 'run.ended') {
        const run = this.runSpanFor(reporter, workspaceId, entry.target, entry.at, project)
        const status = safeToken(entry.to, IDENT)
        if (status !== undefined) run.span.setAttribute('pcs.run.status', status)
        this.emitAuditSpan(auditAttributes, action, entry.at, run.span)
        if (action === 'run.ended') this.finishRun(entry.target, entry.at)
        return
      }
      if (action === 'task.state_changed' && (entry.to === 'verifying' || entry.to === 'done')) {
        const run = this.runForTask(workspaceId, entry.target)
        const parent = run?.trace.span ?? project
        const verification = this.startVerification(reporter, workspaceId, parent, {
          kind: 'task', outcome: entry.to,
          ...(run === undefined ? {} : { runId: run.runId, ...(run.trace.taskId === undefined ? {} : { taskId: run.trace.taskId }) }),
          taskId: entry.target,
        }, entry.at)
        this.emitAuditSpan(auditAttributes, action, entry.at, verification)
        return
      }
      const verificationKind = action === undefined ? undefined : VERIFICATION_KINDS[action]
      if (verificationKind !== undefined) {
        const run = action === 'worker.test' ? this.runSpanFor(reporter, workspaceId, entry.target, entry.at, project) : undefined
        const parent = run?.span ?? project
        const outcome = safeToken(entry.to, IDENT) ?? 'recorded'
        const verification = this.startVerification(reporter, workspaceId, parent, {
          kind: verificationKind, outcome,
          ...(run === undefined ? {} : { runId: entry.target, ...(run.taskId === undefined ? {} : { taskId: run.taskId }) }),
        }, entry.at)
        this.emitAuditSpan(auditAttributes, action ?? 'entry', entry.at, verification)
        return
      }
      const parent = this.runSpans.get(entry.target)?.span ?? project
      this.emitAuditSpan(auditAttributes, action ?? 'entry', entry.at, parent)
    } catch (error) {
      this.ctx.logger.warn('Project observability failed to record a project audit entry (%s)', error instanceof Error ? error.name : 'unknown')
    }
  }

  private auditAttributes(workspaceId: string, entry: ProjectAudit): Record<string, string> {
    const attributes: Record<string, string> = {
      'pcs.span.kind': 'audit',
      'pcs.project.id': bounded(workspaceId),
    }
    const add = (key: string, value: string | undefined): void => {
      const token = safeToken(value, IDENT)
      if (token !== undefined) attributes[key] = token
    }
    add('pcs.audit.action', entry.action)
    add('pcs.audit.command_id', entry.commandId)
    add('pcs.audit.correlation_id', entry.correlationId)
    add('pcs.audit.actor', entry.actor)
    add('pcs.audit.target', entry.target)
    add('pcs.audit.from', entry.from)
    add('pcs.audit.to', entry.to)
    const sessionId = entry.sessionId === undefined ? undefined : String(entry.sessionId)
    if (sessionId !== undefined) add('pcs.session.id', sessionId)
    return attributes
  }

  private emitAuditSpan(attributes: Record<string, string>, action: string, at: number, parent: TraceSpan): void {
    const reporter = this.reporter
    if (reporter === undefined) return
    const span = reporter.startSpan('audit.' + action, {
      attributes, parent, startTime: new Date(at),
    })
    span.end(new Date(at))
  }

  private ensureProject(workspaceId: string | undefined): TraceSpan | undefined {
    const reporter = this.reporter
    if (reporter === undefined || workspaceId === undefined) return undefined
    const key = workspaceId
    let span = this.projectSpans.get(key)
    if (span === undefined) {
      span = reporter.startSpan('project', {
        attributes: { 'pcs.span.kind': 'project', 'pcs.project.id': bounded(key) },
      })
      this.projectSpans.set(key, span)
    }
    return span
  }

  private runSpanFor(reporter: TraceReporter, workspaceId: string, runId: string, at: number, project: TraceSpan): RunTrace {
    const existing = this.runSpans.get(runId)
    if (existing !== undefined) return existing
    const record = this.ctx.workspaceRegistry.projects.readProject(WorkspaceId(workspaceId))
    const run = record?.runs.find(item => item.id === runId)
    const attributes: Record<string, string> = {
      'pcs.span.kind': 'run', 'pcs.project.id': bounded(workspaceId), 'pcs.run.id': bounded(runId),
    }
    const taskId = run === undefined ? undefined : safeToken(run.taskId, IDENT)
    if (taskId !== undefined) attributes['pcs.task.id'] = taskId
    const sessionId = run?.sessionId === undefined ? undefined : bounded(run.sessionId)
    if (sessionId !== undefined) attributes['pcs.session.id'] = bounded(sessionId)
    const span = reporter.startSpan('run', {
      attributes, parent: project, startTime: new Date(run?.startedAt ?? at),
    })
    const trace: RunTrace = { span, workspaceId, taskId, sessionId }
    this.runSpans.set(runId, trace)
    if (sessionId !== undefined) {
      const runs = this.activeRuns.get(sessionId) ?? new Set<string>()
      runs.add(runId)
      this.activeRuns.set(sessionId, runs)
    }
    return trace
  }

  private finishRun(runId: string, at: number): void {
    const trace = this.runSpans.get(runId)
    if (trace === undefined) return
    this.runSpans.delete(runId)
    if (trace.sessionId !== undefined) {
      const runs = this.activeRuns.get(trace.sessionId)
      runs?.delete(runId)
      if (runs !== undefined && runs.size === 0) this.activeRuns.delete(trace.sessionId)
    }
    trace.span.end(new Date(at))
  }

  private runForTask(workspaceId: string, taskId: string): { runId: string; trace: RunTrace } | undefined {
    const record = this.ctx.workspaceRegistry.projects.readProject(WorkspaceId(workspaceId))
    const task = record?.tasks.find(item => item.id === taskId)
    const runId = task?.runId
    if (runId === undefined) return undefined
    const trace = this.runSpans.get(runId)
    return trace === undefined ? undefined : { runId, trace }
  }

  private activeRunForSession(sessionId: string): { span: TraceSpan; runId: string; workspaceId: string } | undefined {
    const runs = this.activeRuns.get(sessionId)
    if (runs === undefined) return undefined
    for (const runId of [...runs].reverse()) {
      const trace = this.runSpans.get(runId)
      if (trace !== undefined) return { span: trace.span, runId, workspaceId: trace.workspaceId }
    }
    return undefined
  }

  private startVerification(reporter: TraceReporter, workspaceId: string, parent: TraceSpan,
    details: VerificationDetails, at: number): TraceSpan {
    const attributes: Record<string, string> = {
      'pcs.span.kind': 'verification', 'pcs.project.id': bounded(workspaceId),
      'pcs.verification.kind': details.kind, 'pcs.verification.outcome': details.outcome,
    }
    const taskId = safeToken(details.taskId, IDENT)
    if (taskId !== undefined) attributes['pcs.task.id'] = taskId
    const runId = safeToken(details.runId, IDENT)
    if (runId !== undefined) attributes['pcs.run.id'] = runId
    const span = reporter.startSpan('verification.' + details.kind, {
      attributes, parent, startTime: new Date(at),
    })
    span.end(new Date(at))
    return span
  }
}

function validateProcessor(processor: TraceProcessorOptions): void {
  for (const key of ['maxQueueSize', 'maxExportBatchSize', 'scheduledDelayMillis', 'exportTimeoutMillis'] as const) {
    const value = processor[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMER_DELAY_MILLIS)) {
      throw new Error(`project-observability: processor.${key} must be a positive integer no greater than 2147483647`)
    }
  }
  const queue = processor.maxQueueSize ?? 2048
  const batch = processor.maxExportBatchSize ?? 512
  if (batch > queue) throw new Error('project-observability: processor.maxExportBatchSize must not exceed maxQueueSize')
}

export default ProjectObservability
