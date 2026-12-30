/** Offline summaries of known project failures. No value read from a project becomes report text. */

import { createHash } from 'node:crypto'

const actions = {
  'tool-registration-changed': 'The selected tool changed during approval. Review the current tool before requesting a fresh decision.',
  'worker-scope-denied': 'Check the assigned Worker and its permitted source or test. The blocked request did not run.',
  'policy-denied': 'Check the project scope and selected tool policy. A blocked operation has no execution receipt.',
  'policy-cancelled': 'The policy check was cancelled. Inspect the operation before requesting a new decision.',
  'approval-rejected': 'The owner declined this operation. Review the project goal before asking again.',
  'approval-cancelled': 'Approval was cancelled. Review the current task and request a new decision only if needed.',
  'approval-unavailable': 'Reopen the project as its local owner. Never assume a missing approval granted permission.',
  'model-failed': 'Check the selected model, endpoint and credential reference in Settings. Inspect the last request before retrying.',
  'sandbox-unavailable': 'The controlled test did not start. Use a host with full read-only isolation and keep all restrictions enabled.',
  'test-rejected': 'Check the fixed command and its approval. A rejected test has no successful result.',
  'test-nonzero': 'Review the failed test and its exit status before continuing.',
  'test-timeout': 'Check the time limit and whether the test stopped. Do not assume it passed.',
  'test-cancelled': 'Review the cancelled test before requesting another run.',
  'test-unknown': 'Check the saved test receipt. Do not repeat an operation with an unknown outcome.',
  'plan-declined': 'Review the declined plan in Inbox. Submit a revision for a new decision if needed.',
  'limit-reached': 'Check the last checkpoint, intermediate files and remaining attempts in Inbox.',
  'run-interrupted': 'Reconcile the interrupted run with its checkpoint and files in Inbox.',
  'operation-unresolved': 'Verify the actual result in Inbox before doing anything else. Do not repeat the operation.',
  'write-failed': 'Check file contents, available space and the saved result before attempting a new write.',
} as const

type Signal = keyof typeof actions
type Layout = 'single' | 'per-record'
type Issue = 'unsupported' | 'project-damaged' | 'project-version'
type Finding = Signal | 'project-damaged' | undefined
const runStates = new Set(['queued', 'provisioning', 'running', 'paused', 'succeeded', 'failed', 'limit_stopped', 'cancelled', 'timed_out'])
const operationStates = new Set(['pending', 'returned', 'verified-file', 'reviewed', 'executing', 'committed', 'failed', 'unknown'])
const outcomes = new Set(['completed', 'truncated', 'failed', 'cancelled', 'refused'])
type Fields = Record<string, unknown>

function fields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validImportedCopy(value: unknown, owner: unknown, destination: string | undefined): boolean {
  if (!fields(value) || value.owner !== owner || typeof value.text !== 'string'
    || typeof value.destination !== 'string' || (destination !== undefined && value.destination !== destination)) return false
  let file: unknown
  try {
    file = JSON.parse(value.text)
  } catch {
    return false
  }
  return fields(file) && file.format === 'pcs.project-history' && file.version === 1 && fields(file.payload)
    && file.sha256 === value.sha256 && createHash('sha256').update(JSON.stringify(file.payload)).digest('hex') === file.sha256
}

function testSignal(reason: unknown): Signal | undefined {
  if (typeof reason !== 'string' || reason.length > 600) return 'test-unknown'
  let receipt: unknown
  try {
    receipt = JSON.parse(reason)
  } catch {
    return 'test-unknown'
  }
  if (!fields(receipt)) return 'test-unknown'
  if (receipt.status === 'rejected') {
    return receipt.code === 'SANDBOX_UNAVAILABLE' || receipt.code === 'SANDBOX_UNSUPPORTED_POLICY'
      ? 'sandbox-unavailable' : 'test-rejected'
  }
  if (receipt.status === 'cancelled') return 'test-cancelled'
  if (receipt.status === 'timeout') return 'test-timeout'
  if (receipt.status === 'failed' && Number.isSafeInteger(receipt.exitCode) && receipt.exitCode !== 0) return 'test-nonzero'
  if (receipt.status === 'passed' && receipt.exitCode === 0 && receipt.timedOut === false && receipt.aborted === false
    && receipt.enforcement === 'full' && receipt.mode === 'read-only' && typeof receipt.command === 'string' && receipt.command.trim()
    && typeof receipt.stdout === 'string' && typeof receipt.stderr === 'string'
    && typeof receipt.durationMs === 'number' && Number.isSafeInteger(receipt.durationMs) && receipt.durationMs >= 0) return undefined
  return 'test-unknown'
}

function auditSignal(row: Fields): Finding {
  if (typeof row.action !== 'string' || !row.action.trim()) return 'project-damaged'
  if (row.action === 'authority.denied') {
    switch (row.reason) {
      case 'tool-registration-changed':
      case 'worker-scope-denied':
      case 'policy-denied':
      case 'policy-cancelled':
      case 'approval-rejected':
      case 'approval-cancelled':
      case 'approval-unavailable': return row.reason
      default: return undefined
    }
  }
  if (row.action === 'worker.test') return testSignal(row.reason)
  if (row.action === 'plan-review.declined') return 'plan-declined'
  if (row.action !== 'model/request') return undefined
  const model = row.model
  if (!fields(model) || model.kind !== 'request' || typeof model.outcome !== 'string' || !outcomes.has(model.outcome)) {
    return 'project-damaged'
  }
  return model.outcome === 'failed' || model.outcome === 'refused' ? 'model-failed' : undefined
}

function runSignal(row: Fields): Finding {
  if (typeof row.status !== 'string' || !runStates.has(row.status)) return 'project-damaged'
  if (row.status === 'limit_stopped') return 'limit-reached'
  if (row.status === 'failed' && row.reason === 'interrupted') return 'run-interrupted'
  return undefined
}

function operationSignal(row: Fields): Finding {
  if (typeof row.state !== 'string' || !operationStates.has(row.state) || typeof row.tool !== 'string') return 'project-damaged'
  if (row.state === 'unknown' || row.state === 'executing') return 'operation-unresolved'
  if (row.state === 'failed' && row.reason !== 'not-dispatched' && (row.tool === 'write' || row.tool === 'edit')) {
    return 'write-failed'
  }
  return undefined
}

/** Accumulate fixed categories from one closed home. Discard the entire report on any read failure. */
export class ProjectDiagnostics {
  private layout?: Layout
  private projects = 0
  private readonly totals = new Map<Signal, number>()

  /**
   * Select the current project records only, excluding deletion receipts, settings and Session contents.
   * @param file - Forward-slash inventory path relative to the local data root.
   * @returns The layout, a refusal for an unrecognized project file, or undefined outside project records.
   */
  layoutOf(file: string): Layout | 'unsupported' | undefined {
    if (file === 'storages/project.json') return 'single'
    if (!file.startsWith('storages/project/')) return undefined
    if (/^storages\/project\/(?:deletions|side)\/[A-Za-z0-9_-]+\.json$/u.test(file)) return undefined
    return /^storages\/project\/projects\/[A-Za-z0-9_-]+\.json$/u.test(file) ? 'per-record' : 'unsupported'
  }

  /**
   * Parse the same bytes used by the inventory. This checks diagnostic fields only.
   * @param layout - Project unit layout selected by the inventory.
   * @param bytes - One complete versioned JSON document.
   * @param destination - Per-record key from the selected project file, if available.
   * @returns A fixed failure category, or undefined after a complete read.
   */
  add(layout: Layout, bytes: Buffer, destination?: string): Issue | undefined {
    if (this.layout && this.layout !== layout) return 'unsupported'
    this.layout = layout
    let value: unknown
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      return 'project-damaged'
    }
    if (!fields(value)) return 'project-damaged'
    if (layout === 'per-record') {
      if (value.version !== 1) return 'project-version'
      return this.visit(value.record, destination)
    }
    if (!fields(value.unit) || value.unit.name !== 'project') return 'project-damaged'
    if (value.unit.version !== 1) return 'project-version'
    if (!fields(value.tables)) return 'project-damaged'
    const projects = value.tables.projects
    if (projects === undefined) return undefined
    if (!fields(projects)) return 'project-damaged'
    for (const [id, item] of Object.entries(projects)) {
      const issue = this.visit(item, id)
      if (issue) return issue
    }
    return undefined
  }

  private visit(row: unknown, destination?: string): Issue | undefined {
    if (!fields(row)) return 'project-damaged'
    let project: unknown = row
    if ('format' in row) {
      if (row.format !== 'pcs.project-local' || row.version !== 1) return 'project-version'
      if (!fields(row.live) || ('memoryPaused' in row && row.memoryPaused !== true)
        || (!row.memoryPaused && !('importedHistory' in row))
        || ('importedHistory' in row && !validImportedCopy(row.importedHistory, row.live.sessionId, destination))) return 'project-damaged'
      project = row.live
    } else if ('importedHistory' in row || 'memoryPaused' in row) return 'project-damaged'
    if (!fields(project) || typeof project.sessionId !== 'string' || !Number.isFinite(project.createdAt)) return 'project-damaged'
    for (const [key, classify] of [['audit', auditSignal], ['runs', runSignal], ['operations', operationSignal]] as const) {
      const rows = project[key]
      if (rows === undefined) continue
      if (!Array.isArray(rows)) return 'project-damaged'
      for (const row of rows) {
        if (!fields(row)) return 'project-damaged'
        const signal = classify(row)
        if (signal === 'project-damaged') return signal
        if (signal) this.totals.set(signal, (this.totals.get(signal) ?? 0) + 1)
      }
    }
    this.projects++
    return undefined
  }

  /**
   * Summarize recorded occurrences, including resolved historical failures.
   * @returns Coverage, project count, fixed labels, counts and recovery advice.
   */
  report() {
    const signals = [...this.totals].map(([code, count]) => ({ code, count, action: actions[code] }))
      .sort((a, b) => a.code.localeCompare(b.code, 'en'))
    return { coverage: this.layout ?? 'no-project-data', projects: this.projects, signals }
  }
}
