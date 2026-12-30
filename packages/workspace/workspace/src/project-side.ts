/** Fixed snapshots, local-only messages and single-use note previews in the project storage unit. */
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { displayableArtifact } from './project-content.ts'
import { ProjectCommandError, sessionId, type ProjectRecord } from './project-model.ts'
import type {
  SideEdit, SideOutcome, SidePreviewId, SideSection, SideTarget, SideThreadId, SideThreadView, WorkspaceId,
} from './types.ts'

const sequence = z.int().nonnegative()
const threadId = z.uuid().transform(value => brandString<SideThreadId>(value))
const previewId = z.uuid().transform(value => brandString<SidePreviewId>(value))
const section = z.enum(['task', 'decisions', 'recent', 'artifacts'])
const label = z.string().min(1).max(600)
const recent = z.strictObject({ seq: sequence, summary: label })
const snapshot = z.strictObject({
  running: z.boolean(),
  objective: z.string().max(600),
  task: z.strictObject({ id: label, title: label, status: label }).optional(),
  criteria: z.array(label).max(12),
  constraints: z.array(label).max(12),
  decisions: z.array(label).max(12),
  recent: z.array(recent).max(8),
  artifacts: z.array(label).max(12),
})
const outcome = z.enum(['answer', 'stopped', 'timeout', 'limit', 'denied', 'unavailable', 'interrupted'])
/** Deployment limits apply only to side questions, including when the main Session is idle. */
export const sidePolicy = z.strictObject({
  enabled: z.boolean().default(false),
  maxSteps: z.int().min(1).max(8).default(3),
  durationMs: z.int().positive().max(300_000).default(30_000),
  contextBytes: z.int().min(2048).max(65_536).default(16_384),
  sections: z.array(section).max(4).default(['task', 'decisions', 'recent', 'artifacts']),
}).prefault({})

const attempt = z.strictObject({
  format: z.literal(1), provider: label, model: label, reads: z.array(section).max(4),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
})

/** Route and ordered inputs for a single attempt. The owning thread holds all referenced message and snapshot content. */
export type SideAttempt = z.infer<typeof attempt>

type RecordAttempt = (receipt: SideAttempt) => Promise<void>
type Responder = (input: SideInput, signal: AbortSignal, record: RecordAttempt) => Promise<SideAnswer>

const message = z.strictObject({
  policy: sidePolicy.optional(), attempts: z.array(attempt.extend({ at: sequence })).max(8).optional(),
  seq: sequence, role: z.enum(['user', 'assistant']), content: z.string().max(8192), at: sequence,
  outcome: outcome.optional(), stale: z.boolean().optional(), promotedAt: sequence.optional(),
  steps: sequence.optional(), inputTokens: sequence.optional(), outputTokens: sequence.optional(),
  reads: z.array(section).max(8).optional(),
})
const preview = z.strictObject({
  id: previewId, seq: sequence, note: z.string().min(1).max(8192), state: z.enum(['pending', 'uncertain']),
})
const event = z.strictObject({
  action: z.enum(['created', 'asked', 'settled', 'previewed', 'cancelled', 'delivering', 'confirmed', 'archived']),
  at: sequence, seq: sequence, previewId: previewId.optional(),
})
const thread = z.strictObject({
  id: threadId, title: label, version: z.string().regex(/^s\d+-[0-9a-f]{12}$/u), createdAt: sequence,
  baseEventSeq: sequence, snapshot, state: z.enum(['answering', 'archived', 'idle']),
  seen: sequence, messages: z.array(message).max(64), preview: preview.optional(),
  audit: z.array(event).max(512),
})

/** Durable project table, physically separate from primary history and transferable project records. */
export const sideRows = z.strictObject({
  workspaceId: z.string().min(1).transform(value => brandString<WorkspaceId>(value)),
  sessionId, threads: z.array(thread).max(12),
}).refine(row => new Set(row.threads.map(item => item.id)).size === row.threads.length
  && row.threads.every(item => item.version === version(item.id, item.baseEventSeq, item.snapshot)
    && item.seen <= item.messages.length && item.snapshot.recent.every(entry => entry.seq <= item.baseEventSeq)
    && item.messages.every((entry, i) => entry.seq === i + 1 && entry.role === (i % 2 ? 'assistant' : 'user')
      && (entry.role === 'user' ? entry.outcome === undefined && !!entry.content
        : entry.outcome !== undefined && (entry.outcome === 'answer') === !!entry.content))
    && (item.state === 'answering') === (item.messages.length % 2 === 1)
    && (!item.preview || (item.state === 'idle'
      && item.messages[item.preview.seq - 1]?.content === item.preview.note
      && item.messages[item.preview.seq - 1]?.promotedAt === undefined))))

type Row = z.infer<typeof sideRows>
type Thread = Row['threads'][number]
type Snapshot = z.infer<typeof snapshot>
type Entry = Thread['messages'][number]
type Audit = Thread['audit'][number]

/** Durable context available to one bounded, read-only responder. */
export interface SideInput {
  readonly version: string
  readonly snapshot: Readonly<Snapshot>
  readonly messages: readonly Entry[]
  readonly policy: Readonly<z.infer<typeof sidePolicy>>
}

/** An attempt never supplies a tool implementation or a primary Session capability. */
export interface SideAnswer {
  readonly outcome: SideOutcome
  readonly text?: string
  readonly stale?: boolean
  readonly steps: number
  readonly reads: SideSection[]
  readonly inputTokens?: number
  readonly outputTokens?: number
}

function reject(reason = 'side-unavailable'): never {
  throw new ProjectCommandError('side', 'question', reason)
}

function version(id: string, seq: number, data: Snapshot): string {
  return `s${seq}-${createHash('sha256').update(JSON.stringify([id, data])).digest('hex').slice(0, 12)}`
}

function safe(value: string): boolean {
  return displayableArtifact('question.txt', value)
}

function capture(project: ProjectRecord, cut: { seq: number; recent: Snapshot['recent']; running: boolean },
  context: { goal: string; criteria: string[]; constraints: string[]; decisions: string[] }): Snapshot {
  const current = project.tasks.findLast(task => task.sessionId === project.sessionId
    && !['done', 'cancelled', 'failed'].includes(task.status))
  return snapshot.parse({
    running: cut.running,
    objective: safe(context.goal) ? context.goal.slice(0, 600) : '',
    ...(current && safe(current.title) ? { task: { id: current.id, title: current.title.slice(0, 600), status: current.status } } : {}),
    criteria: (current?.acceptance.length ? current.acceptance : context.criteria).filter(safe).slice(0, 12)
      .map(value => value.slice(0, 600)),
    constraints: context.constraints.filter(safe).slice(0, 12).map(value => value.slice(0, 600)),
    decisions: context.decisions.filter(safe).slice(-12).map(value => value.slice(0, 600)),
    recent: cut.recent.filter(entry => entry.seq <= cut.seq && safe(entry.summary)).slice(-8),
    artifacts: project.artifacts.filter(item => item.sessionId === project.sessionId).slice(-12).map(item => item.id),
  })
}

function add(thread: Thread, action: Audit['action'], seq = 0, previewId?: SidePreviewId): void {
  thread.audit.push({ action, at: Date.now(), seq, ...(previewId ? { previewId } : {}) })
}

function settle(thread: Thread, result: SideAnswer): void {
  const seq = thread.messages.length + 1
  const text = result.text?.trim() ?? ''
  const state = result.outcome !== 'answer' ? result.outcome
    : text.length > 8192 ? 'limit' : text && safe(text) ? 'answer' : 'denied'
  thread.messages.push({
    seq, role: 'assistant', content: state === 'answer' ? text : '', at: Date.now(), outcome: state,
    ...(result.stale ? { stale: true } : {}),
    steps: Math.max(result.steps, thread.messages.at(-1)?.attempts?.length ?? 0), reads: result.reads,
    ...(result.inputTokens !== undefined ? { inputTokens: result.inputTokens } : {}),
    ...(result.outputTokens !== undefined ? { outputTokens: result.outputTokens } : {}),
  })
  thread.state = 'idle'
  add(thread, 'settled', seq)
}

function select(row: Row, id: SideThreadId): Thread {
  return row.threads.find(item => item.id === id) ?? reject()
}

type Active = { id: SideThreadId; abort: AbortController; done: Promise<void> }

/** Serializes durable changes without holding a write slot for model work. */
export class ProjectSideThreads {
  private table!: KvTable<WorkspaceId, Row>
  private writes: Promise<void> = Promise.resolve()
  private readonly active = new Map<WorkspaceId, Active>()
  private readonly deliveries = new Map<WorkspaceId, { id: SideThreadId; done: Promise<void> }>()
  private closed = false

  /**
   * @param policy - Validated project-local deployment limits.
   * @param source - Resolves the live primary and the same filtered project facts as the main workflow.
   */
  constructor(private readonly policy: z.infer<typeof sidePolicy>,
    private readonly source: (id: WorkspaceId) => { project: ProjectRecord; context: Parameters<typeof capture>[2] } | undefined) {}

  /** Whether the optional owner interface may be offered. */
  get enabled(): boolean { return this.policy.enabled && !this.closed }

  /**
   * Reconcile interrupted attempts without reissuing any model or main Session operation.
   * @param table - The side table in the current project domain.
   * @param removed - Tombstoned owners, including interrupted deletes.
   */
  async initialize(table: KvTable<WorkspaceId, Row>, removed: WorkspaceId[]): Promise<void> {
    this.table = table
    await table.deleteMany(removed)
    for (const [key, stored] of table.entries()) {
      if (stored.workspaceId !== key) reject()
      if (!stored.threads.some(item => item.state === 'answering')) continue
      await table.update(key, (current) => {
        const row = structuredClone(current)
        for (const item of row.threads) {
          if (item.state === 'answering') settle(item, { outcome: 'interrupted', steps: 0, reads: [] })
        }
        return row
      })
    }
  }

  private owner(target: SideTarget) {
    const current = this.enabled && this.source(target.workspaceId)
    if (!current || current.project.sessionId !== target.sessionId) reject()
    return current
  }

  private row(target: SideTarget): Row {
    this.owner(target)
    const stored = this.table.get(target.workspaceId)
    if (!stored) return { ...target, threads: [] }
    if (stored.sessionId !== target.sessionId || stored.workspaceId !== target.workspaceId) reject()
    return structuredClone(stored)
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation)
    this.writes = result.then(() => {}, () => {})
    return result
  }

  private update<T>(target: SideTarget, edit: (row: Row) => T): Promise<T> {
    return this.serialize(async () => {
      const row = this.row(target)
      const result = edit(row)
      if (row.threads.length) await this.table.put(target.workspaceId, sideRows.parse(row))
      else await this.table.delete(target.workspaceId)
      this.owner(target)
      return structuredClone(result)
    })
  }

  /**
   * List detached records for an authorized owner.
   * @param target - The exact live project and primary Session.
   * @returns Side records with frozen snapshots, newest first.
   */
  read(target: SideTarget): readonly Thread[] { return this.row(target).threads }

  /**
   * Expose messages and preview state without serializing the private snapshot.
   * @param target - Owner-bound project.
   * @returns The side panel display values.
   */
  view(target: SideTarget): SideThreadView[] {
    return this.read(target).map(item => ({
      id: item.id, title: item.title, version: item.version, createdAt: item.createdAt, baseEventSeq: item.baseEventSeq,
      state: item.state, seen: item.seen, ...(item.preview ? { preview: item.preview } : {}),
      messages: item.messages.map(entry => ({
        role: entry.role, content: entry.content, seq: entry.seq,
        ...(entry.stale ? { stale: true } : {}),
        ...(entry.outcome ? { outcome: entry.outcome } : {}),
        ...(entry.promotedAt !== undefined ? { promotedAt: entry.promotedAt } : {}),
        ...(entry.steps !== undefined ? { steps: entry.steps } : {}),
        ...(entry.inputTokens !== undefined ? { inputTokens: entry.inputTokens } : {}),
        ...(entry.outputTokens !== undefined ? { outputTokens: entry.outputTokens } : {}),
      })),
    }))
  }

  /**
   * Freeze a single cut of this project's own conversation.
   * @param target - Current owner binding.
   * @param cut - Bounded, displayable observations of the primary.
   * @returns The newly persisted thread.
   */
  create(target: SideTarget, cut: { seq: number; running: boolean; recent: Snapshot['recent'] }): Promise<Thread> {
    return this.update(target, (row) => {
      if (row.threads.length >= 12) reject('side-limit')
      const { project, context } = this.owner(target)
      const data = capture(project, cut, context)
      const id = brandString<SideThreadId>(randomUUID())
      const item: Thread = {
        id, title: data.objective || data.task?.title || `s${cut.seq}`, version: version(id, cut.seq, data),
        baseEventSeq: cut.seq, createdAt: Date.now(), snapshot: data,
        state: 'idle', seen: 0, messages: [], audit: [],
      }
      add(item, 'created')
      row.threads.unshift(item)
      return item
    })
  }

  /**
   * Apply an owner edit against current durable state.
   * @param target - Project and primary Session.
   * @param edit - Operation on one thread and, where applicable, one displayed message.
   */
  async change(target: SideTarget, edit: SideEdit): Promise<void> {
    if (edit.kind === 'delete') await this.stop(target, edit.threadId)
    await this.update(target, (row) => {
      const item = select(row, edit.threadId)
      if (edit.kind === 'seen') {
        if (!Number.isSafeInteger(edit.seq) || edit.seq < 0 || edit.seq > item.messages.length) reject()
        item.seen = Math.max(item.seen, edit.seq)
        return
      }
      if (item.state === 'answering') reject('side-busy')
      if (edit.kind === 'delete') {
        if (this.deliveries.get(target.workspaceId)?.id === item.id) reject('side-busy')
        row.threads = row.threads.filter(thread => thread.id !== item.id)
        return
      }
      if (item.state !== 'idle') reject()
      if (edit.kind === 'archive') {
        if (item.preview) reject('side-busy')
        item.state = 'archived'
        add(item, 'archived')
      } else if (edit.kind === 'cancel') {
        if (item.preview?.id !== edit.previewId || item.preview.state !== 'pending') reject()
        add(item, 'cancelled', item.preview.seq, edit.previewId)
        delete item.preview
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Required for TypeScript discriminated-union narrowing.
      } else if (edit.kind === 'preview') {
        const entry = item.messages[edit.seq - 1]
        if (item.preview || !entry?.content || entry.promotedAt !== undefined || entry.seq !== edit.seq) reject()
        if (item.audit.length > 504) reject('side-limit')
        item.preview = { id: brandString<SidePreviewId>(randomUUID()), note: entry.content, seq: entry.seq, state: 'pending' }
        add(item, 'previewed', entry.seq, item.preview.id)
      }
    })
  }

  /**
   * Consume the exact preview durably before dispatch. A missing receipt never re-enables the same delivery.
   * @param target - Current owner binding.
   * @param id - Target thread identity.
   * @param token - The nonce displayed for this one note.
   * @param deliver - Append non-waking owner context to the authorized primary and await its flush.
   */
  async confirm(target: SideTarget, id: SideThreadId, token: SidePreviewId,
    deliver: (note: { text: string; version: string; seq: number }) => Promise<void>): Promise<void> {
    this.owner(target)
    if (this.deliveries.has(target.workspaceId)) reject('side-busy')
    const done = this.deliver(target, id, token, deliver)
    this.deliveries.set(target.workspaceId, { id, done })
    try {
      await done
    } finally {
      this.deliveries.delete(target.workspaceId)
    }
  }

  private async deliver(target: SideTarget, id: SideThreadId, token: SidePreviewId,
    deliver: (note: { text: string; version: string; seq: number }) => Promise<void>): Promise<void> {
    const note = await this.update(target, (row) => {
      const item = select(row, id)
      const proposal = item.preview
      if (item.state !== 'idle' || !proposal || proposal.id !== token || proposal.state !== 'pending') reject()
      const entry = item.messages[proposal.seq - 1]
      if (!entry || entry.content !== proposal.note || entry.promotedAt !== undefined) reject()
      proposal.state = 'uncertain'
      add(item, 'delivering', proposal.seq, token)
      return { text: proposal.note, version: item.version, seq: proposal.seq }
    })
    this.owner(target)
    await deliver(note)
    await this.update(target, (row) => {
      const item = select(row, id)
      const entry = item.messages[note.seq - 1]
      if (!entry || item.preview?.id !== token || item.preview.state !== 'uncertain') reject()
      entry.promotedAt = Date.now()
      add(item, 'confirmed', note.seq, token)
      delete item.preview
    })
  }

  /**
   * Admit a new question only at the displayed end of the thread. A stale retry cannot submit twice.
   * @param target - Owner binding.
   * @param request - Thread, observed length and new question.
   * @param signal - Owner request lifetime.
   * @param answer - Only receives a detached read model and the bounded cancellation signal.
   */
  async ask(target: SideTarget, request: { threadId: SideThreadId; after: number; question: string }, signal: AbortSignal,
    answer: Responder): Promise<void> {
    this.owner(target)
    if (this.active.has(target.workspaceId)) reject('side-busy')
    const question = request.question.trim()
    if (!question || question.length > 2048 || !safe(question)) reject('side-denied')
    signal.throwIfAborted()
    const abort = new AbortController()
    const deadline = AbortSignal.timeout(this.policy.durationMs)
    const combined = AbortSignal.any([abort.signal, signal, deadline])
    const done = this.respond(target, request.threadId, request.after, question, combined, deadline, answer)
    this.active.set(target.workspaceId, { id: request.threadId, abort, done })
    try {
      await done
    } finally {
      this.active.delete(target.workspaceId)
    }
  }

  private async respond(target: SideTarget, id: SideThreadId, after: number, question: string,
    signal: AbortSignal, deadline: AbortSignal, answer: Responder) {
    const input = await this.update(target, (row) => {
      signal.throwIfAborted()
      const item = select(row, id)
      if (item.state !== 'idle' || item.preview || item.messages.length !== after) reject()
      if (after >= 64 || item.audit.length > 504) reject('side-limit')
      item.messages.push({ seq: after + 1, role: 'user', at: Date.now(), content: question, policy: this.policy, attempts: [] })
      item.state = 'answering'
      add(item, 'asked', after + 1)
      return { version: item.version, snapshot: item.snapshot, messages: item.messages, policy: this.policy }
    })
    let result: SideAnswer
    try {
      signal.throwIfAborted()
      result = await answer(input, signal, receipt => this.update(target, (row) => {
        signal.throwIfAborted()
        const item = select(row, id)
        const question = item.messages[after]
        if (item.state !== 'answering' || item.messages.length !== after + 1 || !question?.attempts) reject()
        if (question.attempts.length >= this.policy.maxSteps) reject('side-limit')
        if (!safe(receipt.provider) || !safe(receipt.model) || receipt.reads.some(key => !this.policy.sections.includes(key))) {
          reject('side-denied')
        }
        question.attempts.push({ ...receipt, at: Date.now() })
      }))
    } catch {
      // The owner receives a fixed outcome. Provider messages may contain private input.
      result = { outcome: 'unavailable', steps: 0, reads: [] }
    }
    await this.update(target, (row) => {
      const item = select(row, id)
      if (item.state !== 'answering' || item.messages.length !== after + 1) reject()
      if (signal.aborted) result = { ...result, outcome: signal.reason === deadline.reason ? 'timeout' : 'stopped' }
      else if (result.steps > this.policy.maxSteps) result = { ...result, outcome: 'limit' }
      else if (result.reads.some(section => !this.policy.sections.includes(section))) result = { ...result, outcome: 'denied' }
      settle(item, result)
    })
  }

  /**
   * Wait for the matching request to finish without touching another thread or the primary.
   * @param target - Owner binding.
   * @param id - Identity of the thread to stop.
   */
  async stop(target: SideTarget, id: SideThreadId): Promise<void> {
    select(this.row(target), id)
    const current = this.active.get(target.workspaceId)
    if (current?.id !== id) return
    current.abort.abort()
    await current.done
  }

  /**
   * Revoke a deleted project's work and remove all questions, snapshots, previews and local receipts.
   * @param id - Tombstoned workspace identity.
   */
  async removeProject(id: WorkspaceId): Promise<void> {
    const current = this.active.get(id)
    if (current) {
      current.abort.abort()
      await Promise.allSettled([current.done])
    }
    const delivery = this.deliveries.get(id)
    if (delivery) await Promise.allSettled([delivery.done])
    await this.serialize(() => this.table.delete(id))
  }

  /** Stop streams and finish storage work before the owner closes the domain. */
  async close(): Promise<void> {
    this.closed = true
    const busy = [...this.active.values()]
    for (const item of busy) item.abort.abort()
    await Promise.allSettled([...busy, ...this.deliveries.values()].map(item => item.done))
    await this.writes
  }
}
