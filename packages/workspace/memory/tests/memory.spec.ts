/** Real SQLite domain checks for source ownership, durability and erasure. */

import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage, { StorageError, type KvUnit } from '@deepseek-ai/dsh-storage'
import * as Sqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import { SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import Memory, { type Config, type MemoryInput } from '../src/index.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pcs-memory-'))
  const path = join(root, 'facts.db')
  const dir = join(root, 'alpha')
  await mkdir(dir)
  const other = join(root, 'beta')
  await mkdir(other)
  const hosts = new Set<Context>()
  onTestFinished(async () => {
    for (const host of hosts) await host.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const boot = async (config: Config = { enabled: true }, intercept?: (unit: KvUnit) => void) => {
    const ctx = new Context()
    hosts.add(ctx)
    await ctx.plugin(Storage)
    await ctx.plugin(Sqlite, { path })
    await ctx.plugin(Domain, { backend: 'sqlite' })
    ctx.provide('sessionPersistence', { list: async () => [] } as never)
    await ctx.plugin(WorkspaceRegistry)
    const registry = ctx.workspaceRegistry
    const workspace = await registry.create(dir)
    const session = registry.projects.deletionAudit(workspace.id) ? SessionId('removed') : await registry.projects.reserve(workspace.id)
    const second = await registry.create(other)
    await registry.projects.reserve(second.id)
    const changes: Domain.DomainChanged[] = []
    ctx.on('domain/changed', (event) => {
      if (event.domain === 'memory') changes.push(event)
    })
    const backend = ctx.storage.backend.get('sqlite').kv
    if (!backend) throw new Error('missing SQLite KV support')
    if (intercept) {
      const open = backend.open.bind(backend)
      vi.spyOn(backend, 'open').mockImplementationOnce(async (descriptor) => {
        const unit = await open(descriptor)
        intercept(unit)
        return unit
      })
    }
    await ctx.plugin(Memory, config)
    const close = async () => {
      hosts.delete(ctx)
      await ctx.fiber.dispose()
    }
    return { ctx, registry, memory: ctx.memory, project: workspace.id, second: second.id, session, changes, close }
  }
  const inspect = () => {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      expect(db.prepare("SELECT version FROM units WHERE name = 'memory'").get()?.version).toBe(1)
      return db.prepare('SELECT value FROM u_memory_facts').all().map(row => String(row.value))
    } finally {
      db.close()
    }
  }
  return { path, boot, inspect }
}

function fact(session: MemoryInput['session'], summary: string, seq = 17): MemoryInput {
  return { session, seq, summary, quote: 'Please remember ' + summary, kind: 'preference' }
}

it('restores five references with source positions and isolates identical project queries', async () => {
  const { boot, inspect } = await fixture()
  const { memory, project, second, session, close } = await boot()
  const samples = ['报告使用中文', '默认字体宋体', '界面蓝色', 'Markdown as the report format', 'Use UTC timestamps']
  const hits = await Promise.all(samples.map((text, index) => memory.remember(project, fact(session, text, index))))
  expect(memory.recall(second, '')).toEqual([])
  expect(memory.evidence(second, hits[0]!.evidence_id)).toBeUndefined()
  expect(memory.get(second, hits[0]!.id)).toBeUndefined()
  expect(memory.context(project, 'UTC', 8192)).toBe('')
  expect(inspect()).toHaveLength(5)
  await close()
  const reopened = await boot({ enabled: true, inject: true })
  for (const [i, item] of hits.entries()) {
    expect(reopened.memory.recall(project, samples[i]!)).toContainEqual(item)
    expect(reopened.memory.evidence(project, item.evidence_id)).toEqual({
      evidence_id: item.evidence_id, handle: { session, seq: i }, summary: 'Please remember ' + samples[i]!,
    })
  }
  expect(reopened.memory.recall(project, '中文')).toEqual([hits[0]])
  expect(reopened.memory.recall(project, 'Check 中文')).toEqual([hits[0]])
  expect(reopened.memory.recall(project, '界面用什么颜色')).toEqual([hits[2]])
  expect(reopened.memory.recall(project, '界面 Markdown')).toEqual(expect.arrayContaining([hits[2], hits[3]]))
  expect(reopened.memory.recall(project, '中文')[0]?.handle).toEqual({ session, seq: 0 })
  expect(reopened.memory.recall(project, '"" OR *:--')).toEqual([])
  expect(reopened.memory.context(project, 'utc', 8)).toBe('')
  expect(reopened.memory.context(project, 'utc', 0)).toBe('')
  const context = reopened.memory.context(project, 'utc', 8192)
  expect(context).toContain(hits[4]!.evidence_id)
  expect(context).not.toContain('Please remember')
  expect(context).not.toContain('宋体')
  expect(SESSION_FORMAT_VERSION).toBe(4)
})

it('invalidates search and evidence at the committed deletion and keeps only a receipt across restart', async () => {
  const { boot, inspect } = await fixture()
  const { memory, project, session, close } = await boot({ enabled: true, inject: true })
  const entry = await memory.remember(project, fact(session, 'citrine'))
  const other = await memory.remember(project, fact(session, 'other'))
  await memory.pin(project, session, entry.id, true)
  expect(memory.recall(project, '')[0]).toMatchObject({ ...entry, pinned: true })
  expect(memory.context(project, 'citrine', 4096)).toContain('citrine')
  const start = Date.now()
  await Promise.all([memory.pin(project, session, entry.id, false), memory.forget(project, session, entry.id)])
  expect(memory.recall(project, 'citrine')).toEqual([])
  expect(memory.get(project, entry.id)).toBeUndefined()
  expect(memory.evidence(project, entry.evidence_id)).toBeUndefined()
  expect(memory.context(project, 'citrine', 8192)).toBe('')
  expect(memory.receipts(project)).toMatchObject([{ id: entry.id, project }])
  expect(memory.receipts(project)[0]?.at).toBeGreaterThanOrEqual(entry.at)
  expect(inspect().join('')).not.toContain('citrine')
  expect(Date.now() - start).toBeLessThan(60_000)
  await expect(memory.pin(project, session, entry.id, true)).rejects.toMatchObject({ reason: 'missing' })
  await close()
  const after = await boot()
  expect(after.memory.recall(project, '')).toEqual([other])
  expect(after.memory.receipts(project)).toHaveLength(1)
})

it('rejects missing evidence, mismatched owners and sensitive excerpts without saving text', async () => {
  const { boot, inspect } = await fixture()
  const { memory, session, second, project } = await boot()
  await expect(memory.remember(second, fact(session, 'other'))).rejects.toMatchObject({ reason: 'project-unavailable' })
  await expect(memory.remember(project, fact(SessionId('worker'), 'x'))).rejects.toMatchObject({ reason: 'project-unavailable' })
  for (const quote of [' ', 'password: mock-only', '令牌为 示例', 'Bearer example']) {
    expect(memory.accepts('fact', quote)).toBe(false)
    await expect(memory.remember(project, { ...fact(session, 'fact'), quote })).rejects.toMatchObject({ reason: 'invalid-input' })
  }
  expect(inspect()).toEqual([])
})

it('suspends access and writing while disabled and resumes on reactivation', async () => {
  const { boot } = await fixture()
  const { memory, project, session, close } = await boot()
  const item = await memory.remember(project, fact(session, 'amber'))
  await close()
  await expect(memory.forget(project, session, item.id)).rejects.toMatchObject({ reason: 'closed' })
  const silent = await boot({ enabled: false, inject: true })
  expect(silent.memory.recall(project, 'amber')).toEqual([])
  expect(silent.memory.context(project, 'amber', 4096)).toBe('')
  expect(silent.memory.evidence(project, item.evidence_id)).toBeUndefined()
  await expect(silent.memory.remember(project, fact(session, 'hidden'))).rejects.toMatchObject({ reason: 'disabled' })
  expect(silent.changes).toEqual([])
  await silent.close()
  const restored = await boot()
  expect(restored.memory.recall(project, 'amber')).toEqual([item])
})

it('erases queued writes with their project before the project deletion returns', async () => {
  const { boot, inspect } = await fixture()
  const first = await boot()
  const item = await first.memory.remember(first.project, fact(first.session, 'will disappear'))
  const pending = first.memory.remember(first.project, fact(first.session, 'queued'))
  const deleting = first.registry.projects.deleteProject(first.project)
  const [write, deletion] = await Promise.allSettled([pending, deleting])
  expect(deletion).toEqual({ status: 'fulfilled', value: true })
  if (write.status === 'rejected') expect(write.reason).toMatchObject({ reason: 'project-unavailable' })
  expect(first.memory.evidence(first.project, item.evidence_id)).toBeUndefined()
  expect(inspect()).toEqual([])
  await first.close()
})

it('drains an in-flight commit before purging deleted project evidence and the search index', async () => {
  const { boot, inspect } = await fixture()
  const writing = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  const first = await boot({ enabled: true, inject: true }, (unit) => {
    const put = unit.putRecord.bind(unit)
    vi.spyOn(unit, 'putRecord').mockImplementationOnce(async (...args) => {
      writing.resolve(undefined)
      await release.promise
      await put(...args)
    })
  })
  const { memory, project, session, registry } = first
  const saving = memory.remember(project, fact(session, 'delayed'))
  await writing.promise
  expect(memory.recall(project, 'delayed')).toEqual([])
  const deleting = registry.projects.deleteProject(project)
  try {
    await expect.poll(() => registry.projects.deletionAudit(project)).toBeDefined()
    await expect(memory.remember(project, fact(session, 'late'))).rejects.toMatchObject({ reason: 'project-unavailable' })
  } finally {
    release.resolve(undefined)
  }
  await expect(saving).rejects.toMatchObject({ reason: 'project-unavailable' })
  await expect(deleting).resolves.toBe(true)
  expect(inspect()).toEqual([])
  expect(memory.context(project, 'delayed', 8192)).toBe('')
  await first.close()
  const second = await boot()
  expect(second.memory.recall(project, '')).toEqual([])
})

it('quarantines an indeterminate deletion until a fresh Host reads the durable value', async () => {
  const { boot } = await fixture()
  const first = await boot({ enabled: true, inject: true }, (unit) => {
    const put = unit.putRecord.bind(unit)
    vi.spyOn(unit, 'putRecord').mockImplementationOnce(put).mockImplementationOnce(async (...args) => {
      await put(...args)
      throw new StorageError('unknown-state', 'lost completion')
    })
  })
  const { memory, project, session } = first
  const item = await memory.remember(project, fact(session, 'amber'))
  expect(memory.context(project, 'amber', 8192)).toContain('amber')
  await expect(memory.forget(project, session, item.id)).rejects.toMatchObject({ code: 'unknown-state' })
  expect(() => memory.recall(project, 'amber')).toThrow()
  expect(() => memory.evidence(project, item.evidence_id)).toThrow()
  await expect(memory.remember(project, fact(session, 'later'))).rejects.toMatchObject({ code: 'unknown-state' })
  await first.close()
  const second = await boot()
  expect(second.memory.recall(project, '')).toEqual([])
  expect(second.memory.receipts(project)).toHaveLength(1)
})

it('reconciles an interrupted cleanup from the durable deletion receipt even when disabled', async () => {
  const { boot, inspect } = await fixture()
  const first = await boot()
  const session = await first.registry.projects.reserve(first.second)
  await first.memory.remember(first.project, fact(first.session, 'erase this'))
  await first.memory.remember(first.second, fact(session, 'retain this'))
  const failure = vi.spyOn(first.ctx, 'parallel').mockImplementationOnce(() => {
    throw new Error('simulated stop after durable deletion')
  })
  await expect(first.registry.projects.deleteProject(first.project)).rejects.toThrow('simulated stop')
  failure.mockRestore()
  expect(first.memory.recall(first.project, '')).toEqual([])
  expect(inspect().join('')).toContain('erase this')
  await first.close()
  const reopened = await boot({ enabled: false })
  expect(reopened.memory.enabled).toBe(false)
  expect(inspect()).toHaveLength(1)
  expect(inspect().join('')).toContain('retain this')
})

it('rejects a malformed stored source before serving its summary', async () => {
  const { path, boot } = await fixture()
  const first = await boot()
  await first.memory.remember(first.project, fact(first.session, 'invalid'))
  await first.close()
  const db = new DatabaseSync(path)
  try {
    db.exec("UPDATE u_memory_facts SET value=json_remove(value,'$.evidence')")
  } finally {
    db.close()
  }
  await expect(boot()).rejects.toThrow()
})
