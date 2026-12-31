/** Read-only cross-domain checks for a verified, stopped standalone Web snapshot. */
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { MemoryFact } from '@deepseek-ai/dsh-memory'

type SnapshotEntry = { file: string; bytes: number; sha256: string }

function invalid(): never {
  throw new Error('Incompatible local Web snapshot')
}

/**
 * Check a local owner's shadow report without starting a profile or opening any live storage.
 * @param input - Exact UTF-8 report downloaded in the Web memory panel.
 * @param evaluation - Optional owner-completed comparison sheet.
 * @returns Coverage and measured results, or an empty template for the same report when no evaluation was supplied.
 */
export async function previewShadowCalibration(input: string, evaluation?: string): Promise<{
  shadow: ReturnType<typeof import('@deepseek-ai/dsh-memory').compareShadow>
  template?: ReturnType<typeof import('@deepseek-ai/dsh-memory').calibrationTemplate>
}> {
  const { compareShadow, calibrationTemplate } = await import('@deepseek-ai/dsh-memory')
  const shadow = compareShadow(input, evaluation)
  return { shadow, ...evaluation === undefined ? { template: calibrationTemplate(input) } : {} }
}

function fields(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readUnit(path: string, item: SnapshotEntry, limit: number): Promise<Record<string, unknown>> {
  const stat = await lstat(path)
  if (item.bytes > limit || !stat.isFile() || stat.nlink !== 1 || stat.size !== item.bytes || await realpath(path) !== path) invalid()
  const bytes = await readFile(path)
  if (bytes.length !== item.bytes || createHash('sha256').update(bytes).digest('hex') !== item.sha256) invalid()
  const record: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!fields(record)) invalid()
  return record
}

interface StoragePreview {
  inspect(this: void, header: SessionHeader, events: readonly SessionEvent[]): void
  finish(): {
    workspaces: number
    projects: number
    deleted: number
    paused: number
    imported: number
    artifacts: number
    audit: number
    facts: number
    forgotten: number
    excerpts: number
  }
}

/**
 * Check installed Web storage formats, primary Session directories and memory evidence before a migration.
 * @param root - Canonical data directory of an independently verified, closed backup.
 * @param files - Verified inventory with slash-separated relative paths.
 * @param maxBytes - Per-document offline read ceiling.
 * @returns An observer for validated Session generations and a final content-free inventory.
 */
export async function prepareWebStoragePreview(root: string, files: readonly SnapshotEntry[], maxBytes: number): Promise<StoragePreview> {
  const { WorkspaceId, previewProjectRecord, projectUnitVersion, sideRows, workspaceDomainSpec } = await import('@deepseek-ai/dsh-workspace')
  const { memoryDomain, matchesMemoryEvidence } = await import('@deepseek-ai/dsh-memory')
  const summary = {
    workspaces: 0, projects: 0, deleted: 0, paused: 0, imported: 0, artifacts: 0, audit: 0,
    facts: 0, forgotten: 0, excerpts: 0,
  }
  const workspaces = new Map<string, string>()
  const sessions = new Map<string, string>()
  const sideOwners = new Map<string, string>()
  const owners = new Map<string, string>()
  const primaries = new Map<string, string>()
  let conflictingPrimary = false
  const deleted = new Set<string>()
  const required = new Set<string>()
  const excerpts = new Map<string, MemoryFact['evidence'][]>()
  let state: ReturnType<typeof workspaceDomainSpec.global.schema.parse> | undefined
  const accept = (unit: string, table: string, key: string, value: unknown) => {
    if (!key) invalid()
    if (unit === 'workspace') {
      if (table !== 'workspaces' || workspaces.has(key)) invalid()
      const row = workspaceDomainSpec.tables.workspaces.valueSchema.parse(value)
      workspaces.set(key, row.path)
      for (const id of row.sessionIds) {
        if (!id || sessions.has(id)) invalid()
        sessions.set(id, key)
      }
      summary.workspaces++
      return
    }
    if (table === 'side') {
      const row = sideRows.parse(value)
      if (row.workspaceId !== key || sideOwners.has(key)) invalid()
      sideOwners.set(key, row.sessionId)
      return
    }
    const row = previewProjectRecord(WorkspaceId(key), table, value, maxBytes)
    if (row.deleted) {
      deleted.add(key)
      summary.deleted++
      return
    }
    if (owners.has(key) || primaries.has(row.owner)) invalid()
    primaries.set(row.owner, key)
    owners.set(key, row.owner)
    if (row.needsSession) required.add(row.owner)
    summary.projects++
    if (row.paused) summary.paused++
    if (row.imported) summary.imported++
    summary.artifacts += row.artifacts
    summary.audit += row.audit
  }
  const layouts = new Map<string, string>()
  let memoryFile: string | undefined
  for (const entry of files) {
    if (!entry.file.startsWith('storages/')) continue
    if (entry.file === 'storages/memory.sqlite') {
      memoryFile = join(root, entry.file)
      continue
    }
    const match = /^storages\/(workspace|project)(?:\/(global|(?:workspaces|projects|deletions|side)\/[A-Za-z0-9_-]+))?\.json$/u
      .exec(entry.file)
    const unit = match?.[1]
    if (!unit) invalid()
    const row = match[2]
    const layout = row ? 'per-record' : 'single'
    if (layouts.has(unit) && layouts.get(unit) !== layout) invalid()
    layouts.set(unit, layout)
    const version = unit === 'workspace' ? workspaceDomainSpec.version : projectUnitVersion
    const doc = await readUnit(join(root, entry.file), entry, maxBytes)
    if (row) {
      if (doc.version !== version) invalid()
      if (row === 'global') {
        if (unit !== 'workspace') invalid()
        state = workspaceDomainSpec.global.schema.parse(doc.record)
      } else {
        const [table, key] = row.split('/')
        if (!table || !key) invalid()
        accept(unit, table, key, doc.record)
      }
      continue
    }
    if (!fields(doc.unit) || doc.unit.name !== unit || doc.unit.version !== version || !fields(doc.tables)) invalid()
    if (doc.global != null) {
      if (unit !== 'workspace') invalid()
      state = workspaceDomainSpec.global.schema.parse(doc.global)
    }
    for (const [table, rows] of Object.entries(doc.tables)) {
      if (!fields(rows) || !(unit === 'workspace' ? table === 'workspaces' : table === 'projects' || table === 'deletions' || table === 'side')) invalid()
      for (const [key, value] of Object.entries(rows)) accept(unit, table, key, value)
    }
  }
  const order = state?.workspaceIds ?? []
  if (state?.pendingMutation || order.length !== workspaces.size || new Set(order).size !== order.length
    || order.some(id => !workspaces.has(id))) invalid()
  for (const [key, owner] of owners) {
    if (!workspaces.has(key) || deleted.has(key) || (sessions.has(owner) && sessions.get(owner) !== key)) invalid()
  }
  for (const [key, session] of sideOwners) {
    if (owners.get(key) !== session || deleted.has(key)) invalid()
  }
  if (memoryFile) {
    const { previewSqliteUnit } = await import('@deepseek-ai/dsh-storage-sqlite')
    const factProjects = new Map<string, string>()
    const removed = new Map<string, string>()
    const observations = new Map<string, string>()
    const { tables } = memoryDomain
    previewSqliteUnit(memoryFile, {
      name: memoryDomain.name, version: memoryDomain.version, table: 'facts',
      related: [
        { table: 'reviews', visit(key, value) {
          const row = tables.reviews.valueSchema.parse(value)
          if (row.id !== key || owners.get(row.project) !== row.actor || factProjects.get(row.fact) !== row.project) invalid()
        } },
        { table: 'suggestions', visit(key, value) {
          const row = tables.suggestions.valueSchema.parse(value)
          const refs = row.kind === 'merge' ? [row.primary, ...row.duplicates] : [row.fact]
          // Applied and rolled-back decisions retain identities after forgetting. Pending work must still be actionable.
          if (row.id !== key || refs.some(ref => factProjects.get(ref) !== row.project
            && (row.status === 'pending' || removed.get(ref) !== row.project))) invalid()
        } },
        { table: 'shares', visit(key, value) {
          const row = tables.shares.valueSchema.parse(value)
          if (row.id !== key || row.sourceProject === row.targetProject || !owners.has(row.targetProject)
            || owners.get(row.sourceProject) !== row.sharedBy || factProjects.get(row.fact) !== row.sourceProject) invalid()
        } },
        { table: 'observations', visit(key, value) {
          const row = tables.observations.valueSchema.parse(value)
          // Referenced facts and Session membership can have been withdrawn since observation.
          if (row.id !== key || !owners.has(row.project)
            || (sessions.has(row.session) && sessions.get(row.session) !== row.project)) invalid()
          observations.set(key, row.project)
        } },
        { table: 'comparisons', visit(key, value) {
          const row = tables.comparisons.valueSchema.parse(value)
          if (row.id !== key || observations.get(row.id) !== row.project) invalid()
        } },
      ],
    }, (key, value) => {
      const row = memoryDomain.tables.facts.valueSchema.parse(value)
      if (row.id !== key || !owners.has(row.project)) invalid()
      if (row.state === 'forgotten') {
        removed.set(key, row.project)
        summary.forgotten++
        return
      }
      factProjects.set(key, row.project)
      const { evidence } = row
      if (owners.get(row.project) !== evidence.session) invalid()
      const list = excerpts.get(evidence.session) ?? []
      list.push(evidence)
      excerpts.set(evidence.session, list)
      summary.facts++
    })
  }
  return {
    inspect(this: void, header: SessionHeader, events: readonly SessionEvent[]) {
      const workspace = primaries.get(header.id)
      if (workspace !== undefined && (!header.cwd || header.cwd !== workspaces.get(workspace) || header.origin === 'subagent')) {
        conflictingPrimary = true
      }
      required.delete(header.id)
      const list = excerpts.get(header.id)
      if (!list) return
      for (const ref of list) {
        if (matchesMemoryEvidence(header.id, events[ref.seq], ref)) summary.excerpts++
      }
      excerpts.delete(header.id)
    },
    finish() {
      if (conflictingPrimary || required.size || excerpts.size || summary.excerpts !== summary.facts) invalid()
      return summary
    },
  }
}
