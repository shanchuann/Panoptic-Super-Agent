/** Weight, review, consolidation, explicit sharing and legacy-data checks for project memory. */

import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as Sqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import Memory, { type Config, type MemoryInput } from '../src/index.ts'

const DAY = 86_400_000

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pcs-memory-advanced-'))
  const path = join(root, 'facts.db')
  const dirs = { alpha: join(root, 'alpha'), beta: join(root, 'beta'), gamma: join(root, 'gamma') }
  for (const dir of Object.values(dirs)) await mkdir(dir)
  const hosts = new Set<Context>()
  onTestFinished(async () => {
    for (const host of hosts) await host.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const boot = async (config: Config = { enabled: true }) => {
    const ctx = new Context()
    hosts.add(ctx)
    await ctx.plugin(Storage)
    await ctx.plugin(Sqlite, { path })
    await ctx.plugin(Domain, { backend: 'sqlite' })
    ctx.provide('sessionPersistence', { list: async () => [] } as never)
    await ctx.plugin(WorkspaceRegistry)
    const registry = ctx.workspaceRegistry
    const alpha = await registry.create(dirs.alpha)
    const beta = await registry.create(dirs.beta)
    const gamma = await registry.create(dirs.gamma)
    const session = await registry.projects.reserve(alpha.id)
    const foreign = await registry.projects.reserve(beta.id)
    const thirdSession = await registry.projects.reserve(gamma.id)
    await ctx.plugin(Memory, config)
    const close = async () => {
      hosts.delete(ctx)
      await ctx.fiber.dispose()
    }
    return {
      ctx, registry, memory: ctx.memory, project: alpha.id, session,
      second: beta.id, foreign, third: gamma.id, thirdSession, close,
    }
  }
  const dump = () => {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'u_memory_%' ORDER BY name").all()
        .map(row => String(row.name))
      return tables.flatMap(table => db.prepare('SELECT value FROM ' + table).all().map(row => String(row.value)))
    } finally {
      db.close()
    }
  }
  return { path, boot, dump }
}

function fact(session: MemoryInput['session'], summary: string, seq = 17, extra: Partial<MemoryInput> = {}): MemoryInput {
  return { session, seq, summary, quote: 'Please remember ' + summary, kind: 'preference', ...extra }
}

it('keeps automatic injection off by default and applies the configurable weight policy', async () => {
  const { boot } = await fixture()
  const first = await boot({ enabled: true })
  expect(first.memory.injectionEnabled).toBe(false)
  const defaultHit = await first.memory.remember(first.project, fact(first.session, 'default off'))
  expect(first.memory.context(first.project, 'default off', 8192)).toBe('')
  const base = defaultHit.at
  const described = first.memory.describe(first.project, defaultHit.id, base)!
  expect(described).toMatchObject({ weight: 0.8, importance: 0.8, tier: 'hot', pinned: false, uses: 0, source: 'user_explicit', stability: 'durable' })
  expect(described.stabilityDays).toBe(180)
  const later = first.memory.weight(first.project, defaultHit.id, base + 180 * DAY)!
  expect(later).toBeCloseTo(0.8 * Math.exp(-1), 5)
  await first.memory.pin(first.project, first.session, defaultHit.id, true)
  expect(first.memory.weight(first.project, defaultHit.id, base + 900 * DAY)).toBe(1)
  await first.memory.pin(first.project, first.session, defaultHit.id, false)
  await first.close()

  const custom = await boot({
    enabled: true,
    weights: {
      types: { fact: { base: 0.5, stabilityDays: 60 } },
      sources: { user_explicit: 0.8 },
      defaultConfidence: 0.5,
      stabilities: { durable: { scale: 0.5 }, ephemeral: { ttlDays: 1 } },
      thresholds: { archive: 0.05 },
    },
  })
  const computed = await custom.memory.remember(custom.project, fact(custom.session, 'custom weights', 5, { kind: 'fact' }))
  const now = computed.at
  const view = custom.memory.describe(custom.project, computed.id, now)!
  expect(view.importance).toBeCloseTo(0.2, 6)
  expect(view.stabilityDays).toBeCloseTo(30, 6)
  expect(view.weight).toBeCloseTo(0.2, 6)
  expect(view.tier).toBe('cool')
  const decayed = custom.memory.describe(custom.project, computed.id, now + 30 * DAY)!
  expect(decayed.weight).toBeCloseTo(0.2 * Math.exp(-1), 5)
  expect(decayed.stale).toBe(true)

  const ephemeral = await custom.memory.remember(custom.project, fact(custom.session, 'short lived', 6, {
    kind: 'event', source: 'tool_observed', stability: 'ephemeral',
  }))
  expect(custom.memory.describe(custom.project, ephemeral.id, now + 2 * DAY)).toMatchObject({ expired: true, tier: 'archive' })

  const permanent = await custom.memory.remember(custom.project, fact(custom.session, 'permanent preference', 7, {
    kind: 'preference', stability: 'permanent',
  }))
  expect(custom.memory.weight(custom.project, permanent.id, now + 3000 * DAY)).toBeCloseTo(0.8 * 0.8 * 0.5, 6)
})

it('counts all seven calendar dates across a year boundary without querying across projects or disclosing identities', async () => {
  const { boot } = await fixture()
  const { memory, project, session, foreign, second } = await boot({ enabled: true, shadow: true })
  const anchor = new Date(2026, 0, 3, 9).getTime()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(anchor)
  try {
    const item = await memory.remember(project, fact(session, 'private azurite', 4, { confidence: 0.25 }))
    for (const day of [-8, -6, -5, -4, -3, -2, -1, 0, 1]) {
      clock.mockReturnValue(anchor + day * DAY)
      await memory.observeShadow(project, session, 'azurite', 8192)
    }
    clock.mockReturnValue(anchor)
    await memory.observeShadow(second, foreign, 'private', 8192)
    const report = memory.shadowReport(project, session)
    expect(report.days.map(day => day.date)).toEqual(['2025-12-28', '2025-12-29', '2025-12-30', '2025-12-31',
      '2026-01-01', '2026-01-02', '2026-01-03'])
    expect(report).toMatchObject({ version: 1, observations: 7, observedDays: 7, compared: 7, current: 0.15 })
    expect(report.variants.map(row => row.facts)).toEqual([7, 7, 0])
    expect(report.variants[1]!.bytes).toBe(report.days.reduce((n, row) => n + row.bytes, 0))
    const summary = JSON.stringify(report)
    for (const secret of [project, session, foreign, item.id, item.evidence_id, 'azurite']) expect(summary).not.toContain(secret)
    expect(() => memory.shadowReport(project, foreign)).toThrow(/project-unavailable/u)
    expect(await memory.observeShadow(project, session, 'azurite', Infinity)).toBeUndefined()
    expect(await memory.observeShadow(project, session, 'azurite', 0.5)).toBeUndefined()
  } finally {
    clock.mockRestore()
  }
})

it('keeps prior observations when a policy changes or an optional comparison was never committed', async () => {
  const { boot, path } = await fixture()
  const before = await boot({ enabled: true, shadow: true })
  await before.memory.observeShadow(before.project, before.session, 'empty', 1024)
  await before.memory.observeShadow(before.project, before.session, 'empty', 1024)
  const initial = before.memory.shadowReport(before.project, before.session)
  expect(initial).toMatchObject({ observedDays: 1, observations: 2, compared: 2 })
  await before.close()
  const db = new DatabaseSync(path)
  try {
    db.exec('DELETE FROM u_memory_comparisons WHERE key IN (SELECT key FROM u_memory_comparisons LIMIT 1)')
  } finally {
    db.close()
  }
  const recovered = await boot({ enabled: true, shadow: true })
  expect(recovered.memory.shadowReport(recovered.project, recovered.session)).toMatchObject({ observations: 2, compared: 1 })
  await recovered.close()
  const changed = await boot({ enabled: true, shadow: true, maxContextBytes: 3000 })
  const moved = changed.memory.shadowReport(changed.project, changed.session)
  expect(moved.policy).not.toBe(initial.policy)
  expect(moved).toMatchObject({ observations: 2, compared: 0 })
  await changed.close()
  const explicit = await boot({ enabled: true, shadow: true, weights: { enabled: false } })
  await explicit.memory.observeShadow(explicit.project, explicit.session, 'empty', 1024)
  expect(explicit.memory.shadowReport(explicit.project, explicit.session)).toMatchObject({ observations: 3, compared: 0, variants: [] })
})

it('counts observations beyond the raw page cap and refuses paused, disabled and deleted reports', async () => {
  const { boot, dump } = await fixture()
  const off = await boot({ enabled: true })
  expect(() => off.memory.shadowReport(off.project, off.session)).toThrow(/feature-disabled/u)
  await off.close()
  const host = await boot({ enabled: true, shadow: true, weights: { thresholds: { warm: 0.15 } } })
  const { memory, project, session } = host
  const earlier = await memory.observeShadow(project, session, 'sample', 8192)
  for (let i = 0; i < 256; i++) await memory.observeShadow(project, session, 'empty', 8192)
  expect(memory.shadowObservations(project, session, 500)).toHaveLength(256)
  expect(memory.shadowReport(project, session)).toMatchObject({ observations: 257, compared: 257 })
  expect(memory.shadowReport(project, session).variants).toHaveLength(2)
  await memory.setPaused(project, session, memory.inspect(project, session, 0).mode.revision, true)
  expect(() => memory.shadowReport(project, session)).toThrow(/disabled/u)
  await host.registry.projects.deleteProject(project)
  expect(() => memory.shadowReport(project, session)).toThrow()
  expect(dump().join('')).not.toContain(earlier!.id)
}, 30_000)

it('reinforces after effective use, schedules reviews and records each decision', async () => {
  const { boot } = await fixture()
  const { memory, project, session } = await boot({ enabled: true })
  const entry = await memory.remember(project, fact(session, 'review target', 20, { kind: 'fact', confidence: 0.5 }))
  const base = Date.now()
  const before = memory.describe(project, entry.id, base + 60 * DAY)!
  const reinforced = await memory.reinforce(project, session, entry.id, 'task_passed')
  expect(reinforced).toEqual(entry)
  const after = memory.describe(project, entry.id, base + 60 * DAY)!
  expect(after.uses).toBe(1)
  expect(after.stabilityDays).toBeCloseTo(60 * 1.3, 6)
  expect(after.weight).toBeGreaterThan(before.weight)
  expect(memory.reviews(project, entry.id)).toMatchObject([{
    project, fact: entry.id, actor: session, action: 'reinforce', outcome: 'reinforced',
    reason: 'task_passed', uses: 1,
  }])
  const schedule = memory.reviewSchedule(project)
  expect(schedule).toHaveLength(1)
  expect(schedule[0]).toMatchObject({ id: entry.id, due: false, uses: 1 })
  expect(memory.dueReviews(project, schedule[0]!.nextReviewAt + 1).map(row => row.id)).toEqual([entry.id])

  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const at = Date.now() + 10 * DAY
  vi.setSystemTime(at)
  const deadline = schedule[0]!.nextReviewAt
  const kept = await memory.recordReview(project, session, entry.id, 'kept')
  expect(kept).toMatchObject({ action: 'review', outcome: 'kept', at, uses: 1 })
  expect(kept.reason).toBeUndefined()
  const rescheduled = memory.reviewSchedule(project)[0]!
  expect(rescheduled.nextReviewAt).toBeGreaterThan(deadline)
  const second = await memory.recordReview(project, session, entry.id, 'reinforced', 'artifact_accepted')
  expect(second).toMatchObject({ outcome: 'reinforced', reason: 'artifact_accepted', uses: 2 })
  expect(memory.reviews(project).map(row => row.outcome)).toEqual(['reinforced', 'kept', 'reinforced'])
  await expect(memory.reinforce(project, session, entry.id, 'not-a-reason' as never)).rejects.toMatchObject({ reason: 'invalid-input' })
  await memory.pin(project, session, entry.id, true)
  expect(memory.reviewSchedule(project, { at })).toEqual([])
})

it('proposes merge and archive suggestions, applies them, preserves evidence and rolls back', async () => {
  const { boot } = await fixture()
  const { memory, project, session } = await boot({ enabled: true })
  const first = await memory.remember(project, fact(session, 'Duplicate preference', 11))
  const second = await memory.remember(project, fact(session, '  duplicate   preference. ', 12))
  const stale = await memory.remember(project, fact(session, 'stale note', 13, {
    kind: 'scratch', source: 'agent_inferred', confidence: 0.5, stability: 'ephemeral',
  }))
  const keep = await memory.remember(project, fact(session, 'distinct preference', 14))
  const report = await memory.consolidate(project, session)
  expect(report.suggestions.map(row => row.kind).sort()).toEqual(['archive', 'merge'])
  const merge = report.suggestions.find(row => row.kind === 'merge')!
  const archive = report.suggestions.find(row => row.kind === 'archive')!
  if (merge.kind !== 'merge' || archive.kind !== 'archive') throw new Error('expected merge and archive suggestions')
  expect([merge.primary, ...merge.duplicates].sort()).toEqual([first.id, second.id].sort())
  expect(archive.fact).toBe(stale.id)
  expect(archive.reason).toBe('below-archive-threshold')
  expect(memory.suggestions(project, 'pending')).toHaveLength(2)
  expect(memory.activeFacts(project, session)).toHaveLength(4)

  const appliedMerge = await memory.applyConsolidation(project, session, merge.id)
  expect(appliedMerge).toMatchObject({ status: 'applied', kind: 'merge' })
  const archived = memory.archivedFacts(project, session)
  const archivedDuplicate = archived.find(row => row.id === merge.duplicates[0])!
  expect(archivedDuplicate).toMatchObject({
    state: 'archived', archivedBy: merge.id, mergedInto: merge.primary,
    evidence: { session },
  })
  expect(archivedDuplicate.evidence.quote).toContain('remember')
  expect(archivedDuplicate.summary.length).toBeGreaterThan(0)
  expect(memory.get(project, merge.duplicates[0]!)).toBeUndefined()
  expect(memory.recall(project, 'duplicate')).toHaveLength(1)
  expect(memory.activeFacts(project, session)).toHaveLength(3)
  expect(memory.activeFacts(project, session).find(row => row.id === merge.primary)?.mergedFrom).toEqual(merge.duplicates)
  await expect(memory.applyConsolidation(project, session, merge.id)).rejects.toMatchObject({ reason: 'conflict' })

  await memory.applyConsolidation(project, session, archive.id)
  expect(memory.recall(project, 'stale note')).toEqual([])
  expect(memory.activeFacts(project, session)).toHaveLength(2)
  expect(memory.archivedFacts(project, session).map(row => row.id)).toEqual(expect.arrayContaining([stale.id, merge.duplicates[0]]))

  const rolledMerge = await memory.rollbackConsolidation(project, session, merge.id)
  expect(rolledMerge.status).toBe('rolled_back')
  expect(memory.get(project, merge.duplicates[0]!)).toBeDefined()
  expect(memory.activeFacts(project, session)).toHaveLength(3)
  expect(memory.activeFacts(project, session).find(row => row.id === merge.primary)?.mergedFrom).toBeUndefined()
  expect(memory.activeFacts(project, session).find(row => row.id === merge.duplicates[0])?.evidence.quote).toContain('Duplicate preference')
  await expect(memory.rollbackConsolidation(project, session, merge.id)).rejects.toMatchObject({ reason: 'conflict' })

  await memory.rollbackConsolidation(project, session, archive.id)
  expect(memory.activeFacts(project, session)).toHaveLength(4)
  expect(memory.get(project, stale.id)?.summary).toBe('stale note')

  const applied = await memory.consolidate(project, session, { apply: true })
  expect(applied.suggestions.every(row => row.status === 'applied')).toBe(true)
  expect(memory.activeFacts(project, session)).toHaveLength(2)
  const archivedArchive = applied.suggestions.find(row => row.kind === 'archive')!
  if (archivedArchive.kind !== 'archive') throw new Error('expected archive suggestion')
  await memory.forget(project, session, archivedArchive.fact)
  await memory.rollbackConsolidation(project, session, archivedArchive.id)
  expect(memory.get(project, archivedArchive.fact)).toBeUndefined()
  expect(memory.receipts(project).map(row => row.id)).toEqual([archivedArchive.fact])
  expect(keep.id).toBeTruthy()
})

it('shares only on explicit owner action, marks the source and reverses every deletion path', async () => {
  const { boot, dump } = await fixture()
  const { memory, project, session, second, foreign, third, registry, close } = await boot({ enabled: true, inject: true })
  const entry = await memory.remember(project, fact(session, 'shared citrine preference', 21))
  const local = await memory.remember(second, fact(foreign, 'local beta preference', 2))
  const query = 'citrine'
  expect(memory.recall(second, query)).toEqual([])
  expect(memory.recall(third, query)).toEqual([])
  expect(memory.get(second, entry.id)).toBeUndefined()
  expect(memory.evidence(second, entry.evidence_id)).toBeUndefined()
  expect(memory.context(second, query, 8192)).not.toContain('shared citrine')

  await expect(memory.share(project, foreign, entry.id, second)).rejects.toMatchObject({ reason: 'project-unavailable' })
  await expect(memory.share(project, session, entry.id, project)).rejects.toMatchObject({ reason: 'invalid-input' })
  await expect(memory.share(project, session, entry.id, 'missing-project' as never)).rejects.toMatchObject({ reason: 'project-unavailable' })

  const share = await memory.share(project, session, entry.id, second)
  expect(await memory.share(project, session, entry.id, second)).toEqual(share)
  expect(share).toMatchObject({ sourceProject: project, targetProject: second, fact: entry.id, sharedBy: session })
  expect(memory.shares(project, session)).toEqual([share])
  expect(memory.shares(second, foreign)).toEqual([share])
  const sharedHit = memory.recall(second, query)
  expect(sharedHit).toHaveLength(1)
  expect(sharedHit[0]).toMatchObject({
    id: entry.id, summary: 'shared citrine preference',
    origin: { project, fact: entry.id, share: share.id, sharedAt: share.at },
  })
  expect(memory.get(second, entry.id)).toMatchObject({ origin: { project, share: share.id } })
  expect(memory.evidence(second, entry.evidence_id)).toMatchObject({
    evidence_id: entry.evidence_id, summary: 'Please remember shared citrine preference',
    handle: { session, seq: 21 }, origin: { project, share: share.id },
  })
  expect(memory.context(second, query, 8192)).toContain('"source_project":"' + project + '"')
  expect(memory.recall(second, 'local beta')).toHaveLength(1)
  expect(memory.recall(third, query)).toEqual([])
  expect(memory.get(third, entry.id)).toBeUndefined()
  expect(memory.evidence(third, entry.evidence_id)).toBeUndefined()
  expect(memory.context(third, query, 8192)).toBe('')

  const pauseView = memory.inspect(project, session, 0)
  await memory.setPaused(project, session, pauseView.mode.revision, true)
  expect(memory.recall(second, query)).toEqual([])
  expect(memory.get(second, entry.id)).toBeUndefined()
  expect(memory.evidence(second, entry.evidence_id)).toBeUndefined()
  await memory.setPaused(project, session, memory.inspect(project, session, 0).mode.revision, false)
  expect(memory.recall(second, query)).toHaveLength(1)

  await expect(memory.unshare(project, foreign, share.id)).rejects.toMatchObject({ reason: 'project-unavailable' })
  await memory.unshare(second, foreign, share.id)
  expect(memory.shares(project, session)).toEqual([])
  expect(memory.recall(second, query)).toEqual([])
  expect(memory.get(second, entry.id)).toBeUndefined()
  expect(memory.evidence(second, entry.evidence_id)).toBeUndefined()

  const again = await memory.share(project, session, entry.id, second)
  await memory.forget(project, session, entry.id)
  expect(memory.recall(project, query)).toEqual([])
  expect(memory.recall(second, query)).toEqual([])
  expect(memory.get(second, entry.id)).toBeUndefined()
  expect(memory.evidence(second, entry.evidence_id)).toBeUndefined()
  expect(memory.shares(project, session)).toEqual([])
  expect(memory.get(second, local.id)).toMatchObject({ summary: 'local beta preference' })
  expect(dump().join('')).not.toContain('shared citrine')
  expect(dump().join('')).not.toContain(again.id)

  const thirdShare = await memory.share(second, foreign, local.id, third)
  expect(memory.recall(third, 'local beta')).toHaveLength(1)
  await registry.projects.deleteProject(second)
  expect(() => memory.shares(second, foreign)).toThrow(/project-unavailable/u)
  expect(memory.recall(third, 'local beta')).toEqual([])

  const later = await memory.remember(project, fact(session, 'later citrine', 22))
  const incoming = await memory.share(project, session, later.id, third)
  expect(memory.recall(third, 'later citrine')).toHaveLength(1)
  await registry.projects.deleteProject(third)
  expect(memory.shares(project, session).find(row => row.id === incoming.id)).toBeUndefined()
  expect(memory.shares(project, session).find(row => row.id === thirdShare.id)).toBeUndefined()
  expect(memory.recall(project, 'later citrine')).toHaveLength(1)
  await close()
})

it('purges every memory table on source project deletion and keeps legacy records readable', async () => {
  const { boot, dump } = await fixture()
  const first = await boot({ enabled: true })
  const legacy = await first.memory.remember(first.project, fact(first.session, 'legacy shaped', 31))
  const other = await first.memory.remember(first.second, fact(first.foreign, 'other project', 32))
  const share = await first.memory.share(first.project, first.session, legacy.id, first.second)
  expect(share.fact).toBe(legacy.id)
  await first.memory.reinforce(first.project, first.session, legacy.id, 'user_confirmed')
  await first.memory.consolidate(first.project, first.session)
  await first.close()

  const reopened = await boot({ enabled: true })
  expect(reopened.memory.describe(reopened.project, legacy.id)).toMatchObject({ uses: 1, source: 'user_explicit', stability: 'durable' })
  expect(reopened.memory.recall(reopened.second, 'legacy shaped')).toMatchObject([{
    id: legacy.id, origin: { project: reopened.project, share: share.id },
  }])
  const reopenedView = reopened.memory.inspect(reopened.project, reopened.session, 0)
  await reopened.memory.setPaused(reopened.project, reopened.session, reopenedView.mode.revision, true)
  expect(reopened.memory.recall(reopened.second, 'legacy shaped')).toEqual([])
  await reopened.registry.projects.deleteProject(reopened.project)
  expect(reopened.memory.recall(reopened.second, 'legacy shaped')).toEqual([])
  expect(reopened.memory.get(reopened.second, other.id)).toMatchObject({ summary: 'other project' })
  const values = dump().join('')
  expect(values).not.toContain('legacy shaped')
  expect(values).not.toContain(legacy.evidence_id)
  expect(values).toContain('other project')
  await reopened.close()
})

it('orders explicit recall by weight with pinned facts first and still returns low-weight facts', async () => {
  const { boot } = await fixture()
  const { memory, project, session } = await boot({ enabled: true })
  const high = await memory.remember(project, fact(session, 'ranking marker high', 41))
  const low = await memory.remember(project, fact(session, 'ranking marker low', 42, {
    kind: 'scratch', source: 'agent_inferred', confidence: 0.5,
  }))
  expect(memory.recall(project, 'ranking marker').map(hit => hit.id)).toEqual([high.id, low.id])
  expect(memory.describe(project, low.id)?.stale).toBe(true)
  await memory.pin(project, session, low.id, true)
  expect(memory.recall(project, 'ranking marker').map(hit => hit.id)).toEqual([low.id, high.id])
})

it('keeps injected context bounded and excludes stale facts only when injection is explicitly enabled', async () => {
  const { boot } = await fixture()
  const first = await boot({ enabled: true })
  const fresh = await first.memory.remember(first.project, fact(first.session, 'fresh ranking marker', 51))
  const stale = await first.memory.remember(first.project, fact(first.session, 'stale ranking marker', 52, {
    kind: 'scratch', source: 'agent_inferred', confidence: 0.5, stability: 'ephemeral',
  }))
  expect(first.memory.recall(first.project, 'ranking marker').map(hit => hit.id)).toEqual(expect.arrayContaining([fresh.id, stale.id]))
  expect(first.memory.context(first.project, 'ranking marker', 8192)).toBe('')
  await first.close()
  const second = await boot({ enabled: true, inject: true })
  expect(second.memory.injectionEnabled).toBe(true)
  const context = second.memory.context(second.project, 'ranking marker', 8192)
  expect(context).toContain(fresh.evidence_id)
  expect(context).not.toContain(stale.evidence_id)
  expect(context).not.toContain('stale ranking marker')
  expect(Buffer.byteLength(context)).toBeLessThanOrEqual(2048)
  expect(second.memory.context(second.project, 'ranking marker', 8)).toBe('')
})

it('keeps shadow observation off by default and mutually exclusive with injection', async () => {
  const { boot } = await fixture()
  const off = await boot({ enabled: true })
  expect(off.memory.shadowEnabled).toBe(false)
  await expect(off.memory.observeShadow(off.project, off.session, 'marker', 8192)).rejects.toMatchObject({ reason: 'feature-disabled' })
  expect(() => off.memory.shadowObservations(off.project, off.session)).toThrow(/feature-disabled/u)
  await off.close()

  const injecting = await boot({ enabled: true, inject: true, shadow: true })
  expect(injecting.memory.injectionEnabled).toBe(true)
  expect(injecting.memory.shadowEnabled).toBe(false)
  await expect(injecting.memory.observeShadow(injecting.project, injecting.session, 'marker', 8192))
    .rejects.toMatchObject({ reason: 'feature-disabled' })
  await injecting.close()
})

it('records content-free shadow observations without injecting and clears them with their project', async () => {
  const { boot, dump } = await fixture()
  const first = await boot({ enabled: true, shadow: true })
  expect(first.memory.injectionEnabled).toBe(false)
  expect(first.memory.shadowEnabled).toBe(true)
  const fresh = await first.memory.remember(first.project, fact(first.session, 'shadow citrine marker', 61))
  const other = await first.memory.remember(first.second, fact(first.foreign, 'shadow citrine other', 62))
  const stale = await first.memory.remember(first.project, fact(first.session, 'obsolete unique token', 63, {
    kind: 'scratch', source: 'agent_inferred', confidence: 0.5, stability: 'ephemeral',
  }))
  expect(first.memory.context(first.project, 'shadow citrine', 8192)).toBe('')
  expect(await first.memory.observeShadow(first.project, first.session, '   ', 8192)).toBeUndefined()
  expect(await first.memory.observeShadow(first.project, first.session, 'shadow citrine', 0)).toBeUndefined()
  await expect(first.memory.observeShadow(first.project, first.foreign, 'shadow citrine', 8192))
    .rejects.toMatchObject({ reason: 'project-unavailable' })
  const record = await first.memory.observeShadow(first.project, first.session, 'shadow citrine', 8192)
  if (!record) throw new Error('expected a shadow observation')
  expect(record).toMatchObject({ project: first.project, session: first.session, window: 8192, facts: [fresh.id] })
  expect(record.facts).not.toContain(stale.id)
  expect(record.bytes).toBeGreaterThan(0)
  expect(Object.keys(record).sort()).toEqual(['at', 'bytes', 'facts', 'id', 'project', 'session', 'window'])
  expect(JSON.stringify(record)).not.toMatch(/shadow|citrine/u)
  expect((await first.memory.observeShadow(first.project, first.session, 'obsolete unique token', 8192))?.facts).toEqual([])
  const secondRecord = await first.memory.observeShadow(first.second, first.foreign, 'shadow citrine other', 8192)
  expect(secondRecord).toMatchObject({ facts: [other.id] })
  expect(first.memory.shadowObservations(first.project, first.session)).toContainEqual(record)
  expect(() => first.memory.shadowObservations(first.project, first.foreign)).toThrow(/project-unavailable/u)

  await first.close()
  const reopened = await boot({ enabled: true, shadow: true })
  expect(reopened.memory.shadowObservations(reopened.project, reopened.session)).toContainEqual(record)
  const view = reopened.memory.inspect(reopened.project, reopened.session, 0)
  await reopened.memory.setPaused(reopened.project, reopened.session, view.mode.revision, true)
  await expect(reopened.memory.observeShadow(reopened.project, reopened.session, 'shadow citrine', 8192))
    .rejects.toMatchObject({ reason: 'disabled' })
  const pausedView = reopened.memory.inspect(reopened.project, reopened.session, 0)
  await reopened.memory.setPaused(reopened.project, reopened.session, pausedView.mode.revision, false)
  await reopened.registry.projects.deleteProject(reopened.second)
  const values = dump().join('')
  expect(values).toContain(record.id)
  expect(values).not.toContain(secondRecord!.id)
  expect(values).toContain(fresh.id)
  await reopened.close()
})
