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

it('exports the complete confirmed memory set independently of search limits and never exports forgotten excerpts', async () => {
  const { boot } = await fixture()
  const { registry, memory, project, second, session, close } = await boot({ enabled: true, maxHits: 1 })
  const foreign = await registry.projects.reserve(second)
  const a = await memory.remember(project, fact(session, 'include one', 11))
  const b = await memory.remember(project, fact(session, 'include two', 18))
  const c = await memory.remember(project, fact(session, 'remove this', 21))
  await memory.remember(second, fact(foreign, 'other project'))
  await memory.forget(project, session, c.id)
  await memory.pin(project, session, b.id, true)
  expect(memory.recall(project, '')).toHaveLength(1)
  const rows = memory.exportFacts(project, session)
  expect(rows).toHaveLength(2)
  expect(rows.map(row => row.id)).toEqual([a.id, b.id].sort())
  expect(rows.find(row => row.id === b.id)).toMatchObject({
    pinned: true, project, summary: 'include two', source: 'user_explicit', kind: 'preference', at: b.at,
    evidence: { evidence_id: b.evidence_id, session, seq: 18, quote: 'Please remember include two' },
  })
  expect(JSON.stringify(rows)).not.toContain('other project')
  expect(JSON.stringify(rows)).not.toContain('remove this')
  expect(JSON.stringify(rows)).not.toContain(c.id)
  expect(() => memory.exportFacts(second, session)).toThrow(/project-unavailable/u)
  expect(() => memory.exportFacts(project, foreign)).toThrow(/project-unavailable/u)
  const detached = structuredClone(rows)
  rows[0]!.evidence.quote = 'edited copy'
  expect(memory.exportFacts(project, session)).toEqual(detached)
  await close()
  expect(() => memory.exportFacts(project, session)).toThrow(/closed/u)
  const silent = await boot({ enabled: false })
  expect(() => silent.memory.exportFacts(project, session)).toThrow(/disabled/u)
  await silent.close()
  const restarted = await boot()
  expect(restarted.memory.exportFacts(project, session)).toEqual(detached)
  await restarted.registry.projects.deleteProject(project)
  expect(() => restarted.memory.exportFacts(project, session)).toThrow(/project-unavailable/u)
})

it('refuses to export an earlier snapshot while saving, pinning or forgetting', async () => {
  const { boot } = await fixture()
  const { memory, project, session } = await boot()
  const saving = memory.remember(project, fact(session, 'private fixture'))
  expect(() => memory.exportFacts(project, session)).toThrow(/busy/u)
  const entry = await saving
  const pinning = memory.pin(project, session, entry.id, true)
  expect(() => memory.exportFacts(project, session)).toThrow(/busy/u)
  await pinning
  expect(memory.exportFacts(project, session)[0]?.pinned).toBe(true)
  const forgetting = memory.forget(project, session, entry.id)
  expect(() => memory.exportFacts(project, session)).toThrow(/busy/u)
  await forgetting
  expect(memory.exportFacts(project, session)).toEqual([])
})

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

it('refuses the complete export if a persisted excerpt belongs to another primary Session', async () => {
  const { path, boot } = await fixture()
  const first = await boot()
  const other = await first.registry.projects.reserve(first.second)
  await first.memory.remember(first.project, fact(first.session, 'first source'))
  await first.memory.remember(first.project, fact(first.session, 'second source'))
  await first.close()
  const db = new DatabaseSync(path)
  try {
    const result = db.prepare("UPDATE u_memory_facts SET value=json_set(value,'$.evidence.session',?) WHERE json_extract(value,'$.summary')=?")
      .run(other, 'second source')
    expect(result.changes).toBe(1)
  } finally {
    db.close()
  }
  const reopened = await boot()
  expect(() => reopened.memory.exportFacts(reopened.project, reopened.session)).toThrow(/invalid-record/u)
  expect(reopened.memory.exportFacts(reopened.second, other)).toEqual([])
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

it('pauses one project across a cold restart and does not reuse the previous access revision', async () => {
  const { boot } = await fixture()
  const config = { enabled: true, inject: true, maxHits: 1 }
  const { registry, memory, project, second, session, close } = await boot(config)
  const foreign = await registry.projects.reserve(second)
  const one = await memory.remember(project, fact(session, 'first source', 8))
  const prior = memory.inspect(project, session, 0)
  const saving = memory.remember(project, fact(session, 'another source', 9))
  await expect(memory.setPaused(project, session, prior.mode.revision, true)).rejects.toMatchObject({ reason: 'busy' })
  const two = await saving
  await memory.remember(second, fact(foreign, 'second project'))
  const page = memory.inspect(project, session, 0)
  expect(page).toMatchObject({ next: 1, total: 2, mode: { paused: false } })
  expect(page.revision).toHaveLength(64)
  const next = memory.inspect(project, session, page.next!)
  expect(next).toMatchObject({ previous: 0, total: 2, next: undefined })
  expect([...page.page, ...next.page].map(item => item.id)).toEqual([one.id, two.id].sort())
  expect(() => memory.inspect(project, foreign, 0)).toThrow(/project-unavailable/u)
  await expect(memory.setPaused(project, foreign, page.mode.revision, true)).rejects.toMatchObject({ reason: 'project-unavailable' })
  const changing = memory.setPaused(project, session, page.mode.revision, true)
  expect(memory.activeRevision(project)).toBeUndefined()
  expect(memory.recall(project, '')).toEqual([])
  await expect(memory.pin(project, session, one.id, true)).rejects.toMatchObject({ reason: 'busy' })
  await changing
  expect(memory.context(project, 'source', 8000)).toBe('')
  expect(memory.receipts(project)).toEqual([])
  expect(memory.get(project, one.id)).toBeUndefined()
  expect(memory.evidence(project, one.evidence_id)).toBeUndefined()
  expect(() => memory.exportFacts(project, session)).toThrow(/disabled/u)
  expect(memory.recall(second, '')).toHaveLength(1)
  await close()
  const fresh = await boot(config)
  expect(fresh.session).toBe(session)
  const paused = fresh.memory.inspect(project, session, 0)
  expect(paused).toMatchObject({ mode: { paused: true }, total: 0, page: [] })
  expect(paused.revision).not.toBe(page.revision)
  await expect(fresh.memory.forget(project, session, one.id)).rejects.toMatchObject({ reason: 'disabled' })
  await expect(fresh.memory.setPaused(project, session, page.mode.revision, false)).rejects.toMatchObject({ reason: 'memory-changed' })
  await fresh.memory.setPaused(project, session, paused.mode.revision, false)
  expect(fresh.memory.activeRevision(project)).not.toBe(page.mode.revision)
  expect(fresh.memory.exportFacts(project, session)).toHaveLength(2)
  expect(fresh.registry.projects.readProject(project)?.audit.slice(-2).map(entry => entry.action))
    .toEqual(['memory.paused', 'memory.resumed'])
  await fresh.memory.setPaused(project, session, fresh.memory.activeRevision(project)!, true)
  await fresh.registry.projects.deleteProject(project)
  expect(fresh.memory.recall(second, '')).toHaveLength(1)
  await fresh.close()
})

it('withholds a legacy private excerpt from reads and exports while allowing explicit removal', async () => {
  const { boot, path } = await fixture()
  const { memory, project, session, close } = await boot({ enabled: true, inject: true })
  const original = await memory.remember(project, fact(session, 'safe text'))
  const [row] = memory.exportFacts(project, session)
  await close()
  const db = new DatabaseSync(path)
  const privateText = 'Document in C:\\sample-personal\\temporary'
  try {
    db.prepare('UPDATE u_memory_facts SET value = ? WHERE key = ?').run(
      JSON.stringify({ ...row, evidence: { ...row!.evidence, quote: privateText } }), original.id)
  } finally {
    db.close()
  }
  const current = await boot({ enabled: true, inject: true })
  const view = current.memory.inspect(project, session, 0)
  expect(view.page).toEqual([{ hidden: true, id: original.id, at: original.at }])
  expect(current.memory.recall(project, '')).toEqual([])
  expect(current.memory.recall(project, 'safe text')).toEqual([])
  expect(current.memory.context(project, 'safe text', 4096)).toBe('')
  expect(current.memory.get(project, original.id)).toBeUndefined()
  expect(current.memory.evidence(project, original.evidence_id)).toBeUndefined()
  expect(() => current.memory.exportFacts(project, session)).toThrow(/sensitive/u)
  await expect(current.memory.pin(project, session, original.id, true)).rejects.toMatchObject({ reason: 'sensitive' })
  await current.memory.forget(project, session, original.id)
  expect(current.memory.exportFacts(project, session)).toEqual([])
  expect(current.memory.receipts(project)).toHaveLength(1)
})
