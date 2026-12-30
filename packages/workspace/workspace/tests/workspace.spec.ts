import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { z } from 'zod'
import { afterEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import type { StorageBackend } from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { DomainChanged } from '@deepseek-ai/dsh-storage-domain'
import SessionStore, { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionPersistenceRevision } from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import WorkspaceRegistry, {
  artifactSources,
  WorkspaceId,
  type workspaceDomainState,
  WorkspaceMoveInvalidError,
  WorkspaceOrderInvalidError,
} from '../src/index.ts'
import type { Config, WorkspaceDomainState, WorkspaceRecord } from '../src/index.ts'
import { defaultWorkspaceTitle, fullyQualifiedWorkspacePath } from '../src/paths.ts'
import * as workspacePaths from '../src/paths.ts'
import { codeReviewVerdict, rankCodeReviewFindings } from '../src/project-model.ts'

const DOMAIN_VERSION = 2

const header = (id: string, cwd?: string, createdAt = 0): SessionHeader => ({
  version: SESSION_FORMAT_VERSION,
  id: SessionId(id),
  createdAt,
  isSeeded: false,
  ...(cwd === undefined ? {} : { cwd }),
})

interface HarnessOptions {
  pool?: MemoryMediaPool
  sessions?: SessionHeader[]
  liveSessions?: SessionHeader[]
  sessionStore?: boolean
  backend?: StorageBackend
  config?: Config
  now?: () => number
}

/** Boot the real storage/domain/registry composition over controllable header-only peers. */
async function harness(options: HarnessOptions = {}) {
  const pool = options.pool ?? new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', options.backend ?? new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)

  let listed = options.sessions ?? []
  const list = vi.fn(async (): Promise<SessionPersistenceSnapshot[]> =>
    listed.map(header => ({ header, revision: SessionPersistenceRevision(`rev-${header.id}`) })))
  const open = vi.fn(() => { throw new Error('event bodies must not be opened') })
  const stat = vi.fn(() => { throw new Error('per-session stat must not be needed') })
  ctx.provide('sessionPersistence', { list, open, stat } as never)

  if (options.sessionStore === true) {
    await ctx.plugin(SessionStore)
  } else if (options.liveSessions !== undefined) {
    const live = new Map(options.liveSessions.map(meta => [meta.id, { header: meta }]))
    ctx.provide('sessions', {
      get: (id: SessionId) => live.get(id),
      list: () => [...live.values()],
    } as never)
  }

  const changes: DomainChanged[] = []
  ctx.on('domain/changed', (change) => { changes.push(change) })
  const fiber = options.now === undefined
    ? await ctx.plugin(WorkspaceRegistry, options.config)
    : await ctx.plugin(class extends WorkspaceRegistry {
      constructor(context: Context, config?: Config) { super(context, config, options.now) }
    }, options.config)
  const initChanges = [...changes]
  changes.length = 0
  return {
    ctx,
    fiber,
    pool,
    registry: ctx.workspaceRegistry,
    changes,
    initChanges,
    list,
    open,
    stat,
    setSessions: (headers: SessionHeader[]) => { listed = headers },
  }
}

/** Boot only the storage side, for dependency-pending and startup-failure cases. */
async function storageContext(pool: MemoryMediaPool, backend: StorageBackend = new MemoryStorageBackend(pool)) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', backend)
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  return ctx
}

/** Backend wrapper that injects one selected bootstrap write failure. */
function selectiveFailureBackend(
  pool: MemoryMediaPool,
  failure: { putAt?: number; deleteAt?: number; globalAt?: number | readonly number[] },
): StorageBackend {
  const inner = new MemoryStorageBackend(pool)
  let puts = 0
  let deletes = 0
  let globals = 0
  return {
    kv: {
      open: async (descriptor) => {
        const unit = await inner.kv.open(descriptor)
        return {
          loadAll: () => unit.loadAll(),
          putRecord: async (table, key, value) => {
            puts += 1
            if (puts === failure.putAt) throw new Error('selected bootstrap put failure')
            await unit.putRecord(table, key, value)
          },
          deleteRecord: async (table, key) => {
            deletes += 1
            if (deletes === failure.deleteAt) throw new Error('selected rollback delete failure')
            await unit.deleteRecord(table, key)
          },
          deleteRecords: (table, keys) => unit.deleteRecords(table, keys),
          setGlobal: async (value) => {
            globals += 1
            const failAt = Array.isArray(failure.globalAt) ? failure.globalAt : [failure.globalAt]
            if (failAt.includes(globals)) throw new Error('selected bootstrap marker failure')
            await unit.setGlobal(value)
          },
          close: () => unit.close(),
        }
      },
    },
    close: () => inner.close(),
  }
}

function record(path: string, sessionIds: string[], createdAt = '2026-07-24T00:00:00.000Z'): WorkspaceRecord {
  return {
    path,
    title: basename(path),
    sessionIds: sessionIds.map(SessionId),
    createdAt,
    updatedAt: createdAt,
  }
}

/**
 * Media written before archivedSessionIds and pinnedSessionIds existed omit
 * the fields; keeping the fixtures in that shape continuously proves the
 * schema defaults upgrade them.
 */
type StoredDomainState = z.input<typeof workspaceDomainState>

function storedPool(
  entries: Array<[string, WorkspaceRecord]>,
  state: StoredDomainState,
): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('workspace', DOMAIN_VERSION)
  pool.media.set('workspace', {
    tables: new Map([['workspaces', new Map<string, unknown>(entries)]]),
    global: state,
  })
  return pool
}

function storedRecord(pool: MemoryMediaPool, id: string): WorkspaceRecord {
  return pool.media.get('workspace')!.tables.get('workspaces')!.get(id) as WorkspaceRecord
}

function storedState(pool: MemoryMediaPool): WorkspaceDomainState {
  return pool.media.get('workspace')!.global as WorkspaceDomainState
}

let base: string
const tempDirs: string[] = []

async function makeDir(name: string): Promise<string> {
  base ??= await realpath(await mkdtemp(join(tmpdir(), 'dsh-workspace-')))
  if (tempDirs.length === 0) tempDirs.push(base)
  const dir = join(base, name)
  await mkdir(dir, { recursive: true })
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
  base = undefined as never
})

describe('local room registrations', () => {
  it('loads only the selected room, omits disconnected clients and never sends connection details', async () => {
    const home = await makeDir('local-room')
    vi.stubEnv('PCS_HOME', home)
    vi.stubEnv('PANOPTIC_STANDALONE', '1')
    vi.stubEnv('PCS_COLLABORATION', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const { registry } = await harness()
    const room = await registry.create(await makeDir('first'))
    const other = await registry.create(await makeDir('second'))
    const path = join(home, 'peers', createHash('sha256').update(room.id).digest('hex'))
    await mkdir(path, { recursive: true })
    const db = new DatabaseSync(join(path, 'bus.sqlite'))
    try {
      db.exec('CREATE TABLE peers(id TEXT PRIMARY KEY, seen INTEGER, active INTEGER, secret TEXT)')
      const insert = db.prepare('INSERT INTO peers VALUES(?,?,?,?)')
      insert.run('codex', Date.now(), 1, 'private-registration')
      insert.run('claude', 0, 1, 'not-displayed')
      insert.run('dsh', 0, 0, 'disconnected')
      const signal = new AbortController().signal
      await expect(registry.roomAgents(other.id, signal)).resolves.toEqual([])
      await expect(registry.roomAgents(room.id, signal)).resolves.toEqual([
        { id: 'claude', name: 'Claude Code', status: 'offline' },
        { id: 'codex', name: 'Codex', status: 'registered' },
      ])
      db.exec('UPDATE peers SET active=0')
      await expect(registry.roomAgents(room.id, signal)).resolves.toEqual([])
      await expect(registry.roomAgents(room.id, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      db.close()
    }
  })

  it('defers malformed registrations until entry and accepts a repaired list on retry', async () => {
    const home = await makeDir('local-tools')
    vi.stubEnv('PCS_HOME', home)
    vi.stubEnv('PANOPTIC_STANDALONE', '1')
    vi.stubEnv('PCS_COLLABORATION', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    await mkdir(join(home, 'peers'))
    const file = join(home, 'peers', 'mcp.json')
    await writeFile(file, 'invalid')
    const { registry } = await harness()
    const room = await registry.create(await makeDir('repair'))
    const signal = new AbortController().signal
    await expect(registry.roomAgents(room.id, signal)).resolves.toBeNull()
    const tool = { id: 'mcp-search', name: 'Local search', url: 'http://127.0.0.1:8131/query', tool: 'search', argument: 'text' }
    await writeFile(file, JSON.stringify([tool, tool]))
    await expect(registry.roomAgents(room.id, signal)).resolves.toBeNull()
    await writeFile(file, JSON.stringify([tool]))
    await expect(registry.roomAgents(room.id, signal)).resolves.toEqual([
      { id: 'mcp-search', name: 'Local search', status: 'registered' },
    ])
    vi.stubEnv('PCS_COLLABORATION', '0')
    await expect(registry.roomAgents(room.id, signal)).resolves.toEqual([])
    vi.stubEnv('PCS_COLLABORATION', '1')
    vi.stubEnv('PANOPTIC_STANDALONE', undefined)
    await expect(registry.roomAgents(room.id, signal)).resolves.toEqual([])
  })
})

describe('WorkspaceRegistry lifecycle and bootstrap', () => {
  it('stays pending without sessionPersistence and never opens or marks the domain', async () => {
    const pool = new MemoryMediaPool()
    const ctx = await storageContext(pool)
    const fiber = await ctx.plugin(WorkspaceRegistry)
    expect(ctx.get('workspaceRegistry')).toBeUndefined()
    expect(pool.media.has('workspace')).toBe(false)

    const list = vi.fn(async () => [] as SessionPersistenceSnapshot[])
    ctx.provide('sessionPersistence', { list } as never)
    await fiber.await()
    expect(ctx.workspaceRegistry.list()).toEqual([])
    expect(list).toHaveBeenCalledTimes(1)
    expect(storedState(pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })
  })

  it('bootstraps once from list headers only, in workspace/session createdAt order', async () => {
    const older = await makeDir('older')
    const newer = await makeDir('newer')
    const alias = join(base, 'older-link')
    const plain = join(base, 'plain.txt')
    await symlink(older, alias, 'junction')
    await writeFile(plain, 'not a directory')
    const missing = join(base, 'missing')
    const result = await harness({
      sessions: [
        header('older-first', older, 100),
        header('newer-only', newer, 500),
        header('older-latest', alias, 300),
        header('no-cwd', undefined, 900),
        header('missing-dir', missing, 800),
        header('plain-file', plain, 700),
      ],
    })

    expect(result.list).toHaveBeenCalledTimes(1)
    expect(result.open).not.toHaveBeenCalled()
    expect(result.stat).not.toHaveBeenCalled()
    expect(result.registry.list().map(workspace => workspace.path)).toEqual([newer, older])
    expect(result.registry.list().map(workspace => workspace.sessionIds)).toEqual([
      ['newer-only'],
      ['older-latest', 'older-first'],
    ])
    expect(storedState(result.pool)).toEqual({
      initialized: true,
      workspaceIds: result.registry.list().map(workspace => workspace.id),
      archivedSessionIds: [],
      pinnedSessionIds: [],
    })
  })

  it('breaks equal bootstrap timestamps by session id and canonical path', async () => {
    const first = await makeDir('tie-first')
    const second = await makeDir('tie-second')
    const result = await harness({
      sessions: [
        header('z-session', first, 100),
        header('a-session', first, 100),
        header('second-session', second, 100),
      ],
    })
    expect(new Set(result.registry.list().map(workspace => workspace.path))).toEqual(new Set([first, second]))
    expect(result.registry.list().find(workspace => workspace.path === first)!.sessionIds)
      .toEqual(['a-session', 'z-session'])
  })

  it('does not rerun bootstrap for a genuinely initialized empty registry', async () => {
    const late = await makeDir('late-cwd-only')
    const pool = new MemoryMediaPool()
    const first = await harness({ pool, sessions: [] })
    expect(first.list).toHaveBeenCalledTimes(1)
    await first.fiber.dispose()

    const second = await harness({ pool, sessions: [header('late', late, 100)] })
    expect(second.list).not.toHaveBeenCalled()
    expect(second.registry.list()).toEqual([])
    expect(storedState(pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })
  })

  it('reuses partial records after a bootstrap record write fails', async () => {
    const firstDir = await makeDir('partial-first')
    const secondDir = await makeDir('partial-second')
    const sessions = [header('first', firstDir, 200), header('second', secondDir, 100)]
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      sessions,
      backend: selectiveFailureBackend(pool, { putAt: 2 }),
    })).rejects.toThrow(/selected bootstrap put failure/)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
    expect(pool.media.get('workspace')!.global).toBeNull()

    const retried = await harness({ pool, sessions })
    expect(retried.registry.list()).toHaveLength(2)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(2)
    expect(storedState(pool).initialized).toBe(true)
  })

  it('reuses durable order when the final initialized marker write fails', async () => {
    const dir = await makeDir('marker-retry')
    const sessions = [header('session', dir, 100)]
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      sessions,
      backend: selectiveFailureBackend(pool, { globalAt: 2 }),
    })).rejects.toThrow(/selected bootstrap marker failure/)
    expect(storedState(pool)).toMatchObject({ initialized: false })
    expect(storedState(pool).workspaceIds).toHaveLength(1)

    const retried = await harness({ pool, sessions })
    expect(retried.registry.list()).toHaveLength(1)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
    expect(storedState(pool).initialized).toBe(true)
  })

  it('merges partial records and leaves an already-accounted cwd drift ungrouped', async () => {
    const owned = await makeDir('partial-owned')
    const prior = await makeDir('partial-prior')
    const drifted = await makeDir('partial-drifted')
    const ownedId = WorkspaceId('00000000-0000-4000-8000-000000000010')
    const priorId = WorkspaceId('00000000-0000-4000-8000-000000000011')
    const pool = storedPool(
      [
        [ownedId, record(owned, ['old'], '2026-07-24T00:00:00.000Z')],
        [priorId, record(prior, ['drift'], '2026-07-23T00:00:00.000Z')],
      ],
      { initialized: false, workspaceIds: [] },
    )
    const result = await harness({
      pool,
      sessions: [header('new', owned, 200), header('old', owned, 100), header('drift', drifted, 300)],
    })
    expect(result.registry.list().map(workspace => workspace.id)).toContain(ownedId)
    expect(result.registry.get(ownedId)!.sessionIds).toEqual(['new', 'old'])
    expect(result.registry.list().some(workspace => workspace.path === drifted)).toBe(false)
  })

  it('orders headerless partial records by prior order, then stable id', async () => {
    const first = await makeDir('fallback-first')
    const second = await makeDir('fallback-second')
    const firstId = WorkspaceId('00000000-0000-4000-8000-000000000020')
    const secondId = WorkspaceId('00000000-0000-4000-8000-000000000021')
    const entries: Array<[string, WorkspaceRecord]> = [
      [secondId, record(second, [], '2026-07-24T00:00:00.000Z')],
      [firstId, record(first, [], '2026-07-24T00:00:00.000Z')],
    ]
    const prior = await harness({
      pool: storedPool(entries, { initialized: false, workspaceIds: [secondId, firstId] }),
    })
    expect(prior.registry.list().map(workspace => workspace.id)).toEqual([secondId, firstId])

    const byId = await harness({
      pool: storedPool(entries, { initialized: false, workspaceIds: [] }),
    })
    expect(byId.registry.list().map(workspace => workspace.id)).toEqual([firstId, secondId])
  })

  it('closes its domain on disposal and reloads the persisted stable order', async () => {
    const dir = await makeDir('replug')
    const result = await harness()
    const first = await result.registry.create(dir)
    await result.fiber.dispose()
    const nextFiber = await result.ctx.plugin(WorkspaceRegistry)
    expect(result.ctx.workspaceRegistry.list().map(workspace => workspace.id)).toEqual([first.id])
    await nextFiber.dispose()
  })
})

describe('project tasks and runs', () => {
  const command = { commandId: 'command-1', correlationId: 'conversation-1', actor: 'fixture' }
  const receipt = { seq: 15, tool: 'read', sha256: 'a'.repeat(64) }
  const draft = {
    goal: 'Release the notes', constraints: ['Keep the introduction'], steps: [
      { title: 'Inspect the notes', acceptance: 'Read the introduction' },
      { title: 'Verify the release', acceptance: 'Read the prepared document' },
    ],
  }

  async function open(name: string, options?: HarnessOptions) {
    const host = await harness(options)
    onTestFinished(() => host.ctx.fiber.dispose())
    const workspace = await host.registry.create(await makeDir(name))
    const projects = host.registry.projects
    const primary = await projects.reserve(workspace.id)
    return { ...host, workspace, projects, primary }
  }

  it('keeps side snapshots out of the primary project and closes them across a project deletion', async () => {
    const { projects, primary, workspace, registry } = await open('side-snapshot', { config: { sideQuestions: { enabled: true } } })
    const other = await registry.create(await makeDir('side-other'))
    const target = { workspaceId: workspace.id, sessionId: primary }
    const secondary = await projects.reserve(other.id)
    const cross = { workspaceId: other.id, sessionId: secondary }
    const before = projects.exportProject(workspace.id)
    const cut = { seq: 8, recent: [{ seq: 7, summary: 'Main context' }], running: false }
    const thread = await projects.side.create(target, cut)
    cut.recent[0]!.summary = 'A later turn'
    expect(projects.side.read(target)[0]?.snapshot.recent).toEqual([{ seq: 7, summary: 'Main context' }])
    expect(projects.side.read(cross)).toEqual([])
    expect(() => projects.side.read({ ...target, sessionId: secondary })).toThrow(/side-unavailable/u)
    await expect(projects.side.change(cross, { kind: 'delete', threadId: thread.id })).rejects.toThrow(/side-unavailable/u)
    expect(projects.exportProject(workspace.id)).toEqual(before)
    await projects.deleteProject(workspace.id)
    expect(() => projects.side.read(target)).toThrow(/side-unavailable/u)
    expect(projects.side.read(cross)).toEqual([])
  })

  it('keeps side questions disabled in the default profile', async () => {
    const { projects, primary, workspace } = await open('side-disabled')
    expect(projects.side.enabled).toBe(false)
    await expect(projects.side.create({ workspaceId: workspace.id, sessionId: primary },
      { seq: 1, recent: [], running: false })).rejects.toThrow(/side-unavailable/u)
  })

  async function sideFixture(durationMs = 10_000) {
    const config = { sideQuestions: { enabled: true, durationMs } }
    const data = await open('side-private', { config })
    const target = { workspaceId: data.workspace.id, sessionId: data.primary }
    const side = data.projects.side
    const { id: threadId, version } = await side.create(target, { seq: 3, running: true, recent: [] })
    const signal = new AbortController().signal
    const ask = { threadId, after: 0, question: 'A private detail' }
    const reply = async () => {
      await side.ask(target, ask, signal, async () => ({
        outcome: 'answer', text: 'A private answer', steps: 1, reads: ['task'], inputTokens: 31, outputTokens: 6,
      }))
    }
    return { ...data, side, target, ask, signal, threadId, version, reply, config }
  }

  it('consumes a side note once across duplicate confirmations, preserves the separate thread and forbids archive writes', async () => {
    const { target, projects, side, threadId, version, ask, signal, reply } = await sideFixture()
    const primary = projects.exportProject(target.workspaceId)
    await reply()
    expect(projects.exportProject(target.workspaceId)).toEqual(primary)
    expect(side.view(target)[0]?.messages[1]).toMatchObject({ outputTokens: 6, steps: 1, inputTokens: 31 })
    const send = vi.fn(async () => {})
    const preview = async () => {
      await side.change(target, { kind: 'preview', threadId, seq: 2 })
      return side.read(target)[0]!.preview!.id
    }
    const old = await preview()
    await side.change(target, { kind: 'cancel', threadId, previewId: old })
    const id = await preview()
    await expect(side.confirm(target, threadId, old, send)).rejects.toThrow(/side-unavailable/u)
    const attempts = await Promise.allSettled([side.confirm(target, threadId, id, send), side.confirm(target, threadId, id, send)])
    expect(attempts.filter(row => row.status === 'fulfilled')).toHaveLength(1)
    expect(send).toHaveBeenCalledExactlyOnceWith({ text: 'A private answer', version, seq: 2 })
    await expect(preview()).rejects.toThrow(/side-unavailable/u)
    await expect(reply()).rejects.toThrow(/side-unavailable/u)
    await side.change(target, { kind: 'seen', threadId, seq: 2 })
    await side.change(target, { kind: 'seen', threadId, seq: 1 })
    expect(side.view(target)[0]?.seen).toBe(2)
    await side.change(target, { kind: 'archive', threadId })
    await expect(side.ask(target, { ...ask, after: 2 }, signal, async () => {
      throw new Error('unreachable')
    })).rejects.toThrow(/side-unavailable/u)
    expect(side.read(target)[0]?.state).toBe('archived')
  })

  it('holds a side note until its receipt is durable and rejects deletion during delivery', async () => {
    const { target, side, threadId, reply } = await sideFixture()
    await reply()
    await side.change(target, { kind: 'preview', threadId, seq: 2 })
    const token = side.read(target)[0]!.preview!.id
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const confirmation = side.confirm(target, threadId, token, async () => {
      started.resolve(undefined)
      await release.promise
    })
    await started.promise
    try {
      await expect(side.change(target, { kind: 'delete', threadId })).rejects.toThrow(/side-busy/u)
    } finally {
      release.resolve(undefined)
      await confirmation
    }
    expect(side.read(target)[0]?.messages[1]?.promotedAt).toBeDefined()
    await side.change(target, { kind: 'delete', threadId })
    expect(side.read(target)).toEqual([])
  })

  it('keeps a side note with a lost receipt blocked after reopening and removes its entire thread', async () => {
    const { target, side, threadId, reply, fiber, ctx, config } = await sideFixture()
    await reply()
    await side.change(target, { kind: 'preview', threadId, seq: 2 })
    const id = side.read(target)[0]!.preview!.id
    const send = vi.fn(async () => { throw new Error('no receipt') })
    await expect(side.confirm(target, threadId, id, send)).rejects.toThrow('no receipt')
    await fiber.dispose()
    await ctx.plugin(WorkspaceRegistry, config)
    const next = ctx.workspaceRegistry.projects.side
    expect(next.read(target)[0]?.preview?.state).toBe('uncertain')
    await expect(next.confirm(target, threadId, id, send)).rejects.toThrow(/side-unavailable/u)
    await expect(next.change(target, { kind: 'cancel', threadId, previewId: id })).rejects.toThrow(/side-unavailable/u)
    expect(send).toHaveBeenCalledTimes(1)
    await next.change(target, { kind: 'delete', threadId })
    expect(next.read(target)).toEqual([])
  })

  it('stops a side question before acknowledging cancellation and discards late replies', async () => {
    const { side, target, signal, ask, threadId } = await sideFixture()
    const started = Promise.withResolvers<undefined>()
    const respond = vi.fn(async (_: object, abort: AbortSignal) => {
      started.resolve(undefined)
      await new Promise((resolve) =>{  abort.addEventListener('abort', resolve, { once: true }) })
      return { outcome: 'answer' as const, text: 'late body', steps: 1, reads: [] }
    })
    const request = side.ask(target, ask, signal, respond)
    await started.promise
    await expect(side.ask(target, ask, signal, respond)).rejects.toThrow(/side-busy/u)
    await side.stop(target, threadId)
    await request
    expect(respond).toHaveBeenCalledOnce()
    expect(side.read(target)[0]?.messages[1]).toMatchObject({ outcome: 'stopped', content: '' })
    expect(JSON.stringify(side.view(target))).not.toContain('late body')
  })

  it('limits a side answer independently and keeps private assignments and incomplete answers out of display', async () => {
    const { side, target, signal, ask, projects } = await sideFixture(100)
    const before = projects.readProject(target.workspaceId)
    const response = vi.fn(async () => ({ outcome: 'answer' as const, text: 'Never show this', steps: 5, reads: [] }))
    await expect(side.ask(target, { ...ask, question: 'password="synthetic-value"' }, signal, response)).rejects.toThrow(/side-denied/u)
    expect(response).not.toHaveBeenCalled()
    await side.ask(target, ask, signal, response)
    expect(side.read(target)[0]?.messages.at(-1)).toMatchObject({ outcome: 'limit', content: '' })
    await side.ask(target, { ...ask, after: 2 }, signal, async (_, abort) => {
      await new Promise((resolve) =>{  abort.addEventListener('abort', resolve, { once: true }) })
      throw abort.reason
    })
    expect(side.read(target)[0]?.messages.at(-1)).toMatchObject({ outcome: 'timeout', content: '' })
    expect(projects.readProject(target.workspaceId)).toEqual(before)
  })

  it('keeps owner judgments scoped, serialized and separate from execution approval', async () => {
    const { projects, workspace: { id }, primary } = await open('judgment')
    const host = { ...command, actor: 'host', sessionId: primary }
    const owner = { ...host, actor: 'local-owner' }
    const route = { title: 'Choose the audience', kind: 'clarify' as const, reason: 'No match',
      detail: { kind: 'clarify' as const, reason: 'No match', checks: ['No prior answer'], elapsedMs: 1,
        question: 'Which audience?', options: [] } }
    const task = (await projects.routeRequest(id, host, route))!
    expect(await projects.routeRequest(id, host, route)).toBeUndefined()
    expect(projects.listTasks(id)).toHaveLength(1)
    await expect(projects.startRun(id, task.id, { executor: primary }, host)).rejects.toMatchObject({ reason: 'task-not-ready' })
    await expect(projects.judge(id, task.id, host, 'answer', 'yes')).rejects.toMatchObject({ reason: 'owner-required' })
    await projects.judge(id, task.id, owner, 'defer')
    const results = await Promise.allSettled(['Adults', 'Students'].map(value => projects.judge(id, task.id, owner, 'answer', value)))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(projects.readProject(id)).toMatchObject({ operations: [], runs: [], tasks: [{ status: 'ready',
      routing: { decision: { source: 'owner' } } }] })
    const other = (await projects.routeRequest(id, { ...host, commandId: 'second' }, route))!
    await projects.judge(id, other.id, owner, 'cancel')
    await expect(projects.judge(id, other.id, owner, 'answer', 'late')).rejects.toMatchObject({ reason: 'not-waiting' })
  })

  it('closes text receipts after a finished plan without granting project effects', async () => {
    const { projects, workspace: { id }, primary } = await open('after-plan')
    const source = { ...command, actor: primary, sessionId: primary, turn: 1, step: 1 }
    await projects.reviewPlan(id, draft, 10, source, 0, new AbortController().signal, async () => 'approved')
    for (const [index, task] of projects.listTasks(id).entries()) {
      await projects.startRun(id, task.id, { executor: primary }, source)
      await projects.verify(id, 1, index, { ...receipt, seq: 20 + index }, source)
    }
    const host = { ...command, commandId: 'job', actor: 'host', sessionId: primary }
    const task = (await projects.routeRequest(id, host, { title: 'Translate', kind: 'worker', reason: 'Translator',
      detail: { kind: 'worker', reason: 'Translator', checks: [], elapsedMs: 0, options: [],
        worker: { role: 'translator', tools: [], writeScope: [], approval: 'no-effects', context: [] } } }))!
    const child = { ...host, sessionId: SessionId('translator') }
    const run = await projects.startRun(id, task.id, { executor: child.sessionId }, child)
    await expect(projects.begin(id, { id: 'effect', tool: 'write', argsHash: 'x' }, child.sessionId))
      .rejects.toMatchObject({ reason: 'text-only-response' })
    await projects.endRun(id, run.id, 'succeeded', child, { ...receipt, tool: 'assistant/message', sessionId: child.sessionId }, 'Hello')
    expect(projects.listTasks(id).at(-1)?.status).toBe('verifying')
    const reply = { ...host, turn: 4 }
    await projects.claimWorkerReply(id, task.id, reply)
    await expect(projects.claimWorkerReply(id, task.id, reply)).rejects.toMatchObject({ reason: 'receipt-unavailable' })
    await projects.transitionTask(id, task.id, { to: 'done' }, reply)
    const question = (await projects.routeRequest(id, { ...host, commandId: 'choice' }, {
      title: 'Format', kind: 'clarify', reason: 'Missing', detail: { kind: 'clarify', reason: 'Missing',
        checks: [], elapsedMs: 0, question: 'Which format?', options: [] } }))!
    await projects.judge(id, question.id, { ...host, actor: 'local-owner' }, 'answer', 'plain')
    const answer = await projects.startRun(id, question.id, { executor: primary }, host)
    await projects.endRun(id, answer.id, 'succeeded', host, { ...receipt, tool: 'assistant/message', sessionId: primary })
    expect(projects.listTasks(id).map(item => item.status)).toEqual(['done', 'done', 'done', 'done'])
    expect(projects.readProject(id)?.operations).toEqual([])
  })

  it('blocks unknown dispatches, preserving a single attempt even after repeated recovery', async () => {
    const { projects, workspace: { id }, primary } = await open('interrupted-dispatch')
    const host = { ...command, actor: 'host', sessionId: primary }
    const task = (await projects.routeRequest(id, host, { title: 'Review', kind: 'worker', reason: 'Reviewer',
      detail: { kind: 'worker', reason: 'Reviewer', checks: [], elapsedMs: 0, options: [],
        worker: { role: 'reviewer', tools: [], writeScope: [], approval: 'no-effects', context: [] } } }))!
    const child = { ...host, sessionId: SessionId('child') }
    const results = await Promise.allSettled([child, { ...child, sessionId: SessionId('other') }].map(source =>
      projects.startRun(id, task.id, { executor: source.sessionId }, source)))
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    const run = projects.readProject(id)!.runs[0]!
    await projects.transitionRun(id, run.id, 'paused', { ...host, actor: 'local-owner' })
    await projects.interruptRuns(id, run.sessionId!)
    await projects.interruptRuns(id, run.sessionId!)
    expect(projects.readProject(id)).toMatchObject({ runs: [{ id: run.id, status: 'failed', reason: 'interrupted' }],
      tasks: [{ id: task.id, status: 'blocked' }] })
    await expect(projects.transitionTask(id, task.id, { to: 'ready' }, host)).rejects.toMatchObject({ reason: 'router-control-required' })
    await expect(projects.startRun(id, task.id, { executor: child.sessionId }, child)).rejects.toMatchObject({ reason: 'task-not-ready' })
  })

  it('binds each scoped Worker refusal to its recorded call and keeps the tool input out of the audit', async () => {
    const { projects, workspace: { id }, primary } = await open('worker-denial')
    const host = { ...command, actor: 'host', sessionId: primary }
    const task = (await projects.routeRequest(id, host, { title: 'Review', kind: 'worker', reason: 'Reviewer',
      detail: { kind: 'worker', reason: 'Reviewer', checks: [], elapsedMs: 0, options: [],
        worker: { role: 'reviewer', tools: [], writeScope: [], approval: 'no-effects', context: [] } } }))!
    const source = { sessionId: SessionId('reviewer'), seq: 17, turn: 1, step: 1 }
    const run = await projects.startRun(id, task.id, { executor: source.sessionId }, { ...host, sessionId: source.sessionId })
    const record = () => projects.recordWorkerDenial(id, run.id, source, 'private-fixture')
    await expect(projects.recordWorkerDenial(id, run.id, { ...source, sessionId: primary }, 'write')).rejects
      .toMatchObject({ reason: 'invalid-reference' })
    await Promise.all([record(), record()])
    const refusals = () => projects.readProject(id)!.audit.filter(entry => entry.action === 'authority.denied')
    expect(refusals()).toMatchObject([{
      commandId: 'reviewer:17', actor: 'host', sessionId: source.sessionId, step: 1, turn: 1,
      target: 'other-tool', correlationId: run.id, reason: 'worker-scope-denied',
    }])
    expect(JSON.stringify(projects.readProject(id)!.audit)).not.toContain('private-fixture')
    await projects.stopWorker(id, run.id, { ...host, sessionId: source.sessionId })
    await expect(projects.recordWorkerDenial(id, run.id, { ...source, seq: 18 }, 'write')).rejects
      .toMatchObject({ reason: 'invalid-reference' })
    expect(refusals()).toHaveLength(1)
  })

  it('binds the Worker receipt to the child and stops at the project limit with a checkpoint', async () => {
    const { projects, workspace: { id }, primary } = await open('handoff')
    const host = { ...command, actor: 'host', sessionId: primary }
    const task = (await projects.routeRequest(id, host, { title: 'Review', kind: 'worker', reason: 'Reviewer',
      detail: { kind: 'worker', reason: 'Reviewer', checks: [], elapsedMs: 0, options: [],
        worker: { role: 'reviewer', tools: [], writeScope: [], approval: 'no-effects', context: [] } } }))!
    await expect(projects.startRun(id, task.id, { executor: primary }, host)).rejects.toMatchObject({ reason: 'single-worker-required' })
    const child = { ...host, sessionId: SessionId('child') }
    const run = await projects.startRun(id, task.id, { executor: child.sessionId }, child)
    await expect(projects.endRun(id, run.id, 'succeeded', child, { ...receipt, sessionId: primary }))
      .rejects.toMatchObject({ reason: 'invalid-reference' })
    await projects.guardRun(id, { sessionId: child.sessionId, turn: 1, step: 1 }, 'step')
    await projects.stopWorker(id, run.id, child)
    expect(projects.readProject(id)?.runs).toMatchObject([{ status: 'limit_stopped', steps: 1, checkpoint: { step: 1 } }])
  })

  it('binds a read-only grant and a single external result to the owning task without fabricating a primary event', async () => {
    const { projects, workspace, primary } = await open('peer-ledger')
    const id = workspace.id
    const grant = { group: 'request', author: 'codex', reviewer: 'claude', title: 'Check the notes' }
    const run = await projects.startPeerReview(id, grant)
    await expect(projects.startPeerReview(id, grant)).rejects.toMatchObject({ reason: 'duplicate-review' })
    await projects.interruptRuns(id, primary)
    expect(projects.pendingPeerReviews(id)).toEqual([run])
    const result = { actor: 'peer:codex', eventId: 'response', seq: 4, sha256: 'a'.repeat(64) }
    await expect(projects.finishPeerReview(id, run, { ...result, actor: 'peer:claude' }))
      .rejects.toMatchObject({ reason: 'invalid-reference' })
    await projects.finishPeerReview(id, run, result)
    await projects.finishPeerReview(id, run, result)
    const record = projects.readProject(id)!
    expect(record.tasks).toMatchObject([{ status: 'verifying', runId: run.id, evidence: [{
      sessionId: 'peer:request', seq: 4, sha256: result.sha256,
    }] }])
    expect(record.audit.filter(entry => entry.action === 'peer.review_received')).toHaveLength(1)
    expect(record.operations).toEqual([])
    const next = await projects.startPeerReview(id, { ...grant, group: 'aborted' })
    await projects.finishPeerReview(id, next, { actor: 'pcs', failure: 'review-not-dispatched' })
    expect(projects.pendingPeerReviews(id)).toEqual([])
    expect(projects.readProject(id)?.runs.at(-1)).toMatchObject({ status: 'failed', reason: 'review-not-dispatched' })
  })

  it('keeps a member result on its own Run and requires child closure before changing the parent', async () => {
    const { projects, workspace, primary } = await open('member-ledger')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const parent = projects.listTasks(id)[0]!
    const child = await projects.bindTeamTask(id, { teamTaskId: 'task-1', parentTaskId: parent.id, title: 'Review edits' }, command)
    const member = SessionId('reviewer')
    const actor = { sessionId: member, teamId: primary, role: 'member' as const }
    const position = { sessionId: member, turn: 2, step: 1 }
    const source = { ...command, ...position, actor: member, teamActor: actor }
    const run = await projects.startRun(id, child.id, { executor: member }, source)
    await expect(projects.startRun(id, child.id, { executor: member }, source)).rejects.toMatchObject({ reason: 'active-run' })
    await expect(projects.transitionTask(id, parent.id, { to: 'cancelled' }, command)).rejects.toMatchObject({
      reason: 'open-team-tasks', children: [{ id: child.id, status: 'running', runId: run.id }],
    })
    await projects.begin(id, {
      id: 'member-effect', tool: 'write', argsHash: 'hash', callId: 'same-call', turn: 2, step: 1,
      teamActor: actor, authorization: 'approved', approver: 'local-owner',
    }, member)
    await projects.dispatchOperation(id, 'member-effect')
    await projects.recordToolResult(id, { ...position, sessionId: primary }, { callId: 'same-call', seq: 14 }, 'committed')
    expect(projects.pending(id, primary)).toEqual([])
    expect(projects.pending(id, member)).toMatchObject([{ id: 'member-effect', state: 'executing', runId: run.id, teamActor: actor }])
    await expect(projects.closeTeamTask(id, child.id, 'cancelled', command)).rejects.toMatchObject({ reason: 'unresolved-child-operation' })
    await projects.recordToolResult(id, position, { callId: 'same-call', seq: 17 }, 'committed')
    await projects.closeTeamTask(id, child.id, 'completed', source, { ...receipt, sessionId: member })
    const record = projects.readProject(id)
    expect(record?.runs).toMatchObject([{ id: run.id, executor: member, status: 'succeeded' }])
    expect(record?.operations).toMatchObject([{ runId: run.id, state: 'committed', approver: 'local-owner' }])
    expect(record?.tasks.find(item => item.id === child.id)).toMatchObject({
      status: 'done', teamTask: { closeReason: 'completed' }, evidence: [{ sessionId: member }],
    })
    expect(record?.tasks.find(item => item.id === parent.id)?.status).toBe('ready')
  })

  it('keeps the newer live mode when an older promotion snapshot arrives late', async () => {
    const { projects, workspace: { id }, primary } = await open('mode-order')
    await projects.setPlanning(id, primary, 10, false)
    await projects.setPlanning(id, primary, 9, true)
    expect(projects.planBlock(id, primary)).toBeUndefined()
    await projects.setPlanning(id, primary, 13, true)
    await projects.setPlanning(id, primary, 12, false)
    await projects.setPlanning(id, primary, 13, true)
    expect(projects.planBlock(id, primary)).toBe('plan-mode-active')
    expect(projects.readProject(id)?.audit.filter(row => row.action === 'plan.mode').map(row => row.to))
      .toEqual(['inactive', 'active'])
  })

  it('leaves planning without granting or revoking consent on a different proposal', async () => {
    const { projects, workspace: { id }, primary } = await open('mode-exit')
    await projects.setPlanning(id, primary, 1, true)
    expect(projects.planBlock(id, primary)).toBe('plan-mode-active')
    await projects.setPlanning(id, primary, 2, false)
    await projects.setPlanning(id, primary, 2, false)
    expect(projects.readProject(id)?.audit.filter(row => row.action === 'plan.mode')).toHaveLength(2)
    expect(projects.planBlock(id, primary)).toBeUndefined()
    await projects.requirePlanReview(id, primary, 3)
    await projects.setPlanning(id, primary, 4, true)
    await projects.setPlanning(id, primary, 5, false)
    expect(projects.planBlock(id, primary)).toBe('plan-review.required')
  })

  it('resumes the original approved attempt when a revision was ineligible during pause', async () => {
    const { projects, workspace: { id }, primary } = await open('paused-review')
    const source = { ...command, actor: primary, sessionId: primary, turn: 1, step: 1 }
    const signal = new AbortController().signal
    await projects.reviewPlan(id, draft, 10, source, 0, signal, async () => 'approved')
    const task = projects.listTasks(id)[0]!
    const run = await projects.startRun(id, task.id, { executor: primary }, source)
    await projects.finishTurn(id, source, 'completed')
    const next = { ...source, commandId: 'later', turn: 2 }
    await projects.requirePlanReview(id, primary, 11)
    await expect(projects.reviewPlan(id, draft, 12, next, 1, signal, async () => 'approved'))
      .rejects.toMatchObject({ reason: 'finish-active-plan-runs' })
    expect(projects.planBlock(id, primary)).toBe('start-confirmed-task-first')
    await expect(projects.startRun(id, task.id, { executor: primary }, next))
      .resolves.toMatchObject({ id: run.id, status: 'running' })
  })

  it('binds one owner response to the captured task order, revision and primary Session', async () => {
    const { projects, workspace: { id }, primary } = await open('owner-review')
    const source = { ...command, actor: primary, sessionId: primary }
    const signal = new AbortController().signal
    const pending = Promise.withResolvers<'approved'>()
    const proposal = structuredClone(draft)
    const ask = vi.fn(() => pending.promise)
    const submit = () => projects.reviewPlan(id, proposal, 10, source, 0, signal, ask)
    const first = submit()
    await expect.poll(() => ask.mock.calls.length).toBe(1)
    expect(projects.listTasks(id)).toHaveLength(0)
    expect(projects.planBlock(id, primary)).toBe('plan-review.pending')
    await expect(projects.begin(id, { id: 'early', argsHash: 'early', tool: 'write' }, primary)).rejects.toMatchObject({ reason: 'plan-review.pending' })
    await expect(submit()).rejects.toMatchObject({ reason: 'request-new-proposal' })
    proposal.steps.reverse()
    pending.resolve('approved')
    await expect(first).resolves.toMatchObject({ revision: 1, steps: draft.steps })
    expect(projects.planBlock(id, primary)).toBe('start-confirmed-task-first')
    await expect(submit()).rejects.toMatchObject({ reason: 'review-against-current-plan' })
    expect(ask).toHaveBeenCalledOnce()
    expect(projects.readProject(id)?.audit.filter(row => row.action === 'plan-review.approved'))
      .toMatchObject([{ actor: 'local-owner', to: '1', sessionId: primary }])
    const task = projects.listTasks(id)[0]!
    await expect(projects.startRun(id, task.id, { executor: 'other' }, source))
      .rejects.toMatchObject({ reason: 'plan-session-mismatch' })
    const next = { ...source, commandId: 'revision-2' }
    await projects.reviewPlan(id, proposal, 12, next, 1, signal, async () => 'approved')
    await expect(projects.startRun(id, task.id, { executor: primary }, source))
      .rejects.toMatchObject({ reason: 'review-against-current-plan' })
    expect(projects.readProject(id)?.runs).toEqual([])
  })

  it.each(['cancelled', 'declined', 'expired', 'interrupted'] as const)('requires a fresh revision after %s', async (reason) => {
    let now = 500
    const { projects, workspace: { id }, primary } = await open(reason, { config: { maxRunDurationMs: 100 }, now: () => now })
    const source = { ...command, actor: primary, sessionId: primary }
    const ctl = new AbortController()
    const call = projects.reviewPlan(id, draft, 10, source, 0, ctl.signal, async () => {
      if (reason === 'interrupted') await projects.recoverPlanReview(id)
      if (reason === 'expired') now += 100
      if (reason === 'cancelled') ctl.abort()
      return reason === 'declined' ? 'declined' : 'approved'
    })
    await expect(call).rejects.toThrow()
    expect(projects.planBlock(id, primary)).toBe('plan-review.' + reason)
    expect(projects.readProject(id)).toMatchObject({ tasks: [], runs: [], operations: [], plans: [] })
    const fresh = new AbortController().signal
    await expect(projects.reviewPlan(id, draft, 10, source, 0, fresh, async () => 'approved'))
      .rejects.toMatchObject({ reason: 'request-new-proposal' })
    const accepted = await projects.reviewPlan(id, draft, 11, { ...source, commandId: 'new' }, 0, fresh, async () => 'approved')
    expect(accepted.revision).toBe(2)
    const task = projects.listTasks(id)[0]!
    now += 100
    await expect(projects.startRun(id, task.id, { executor: primary }, source)).rejects.toMatchObject({ reason: 'plan-review.expired' })
    expect(projects.readProject(id)?.audit.at(-1)?.reason).toBe('plan-review.expired')
  })

  it('invalidates a persisted pending question on the next Host', async () => {
    const now = 100
    const config = { maxRunDurationMs: 500 }
    const first = await open('pending-restart', { config, now: () => now })
    const id = first.workspace.id
    const sessionId = first.primary
    const source = { ...command, sessionId, actor: sessionId }
    const signal = new AbortController().signal
    await expect(first.projects.reviewPlan(id, draft, 22, source, 0, signal, async () => {
      const reopened = await harness({ pool: first.pool, config, now: () => now })
      onTestFinished(() => reopened.ctx.fiber.dispose())
      const restored = reopened.registry.projects
      expect(restored.planBlock(id, sessionId)).toBe('plan-review.pending')
      await restored.recoverPlanReview(id)
      expect(restored.planBlock(id, sessionId)).toBe('plan-review.interrupted')
      await expect(restored.reviewPlan(id, draft, 22, source, 0, signal, async () => 'approved'))
        .rejects.toMatchObject({ reason: 'request-new-proposal' })
      expect(restored.listTasks(id)).toHaveLength(0)
      return 'cancelled'
    })).rejects.toMatchObject({ reason: 'plan-review.cancelled' })
  })

  it('rechecks the confirmed task and deadline before dispatch', async () => {
    let now = 100
    const first = await open('late-dispatch', { config: { maxRunDurationMs: 500 }, now: () => now })
    const id = first.workspace.id
    const sessionId = first.primary
    const source = { ...command, sessionId, actor: sessionId }
    const signal = new AbortController().signal
    await first.projects.reviewPlan(id, draft, 23, { ...source, commandId: 'again' }, 0, signal, async () => 'approved')
    const task = first.projects.listTasks(id)[0]!
    const run = await first.projects.startRun(id, task.id, { executor: sessionId }, source)
    await first.projects.begin(id, { id: 'attempt', tool: 'write', argsHash: 'hash', callId: 'file', runId: run.id }, sessionId)
    now += 500
    await expect(first.projects.dispatchOperation(id, 'attempt')).rejects.toMatchObject({ reason: 'plan-review.expired' })
    expect(first.projects.pending(id)[0]?.state).toBe('pending')
  })

  it('rejects a plan review when another revision was saved while the user reviewed it', async () => {
    const { projects, workspace } = await open('stale-plan-review')
    expect(projects.planRevision(workspace.id)).toBe(0)
    const current = await projects.plan(workspace.id, draft, 10, command, undefined, 0)
    expect(projects.planRevision(workspace.id)).toBe(current.revision)
    const pending = { ...draft, goal: 'Proposal from before the revision' }

    await expect(projects.plan(workspace.id, pending, 20, command, undefined, 0))
      .rejects.toMatchObject({ reason: 'review-against-current-plan' })
    expect(projects.context(workspace.id).plan).toEqual(current)
    expect(projects.listTasks(workspace.id)).toHaveLength(draft.steps.length)
    await expect(projects.plan(workspace.id, pending, 30, command, undefined, current.revision))
      .resolves.toMatchObject({ revision: current.revision + 1, goal: pending.goal })
    await expect(projects.plan(workspace.id, draft, 10, command, undefined, 0)).resolves.toEqual(current)
    expect(projects.planRevision(workspace.id)).toBe(current.revision + 1)
  })

  it('validates a forced parent command before stopping its child Run', async () => {
    const { projects, workspace, primary } = await open('validate-parent-before-draining')
    const id = workspace.id
    const plan = await projects.plan(id, draft, 10, command)
    const parent = projects.listTasks(id)[0]!
    const child = await projects.bindTeamTask(id, { teamTaskId: 'task-1', parentTaskId: parent.id, title: 'Review' }, command)
    const member = SessionId('member')
    const childRun = await projects.startRun(id, child.id, { executor: member }, { ...command, sessionId: member })
    await projects.startRun(id, parent.id, { executor: primary, startSeq: 13 }, { ...command, sessionId: primary })
    const closeChildren = vi.fn(async () => projects.closeTeamTask(id, child.id, 'cancelled', command))

    await expect(projects.plan(id, draft, 15, command, closeChildren, 0))
      .rejects.toMatchObject({ reason: 'review-against-current-plan' })
    expect(closeChildren).not.toHaveBeenCalled()
    await expect(projects.plan(id, draft, 16, command, closeChildren)).rejects.toMatchObject({ reason: 'finish-active-plan-runs' })
    await expect(projects.verify(id, plan.revision, 0, { ...receipt, callSeq: 12 }, command, closeChildren))
      .rejects.toMatchObject({ reason: 'cite-inspection-after-run-start' })
    expect(closeChildren).not.toHaveBeenCalled()
    expect(projects.readProject(id)?.runs.find(run => run.id === childRun.id)?.status).toBe('running')

    await projects.verify(id, plan.revision, 0, { ...receipt, callSeq: 14 }, command, closeChildren)
    expect(closeChildren).toHaveBeenCalledExactlyOnceWith(parent.id)
    expect(projects.listTasks(id).find(task => task.id === parent.id)?.status).toBe('done')
    expect(projects.readProject(id)?.runs.find(run => run.id === childRun.id)?.status).toBe('cancelled')
  })

  it('keeps the original Run active when the replacement executor is busy', async () => {
    const { projects, workspace } = await open('reassign-to-busy-member')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const parent = projects.listTasks(id)[0]!
    const first = await projects.bindTeamTask(id, { teamTaskId: 'task-1', parentTaskId: parent.id, title: 'Review' }, command)
    const second = await projects.bindTeamTask(id, { teamTaskId: 'task-2', parentTaskId: parent.id, title: 'Test' }, command)
    const alpha = SessionId('alpha')
    const beta = SessionId('beta')
    const original = await projects.startRun(id, first.id, { executor: alpha }, { ...command, sessionId: alpha })
    const busy = await projects.startRun(id, second.id, { executor: beta }, { ...command, sessionId: beta })
    const stopOwner = vi.fn(async () => {})
    const reassign = () => projects.startRun(id, first.id, { executor: beta }, { ...command, sessionId: beta }, { command, stopOwner })

    await expect(reassign()).rejects.toMatchObject({ reason: 'team-executor-unavailable' })
    expect(stopOwner).not.toHaveBeenCalled()
    expect(projects.listTasks(id).find(task => task.id === first.id)).toMatchObject({ status: 'running', runId: original.id })
    await projects.releaseTeamTask(id, second.id, command)
    const replacement = await reassign()
    expect(stopOwner).toHaveBeenCalledOnce()
    expect(projects.readProject(id)?.runs).toMatchObject([
      { id: original.id, status: 'cancelled', reason: 'released' },
      { id: busy.id, status: 'cancelled' },
      { id: replacement.id, status: 'running', sessionId: beta },
    ])
  })

  it.each(['release', 'reassign'] as const)('can %s an open Team task after its Run was interrupted', async (action) => {
    const { projects, workspace } = await open('interrupted-team-' + action)
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const parent = projects.listTasks(id)[0]!
    const child = await projects.bindTeamTask(id, { teamTaskId: 'task-1', parentTaskId: parent.id, title: 'Review' }, command)
    const alpha = SessionId('alpha')
    const beta = SessionId('beta')
    const original = await projects.startRun(id, child.id, { executor: alpha }, { ...command, sessionId: alpha })
    await projects.interruptRuns(id, alpha)

    if (action === 'release') {
      await projects.releaseTeamTask(id, child.id, command)
      expect(projects.listTasks(id).find(task => task.id === child.id)?.status).toBe('ready')
      await projects.startRun(id, child.id, { executor: beta }, { ...command, sessionId: beta })
    } else {
      await projects.startRun(id, child.id, { executor: beta }, { ...command, sessionId: beta }, { command, async stopOwner() {} })
    }
    expect(projects.readProject(id)?.runs).toMatchObject([
      { id: original.id, status: 'failed', reason: 'interrupted' },
      { status: 'running', sessionId: beta },
    ])
  })

  it.each(['cancelled', 'superseded', 'deleted'] as const)('records %s after stopping the child Run', async (reason) => {
    const { projects, workspace } = await open('team-close-' + reason)
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const parent = projects.listTasks(id)[0]!
    const child = await projects.bindTeamTask(id, { teamTaskId: 'task-1', parentTaskId: parent.id, title: 'Review edits' }, command)
    const member = SessionId('researcher')
    const run = await projects.startRun(id, child.id, { executor: member }, { ...command, sessionId: member })
    await projects.closeTeamTask(id, child.id, reason, command)
    await projects.transitionTask(id, parent.id, { to: 'cancelled' }, command)
    const saved = projects.readProject(id)
    expect(saved?.runs).toMatchObject([{ id: run.id, status: 'cancelled', reason }])
    expect(saved?.tasks.find(item => item.id === child.id)).toMatchObject({ teamTask: { closeReason: reason } })
    expect(saved?.audit.slice(-4)).toMatchObject([
      { action: 'run.ended', target: run.id }, { action: 'task.state_changed', target: child.id },
      { action: 'team-task.closed', target: child.id }, { action: 'task.state_changed', target: parent.id },
    ])
  })

  it('defaults to 64 admitted steps, a thirty-minute duration, three total attempts and Standard review', () => {
    expect(WorkspaceRegistry.Config.parse(undefined)).toEqual({
      maxStepsPerRun: 64, maxRunDurationMs: 1_800_000, maxRoutingAdviceMs: 30_000, maxRetriesPerTask: 3,
      maxReviewRounds: 3, maxReviewBytes: 131072, automaticCodeReview: true, defaultReviewLevel: 'standard', peerRecoveryIntervalMs: 5000,
      sideQuestions: { enabled: false, maxSteps: 3, durationMs: 30_000, contextBytes: 16_384, sections: ['task', 'decisions', 'recent', 'artifacts'] },
    })
    expect(WorkspaceRegistry.Config.safeParse({ maxReviewRounds: 0 }).success).toBe(false)
    expect(WorkspaceRegistry.Config.safeParse({ maxReviewBytes: 0 }).success).toBe(false)
    expect(WorkspaceRegistry.Config.safeParse({ maxRoutingAdviceMs: 0 }).success).toBe(false)
    expect(WorkspaceRegistry.Config.safeParse({ maxRetriesPerTask: 0 }).success).toBe(false)
    expect(WorkspaceRegistry.Config.parse({ automaticCodeReview: false }).automaticCodeReview).toBe(false)
    expect(WorkspaceRegistry.Config.parse({ defaultReviewLevel: 'deep' }).defaultReviewLevel).toBe('deep')
    expect(WorkspaceRegistry.Config.safeParse({ defaultReviewLevel: 'extreme' }).success).toBe(false)
  })

  it('honors a task step override and settles the Run and task in one write', async () => {
    const { projects, workspace, primary, changes } = await open('step-limit', { config: { maxStepsPerRun: 4 } })
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = await projects.createTask(id, {
      goalId: projects.listTasks(id)[0]!.goalId, title: 'Inspect', acceptance: ['Read'], limits: { steps: 1 },
    }, command)
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    const position = { sessionId: primary, turn: 3, step: 1 }
    const run = await projects.startRun(id, task.id, { executor: primary }, { ...command, ...position })
    const first = { ...position, step: 2 }
    expect(await projects.guardRun(id, first, 'step')).toBe(false)
    expect(await projects.guardRun(id, first, 'step')).toBe(false)
    await projects.recordToolResult(id, first, { callId: 'read-1', seq: 18 }, 'committed')
    const checkpoint = projects.readProject(id)?.runs[0]?.checkpoint
    const before = changes.length
    const second = { ...position, step: 3 }
    expect(await projects.guardRun(id, second, 'step')).toBe(true)
    expect(changes.slice(before)).toHaveLength(1)
    const stopped = projects.readProject(id)
    expect(stopped?.runs).toMatchObject([{ id: run.id, status: 'limit_stopped', reason: 'step-limit', steps: 1, step: 3, checkpoint }])
    expect(stopped?.tasks.find(item => item.id === task.id)?.status).toBe('failed')
    expect(stopped?.audit.slice(-2)).toMatchObject([
      { action: 'run.ended', reason: 'step-limit' }, { action: 'task.state_changed', reason: 'step-limit' },
    ])
    expect(await projects.guardRun(id, second, 'tool')).toBe(true)
    await projects.finishTurn(id, { ...command, ...second }, 'project-limit')
    expect(projects.readProject(id)).toEqual(stopped)
  })

  it.each(['step', 'tool'] as const)('uses the injected clock at the %s duration boundary', async (boundary) => {
    let now = 1_000
    const { projects, workspace, primary } = await open('duration-limit', {
      config: { maxRunDurationMs: 500 }, now: () => now,
    })
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = await projects.createTask(id, {
      goalId: projects.listTasks(id)[0]!.goalId, title: 'Read', acceptance: ['Read'], limits: { durationMs: 10 },
    }, command)
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    const position = { sessionId: primary, turn: 3, step: 1 }
    await projects.startRun(id, task.id, { executor: primary }, { ...command, ...position })
    now += 10
    expect(await projects.guardRun(id, { ...position, step: 2 }, boundary)).toBe(false)
    now += 1
    expect(await projects.guardRun(id, { ...position, step: 3 }, boundary)).toBe(true)
    expect(projects.readProject(id)?.runs[0]).toMatchObject({
      status: 'limit_stopped', reason: 'duration-limit', startedAt: 1_000, endedAt: 1_011, steps: boundary === 'step' ? 1 : 0,
    })
  })

  it('persists a deadline reached during a model request without admitting another step', async () => {
    let now = 1000
    const storage = await open('in-flight-limit', { config: { maxRunDurationMs: 500 }, now: () => now })
    const { workspace: { id }, projects, primary } = storage
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const position = { sessionId: primary, turn: 3, step: 1 }
    await projects.startRun(id, task.id, { executor: primary }, { ...command, ...position })
    const admission = { ...position, step: 2 }
    expect(await projects.guardRun(id, admission, 'step')).toBe(false)
    now += 500
    expect(await projects.guardRun(id, admission, 'model')).toBe(true)
    await projects.finishTurn(id, { ...command, ...position }, 'project-limit')
    expect(projects.readProject(id)?.runs[0]).toMatchObject({
      status: 'limit_stopped', reason: 'duration-limit', startedAt: 1000, endedAt: 1500, steps: 1,
    })
  })

  it('continues the saved step count when a paused Run resumes after reopening storage', async () => {
    const config = { maxStepsPerRun: 2, maxRetriesPerTask: 1 }
    const first = await open('step-limit-reopen', { config })
    const id = first.workspace.id
    await first.projects.plan(id, draft, 10, command)
    const task = first.projects.listTasks(id)[0]!
    const position = { sessionId: first.primary, turn: 2, step: 1 }
    const initial = await first.projects.startRun(id, task.id, { executor: first.primary }, { ...command, ...position })
    await first.projects.guardRun(id, { ...position, step: 2 }, 'step')
    await first.projects.finishTurn(id, { ...command, ...position }, 'completed')
    await first.ctx.fiber.dispose()
    const reloaded = await harness({ pool: first.pool, config })
    onTestFinished(() => reloaded.ctx.fiber.dispose())
    const { projects } = reloaded.registry
    expect(projects.readProject(id)?.runs[0]).toMatchObject({ status: 'paused', steps: 1 })
    const next = { ...position, turn: 3 }
    expect(await projects.startRun(id, task.id, { executor: first.primary }, { ...command, ...next })).toMatchObject({
      id: initial.id, status: 'running', steps: 1,
    })
    expect(await projects.guardRun(id, { ...next, step: 2 }, 'step')).toBe(false)
    expect(await projects.guardRun(id, { ...next, step: 3 }, 'step')).toBe(true)
    expect(projects.readProject(id)?.runs[0]).toMatchObject({ status: 'limit_stopped', steps: 2 })
  })

  it('enforces task attempt overrides and retains exhausted tasks in recovery', async () => {
    const { projects, workspace, primary } = await open('attempt-limit', { config: { maxRetriesPerTask: 1 } })
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = await projects.createTask(id, {
      goalId: projects.listTasks(id)[0]!.goalId, title: 'Inspect', acceptance: ['Read'], limits: { attempts: 2 },
    }, command)
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    const first = await projects.startRun(id, task.id, { executor: primary }, command)
    await projects.endRun(id, first.id, 'failed', command)
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    const second = await projects.startRun(id, task.id, { executor: primary }, command)
    await projects.endRun(id, second.id, 'failed', command)
    await expect(projects.transitionTask(id, task.id, { to: 'ready' }, command)).rejects.toMatchObject({
      code: 'PROJECT_COMMAND_REJECTED', reason: 'retry-limit-reached',
    })
    await expect(projects.startRun(id, task.id, { executor: primary }, command)).rejects.toMatchObject({
      code: 'PROJECT_COMMAND_REJECTED', reason: 'retry-limit-reached',
    })
    expect(projects.recoverySummary(id)).toMatchObject({ next: 'inspect-attempt-limit', run: { id: second.id } })
    expect(projects.readProject(id)?.runs).toHaveLength(2)
  })

  it('ends an uncertain Worker run atomically and leaves the task blocked', async () => {
    const { projects, workspace, primary } = await open('worker-unknown-result')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const worker = { ...command, sessionId: primary, actor: 'host' as const }
    const run = await projects.startRun(id, task.id, { executor: primary }, worker)
    await expect(projects.endRunBlocked(id, run.id, worker, 'Test receipt missing')).resolves.toMatchObject({
      id: run.id, status: 'failed',
    })
    expect(projects.readProject(id)?.tasks.find(item => item.id === task.id)).toMatchObject({
      status: 'blocked', missing: ['Test receipt missing'],
    })
  })

  it.each(['write', 'shell'])('requires a current code review after %s and isolates reviewer attempts', async (tool) => {
    const { projects, workspace, primary } = await open('review-protects-verification-' + tool)
    const id = workspace.id
    const source = { ...command, sessionId: primary, actor: primary, turn: 1, step: 1 }
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const run = await projects.startRun(id, task.id, { executor: primary, startSeq: 11 }, source)
    await projects.begin(id, { id: 'op', tool, argsHash: 'a', ...(tool === 'write' ? { target: 'code.ts' } : {}), callId: 'write1', runId: run.id }, primary)
    await projects.dispatchOperation(id, 'op')
    await projects.recordToolResult(id, source, { callId: 'write1', seq: 12 }, 'committed')
    await expect(projects.verify(id, 1, 0, { ...receipt, callSeq: 13, seq: 14 }, source))
      .rejects.toMatchObject({ reason: 'current-code-review-required' })
    expect(projects.listTasks(id)[0]?.status).toBe('running')
    const child = SessionId('pcs-review-fixture')
    const reviewer = await projects.startReviewRun(id, run.id, child, 'reviewer', 'correctness', 'a'.repeat(64))
    expect(projects.listTasks(id)[0]?.runId).toBe(run.id)
    await expect(projects.begin(id, { id: 'child-write', tool: 'write', argsHash: 'a', runId: reviewer.id }, child))
      .rejects.toMatchObject({ reason: 'read-only-review' })
    await projects.finishReviewRun(id, reviewer.id, 'succeeded', 1)
    expect(projects.listTasks(id)[0]?.status).toBe('running')
    expect(projects.readProject(id)?.runs).toMatchObject([{ status: 'running' }, { status: 'succeeded', steps: 1 }])
  })

  it('persists an idempotent Standard code review round in the project domain', async () => {
    const { projects, workspace, primary, registry } = await open('standard-code-review')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const author = { ...command, sessionId: primary, actor: primary, turn: 1, step: 1 }
    const host = { ...author, actor: 'host' }
    const baseCommit = 'f'.repeat(40)
    const run = await projects.startRun(id, task.id, { executor: primary, reviewBase: baseCommit, startSeq: 11 }, author)
    const write = async (seq: number) => {
      const op = 'op-' + String(seq)
      await projects.begin(id, { id: op, tool: 'write', argsHash: 'a', target: 'code.ts', callId: op, runId: run.id }, primary)
      await projects.dispatchOperation(id, op)
      await projects.recordToolResult(id, author, { callId: op, seq }, 'committed')
    }
    await write(12)
    const diffHash = 'a'.repeat(64)
    const reviewers = []
    for (const lens of ['correctness', 'boundaries', 'concurrency/resources', 'input validation', 'compatibility/tests']) {
      const child = SessionId('pcs-review-' + lens)
      const reviewer = await projects.startReviewRun(id, run.id, child, 'reviewer', lens, diffHash)
      reviewers.push({ id: child, role: 'reviewer' as const, lens, runId: reviewer.id })
      await projects.finishReviewRun(id, reviewer.id, 'succeeded', 1)
    }
    const input = {
      taskId: task.id, runId: run.id, baseCommit, diffHash, round: 1, reviewLevel: 'standard' as const,
      state: 'reported' as const, verdict: 'pass' as const, rulesVersion: 'review-rules-v1', files: ['code.ts'],
      scopeHash: projects.reviewScope(id, task.id)!.scopeHash, digests: [{ path: 'code.ts', sha256: 'a'.repeat(64) }],
      inspected: ['code.ts'], reviewers, candidates: [], findings: [],
      elapsedMs: 12, usage: { calls: reviewers.length, inputTokens: 40, outputTokens: 20 },
    }
    await expect(projects.recordCodeReview(id, input, author)).rejects.toMatchObject({ reason: 'review-binding-required' })
    await expect(projects.recordCodeReview(id, { ...input, reviewers: [] }, host)).rejects.toMatchObject({ reason: 'invalid-review' })
    const mutable = projects.reviewScope(id, task.id)!
    mutable.writes[0]!.target = 'outside.ts'
    expect(projects.reviewScope(id, task.id)?.writes[0]?.target).toBe('code.ts')
    for (const invalid of [{ inspected: undefined }, { inspected: [] }, { reviewers: reviewers.slice(0, 4) },
      { inspected: ['other.ts'] }, { digests: [{ path: 'unrelated.ts', sha256: diffHash }] }]) {
      await expect(projects.recordCodeReview(id, { ...input, ...invalid }, host)).rejects.toMatchObject({ reason: 'invalid-review' })
    }
    const first = await projects.recordCodeReview(id, input, host)
    const second = await projects.recordCodeReview(id, input, host)
    await write(16)
    await expect(projects.verify(id, 1, 0, { ...receipt, callSeq: 13 }, author, undefined, first.id))
      .rejects.toMatchObject({ reason: 'inspect-after-latest-write' })
    await expect(projects.verify(id, 1, 0, { ...receipt, seq: 18, callSeq: 17 }, author, undefined, first.id))
      .rejects.toMatchObject({ reason: 'current-code-review-required' })
    expect(second.id).toBe(first.id)
    expect(projects.listCodeReviews(id, task.id, { baseCommit, diffHash })).toEqual([first])
    expect(projects.listCodeReviews(id, task.id, { baseCommit: 'b'.repeat(40) })).toEqual([])
    expect(projects.listCodeReviews(id, undefined, { diffHash: 'b'.repeat(64) })).toEqual([])
    const archive = projects.exportProject(id)!
    const target = await registry.create(await makeDir('review-import'))
    await expect(projects.importProject(target.id, { ...archive, reviews: [{ ...first, projectId: target.id }] }))
      .rejects.toMatchObject({ reason: 'invalid-reference' })
    const copy = await projects.importProject(target.id, archive)
    expect(copy.reviews[0]?.projectId).toBe(target.id)
    expect(copy.operations).toEqual([])
    expect(copy.sessionId).not.toBe(primary)
    expect(projects.listCodeReviews(id, task.id)).toMatchObject([{ id: first.id, verdict: 'pass', reviewLevel: 'standard' }])
  })

  it.each(['step-limit', 'duration-limit'])('retains the incomplete review when the author reaches %s', async (reason) => {
    let now = 100
    const { projects, workspace: { id }, primary } = await open('review-' + reason,
      { config: { maxStepsPerRun: 1, maxRunDurationMs: 100 }, now: () => now })
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const host = { ...command, actor: 'host', sessionId: primary, turn: 1, step: 1 }
    const baseCommit = 'f'.repeat(40)
    const run = await projects.startRun(id, task.id, { executor: primary, reviewBase: baseCommit }, host)
    await projects.begin(id, { id: 'write', callId: 'write', tool: 'write', argsHash: 'a', target: 'code.ts', runId: run.id }, primary)
    await projects.dispatchOperation(id, 'write')
    await projects.recordToolResult(id, host, { callId: 'write', seq: 12 }, 'committed')
    const diffHash = 'a'.repeat(64)
    const child = SessionId('pcs-review-cap')
    const attempt = await projects.startReviewRun(id, run.id, child, 'reviewer', 'correctness', diffHash)
    if (reason === 'duration-limit') now += 100
    await projects.finishReviewRun(id, attempt.id, 'failed', 0)
    await projects.recordCodeReview(id, {
      taskId: task.id, runId: run.id, baseCommit, diffHash, round: 1, reviewLevel: 'standard',
      state: 'uncertain', verdict: 'uncertain', rulesVersion: 'rules', files: ['code.ts'], elapsedMs: now - 100,
      scopeHash: projects.reviewScope(id, task.id)!.scopeHash, inspected: ['code.ts'],
      reviewers: [{ id: child, role: 'reviewer', lens: 'correctness', runId: attempt.id }], candidates: [],
      findings: [{ id: 'a', severity: 'major', origin: 'introduced', confidence: 'low', file: 'code.ts', line: 1,
        title: 'Incomplete', evidence: 'No result', impact: 'No decision', suggestion: 'Inspect', lens: 'correctness',
        verification: 'uncertain', status: 'open' }], usage: { calls: 0, inputTokens: 0, outputTokens: 0 },
    }, host)
    const saved = projects.readProject(id)!
    expect(saved.runs[0]).toMatchObject({ status: 'limit_stopped', reason })
    expect(saved.tasks[0]?.status).toBe('failed')
    expect(saved.reviews[0]?.verdict).toBe('uncertain')
    expect(saved.operations[0]?.state).toBe('committed')
  })

  it('drains review children on author interruption and preserves the baseline and retry limit', async () => {
    const first = await open('review-interrupted', { config: { maxRetriesPerTask: 2, maxStepsPerRun: 2 } })
    const { primary, projects, workspace: { id } } = first
    const source = { ...command, actor: primary, sessionId: primary, turn: 1, step: 1 }
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const run = await projects.startRun(id, task.id, { executor: primary, reviewBase: 'b'.repeat(40) }, source)
    await projects.begin(id, { id: 'write', runId: run.id, tool: 'edit', target: 'original.ts', argsHash: 'v1', callId: 'c' }, primary)
    await projects.dispatchOperation(id, 'write')
    await projects.recordToolResult(id, source, { callId: 'c', seq: 12 }, 'committed')
    const start = (n: number) => projects.startReviewRun(id, run.id, SessionId('pcs-review-' + String(n)), 'reviewer', 'logic', 'a'.repeat(64))
    const child = await start(1)
    await start(2)
    await expect(start(3)).rejects.toMatchObject({ reason: 'review-limit' })
    await expect(projects.endRun(id, child.id, 'cancelled', source)).rejects.toMatchObject({ reason: 'read-only-review' })
    await expect(projects.transitionTask(id, task.id, { to: 'cancelled' }, { ...source, sessionId: child.sessionId! }))
      .rejects.toMatchObject({ reason: 'read-only-review' })
    await first.ctx.fiber.dispose()
    const reopened = await harness({ pool: first.pool, config: { maxRetriesPerTask: 2 } })
    onTestFinished(() => reopened.ctx.fiber.dispose())
    const saved = reopened.registry.projects
    await saved.interruptRuns(id, primary)
    await saved.interruptRuns(id, primary)
    expect(saved.readProject(id)?.runs.map(item => item.status)).toEqual(['failed', 'cancelled', 'cancelled'])
    await saved.transitionTask(id, task.id, { to: 'ready' }, command)
    const retry = await saved.startRun(id, task.id, { executor: primary, reviewBase: 'a'.repeat(40) }, source)
    expect(retry.reviewBase).toBe('b'.repeat(40))
    expect(saved.readProject(id)?.operations).toHaveLength(1)
  })

  it('ranks duplicate findings and blocks only confirmed introduced important defects', () => {
    const findings = rankCodeReviewFindings([
      { id: 'b', severity: 'minor', origin: 'introduced', confidence: 'medium', file: 'src/a.ts', line: 4,
        title: 'Unchecked result', evidence: 'second lens', impact: 'may hide failure', suggestion: 'check it', lens: 'safety', verification: 'confirmed', status: 'open' },
      { id: 'a', severity: 'major', origin: 'introduced', confidence: 'high', file: 'src/a.ts', line: 4,
        title: 'Unchecked result', evidence: 'first lens', impact: 'may hide failure', suggestion: 'check it', lens: 'correctness', verification: 'confirmed', status: 'open' },
      { id: 'c', severity: 'blocker', origin: 'pre-existing', confidence: 'high', file: 'src/b.ts', line: 2,
        title: 'Old defect', evidence: 'baseline', impact: 'existing', suggestion: 'track separately', lens: 'security', verification: 'confirmed', status: 'open' },
    ])
    expect(findings).toHaveLength(2)
    expect(rankCodeReviewFindings([...findings, { ...findings[1]!, id: 'other', title: 'Missing timeout' }])).toHaveLength(3)
    const repeated = rankCodeReviewFindings([
      { ...findings[1]!, title: 'Subtracts instead of summing', cause: 'return a - b' },
      { ...findings[1]!, title: 'Incorrect addition', cause: 'a - b' },
      { ...findings[1]!, title: 'Missing timeout', cause: 'fetch()' },
    ])
    expect(repeated).toHaveLength(2)
    expect(findings[0]).toMatchObject({ severity: 'blocker', file: 'src/b.ts' })
    expect(findings[1]).toMatchObject({ severity: 'major', file: 'src/a.ts' })
    expect(codeReviewVerdict(findings)).toBe('needs-fix')
    expect(codeReviewVerdict(findings.map(item => ({ ...item, origin: 'pre-existing' as const })))).toBe('pass')
  })

  it('rejects starting a ready task with a lowered attempt limit after restart', async () => {
    const first = await open('ready-after-cap-change', { config: { maxRetriesPerTask: 2 } })
    const id = first.workspace.id
    await first.projects.plan(id, draft, 10, command)
    const task = first.projects.listTasks(id)[0]!
    const run = await first.projects.startRun(id, task.id, { executor: first.primary }, command)
    await first.projects.endRun(id, run.id, 'failed', command)
    await first.projects.transitionTask(id, task.id, { to: 'ready' }, command)
    await first.ctx.fiber.dispose()
    const reloaded = await harness({ pool: first.pool, config: { maxRetriesPerTask: 1 } })
    onTestFinished(() => reloaded.ctx.fiber.dispose())
    await expect(reloaded.registry.projects.startRun(id, task.id, { executor: first.primary }, command))
      .rejects.toMatchObject({ reason: 'retry-limit-reached', from: 'ready', to: 'running' })
    expect(reloaded.registry.projects.readProject(id)?.runs).toHaveLength(1)
  })

  it.each([
    ['completed', 'paused', 'waiting_input'],
    ['user', 'cancelled', 'cancelled'],
    ['disposed', 'running', 'running'],
    ['error', 'failed', 'failed'],
    ['interrupted', 'failed', 'failed'],
  ] as const)('settles an anchored run for %s without touching another turn', async (reason, runStatus, taskStatus) => {
    const { projects, workspace, primary } = await open('turn-settlement')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]
    if (task === undefined) throw new Error('expected a ready task')
    const anchor = { ...command, sessionId: primary, turn: 7, step: 2 }
    const run = await projects.startRun(id, task.id, { executor: primary }, anchor)
    await projects.finishTurn(id, { ...anchor, turn: 6 }, 'completed')
    expect(projects.readProject(id)?.runs[0]?.status).toBe('running')
    await projects.finishTurn(id, anchor, reason)
    expect(projects.readProject(id)?.runs[0]).toMatchObject({ id: run.id, status: runStatus, sessionId: primary, turn: 7, step: 2 })
    expect(projects.listTasks(id)[0]?.status).toBe(taskStatus)
    if (reason === 'completed') {
      await expect(projects.startRun(id, task.id, { executor: primary }, { ...anchor, turn: 8, step: 0 }))
        .resolves.toMatchObject({ id: run.id, status: 'running', turn: 8 })
    }
    if (reason === 'disposed') {
      await projects.interruptRuns(id, primary)
      expect(projects.readProject(id)?.runs[0]).toMatchObject({ status: 'failed', reason: 'interrupted' })
    }
  })


  it('separates dispatch from durable tool receipts and retains unchanged checkpoints', async () => {
    const { projects, workspace, primary, changes } = await open('run-ledger-checkpoint')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]
    if (task === undefined) throw new Error('expected a ready task')
    const source = { ...command, sessionId: primary, turn: 3, step: 1 }
    const run = await projects.startRun(id, task.id, { executor: primary }, source)
    await projects.begin(id, { id: 'operation', tool: 'write', argsHash: 'args', callId: 'call', runId: run.id })
    expect(projects.pending(id)).toMatchObject([{ id: 'operation', state: 'pending' }])
    await projects.dispatchOperation(id, 'operation')
    expect(projects.pending(id)).toMatchObject([{ id: 'operation', state: 'executing' }])
    const beforeCheckpoint = changes.filter(change => change.domain === 'project').length
    await projects.checkpoint(id, source)
    const checkpoint = projects.readProject(id)?.runs[0]?.checkpoint
    expect(checkpoint).toMatchObject({
      runId: run.id, taskId: task.id, planRevision: 1, turn: 3, step: 1, outstanding: ['operation'], artifacts: [],
    })
    await projects.checkpoint(id, source)
    expect(projects.readProject(id)?.runs[0]?.checkpoint).toEqual(checkpoint)
    expect(changes.filter(change => change.domain === 'project')).toHaveLength(beforeCheckpoint + 1)
    await projects.recordToolResult(id, source, { callId: 'call', seq: 19 }, 'committed')
    expect(projects.pending(id)).toEqual([])
    expect(projects.readProject(id)?.operations[0]).toMatchObject({ state: 'committed', resultRef: { callId: 'call', seq: 19 } })
    expect(projects.readProject(id)?.runs[0]?.checkpoint).toMatchObject({ lastTool: { callId: 'call', seq: 19 }, outstanding: [] })
    await projects.begin(id, { id: 'never-dispatched', tool: 'write', argsHash: 'args', callId: 'cancelled', runId: run.id })
    await projects.recordToolResult(id, source, { callId: 'cancelled', seq: 21 }, 'unknown')
    expect(projects.pending(id)).toEqual([])
    expect(projects.readProject(id)?.operations.at(-1)).toMatchObject({ state: 'failed', reason: 'not-dispatched' })
  })

  it.each(['failed', 'unknown'] as const)('distinguishes returned file failures from an uncertain result (%s)', async (outcome) => {
    const { projects, workspace, primary } = await open('disk-' + outcome)
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const source = { ...command, sessionId: primary, turn: 3, step: 1 }
    const run = await projects.startRun(id, task.id, { executor: primary }, source)
    await projects.begin(id, { id: 'saving', tool: 'write', argsHash: 'args', callId: 'save', runId: run.id, turn: 3, step: 1 })
    await projects.dispatchOperation(id, 'saving')
    await projects.recordToolResult(id, source, { callId: 'save', seq: 19 }, outcome)
    await projects.finishTurn(id, source, 'completed')
    expect(projects.readProject(id)?.runs).toMatchObject([
      { status: 'failed', reason: outcome === 'failed' ? 'file-write-failed' : 'tool-error' },
    ])
    expect(projects.pending(id)).toHaveLength(outcome === 'unknown' ? 1 : 0)
    expect(projects.listTasks(id)[0]?.status).toBe('failed')
  })

  it('fails an unfinished run when its last effect reports an error', async () => {
    const { projects, workspace, primary } = await open('effect-error-settlement')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]
    if (task === undefined) throw new Error('expected a ready task')
    const source = { ...command, sessionId: primary, turn: 3, step: 1 }
    const run = await projects.startRun(id, task.id, { executor: primary }, source)
    await projects.begin(id, { id: 'effect', tool: 'write', argsHash: 'args', callId: 'call', runId: run.id, turn: 3, step: 1 })
    await projects.dispatchOperation(id, 'effect')
    await projects.recordToolResult(id, source, { callId: 'call', seq: 19 }, 'committed', { exitCode: 5 }, true)
    expect(projects.readProject(id)?.operations[0]).toMatchObject({ state: 'committed', commandFailed: true })
    await projects.begin(id, { id: 'job-list', tool: 'job_list', argsHash: 'args', callId: 'jobs', runId: run.id, turn: 3, step: 2 })
    await projects.dispatchOperation(id, 'job-list')
    await projects.recordToolResult(id, { ...source, step: 2 }, { callId: 'jobs', seq: 21 }, 'committed', [])
    await projects.finishTurn(id, source, 'completed')
    expect(projects.readProject(id)?.runs).toMatchObject([{ status: 'failed', reason: 'tool-error' }])
    expect(projects.listTasks(id)[0]?.status).toBe('failed')
  })

  it('clears interrupted recovery once a retry makes the task ready', async () => {
    const { projects, workspace, primary } = await open('recovery-retried-task')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const run = await projects.startRun(id, task.id, { executor: primary }, command)
    await projects.interruptRuns(id, primary)
    expect(projects.recoverySummary(id)).toMatchObject({ run: { id: run.id }, next: 'retry-task-after-inspection' })
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    expect(projects.listTasks(id)[0]).toMatchObject({ runId: run.id, status: 'ready' })
    expect(projects.recoverySummary(id)).toBeUndefined()
  })

  it('ignores superseded plan attempts and keeps failure recovery for the current plan', async () => {
    const { projects, workspace, primary } = await open('recovery-superseded-plan')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const old = projects.listTasks(id)[0]!
    const oldRun = await projects.startRun(id, old.id, { executor: primary }, command)
    await projects.interruptRuns(id, primary)
    await projects.plan(id, draft, 20, command)
    expect(projects.readProject(id)?.runs).toMatchObject([{ id: oldRun.id, status: 'failed' }])
    expect(projects.recoverySummary(id)).toBeUndefined()
    const next = projects.listTasks(id).find(task => task.plan?.revision === 2 && task.status === 'ready')!
    const run = await projects.startRun(id, next.id, { executor: primary }, command)
    await projects.endRun(id, run.id, 'timed_out', command)
    expect(projects.recoverySummary(id)).toMatchObject({
      run: { id: run.id, taskId: next.id, status: 'timed_out' }, next: 'retry-task-after-inspection',
    })
  })

  it('finds the most recent resumable task when a newer attempt has completed', async () => {
    const { projects, workspace, primary } = await open('recovery-paused-standalone')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const step = projects.listTasks(id)[0]!
    const standalone = await projects.createTask(id, { goalId: step.goalId, title: 'Confirm audience', acceptance: ['Get name'] }, command)
    await projects.transitionTask(id, standalone.id, { to: 'ready' }, command)
    const anchor = { ...command, sessionId: primary, turn: 3, step: 2 }
    const paused = await projects.startRun(id, standalone.id, { executor: primary }, anchor)
    await projects.finishTurn(id, anchor, 'completed')
    const newer = await projects.startRun(id, step.id, { executor: primary }, command)
    await projects.endRun(id, newer.id, 'succeeded', command, { ...receipt, sessionId: primary })
    expect(projects.recoverySummary(id)).toMatchObject({ run: { id: paused.id, status: 'paused' }, next: 'resume-task' })
  })

  it('lets the owner clear an unknown effect with a recorded approval and retains its finding', async () => {
    const { projects, workspace, primary } = await open('review-unknown-operation')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const run = await projects.startRun(id, task.id, { executor: primary }, command)
    await projects.interruptRuns(id, primary)
    await projects.begin(id, { id: 'opaque', callId: 'opaque-call', tool: 'pwsh', argsHash: 'args' })
    await projects.dispatchOperation(id, 'opaque')
    await projects.reconcileOperation(id, 'opaque', 'unknown', 'effect-not-confirmed')
    expect(projects.recoverySummary(id)).toMatchObject({
      run: { id: run.id }, next: 'inspect-and-review', outstanding: [{ id: 'opaque' }],
    })
    await expect(projects.begin(id, { id: 'another', tool: 'write', argsHash: 'args' })).rejects.toThrow('unresolved project operation')
    const source = { ...command, sessionId: primary, turn: 1, step: 3 }
    await projects.reviewOperation(id, 'opaque', 'Read the destination; no output was found.', 'approval-1', source)
    expect(projects.pending(id)).toEqual([])
    expect(projects.recoverySummary(id)?.next).toBe('retry-task-after-inspection')
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    const recovery = projects.recoverySummary(id)
    expect(recovery).toMatchObject({
      next: 'continue-with-reviewed-evidence', outstanding: [],
      review: { operationId: 'opaque', findings: 'Read the destination; no output was found.', approvalId: 'approval-1' },
    })
    expect(recovery?.run).toBeUndefined()
    expect(projects.readProject(id)?.audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'operation.reviewed', target: 'opaque', actor: 'fixture' }),
    ]))
  })

  it('registers a file version only from an active current run and reuses unchanged bytes', async () => {
    const { registry, projects, workspace, primary } = await open('versioned-file')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]
    if (task === undefined) throw new Error('expected a ready task')
    const source = { ...command, sessionId: primary, turn: 3, step: 1 }
    const file = { path: 'out/result.bin', sha256: 'b'.repeat(64), bytes: 3, seq: 18 }
    await expect(projects.registerFileArtifact(id, file, source)).rejects.toMatchObject({ reason: 'active-run-required' })
    const run = await projects.startRun(id, task.id, { executor: primary }, source)
    const first = await projects.registerFileArtifact(id, file, source)
    await expect(projects.registerFileArtifact(id, { ...file, seq: 19 }, source)).resolves.toEqual(first)
    const second = await projects.registerFileArtifact(id, { ...file, sha256: 'c'.repeat(64), bytes: 4, seq: 20 }, source)
    expect(first).toMatchObject({ version: 1, runId: run.id, bytes: 3, evidence: { seq: 18, sessionId: primary } })
    expect(second).toMatchObject({ version: 2, runId: run.id, bytes: 4, evidence: { seq: 20, sessionId: primary } })
    expect(projects.exportProject(id)?.artifacts).toEqual([first, second])
    await projects.finishTurn(id, source, 'error')
    const retry = { ...source, turn: 4 }
    await projects.transitionTask(id, task.id, { to: 'ready' }, retry)
    const newRun = await projects.startRun(id, task.id, { executor: primary }, retry)
    await expect(projects.registerFileArtifact(id, { ...file, sha256: second.sha256, bytes: 4, seq: 24 }, retry)).resolves.toEqual(second)
    await projects.checkpoint(id, retry)
    expect(projects.readProject(id)?.runs.at(-1)).toMatchObject({
      id: newRun.id, artifactIds: [second.id], checkpoint: { artifacts: [second.id] },
    })
    expect(projects.exportProject(id)?.artifacts).toEqual([first, second])
    const archive = projects.exportProject(id)!
    const copy = await registry.create(await makeDir('versioned-file-copy'))
    const invalid = archive.runs.map(row => row.id === newRun.id
      ? { ...row, checkpoint: { ...row.checkpoint, artifacts: [first.id] } } : row)
    await expect(projects.importProject(copy.id, { ...archive, runs: invalid })).rejects.toMatchObject({ reason: 'invalid-reference' })
    expect(projects.readProject(copy.id)).toBeUndefined()
    await expect(projects.importProject(copy.id, archive)).resolves.toMatchObject({ runs: archive.runs })
  })


  it('removes the project and retains only its deletion audit when a workspace is deleted', async () => {
    const { registry, projects, workspace, primary, pool } = await open('project-deletion')
    await projects.plan(workspace.id, draft, 10)
    await expect(registry.delete(workspace.id)).resolves.toBe(true)
    expect(projects.ownerOf(primary)).toBeUndefined()
    expect(projects.readProject(workspace.id)).toBeUndefined()
    expect(projects.deletionAudit(workspace.id)).toMatchObject({ action: 'project.deleted', target: workspace.id })
    expect(pool.media.get('project')?.tables.get('projects')?.get(workspace.id)).toBeUndefined()
    const recreated = await registry.create(workspace.path)
    expect(recreated.id).not.toBe(workspace.id)
    expect(await projects.reserve(recreated.id, () => Promise.resolve(primary))).not.toBe(primary)
    expect(projects.context(recreated.id).plan).toBeUndefined()
  })

  it('keeps independent forks visible and hides only the removed primary and its subagent family after reload', async () => {
    const { ctx, workspace, registry, projects, primary, setSessions, fiber, pool } = await open('removed-family')
    const child = { ...header('owned', workspace.path), origin: 'subagent', parentSession: primary } as const
    const grandchild = { ...header('nested', workspace.path), origin: 'subagent', parentSession: child.id } as const
    const fork = { ...header('manual', workspace.path), parentSession: primary }
    const separate = { ...header('independent', workspace.path), origin: 'subagent', parentSession: fork.id } as const
    setSessions([grandchild, fork, separate, child, header(primary, workspace.path)])
    await registry.pinSession(primary)
    await registry.archiveSession(child.id)
    const hidden: SessionId[] = []
    ctx.on('session/hidden', (id) => { hidden.push(id) })
    const visible = (id: SessionId) => ctx.bail('session/is-hidden', id) !== true
    await registry.delete(workspace.id)
    expect(hidden).toEqual([primary, child.id, grandchild.id])
    expect(projects.deletionAudit(workspace.id)).not.toHaveProperty('hiddenSessionIds')
    expect(registry.pinnedSessionIds).toEqual([])
    expect(registry.archivedSessionIds).toEqual([])
    const family = [primary, child.id, grandchild.id, fork.id, separate.id]
    expect(family.filter(visible)).toEqual([fork.id, separate.id])
    await fiber.dispose()
    expect(family.filter(visible)).toEqual(family)
    const replacement = await ctx.plugin(WorkspaceRegistry)
    expect(family.filter(visible)).toEqual([fork.id, separate.id])
    expect(ctx.workspaceRegistry.pinnedSessionIds).toEqual([])
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([])
    const receipt = ctx.workspaceRegistry.projects.deletionAudit(workspace.id)
    await replacement.dispose()
    const deletions = pool.media.get('project')?.tables.get('deletions')
    if (deletions === undefined || receipt === undefined) throw new Error('missing removal receipt')
    deletions.set(workspace.id, receipt)
    await ctx.plugin(WorkspaceRegistry)
    expect(family.filter(visible)).toEqual(family)
    expect(ctx.workspaceRegistry.projects.deletionAudit(workspace.id)).toEqual(receipt)
  })

  it('refuses removal before changing state when a subagent still has work', async () => {
    const { ctx, workspace, registry, projects, primary, setSessions, pool } = await open('busy-family')
    const child = { ...header('running', workspace.path), origin: 'subagent', parentSession: primary } as const
    setSessions([header(primary, workspace.path), child])
    const before = storedState(pool)
    const stop = ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      const rest = await next()
      return sessionId === child.id ? [{ kind: 'probe' }, ...rest] : rest
    })
    await expect(registry.delete(workspace.id)).rejects.toMatchObject({
      name: 'WorkspaceActiveSessionError', sessionId: child.id, activity: [{ kind: 'probe' }],
    })
    expect(storedState(pool)).toEqual(before)
    expect(registry.get(workspace.id)).toBe(workspace)
    expect(projects.ownerOf(primary)).toBe(workspace.id)
    expect(projects.deletionAudit(workspace.id)).toBeUndefined()
    stop()
    await expect(registry.delete(workspace.id)).resolves.toBe(true)
  })

  it('finishes a marked workspace deletion after the project table write fails', async () => {
    const pool = new MemoryMediaPool()
    const first = await harness({ pool, backend: selectiveFailureBackend(pool, { deleteAt: 2 }) })
    onTestFinished(() => first.ctx.fiber.dispose())
    const workspace = await first.registry.create(await makeDir('project-deletion-recovery'))
    const id = await first.registry.projects.reserve(workspace.id)
    await first.registry.projects.plan(workspace.id, draft, 10)
    await expect(first.registry.delete(workspace.id)).rejects.toThrow(/pending project cleanup/)
    expect(first.registry.get(workspace.id)).toBeUndefined()
    expect(first.registry.projects.ownerOf(id)).toBeUndefined()
    expect(storedState(pool).pendingMutation).toMatchObject({ operation: 'delete', workspaceId: workspace.id })
    await first.ctx.fiber.dispose()

    const second = await harness({ pool })
    onTestFinished(() => second.ctx.fiber.dispose())
    expect(second.registry.projects.readProject(workspace.id)).toBeUndefined()
    expect(second.registry.projects.deletionAudit(workspace.id)).toMatchObject({ target: workspace.id })
    const replacement = await second.registry.create(workspace.path)
    expect(await second.registry.projects.reserve(replacement.id, () => Promise.resolve(id))).not.toBe(id)
    expect(pool.media.get('project')?.tables.get('projects')?.get(workspace.id)).toBeUndefined()
    expect(storedState(pool).pendingMutation).toBeUndefined()
  })

  it('keeps v1 records readable without writing task fields into the Session header', async () => {
    const pool = new MemoryMediaPool()
    const path = await makeDir('project-v1')
    const workspaceId = WorkspaceId('legacy-workspace')
    const headerFixture = {
      version: 4, id: SessionId('legacy-session'), createdAt: 1_794_220_800_000, isSeeded: false, cwd: path,
    } satisfies SessionHeader
    expect(SESSION_FORMAT_VERSION).toBe(4)
    expectTypeOf<keyof SessionHeader>().toEqualTypeOf<
      'version' | 'id' | 'createdAt' | 'cwd' | 'parentSession' | 'isSeeded' | 'origin' | 'delegationDepth' | 'agentPreset'
    >()
    pool.versions.set('project', 1)
    pool.media.set('project', { global: null, tables: new Map([['projects', new Map([[workspaceId, {
      sessionId: headerFixture.id, createdAt: headerFixture.createdAt,
      plans: [{ ...draft, revision: 1, fromSeq: 10 }], decisions: [],
      operations: [{ id: 'legacy-uncertain', tool: 'edit', argsHash: 'fixture-hash', state: 'pending' }],
    }]])]]) })
    pool.versions.set('workspace', DOMAIN_VERSION)
    pool.media.set('workspace', storedPool([[workspaceId, record(path, [headerFixture.id])]], {
      initialized: true, workspaceIds: [workspaceId],
    }).media.get('workspace')!)
    const host = await harness({ pool, sessions: [headerFixture] })
    onTestFinished(() => host.ctx.fiber.dispose())
    expect(await host.registry.projects.reserve(workspaceId)).toBe(headerFixture.id)
    expect(host.registry.projects.context(workspaceId).plan).toMatchObject(draft)
    expect(host.registry.projects.readProject(workspaceId)).toMatchObject({
      goals: [], tasks: [], runs: [], artifacts: [], audit: [],
      operations: [{ id: 'legacy-uncertain', state: 'pending' }],
    })
  })

  it('rejects missing acceptance, incomplete dependencies, and a dependency cycle without changing tasks', async () => {
    const { projects, workspace } = await open('task-guards')
    const id = workspace.id
    const goal = await projects.createGoal(id, { description: 'Ship the notes' }, command)
    const first = await projects.createTask(id, { goalId: goal.id, title: 'Write', acceptance: ['File exists'] }, command)
    const second = await projects.createTask(id, { goalId: goal.id, title: 'Check', acceptance: ['File is readable'], blockedBy: [first.id] }, command)
    const missing = await projects.createTask(id, { goalId: goal.id, title: 'Pack', acceptance: [] }, command)
    await expect(projects.transitionTask(id, missing.id, { to: 'ready' }, command))
      .rejects.toMatchObject({ from: 'backlog', to: 'ready', reason: 'missing-acceptance' })
    await expect(projects.transitionTask(id, second.id, { to: 'ready' }, command))
      .rejects.toMatchObject({ from: 'backlog', to: 'ready', reason: 'dependencies-incomplete' })
    await expect(projects.transitionTask(id, first.id, { to: 'ready', blockedBy: [second.id] }, command))
      .rejects.toMatchObject({ from: 'backlog', to: 'ready', reason: 'dependency-cycle' })
    expect(projects.listTasks(id)).toEqual([first, second, missing])
    expect(projects.readProject(id)?.audit.slice(-3)).toMatchObject([
      { ...command, action: 'task.rejected', reason: 'missing-acceptance' },
      { ...command, action: 'task.rejected', reason: 'dependencies-incomplete' },
      { ...command, action: 'task.rejected', reason: 'dependency-cycle' },
    ])
  })

  it('starts one active run per task even when concurrent start commands arrive', async () => {
    const { projects, workspace } = await open('project-concurrent-run')
    const id = workspace.id
    const goal = await projects.createGoal(id, { description: 'Ship the notes' }, command)
    const task = await projects.createTask(id, { goalId: goal.id, title: 'Write', acceptance: ['File exists'] }, command)
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    const [start, duplicate] = await Promise.allSettled([
      projects.startRun(id, task.id, { executor: 'fixture' }, command),
      projects.startRun(id, task.id, { executor: 'fixture' }, { ...command, commandId: 'duplicate' }),
    ])
    if (start.status !== 'fulfilled') throw start.reason
    expect(duplicate).toMatchObject({ status: 'rejected', reason: { from: 'running', to: 'running', reason: 'active-run' } })
    await projects.endRun(id, start.value.id, 'failed', command)
    expect(projects.listTasks(id)[0]?.status).toBe('failed')
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    expect((await projects.startRun(id, task.id, { executor: 'fixture' }, command)).id).not.toBe(start.value.id)
  })

  it.each([
    ['backlog', 'ready', true],
    ['backlog', 'assigned', false],
    ['backlog', 'done', false],
    ['backlog', 'blocked', true],
    ['backlog', 'cancelled', true],
    ['ready', 'assigned', true],
    ['ready', 'verifying', false],
    ['ready', 'failed', false],
    ['ready', 'blocked', true],
    ['ready', 'cancelled', true],
    ['assigned', 'waiting_input', false],
    ['running', 'waiting_input', true],
    ['running', 'ready', false],
    ['running', 'blocked', true],
    ['running', 'cancelled', true],
    ['waiting_input', 'running', true],
    ['waiting_input', 'done', false],
    ['blocked', 'ready', true],
    ['blocked', 'assigned', false],
    ['cancelled', 'ready', false],
  ] as const)('handles the %s to %s task command (allowed: %s)', async (from, to, allowed) => {
    const { projects, workspace } = await open('task-transition')
    const id = workspace.id
    const goal = await projects.createGoal(id, { description: 'Ship the notes' }, command)
    const task = await projects.createTask(id, {
      goalId: goal.id, title: 'Inspect', acceptance: ['Inspect the file'], role: 'reviewer', limits: { steps: 5 },
    }, command)
    const move = (state: typeof from | typeof to) => projects.transitionTask(id, task.id, {
      to: state, ...((state === 'blocked' || state === 'waiting_input') ? { missing: ['Source file'] } : {}),
    }, command)
    if (from === 'blocked' || from === 'cancelled') await move(from)
    if (from === 'assigned' || from === 'running' || from === 'waiting_input' || from === 'ready') {
      await move('ready')
      if (from === 'assigned') await move('assigned')
      if (from === 'running' || from === 'waiting_input') {
        await projects.startRun(id, task.id, { executor: 'fixture' }, command)
        if (from === 'waiting_input') await move(from)
      }
    }
    if (allowed) {
      await expect(move(to)).resolves.toMatchObject({ status: to })
    } else {
      await expect(move(to)).rejects.toMatchObject({ from, to })
      expect(projects.listTasks(id)[0]?.status).toBe(from)
    }
    expect(projects.readProject(id)?.audit.findLast(item => item.action.startsWith('task.'))).toMatchObject({
      ...command, from, to, action: allowed ? 'task.state_changed' : 'task.rejected',
    })
  })

  it('retains a queued run across a restart and enforces its active and terminal edges', async () => {
    const first = await open('run-edges')
    const { workspace, projects } = first
    const id = workspace.id
    const goal = await projects.createGoal(id, { description: 'Ship the notes' }, command)
    const task = await projects.createTask(id, {
      goalId: goal.id, title: 'Inspect', acceptance: ['Inspect the file'], role: 'reviewer', limits: { steps: 5 },
    }, command)
    await projects.transitionTask(id, task.id, { to: 'ready' }, command)
    await projects.transitionTask(id, task.id, { to: 'assigned' }, command)
    const run = await projects.startRun(id, task.id, { executor: 'fixture', initial: 'queued' }, command)
    await first.ctx.fiber.dispose()
    const second = await harness({ pool: first.pool })
    onTestFinished(() => second.ctx.fiber.dispose())
    const restored = second.registry.projects
    expect(restored.readProject(id)?.runs).toEqual([run])
    await expect(restored.transitionRun(id, run.id, 'running', command))
      .rejects.toMatchObject({ from: 'queued', to: 'running', reason: 'invalid-transition' })
    await expect(restored.transitionRun(id, run.id, 'provisioning', command)).resolves.toMatchObject({ status: 'provisioning' })
    await expect(restored.transitionRun(id, run.id, 'running', command)).resolves.toMatchObject({ status: 'running' })
    await expect(restored.transitionRun(id, run.id, 'paused', command)).resolves.toMatchObject({ status: 'paused' })
    await expect(restored.startRun(id, task.id, { executor: 'fixture' }, command))
      .rejects.toMatchObject({ reason: 'active-run' })
    await expect(restored.transitionRun(id, run.id, 'running', command)).resolves.toMatchObject({ status: 'running' })
    await expect(restored.endRun(id, run.id, 'succeeded', command)).rejects.toMatchObject({ reason: 'verification-required' })
    expect(restored.readProject(id)?.runs[0]?.status).toBe('running')
    const verified = await restored.endRun(id, run.id, 'succeeded', command, { ...receipt, sessionId: first.primary })
    expect(verified.status).toBe('succeeded')
    expect(verified.endedAt).toEqual(expect.any(Number))
    expect(restored.listTasks(id)[0]?.status).toBe('verifying')
    await expect(restored.endRun(id, run.id, 'cancelled', command))
      .rejects.toMatchObject({ from: 'succeeded', to: 'cancelled', reason: 'invalid-transition' })
    await expect(restored.transitionTask(id, task.id, { to: 'done' }, command)).resolves.toMatchObject({ status: 'done' })
  })


  it('keeps replies, read cursors and mentions across reopen without mutating delivery or replaying an invitation', async () => {
    const first = await open('room-notices')
    const { projects, primary, workspace: { id } } = first
    const owner = { ...command, actor: 'local-owner', sessionId: primary }
    const post = (value: Parameters<typeof projects.recordRoomAction>[2]) => projects.recordRoomAction(id, owner, value, primary)
    await projects.plan(id, draft, 10, command)
    const tasks = projects.listTasks(id)
    await post({ kind: 'invite-member', name: 'writer', role: 'Draft' })
    const invite = projects.roomView(id).invites[0]!
    await expect(post({ kind: 'invite-member', name: 'writer', role: 'Other' })).rejects.toMatchObject({ reason: 'duplicate-invite' })
    const accepted = await Promise.allSettled([1, 2].map(() => post({ kind: 'accept-invite', position: invite.position })))
    expect(accepted.filter(item => item.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: invite }])
    await post({ kind: 'reply-message', seq: 12, excerpt: 'Heading', text: 'Please check', mention: 'writer' })
    await post({ kind: 'read-room', seq: 12 })
    await post({ kind: 'read-room', seq: 11 })
    await post({ kind: 'remove-member', name: 'writer', memberId: SessionId('writer') })
    expect(projects.listTasks(id)).toEqual(tasks)
    expect(projects.readProject(id)?.runs).toEqual([])
    const view = projects.roomView(id)
    expect(view).toMatchObject({ readThrough: 12, invites: [], removed: ['writer'], mentions: [{ member: 'writer', text: 'Please check' }],
      replies: [{ seq: 12, text: 'Please check' }] })
    await first.ctx.fiber.dispose()
    const second = await harness({ pool: first.pool })
    onTestFinished(() => second.ctx.fiber.dispose())
    const restored = second.registry.projects
    expect(restored.roomView(id)).toEqual(view)
    const archive = restored.exportProject(id)
    const copy = await second.registry.create(await makeDir('room-copy'))
    await restored.importProject(copy.id, archive)
    expect(restored.roomView(copy.id)).toMatchObject({ invites: [], readThrough: -1, replies: [], mentions: [], removed: [] })
    const action = { kind: 'resolve-mention' as const, position: view.mentions[0]!.position }
    await restored.recordRoomAction(id, owner, action, primary)
    expect(restored.roomView(id).mentions).toEqual([])
    await expect(restored.recordRoomAction(id, owner, action, primary)).rejects.toMatchObject({ reason: 'room-item-unavailable' })
    expect(restored.roomView(id).replies).toEqual(view.replies)
  })

  it('rejects foreign or malformed collaboration actions and traces denials without granting permissions', async () => {
    const { projects, workspace: { id }, primary } = await open('room-authority')
    const owner = { ...command, actor: 'local-owner', sessionId: primary }
    const action = { kind: 'invite-member' as const, name: 'writer', role: 'Draft' }
    for (const source of [{ ...owner, actor: 'member' }, { ...owner, sessionId: SessionId('other') }]) {
      await expect(projects.recordRoomAction(id, source, action, primary)).rejects.toMatchObject({ reason: 'owner-required' })
    }
    await expect(projects.recordRoomAction(id, owner, { ...action, name: 'lead' }, primary))
      .rejects.toMatchObject({ reason: 'invalid-room-action' })
    await expect(projects.recordRoomAction(id, owner, { kind: 'remove-member', name: 'writer', memberId: primary }, primary))
      .rejects.toMatchObject({ reason: 'room-item-unavailable' })
    expect(projects.roomView(id).invites).toEqual([])
    await projects.recordRoomAction(id, owner, action, primary)
    const position = projects.roomView(id).invites[0]!.position
    await projects.recordRoomAction(id, owner, { kind: 'revoke-invite', position }, primary)
    await expect(projects.recordRoomAction(id, owner, { kind: 'accept-invite', position }, primary))
      .rejects.toMatchObject({ reason: 'room-item-unavailable' })
    expect(projects.roomView(id).invites).toEqual([])
    expect(projects.readProject(id)?.audit.filter(row => row.reason === 'owner-required')).toHaveLength(2)
    expect(projects.teamPermission(id)).toBe('workspace-write')
  })

  it('shares pinned project artifact versions in the room for the owner only', async () => {
    const { registry, projects, workspace: { id }, primary } = await open('room-files')
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const source = { ...command, sessionId: primary, turn: 3, step: 1 }
    await projects.startRun(id, task.id, { executor: primary }, source)
    const first = await projects.registerFileArtifact(id, { path: 'out/report.md', sha256: 'b'.repeat(64), bytes: 12, seq: 18 }, source)
    const second = await projects.registerFileArtifact(id, { path: 'out/report.md', sha256: 'c'.repeat(64), bytes: 14, seq: 19 }, source)
    const owner = { ...command, actor: 'local-owner', sessionId: primary }
    await expect(projects.recordRoomAction(id, { ...owner, actor: 'member' }, { kind: 'share-file', artifactId: first.id }, first.id))
      .rejects.toMatchObject({ reason: 'owner-required' })
    await expect(projects.recordRoomAction(id, { ...owner, sessionId: SessionId('other') }, { kind: 'share-file', artifactId: first.id }, first.id))
      .rejects.toMatchObject({ reason: 'owner-required' })
    await projects.recordRoomAction(id, owner, { kind: 'share-file', artifactId: first.id }, first.id)
    const shared = projects.roomView(id).sharedFiles
    expect(shared).toHaveLength(1)
    expect(shared[0]).toMatchObject({ artifactId: first.id, path: 'out/report.md', version: 1, sha256: 'b'.repeat(64), bytes: 12, status: 'draft' })
    expect(typeof shared[0]?.position).toBe('number')
    await expect(projects.recordRoomAction(id, owner, { kind: 'share-file', artifactId: first.id }, first.id))
      .rejects.toMatchObject({ reason: 'file-already-shared' })
    await projects.recordRoomAction(id, owner, { kind: 'share-file', artifactId: second.id }, second.id)
    expect(projects.roomView(id).sharedFiles.map(file => [file.path, file.version])).toEqual([['out/report.md', 1], ['out/report.md', 2]])
    await projects.recordRoomAction(id, owner, { kind: 'unshare-file', artifactId: first.id }, first.id)
    expect(projects.roomView(id).sharedFiles.map(file => file.version)).toEqual([2])
    await expect(projects.recordRoomAction(id, owner, { kind: 'unshare-file', artifactId: first.id }, first.id))
      .rejects.toMatchObject({ reason: 'room-item-unavailable' })
    const archive = projects.exportProject(id)!
    expect(archive.audit.filter(row => row.action.startsWith('team-command.'))).toMatchObject([
      { action: 'team-command.share-file' }, { action: 'team-command.share-file' }, { action: 'team-command.unshare-file' },
    ])
    const copy = await registry.create(await makeDir('room-files-copy'))
    await projects.importProject(copy.id, archive)
    expect(projects.readProject(copy.id)?.artifacts.map(item => [item.path, item.version])).toEqual([['out/report.md', 1], ['out/report.md', 2]])
    expect(projects.roomView(copy.id).sharedFiles).toEqual([])
  })

  it('requires a local owner confirmation and keeps imported Team permission records as history', async () => {
    const { registry, projects, workspace, primary } = await open('team-permissions')
    const id = workspace.id
    const existing = SessionId('existing-member')
    const created = SessionId('created-member')
    expect(projects.teamPermission(id)).toBe('workspace-write')
    await expect(projects.setTeamPermission(id, primary, undefined, 'danger-full-access', false))
      .rejects.toMatchObject({ reason: 'team-permission-confirmation-required' })
    expect(projects.teamPermission(id)).toBe('workspace-write')
    await projects.setTeamPermission(id, primary, undefined, 'danger-full-access', true)
    expect(projects.teamPermission(id)).toBe('danger-full-access')
    expect(projects.teamPermission(id, existing)).toBe('workspace-write')
    await projects.inheritTeamPermission(id, primary, created)
    await projects.setTeamPermission(id, primary, undefined, 'workspace-write', false)
    expect(projects.teamPermission(id, created)).toBe('danger-full-access')

    const archive = projects.exportProject(id)
    if (archive === undefined) throw new Error('expected the project archive')
    const copy = await registry.create(await makeDir('team-permissions-copy'))
    await projects.importProject(copy.id, archive)
    expect(projects.teamPermission(copy.id, created)).toBe('workspace-write')
    expect(projects.hasGrantedTeamFullAccess(copy.id, created)).toBe(false)
    expect(projects.readProject(copy.id)?.audit).toContainEqual(expect.objectContaining({
      actor: 'local-owner', correlationId: primary, sessionId: primary, target: created,
      action: 'team-permission.selected', to: 'danger-full-access', reason: 'inherited-confirmed-team-preset',
    }))
    await projects.setTeamPermission(id, primary, created, 'workspace-write', false)
    expect(projects.teamPermission(id, created)).toBe('workspace-write')
    expect(projects.hasGrantedTeamFullAccess(id, created)).toBe(true)
  })

  it('consumes each one-shot approval at one durable operation, including after restart', async () => {
    const first = await open('one-shot-reopen')
    const { workspace: { id }, projects } = first
    const intent = { id: 'write-once', tool: 'write', argsHash: 'body', callId: 'first', authorization: 'decision-one' }
    await projects.begin(id, intent)
    await projects.dispatchOperation(id, intent.id)
    await projects.reconcileOperation(id, intent.id, 'committed', 'saved-result')
    const reopened = await harness({ pool: first.pool })
    onTestFinished(() => reopened.ctx.fiber.dispose())
    const restored = reopened.registry.projects
    await expect(restored.begin(id, { ...intent, id: 'different', callId: 'second', argsHash: 'changed' }))
      .rejects.toMatchObject({ reason: 'approval-already-used' })
    expect(restored.readProject(id)?.operations).toMatchObject([{ id: intent.id, state: 'committed' }])
    expect(restored.pending(id)).toEqual([])
  })

  it('does not apply a spent execution decision to a review or a review decision to a write', async () => {
    const { workspace: { id }, projects, primary } = await open('one-shot-review')
    const source = { ...command, sessionId: primary, turn: 1, step: 3 }
    await projects.begin(id, { id: 'existing', tool: 'write', argsHash: 'body', callId: 'first', authorization: 'once' })
    await projects.dispatchOperation(id, 'existing')
    await projects.reconcileOperation(id, 'existing', 'unknown', 'missing-receipt')
    await expect(projects.reviewOperation(id, 'existing', 'Checked the result.', 'once', source))
      .rejects.toMatchObject({ reason: 'approval-already-used' })
    expect(projects.pending(id)).toMatchObject([{ id: 'existing', state: 'unknown' }])
    await projects.reviewOperation(id, 'existing', 'Checked the result.', 'review', source)
    await expect(projects.begin(id, { id: 'changed', tool: 'edit', argsHash: 'other', callId: 'next', authorization: 'review' }))
      .rejects.toMatchObject({ reason: 'approval-already-used' })
    expect(projects.pending(id)).toEqual([])
  })

  async function memberGrant(name: string, now: () => number) {
    const config = { maxRunDurationMs: 500 }
    const first = await open(name, { config, now })
    const { workspace: { id }, projects, primary } = first
    await projects.plan(id, draft, 10, command)
    const parent = projects.listTasks(id)[0]!
    const child = await projects.bindTeamTask(id, { teamTaskId: 'review', parentTaskId: parent.id, title: 'Review' }, command)
    const member = SessionId('member')
    const actor = { sessionId: member, teamId: primary, role: 'member' as const }
    const source = { ...command, actor: member, teamActor: actor, sessionId: member, turn: 1, step: 1 }
    const run = await projects.startRun(id, child.id, { executor: member }, source)
    const file = 'notes/review.md'
    await projects.grantTeamWrite(id, run.id, file)
    expect(projects.teamWriteRun(id, member, file)).toBe(run.id)
    expect(projects.teamWriteRun(id, member, file)).toBe(run.id)
    expect(projects.teamWriteRun(id, primary, file)).toBeUndefined()
    expect(projects.teamWriteRun(id, member, 'other/review.md')).toBeUndefined()
    return { ...first, config, file, run, id, actor, member }
  }

  it('retains the grant audit without reviving a file permission when reopening the Host', async () => {
    const now = () => 1000
    const { pool, id, member, run, config, file } = await memberGrant('member-restart', now)
    const restored = await harness({ pool, config, now })
    onTestFinished(() => restored.ctx.fiber.dispose())
    const { projects } = restored.registry
    expect(projects.readProject(id)?.audit).toContainEqual(expect.objectContaining({
      action: 'team-write.granted', target: run.id, to: file,
    }))
    expect(projects.teamWriteRun(id, member, file)).toBeUndefined()
    await projects.grantTeamWrite(id, run.id, file)
    expect(projects.teamWriteRun(id, member, file)).toBe(run.id)
    expect(projects.readProject(id)?.audit.filter(row => row.action === 'team-write.granted')).toHaveLength(2)
  })

  it('ends the file permission at the original member deadline even while the Run still says running', async () => {
    let now = 1000
    const { id, projects, member, run, file } = await memberGrant('member-expiry', () => now)
    now = 1499
    expect(projects.teamWriteRun(id, member, file)).toBe(run.id)
    now = 1500
    expect(projects.teamWriteRun(id, member, file)).toBeUndefined()
    await expect(projects.grantTeamWrite(id, run.id, file)).rejects.toMatchObject({ reason: 'grant-expired' })
  })

  it('requires a new file grant after a member permission change even if the preset returns to its old value', async () => {
    const { id, projects, primary, member, file } = await memberGrant('member-preset', () => 1000)
    await projects.setTeamPermission(id, primary, member, 'danger-full-access', true)
    await projects.setTeamPermission(id, primary, member, 'workspace-write', false)
    expect(projects.teamWriteRun(id, member, file)).toBeUndefined()
  })

  it('rejects a second intent with the same ledger identity even when the caller supplies a different key', async () => {
    const { projects, workspace: { id } } = await open('operation-identity')
    const intent = { id: 'one', tool: 'write', argsHash: 'first', callId: 'a', idempotencyKey: 'first' }
    await projects.begin(id, intent)
    await projects.dispatchOperation(id, intent.id)
    await projects.reconcileOperation(id, intent.id, 'committed', 'saved-result')
    await expect(projects.begin(id, { ...intent, argsHash: 'second', callId: 'b', idempotencyKey: 'second' }))
      .rejects.toMatchObject({ reason: 'operation-already-recorded' })
    expect(projects.pending(id)).toEqual([])
    expect(projects.readProject(id)?.operations).toMatchObject([{ ...intent, state: 'committed' }])
  })

  it('will not dispatch after the primary Run expires while an intent is saving', async () => {
    let now = 1000
    const { projects, workspace: { id }, primary } = await open('primary-late', { now: () => now, config: { maxRunDurationMs: 500 } })
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const run = await projects.startRun(id, task.id, { executor: primary }, { ...command, sessionId: primary, turn: 1, step: 1 })
    await projects.begin(id, { id: 'held', tool: 'write', callId: 'write', argsHash: 'content', runId: run.id }, primary)
    now = 1501
    await expect(projects.dispatchOperation(id, 'held')).rejects.toMatchObject({ reason: 'duration-limit' })
    expect(projects.pending(id)).toMatchObject([{ id: 'held', state: 'pending' }])
    expect(await projects.guardRun(id, { sessionId: primary, turn: 1, step: 1 }, 'tool')).toBe(true)
    await expect(projects.dispatchOperation(id, 'held')).rejects.toMatchObject({ reason: 'run-not-executing' })
  })

  it('keeps ownership of a single approval when two intents arrive together', async () => {
    const { projects, workspace: { id } } = await open('one-shot-race')
    const intent = { tool: 'write', argsHash: 'hash', authorization: 'single-choice' }
    const completed = await Promise.allSettled(['a', 'b'].map(callId => projects.begin(id, { ...intent, id: callId, callId })))
    expect(completed.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const [recorded] = projects.pending(id)
    expect(projects.pending(id)).toHaveLength(1)
    await projects.reconcileOperation(id, recorded!.id, 'failed', 'interrupted-before-dispatch')
    await expect(projects.begin(id, { ...intent, id: 'after-failure', callId: 'retry' }))
      .rejects.toMatchObject({ reason: 'approval-already-used' })
    expect(projects.pending(id)).toEqual([])
  })

  it('checks the member task and deadline again at dispatch', async () => {
    let now = 1000
    const { id, projects, run, actor, member } = await memberGrant('member-dispatch', () => now)
    const intent = { id: 'dispatch', tool: 'write', argsHash: 'body', callId: 'request', authorization: 'decision', runId: run.id }
    await expect(projects.begin(id, { ...intent, teamActor: { ...actor, teamId: SessionId('different') } }, member))
      .rejects.toMatchObject({ reason: 'active-team-run-required' })
    await projects.begin(id, { ...intent, teamActor: actor }, member)
    now = 1500
    await expect(projects.dispatchOperation(id, intent.id)).rejects.toMatchObject({ reason: 'grant-expired' })
    expect(projects.pending(id)).toMatchObject([{ id: 'dispatch', state: 'pending' }])
  })

  it('cannot dispatch an intent prepared in a previous Host even with a saved approval', async () => {
    const first = await open('one-shot-host')
    const { workspace: { id }, projects } = first
    await projects.begin(id, { id: 'pending', tool: 'write', argsHash: 'body', callId: 'write', authorization: 'choice' })
    const restored = await harness({ pool: first.pool })
    onTestFinished(() => restored.ctx.fiber.dispose())
    const reopened = restored.registry.projects
    await expect(reopened.dispatchOperation(id, 'pending')).rejects.toMatchObject({ reason: 'live-intent-required' })
    expect(reopened.pending(id)).toMatchObject([{ id: 'pending', state: 'pending' }])
    await reopened.reconcileOperation(id, 'pending', 'failed', 'interrupted-before-dispatch')
    await expect(reopened.begin(id, { id: 'retry', tool: 'write', argsHash: 'body', callId: 'second', authorization: 'choice' }))
      .rejects.toMatchObject({ reason: 'approval-already-used' })
  })

  it('rechecks member authorization after the intent is stored and before dispatch', async () => {
    const { id, projects, member, actor, run, primary } = await memberGrant('member-dispatch-revoked', () => 1000)
    await projects.begin(id, { id: 'dispatch', tool: 'write', argsHash: 'body', callId: 'call', runId: run.id, teamActor: actor }, member)
    await projects.setTeamPermission(id, primary, member, 'danger-full-access', true)
    await projects.setTeamPermission(id, primary, member, 'workspace-write', false)
    await expect(projects.dispatchOperation(id, 'dispatch')).rejects.toMatchObject({ reason: 'permission-changed' })
    expect(projects.pending(id)).toMatchObject([{ id: 'dispatch', state: 'pending' }])
  })

  it('refuses dispatch when the project disappears after saving the intent', async () => {
    const { projects, workspace: { id } } = await open('deleted-before-effect')
    await projects.begin(id, { id: 'pending', tool: 'write', argsHash: 'body', callId: 'write', authorization: 'choice' })
    await projects.deleteProject(id)
    await expect(projects.dispatchOperation(id, 'pending')).rejects.toMatchObject({ reason: 'project-unavailable' })
    expect(projects.readProject(id)).toBeUndefined()
  })

  it('reserves file grants for active member Runs', async () => {
    const { projects, workspace, primary } = await open('member-write-grants')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const [parent] = projects.listTasks(id)
    if (parent === undefined) throw new Error('expected the saved plan task')
    const child = await projects.bindTeamTask(id, { teamTaskId: 'review', parentTaskId: parent.id, title: 'Review' }, command)
    const run = await projects.startRun(id, child.id, { executor: primary }, { ...command, sessionId: primary })
    await expect(projects.grantTeamWrite(id, run.id, '.gitignore'))
      .rejects.toMatchObject({ reason: 'active-team-run-required' })
  })

  const historyLimits = { maxBytes: 256 * 1024, maxTextBytes: 4096 }
  const historyDigest = (text: string) => createHash('sha256').update(text).digest('hex')

  async function historyFixture(name: string) {
    const host = await open(name)
    const { projects, workspace: { id }, primary } = host
    const at = { ...command, actor: primary, sessionId: primary, turn: 1, step: 2 }
    const texts = ['Draft α\n', '修订后的正文\n']
    await projects.remember(id, { key: 'scope', value: 'Only compare totals' }, 2)
    await projects.reviewPlan(id, draft, 10, at, 0, new AbortController().signal, async () => 'approved')
    await projects.startRun(id, projects.listTasks(id)[0]!.id, { executor: primary }, at)
    for (const [index, text] of texts.entries()) {
      const seq = 13 + index
      await projects.registerFileArtifact(id, {
        path: 'reports/notes.md', sha256: historyDigest(text), bytes: Buffer.byteLength(text), seq,
      }, { ...at, commandId: primary + ':' + String(seq) })
    }
    await projects.verify(id, 1, 0, { ...receipt, seq: 20, callSeq: 19 }, at)
    const archive = projects.exportProject(id)!
    const memories = [{
      id: 'bc80a737-04ed-4195-87f1-9168a6dffb19', project: id, at: 1, state: 'active', kind: 'preference',
      summary: 'Confirm totals', pinned: true, source: 'user_explicit',
      evidence: { evidence_id: 'cc58a841-cfc7-4095-92d2-240b7f1e023d', seq: 1, session: primary, quote: 'Please confirm totals' },
    }] as const
    const source = {
      ...historyLimits,
      facts: () => memories,
      readVersion: async (key: string) => texts[archive.artifacts.findIndex(item => item.id === key)],
    }
    const copy = await host.registry.create(await makeDir(name + '-copy'))
    return { ...host, archive, id, copy, source, texts, memories }
  }

  it('binds report review to the current read, owner and unchanged project, even for concurrent clicks', async () => {
    const { projects, id, primary, archive } = await historyFixture('report-owner')
    const draft = archive.artifacts.at(-1)!
    const request = { artifactId: draft.id, sha256: draft.sha256, to: 'candidate' as const }
    const inspect = vi.fn(async () => 'ready' as const)
    const source = { authorize: () => true, inspect }
    await expect(projects.reviewArtifact(id, request, source)).rejects.toMatchObject({ reason: 'history-busy' })
    expect(inspect).not.toHaveBeenCalled()
    const at = { ...command, actor: primary, sessionId: primary, turn: 2, step: 3 }
    await projects.startRun(id, projects.listTasks(id)[1]!.id, { executor: primary }, at)
    await projects.verify(id, 1, 1, { ...receipt, seq: 30, callSeq: 29 }, at)
    let allowed = true
    await expect(projects.reviewArtifact(id, request, {
      authorize: () => allowed, inspect: async () => { allowed = false; return 'ready' },
    })).rejects.toMatchObject({ reason: 'history-unavailable' })
    await expect(projects.reviewArtifact(id, request, {
      ...source, inspect: async () => {
        await projects.remember(id, { key: 'owner', value: 'Double check' }, 31)
        return 'ready'
      },
    })).rejects.toMatchObject({ reason: 'history-changed' })
    expect(projects.readProject(id)!.artifacts).toEqual(archive.artifacts)
    const results = await Promise.allSettled([projects.reviewArtifact(id, request, source), projects.reviewArtifact(id, request, source)])
    expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1)
    expect(inspect).toHaveBeenCalledWith(draft, { ...receipt, seq: 20, sessionId: primary })
    const candidate = projects.readProject(id)!.artifacts.at(-1)!
    expect(candidate).toMatchObject({ version: 3, status: 'candidate', actor: 'local-owner', correlationId: draft.id })
    const reject = { ...request, artifactId: candidate.id, to: 'rejected' as const }
    await expect(projects.reviewArtifact(id, reject, source)).resolves.toMatchObject({ kind: 'recorded', status: 'rejected' })
    const status = projects.readProject(id)!
    const rejected = status.artifacts.at(-1)!
    await expect(projects.reviewArtifact(id, { ...request, artifactId: rejected.id }, source)).rejects.toMatchObject({ reason: 'invalid-transition' })
    expect(status.artifacts).toHaveLength(4)
    const sources = artifactSources(status)
    expect(sources.get(rejected.id)).toEqual(draft)
    for (const change of [
      { correlationId: archive.artifacts[0]!.id }, { actor: primary }, { bytes: draft.bytes! + 1 },
      { turn: 81 }, { step: 91 }, { commandId: draft.commandId }, { evidence: archive.artifacts[0]!.evidence },
    ]) {
      const artifacts = status.artifacts.map(entry => entry.id === candidate.id ? { ...entry, ...change } : entry)
      expect(artifactSources({ ...status, artifacts }).has(rejected.id)).toBe(false)
    }
    const audit = status.audit.filter(entry => entry.target !== candidate.id)
    expect(artifactSources({ ...status, audit }).has(rejected.id)).toBe(false)
  })

  it('imports a complete history once without placing previous decisions or evidence in live state', async () => {
    const { projects, id, primary, pool, ctx, copy, archive, source, texts, memories } = await historyFixture('history-roundtrip')
    const before = projects.readProject(id)
    const metadata = JSON.stringify(archive)
    expect(metadata).not.toContain(memories[0].evidence.quote)
    expect(metadata).not.toContain(texts[1]!.trim())
    const file = await projects.exportHistory(id, source)
    expect(projects.readProject(id)).toEqual(before)
    const pair = await Promise.allSettled([
      projects.importHistory(copy.id, file, historyLimits),
      projects.importHistory(copy.id, file, historyLimits),
    ])
    expect(pair.map(p => p.status)).toEqual(['fulfilled', 'rejected'])
    const stored = projects.readHistory(copy.id, historyLimits)!
    expect(stored.sha256).toBe(historyDigest(JSON.stringify(stored.payload)))
    expect(stored.payload.project).toEqual(archive)
    expect(stored.payload.memories).toEqual(memories)
    expect(stored.payload.versions).toEqual(archive.artifacts.map((item, i) => ({ artifactId: item.id, text: texts[i] })))
    expect(JSON.stringify(stored)).toBe(file)
    const live = projects.readProject(copy.id)!
    expect(live.sessionId).not.toBe(primary)
    expect(live).toMatchObject({
      plans: [], decisions: [], tasks: [], runs: [], operations: [], artifacts: [], audit: [{ action: 'history.imported', target: stored.sha256 }],
    })
    expect(JSON.stringify(live)).not.toContain('Confirm totals')
    expect(projects.context(copy.id)).toMatchObject({ plan: undefined, pendingOperations: [], recentOperations: [] })
    expect(JSON.stringify(projects.exportProject(copy.id))).not.toContain(archive.projectId)
    await projects.remember(copy.id, { key: 'new', value: 'new project only' }, 4)
    await projects.deleteProject(id)
    await ctx.fiber.dispose()
    const reopened = await harness({ pool })
    onTestFinished(() => reopened.ctx.fiber.dispose())
    const registry = reopened.registry.projects
    expect(await registry.reserve(copy.id)).toBe(live.sessionId)
    expect(registry.readHistory(copy.id, historyLimits)).toEqual(stored)
    await expect(registry.importHistory(copy.id, file, historyLimits)).rejects.toMatchObject({ reason: 'destination-has-project' })
    await expect(registry.forgetHistory(copy.id, 'a'.repeat(64))).rejects.toMatchObject({ reason: 'history-changed' })
    expect(registry.readHistory(copy.id, historyLimits)).toEqual(stored)
    await registry.forgetHistory(copy.id, stored.sha256)
    expect(registry.readHistory(copy.id, historyLimits)).toBeUndefined()
    expect(registry.readProject(copy.id)?.decisions).toMatchObject([{ key: 'new' }])
    expect(registry.readProject(copy.id)?.audit.at(-1)).toMatchObject({ action: 'history.removed', target: stored.sha256 })
  })

  it('keeps an imported receipt independent of paused memory and binds dismissal to the saved result', async () => {
    const { projects, id, copy, source } = await historyFixture('history-receipts')
    const file = await projects.exportHistory(id, source)
    expect(projects.historyDestination(copy.id)).toBe('unclaimed')
    const importing = projects.importHistory(copy.id, file, historyLimits)
    expect(() => projects.historyDestination(copy.id)).toThrow()
    const digest = await importing
    expect(projects.historyDestination(copy.id)).toBe('present')
    const receipt = projects.pendingHistory(copy.id)!
    expect(receipt).toMatchObject({ action: 'import' })
    const owner = projects.readProject(copy.id)!.sessionId
    await projects.setMemoryPaused(copy.id, owner, projects.memoryMode(copy.id)!.revision, true)
    await expect(projects.confirmHistory(copy.id, 'another-receipt')).rejects.toMatchObject({ reason: 'history-changed' })
    expect(projects.pendingHistory(copy.id)).toEqual(receipt)
    await projects.confirmHistory(copy.id, receipt.id)
    expect(projects.pendingHistory(copy.id)).toBeUndefined()
    await expect(projects.confirmHistory(copy.id, receipt.id)).rejects.toMatchObject({ reason: 'history-changed' })
    expect(projects.readHistory(copy.id, historyLimits)?.sha256).toBe(digest)
    await projects.forgetHistory(copy.id, digest)
    const removed = projects.pendingHistory(copy.id)!
    expect(removed).toMatchObject({ action: 'remove' })
    await expect(projects.confirmHistory(copy.id, receipt.id)).rejects.toMatchObject({ reason: 'history-changed' })
    await projects.setMemoryPaused(copy.id, owner, projects.memoryMode(copy.id)!.revision, false)
    expect(projects.readHistory(copy.id, historyLimits)).toBeUndefined()
    expect(projects.pendingHistory(copy.id)).toEqual(removed)
    await projects.confirmHistory(copy.id, removed.id)
    expect(projects.pendingHistory(copy.id)).toBeUndefined()
    expect(projects.memoryMode(copy.id)?.paused).toBe(false)
    expect(projects.readProject(copy.id)?.audit.map(row => row.action)).toEqual([
      'history.imported', 'memory.paused', 'history.checked', 'history.removed', 'memory.resumed', 'history.checked',
    ])
  })

  it('reconciles owner refusals once and ignores decisions before the project existed', async () => {
    const { projects, id, copy, primary } = await historyFixture('project-denial-audit')
    const at = projects.readProject(id)!.createdAt
    const audit = projects.readProject(id)!.audit.length
    const rows = [
      { seq: 18, at: at - 1, name: 'web_fetch', outcome: 'rejected' },
      { seq: 23, at, name: 'external-tool', outcome: 'cancelled' },
      { seq: 24, at, name: 'web_search', outcome: 'unavailable' },
      { seq: 25, at, name: 'write', outcome: 'rejected' },
    ] as const
    const different = await projects.reserve(copy.id)
    await expect(projects.recordApprovalDenials(id, different, different, rows)).rejects.toMatchObject({ reason: 'owner-changed' })
    await Promise.all([projects.recordApprovalDenials(id, primary, primary, rows),
      projects.recordApprovalDenials(id, primary, primary, [...rows, ...rows])])
    await projects.recordApprovalDenials(id, primary, primary, rows)
    expect(projects.readProject(id)!.audit.slice(audit)).toEqual(rows.slice(1).map(row => ({
      action: 'authority.denied', actor: 'host', commandId: primary + ':' + String(row.seq), correlationId: primary,
      sessionId: primary, at, target: row.name, reason: 'approval-' + row.outcome,
    })))
  })

  it('refuses damaged or mixed history before reserving an empty destination', async () => {
    const { projects, id, copy, source, archive, memories } = await historyFixture('history-rejected')
    const file = await projects.exportHistory(id, source)
    const parsed = JSON.parse(file) as {
      payload: { project: typeof archive; versions: { artifactId: string; text: string }[]; memories: typeof memories }
    }
    const { versions } = parsed.payload
    const edited = (change: object) => {
      const payload = { ...parsed.payload, ...change }
      return JSON.stringify({ ...parsed, payload, sha256: historyDigest(JSON.stringify(payload)) })
    }
    const foreign = { ...memories[0].evidence, session: 'foreign' }
    for (const invalid of [
      file.slice(0, -1), file.replace('Confirm totals', 'Changed totals'), JSON.stringify(archive),
      edited({ extra: true }), edited({ project: { ...archive, operations: [] } }),
      edited({ versions: versions.slice(1) }), edited({ versions: [...versions].reverse() }),
      edited({ versions: [versions[0], { ...versions[1], text: 'altered' }] }),
      edited({ memories: [{ ...memories[0], evidence: foreign }] }),
      edited({ memories: [...memories, ...memories] }), edited({ memories: [{ ...memories[0], state: 'forgotten' }] }),
      edited({ project: { ...archive, projectId: copy.id } }), edited({ project: { ...archive, runs: [] } }),
      edited({ project: { ...archive, decisions: [{ ...archive.decisions[0], value: 'password=synthetic-value' }] } }),
      edited({ project: { ...archive, artifacts: archive.artifacts.map(item => ({ ...item, path: '../moved' })) } }),
      edited({ project: { ...archive, audit: [{ ...archive.audit[0], actor: 'unbound', sessionId: 'other' }] } }),
    ]) {
      await expect(projects.importHistory(copy.id, invalid, historyLimits)).rejects.toMatchObject({ code: 'PROJECT_COMMAND_REJECTED' })
      expect(projects.readProject(copy.id)).toBeUndefined()
    }
    await expect(projects.importHistory(copy.id, file, { ...historyLimits, maxBytes: Buffer.byteLength(file) - 1 }))
      .rejects.toMatchObject({ reason: 'history-too-large' })
    await expect(projects.importHistory(copy.id, file, { ...historyLimits, maxTextBytes: 1 }))
      .rejects.toMatchObject({ reason: 'history-too-large' })
    expect(projects.readProject(copy.id)).toBeUndefined()
    await projects.importHistory(copy.id, file, historyLimits)
    await projects.deleteProject(copy.id)
    expect(projects.readHistory(copy.id, historyLimits)).toBeUndefined()
    expect(projects.readProject(id)).toBeDefined()
  })

  it('stops history export on a missing version, an active Run, a changed fact or a changed project', async () => {
    const { projects, id, source, primary } = await historyFixture('history-stops')
    await expect(projects.exportHistory(id, { ...source, readVersion: async () => undefined }))
      .rejects.toMatchObject({ reason: 'history-unavailable' })
    await expect(projects.exportHistory(id, { ...source, maxBytes: 10 })).rejects.toMatchObject({ reason: 'history-too-large' })
    await expect(projects.exportHistory(id, { ...source, maxTextBytes: 1 })).rejects.toMatchObject({ reason: 'history-too-large' })
    const facts = vi.fn<() => ReadonlyArray<ReturnType<typeof source.facts>[number]>>(source.facts).mockReturnValueOnce([])
    await expect(projects.exportHistory(id, { ...source, facts }))
      .rejects.toMatchObject({ reason: 'history-changed' })
    const change = vi.fn(source.readVersion).mockImplementationOnce(async (key) => {
      await projects.remember(id, { key: 'audience', value: 'internal' }, 29)
      return source.readVersion(key)
    })
    await expect(projects.exportHistory(id, { ...source, readVersion: change })).rejects.toMatchObject({ reason: 'history-changed' })
    await projects.startRun(id, projects.listTasks(id)[1]!.id, { executor: primary }, {
      ...command, actor: primary, sessionId: primary, turn: 2, step: 1,
    })
    await expect(projects.exportHistory(id, source)).rejects.toMatchObject({ reason: 'history-busy' })
  })

  it('keeps checkpoint approval identities local when exporting and accepting an older metadata copy', async () => {
    const { registry, projects, workspace: { id }, primary } = await open('checkpoint-copy')
    const position = { ...command, sessionId: primary, turn: 3, step: 1 }
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    const run = await projects.startRun(id, task.id, { executor: primary }, position)
    const authorization = 'fixture-confirmed-approval'
    await projects.begin(id, { id: 'write-1', tool: 'write', target: 'notes.md', argsHash: 'args', callId: 'c-1', runId: run.id, authorization })
    await projects.dispatchOperation(id, 'write-1')
    await projects.recordToolResult(id, position, { callId: 'c-1', seq: 19 }, 'committed')
    await projects.verify(id, 1, 0, { ...receipt, seq: 21, callSeq: 20 }, position)
    const original = projects.readProject(id)!
    const saved = original.runs[0]?.checkpoint
    expect(saved?.approvals).toEqual([{ id: authorization, outcome: 'allowed' }])
    const archive = projects.exportProject(id)!
    const expected = { ...saved, approvals: [] }
    expect(archive.runs[0]?.checkpoint).toEqual(expected)
    expect(JSON.stringify(archive)).not.toContain(authorization)
    expect(archive).not.toHaveProperty('operations')
    const copy = await registry.create(await makeDir('checkpoint-destination'))
    const restored = await projects.importProject(copy.id, { ...archive, runs: original.runs })
    expect(restored.runs[0]?.checkpoint).toEqual(expected)
    expect(restored.operations).toEqual([])
    expect(restored.sessionId).not.toEqual(primary)
    expect(projects.context(copy.id)).toMatchObject({ plan: undefined, pendingOperations: [], recentOperations: [] })
    expect(JSON.stringify(projects.exportProject(copy.id))).not.toContain(authorization)
    expect(projects.readProject(id)).toEqual(original)
  })

  it('leaves the destination empty if a checkpoint names another task, Run or artifact', async () => {
    const { registry, projects, workspace: { id }, primary } = await open('checkpoint-identities')
    const position = { ...command, sessionId: primary, turn: 3, step: 1 }
    await projects.plan(id, draft, 10, command)
    const task = projects.listTasks(id)[0]!
    await projects.startRun(id, task.id, { executor: primary }, position)
    await projects.checkpoint(id, position)
    await projects.verify(id, 1, 0, { ...receipt, callSeq: 14 }, position)
    const archive = projects.exportProject(id)!
    const run = archive.runs[0]!
    const checkpoint = run.checkpoint!
    expect(checkpoint.runId).toBe(run.id)
    const copy = await registry.create(await makeDir('checkpoint-identities-copy'))
    for (const patch of [
      { taskId: archive.tasks[1]!.id }, { runId: 'missing' }, { artifacts: ['absent'] }, { planRevision: 9 },
    ]) {
      const invalid = { ...archive, runs: [{ ...run, checkpoint: { ...checkpoint, ...patch } }] }
      await expect(projects.importProject(copy.id, invalid)).rejects.toMatchObject({ reason: 'invalid-reference' })
      expect(projects.readProject(copy.id)).toBeUndefined()
    }
    await expect(projects.importProject(copy.id, archive)).resolves.toMatchObject({ operations: [], runs: archive.runs })
  })

  it('deduplicates plan commands and exports project evidence with immutable artifact versions', async () => {
    const { registry, projects, workspace, primary } = await open('portable-project')
    const id = workspace.id
    await projects.plan(id, draft, 10, command)
    const [first, second] = projects.listTasks(id)
    if (first === undefined || second === undefined) throw new Error('expected the saved plan tasks')
    await projects.plan(id, draft, 10, command)
    expect(projects.listTasks(id).map(task => task.id)).toEqual([first.id, second.id])
    expect(second.blockedBy).toEqual([first.id])
    const run = await projects.startRun(id, first.id, { executor: 'fixture' }, command)
    const intent = { id: 'recorded-effect', tool: 'write', argsHash: 'hash', idempotencyKey: 'same-command' }
    await projects.begin(id, intent, 'fixture')
    expect(projects.pending(id)).toMatchObject([{ ...intent, runId: run.id }])
    await projects.settle(id, intent.id, 'reviewed')
    await expect(projects.begin(id, { ...intent, id: 'new-id' }, 'fixture'))
      .rejects.toMatchObject({ reason: 'operation-already-recorded' })
    const artifact = await projects.recordArtifact(id, {
      runId: run.id, path: 'reports/notes.md', status: 'draft', sha256: 'b'.repeat(64), evidence: { ...receipt, sessionId: primary },
    }, command)
    const candidate = await projects.recordArtifact(id, {
      runId: run.id, path: artifact.path, status: 'candidate', sha256: artifact.sha256, evidence: artifact.evidence,
    }, command)
    await projects.verify(id, 1, 0, receipt, command)
    expect(projects.listTasks(id).map(task => task.status)).toEqual(['done', 'ready'])
    expect(projects.readProject(id)?.artifacts).toEqual([artifact, candidate])
    expect(candidate).toMatchObject({ version: 2, sha256: artifact.sha256 })
    expect(candidate.id).not.toBe(artifact.id)
    const archive = projects.exportProject(id)
    if (archive === undefined) throw new Error('expected the project archive')
    const copy = await registry.create(await makeDir('portable-project-copy'))
    await projects.importProject(copy.id, JSON.parse(JSON.stringify(archive)))
    const restored = projects.readProject(copy.id)
    expect(restored?.sessionId).not.toBe(primary)
    expect(restored?.audit).toHaveLength(archive.audit.length)
    expect(restored?.artifacts).toEqual(archive.artifacts.map(item => ({ ...item, projectId: copy.id })))
    expect(restored?.tasks[0]).toMatchObject({ projectId: copy.id, runId: run.id, evidence: [{ sessionId: primary, seq: receipt.seq }] })
    expect(restored?.runs).toMatchObject([{ id: run.id, taskId: first.id, status: 'succeeded' }])
    expect(restored?.plans[0]?.sourceSessionId).toBe(primary)
    const invalid = await registry.create(await makeDir('portable-project-bad-copy'))
    await expect(projects.importProject(invalid.id, {
      ...archive, artifacts: [{ ...artifact, runId: 'missing-run' }],
    })).rejects.toMatchObject({ reason: 'invalid-reference' })
    expect(projects.readProject(invalid.id)).toBeUndefined()
  })
})


describe('WorkspaceRegistry create and lookup', () => {
  it('persists bounded model usage and fallback reasons only for the current project owner', async () => {
    const first = await harness()
    const one = await first.registry.create(await makeDir('model-audit'))
    const projects = first.registry.projects
    const owner = await projects.reserve(one.id)
    const scope = { sessionId: SessionId('worker'), provider: 'local', model: 'mid', role: 'builder' as const,
      turn: 2, step: 3, attempt: 1 }
    const request = { ...scope, kind: 'request' as const, elapsedMs: 84, outcome: 'failed' as const,
      usage: { inputTokens: 12, outputTokens: 1, cacheReadTokens: 7, cacheWriteTokens: 0 } }
    const fallback = { ...scope, kind: 'fallback' as const, cause: 'timeout' as const, nextModel: 'strong' }
    const extra = { ...request, prompt: 'private', apiKey: 'private' }
    await projects.recordModelEvent(one.id, owner, extra)
    await projects.recordModelEvent(one.id, owner, fallback)
    await expect(projects.recordModelEvent(one.id, SessionId('other'), request)).rejects.toMatchObject({ reason: 'owner-changed' })
    await expect(projects.recordModelEvent(one.id, owner, { ...request, elapsedMs: -1 })).rejects.toThrow()
    await first.ctx.fiber.dispose()
    const reopened = await harness({ pool: first.pool })
    onTestFinished(() => reopened.ctx.fiber.dispose())
    const record = reopened.registry.projects.readProject(one.id)
    expect(record?.audit.filter(row => row.model).map(row => row.model)).toEqual([request, fallback])
    expect(JSON.stringify(record)).not.toContain('private')
    expect(record?.runs).toEqual([])
    expect(record?.tasks).toEqual([])
  })

  it('reopens one primary conversation per project with its own plan, decisions and unsettled work', async () => {
    const firstDir = await makeDir('project-main-one')
    const secondDir = await makeDir('project-main-two')
    const firstHost = await harness()
    const one = await firstHost.registry.create(firstDir)
    const two = await firstHost.registry.create(secondDir)
    const projects = firstHost.registry.projects
    const [primary, concurrent] = await Promise.all([projects.reserve(one.id), projects.reserve(one.id)])
    expect(concurrent).toBe(primary)
    expect(await projects.reserve(two.id)).not.toBe(primary)
    const draft = {
      goal: 'Improve the navigation', constraints: ['Leave layout untouched'], steps: [
        { title: 'Read the navigation', acceptance: 'Confirm the current menu' },
        { title: 'Update labels', acceptance: 'Read the updated menu' },
      ],
    }
    await projects.plan(one.id, draft, 10)
    await projects.remember(one.id, { key: 'route', value: '/old' }, 11)
    await projects.remember(one.id, { key: 'route', value: '/new' }, 12)
    await projects.remember(one.id, { key: 'obsolete', value: 'temporary' }, 13)
    await projects.remember(one.id, { key: 'obsolete', value: null }, 14)
    const firstTask = projects.listTasks(one.id)[0]
    if (firstTask === undefined) throw new Error('expected the saved plan task')
    await projects.startRun(one.id, firstTask.id, { executor: 'fixture' }, {
      commandId: 'fixture-start', correlationId: primary, actor: 'fixture',
    })
    await projects.verify(one.id, 1, 0, { seq: 15, tool: 'read', sha256: 'receipt' })
    await projects.begin(one.id, { id: 'lost-receipt', tool: 'write', argsHash: 'intent' })
    await firstHost.ctx.fiber.dispose()

    const reopened = await harness({ pool: firstHost.pool })
    onTestFinished(() => reopened.ctx.fiber.dispose())
    expect(await reopened.registry.projects.reserve(one.id)).toBe(primary)
    expect(reopened.registry.projects.ownerOf(primary)).toBe(one.id)
    expect(reopened.registry.projects.context(one.id)).toMatchObject({
      plan: { revision: 1, constraints: draft.constraints, steps: [{ evidence: { seq: 15 } }, {}] },
      decisions: [{ key: 'route', value: '/new', sourceSeq: 12 }],
      pendingOperations: [{ id: 'lost-receipt', tool: 'write' }],
    })
    expect(reopened.registry.projects.context(two.id)).toEqual({
      plan: undefined, decisions: [], pendingOperations: [], recentOperations: [],
    })
    await expect(reopened.registry.projects.begin(one.id, { id: 'duplicate', tool: 'write', argsHash: 'intent' }))
      .rejects.toThrow('unresolved project operation')
    await reopened.registry.projects.settle(one.id, 'lost-receipt', 'verified-file')
    expect(reopened.registry.projects.pending(one.id)).toEqual([])
    await reopened.registry.projects.plan(one.id, { ...draft, constraints: ['Keep the sidebar'] }, 20)
    await expect(reopened.registry.projects.verify(one.id, 1, 1, { seq: 21, tool: 'read', sha256: 'stale' }))
      .rejects.toMatchObject({ reason: 'cite-evidence-after-current-plan' })
  })

  it('accepts fully qualified roots and directories without accepting drive-relative paths', () => {
    expect(fullyQualifiedWorkspacePath('C:\\', 'win32')).toBe(true)
    expect(fullyQualifiedWorkspacePath('C:\\work', 'win32')).toBe(true)
    expect(fullyQualifiedWorkspacePath('\\\\server\\share', 'win32')).toBe(true)
    expect(defaultWorkspaceTitle('C:\\', 'win32')).toBe('C:\\')
    expect(defaultWorkspaceTitle('C:\\work', 'win32')).toBe('work')
    expect(defaultWorkspaceTitle('\\\\server\\share', 'win32')).toBe('share')
    expect(fullyQualifiedWorkspacePath('C:', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('C:work', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('\\work', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('.', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('/', 'linux')).toBe(true)
    expect(fullyQualifiedWorkspacePath('/work', 'darwin')).toBe(true)
    expect(defaultWorkspaceTitle('/', 'linux')).toBe('/')
    expect(defaultWorkspaceTitle('/work', 'darwin')).toBe('work')
    expect(fullyQualifiedWorkspacePath('work', 'linux')).toBe(false)
  })

  it('creates newest-first and idempotently reuses a canonical path without retitling', async () => {
    const firstDir = await makeDir('first')
    const secondDir = await makeDir('second')
    const alias = join(base, 'first-link')
    await symlink(firstDir, alias, 'junction')
    const { registry, pool } = await harness()
    const first = await registry.create(firstDir, 'Original')
    const second = await registry.create(secondDir)
    const reused = await registry.create(alias, 'Ignored')
    expect(reused).toBe(first)
    expect(first.title).toBe('Original')
    expect(registry.list()).toEqual([second, first])
    expect(storedState(pool).workspaceIds).toEqual([second.id, first.id])
    expect(await registry.resolveByPath(alias)).toBe(first)
    expect(await registry.resolveByPath(await makeDir('unowned'))).toBeUndefined()
  })

  it('serializes concurrent same-path creates into one entity', async () => {
    const dir = await makeDir('concurrent')
    const { registry, pool } = await harness()
    const [left, right] = await Promise.all([
      registry.create(dir, 'Winner'),
      registry.create(dir, 'Loser'),
    ])
    expect(left).toBe(right)
    expect(registry.list()).toEqual([left])
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
  })

  it('allows a duplicate display name on a different canonical path', async () => {
    const firstDir = await makeDir('named-first')
    const secondDir = await makeDir('named-second')
    const { registry } = await harness()
    const first = await registry.create(firstDir, 'Shared')
    const second = await registry.create(secondDir, 'Shared')
    expect(first.title).toBe('Shared')
    expect(second.title).toBe('Shared')
    expect(registry.list()).toEqual([second, first])
  })

  it('rejects nonexistent and non-directory paths without changing order', async () => {
    const parent = await makeDir('invalid')
    const file = join(parent, 'plain.txt')
    await writeFile(file, 'file')
    const { registry } = await harness()
    await expect(registry.create(join(parent, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(registry.create(file)).rejects.toThrow(/not a directory/)
    await expect(registry.resolveByPath(join(parent, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(registry.list()).toEqual([])
  })

  it('rejects a resolvable relative path instead of adopting it from the Host cwd', async () => {
    const { registry } = await harness()
    const fromHostCwd = '.'
    await expect(registry.create(fromHostCwd)).rejects.toThrow(/fully qualified/)
    await expect(registry.resolveByPath(fromHostCwd)).rejects.toThrow(/fully qualified/)
    expect(registry.list()).toEqual([])
  })

  it('rolls back the provisional cache when the record write fails', async () => {
    const dir = await makeDir('write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { putAt: 1 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/selected bootstrap put failure/)
    expect(result.registry.list()).toEqual([])
    expect(await result.registry.create(dir)).toBeDefined()
  })

  it('does not publish a Workspace when its pending marker cannot be written', async () => {
    const dir = await makeDir('pending-marker-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 2 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/selected bootstrap marker failure/)
    expect(result.registry.list()).toEqual([])
    expect(pool.media.get('workspace')!.tables.get('workspaces')?.size ?? 0).toBe(0)
  })

  it('rolls back a record when registry-order persistence fails', async () => {
    const dir = await makeDir('order-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/marker failure/)
    expect(result.registry.list()).toEqual([])
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(0)
  })

  it('reports both order and rollback failures while retaining the recoverable record', async () => {
    const dir = await makeDir('rollback-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3, deleteAt: 1 }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
  })

  it('reports a record write and pending-marker rollback failure together', async () => {
    const dir = await makeDir('record-marker-rollback-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { putAt: 1, globalAt: 3 }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(storedState(pool)).toMatchObject({
      pendingMutation: { operation: 'create' },
    })
  })

  it('reports an order write and pending-marker rollback failure together', async () => {
    const dir = await makeDir('order-marker-rollback-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: [3, 4] }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(storedState(pool)).toMatchObject({
      pendingMutation: { operation: 'create' },
    })
  })

  it('deletes only the registration and leaves its directory and session headers untouched', async () => {
    const dir = await makeDir('delete-registration')
    const result = await harness({ sessions: [header('kept-session', dir)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('kept-session'))

    await expect(result.registry.delete(workspace.id)).resolves.toBe(true)
    await expect(result.registry.delete(workspace.id)).resolves.toBe(false)
    expect(result.registry.get(workspace.id)).toBeUndefined()
    expect(result.registry.list()).toEqual([])
    expect(storedState(result.pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })
    expect(result.pool.media.get('workspace')!.tables.get('workspaces')!.has(workspace.id)).toBe(false)
    await expect(realpath(dir)).resolves.toBe(dir)
    expect(result.list).toHaveBeenCalledTimes(1)
    expect(result.open).not.toHaveBeenCalled()
    expect(result.stat).not.toHaveBeenCalled()

    const reregistered = await result.registry.create(dir)
    expect(reregistered.id).not.toBe(workspace.id)
    expect(reregistered.path).toBe(dir)
    expect(reregistered.sessionIds).toEqual([])
  })

  it('rolls registry order and cache back when record deletion fails', async () => {
    const dir = await makeDir('delete-rollback')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { deleteAt: 1 }),
    })
    const workspace = await result.registry.create(dir)

    await expect(result.registry.delete(workspace.id)).rejects.toThrow(/selected rollback delete failure/)
    expect(result.registry.get(workspace.id)).toBe(workspace)
    expect(result.registry.list()).toEqual([workspace])
    expect(storedState(pool).workspaceIds).toEqual([workspace.id])
    expect(storedRecord(pool, workspace.id)).toMatchObject({ path: dir })
  })

  it('commits deletion and leaves a recoverable marker when marker cleanup fails', async () => {
    const dir = await makeDir('delete-marker-cleanup')
    const pool = new MemoryMediaPool()
    const first = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 5 }),
    })
    const workspace = await first.registry.create(dir)

    await expect(first.registry.delete(workspace.id)).resolves.toBe(true)
    expect(first.registry.list()).toEqual([])
    expect(storedState(pool)).toEqual({
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      pendingMutation: { operation: 'delete', workspaceId: workspace.id },
    })
    const reregistered = await first.registry.create(dir)
    expect(reregistered.id).not.toBe(workspace.id)
    expect(storedState(pool)).toEqual({
      initialized: true,
      workspaceIds: [reregistered.id],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    })
    await first.fiber.dispose()

    const restarted = await harness({ pool })
    expect(restarted.registry.list().map(item => item.id)).toEqual([reregistered.id])
  })

  it('keeps the failed deletion unpublished when record and order rollback both fail', async () => {
    const dir = await makeDir('delete-double-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { deleteAt: 1, globalAt: 5 }),
    })
    const workspace = await result.registry.create(dir)

    await expect(result.registry.delete(workspace.id)).rejects.toBeInstanceOf(AggregateError)
    expect(result.registry.get(workspace.id)).toBeUndefined()
    expect(storedState(pool)).toMatchObject({
      workspaceIds: [],
      pendingMutation: { operation: 'delete', workspaceId: workspace.id },
    })
  })

  it('rejects table access before the registry has started', async () => {
    const dir = await makeDir('unstarted')
    const registry = new WorkspaceRegistry(new Context())
    await expect(registry.create(dir)).rejects.toThrow(/not started/)
    expect(() => registry.list()).toThrow(/not started/)
    const internals = registry as unknown as { requireTable(): unknown }
    expect(() => internals.requireTable()).toThrow(/not started/)
  })
})

describe('Workspace registry ordering', () => {
  it('moves a workspace before an anchor or to the end and restores that order after restart', async () => {
    const firstDir = await makeDir('order-first')
    const secondDir = await makeDir('order-second')
    const thirdDir = await makeDir('order-third')
    const result = await harness()
    const first = await result.registry.create(firstDir)
    const second = await result.registry.create(secondDir)
    const third = await result.registry.create(thirdDir)
    expect(result.registry.list().map(item => item.id)).toEqual([third.id, second.id, first.id])

    await expect(result.registry.insertBefore(first.id, second.id))
      .resolves.toEqual([third.id, first.id, second.id])
    await expect(result.registry.insertBefore(third.id))
      .resolves.toEqual([first.id, second.id, third.id])
    expect(storedState(result.pool).workspaceIds).toEqual([first.id, second.id, third.id])

    const restarted = await harness({ pool: result.pool })
    expect(restarted.registry.list().map(item => item.id)).toEqual([first.id, second.id, third.id])
  })

  it('keeps self-anchored and already-positioned moves write-free and rejects unknown ids', async () => {
    const firstDir = await makeDir('order-noop-first')
    const secondDir = await makeDir('order-noop-second')
    const result = await harness()
    const first = await result.registry.create(firstDir)
    const second = await result.registry.create(secondDir)
    const written = result.changes.length

    await result.registry.insertBefore(second.id, second.id)
    await result.registry.insertBefore(second.id, first.id)
    await result.registry.insertBefore(first.id)
    expect(result.changes).toHaveLength(written)
    expect(result.registry.list().map(item => item.id)).toEqual([second.id, first.id])

    await expect(result.registry.insertBefore(WorkspaceId('missing')))
      .rejects.toBeInstanceOf(WorkspaceOrderInvalidError)
    await expect(result.registry.insertBefore(second.id, WorkspaceId('missing-anchor')))
      .rejects.toMatchObject({ workspaceId: 'missing-anchor' })
    expect(result.changes).toHaveLength(written)
  })
})

describe('Workspace session ordering', () => {
  it('prepends new attaches and keeps repeat attach idempotent', async () => {
    const dir = await makeDir('attach-order')
    const result = await harness()
    result.setSessions([
      header('s1', dir, 1),
      header('s2', dir, 2),
    ])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    await workspace.attachSession(SessionId('s2'))
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
    await workspace.attachSession(SessionId('s1'))
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['s2', 's1'])
  })

  it('moves one id before an anchor or to the end, durably', async () => {
    const dir = await makeDir('insert-before')
    const result = await harness()
    result.setSessions([header('s1', dir, 1), header('s2', dir, 2), header('s3', dir, 3)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    await workspace.attachSession(SessionId('s2'))
    await workspace.attachSession(SessionId('s3'))
    expect(workspace.sessionIds).toEqual(['s3', 's2', 's1'])

    await workspace.insertSessionBefore(SessionId('s1'), SessionId('s2'))
    expect(workspace.sessionIds).toEqual(['s3', 's1', 's2'])
    await workspace.insertSessionBefore(SessionId('s3'))
    expect(workspace.sessionIds).toEqual(['s1', 's2', 's3'])
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['s1', 's2', 's3'])
  })

  it('treats self-anchored and already-in-place moves as no-ops without writing', async () => {
    const dir = await makeDir('insert-noop')
    const result = await harness()
    result.setSessions([header('s1', dir, 1), header('s2', dir, 2)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    await workspace.attachSession(SessionId('s2'))
    const written = result.changes.length

    await workspace.insertSessionBefore(SessionId('s1'), SessionId('s1'))
    await workspace.insertSessionBefore(SessionId('s2'), SessionId('s1'))
    await workspace.insertSessionBefore(SessionId('s1'))
    await workspace.detachSession(SessionId('absent'))
    expect(result.changes).toHaveLength(written)
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
  })

  it('rejects moves naming an unaccounted session or anchor', async () => {
    const dir = await makeDir('insert-invalid')
    const result = await harness()
    result.setSessions([header('s1', dir, 1)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    const written = result.changes.length

    await expect(workspace.insertSessionBefore(SessionId('ghost')))
      .rejects.toBeInstanceOf(WorkspaceMoveInvalidError)
    await expect(workspace.insertSessionBefore(SessionId('s1'), SessionId('ghost')))
      .rejects.toThrow(/anchor session is not accounted/)
    expect(result.changes).toHaveLength(written)
    expect(workspace.sessionIds).toEqual(['s1'])
  })

  it('validates a lazy live session without requiring it in persistence.list()', async () => {
    const dir = await makeDir('live')
    const result = await harness({ sessions: [], liveSessions: [header('live', dir, 1)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('live'))
    expect(workspace.sessionIds).toEqual(['live'])
    expect(result.list).toHaveBeenCalledTimes(1)
  })

  it('rejects mismatched, missing, unresolved, non-directory, and unknown cwd facts', async () => {
    const dir = await makeDir('strict')
    const elsewhere = await makeDir('elsewhere')
    const gone = await makeDir('gone')
    const file = join(base, 'cwd-file')
    await writeFile(file, 'file')
    const result = await harness()
    result.setSessions([
      header('mismatch', elsewhere),
      header('no-cwd'),
      header('gone', gone),
      header('file', file),
    ])
    await rm(gone, { recursive: true })
    const workspace = await result.registry.create(dir)
    await expect(workspace.attachSession(SessionId('mismatch'))).rejects.toThrow(/resolves to/)
    await expect(workspace.attachSession(SessionId('no-cwd'))).rejects.toThrow(/no cwd/)
    await expect(workspace.attachSession(SessionId('gone'))).rejects.toThrow(/does not resolve/)
    await expect(workspace.attachSession(SessionId('file'))).rejects.toThrow(/not a directory/)
    await expect(workspace.attachSession(SessionId('unknown'))).rejects.toThrow(/no such session/)
    expect(workspace.sessionIds).toEqual([])
  })

  it('decides detach/attach membership at domain write-chain slots', async () => {
    const dir = await makeDir('race')
    const result = await harness({ sessions: [header('s1', dir)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    const detached = workspace.detachSession(SessionId('s1'))
    const attached = workspace.attachSession(SessionId('s1'))
    await Promise.all([detached, attached])
    expect(workspace.sessionIds).toEqual(['s1'])
  })

})

describe('header-validated membership projection', () => {
  it('preserves owned sessions and manual order after directory removal and restart', async () => {
    const dir = await makeDir('removed-owned')
    const sessions = [header('first', dir), header('second', dir)]
    const initial = await harness()
    onTestFinished(() => initial.ctx.fiber.dispose())
    initial.setSessions(sessions)
    const workspace = await initial.registry.create(dir)
    await workspace.attachSession(SessionId('first'))
    await workspace.attachSession(SessionId('second'))
    await initial.ctx.fiber.dispose()
    await rm(dir, { recursive: true })

    const restarted = await harness({ pool: initial.pool, sessions: [...sessions, header('unowned', dir)] })
    onTestFinished(() => restarted.ctx.fiber.dispose())
    const restored = restarted.registry.get(workspace.id)!
    expect(restored.sessionIds).toEqual(['second', 'first'])
    expect(await restored.status()).toBe('missing-dir')
    await restored.setTitle('Still owned')
    await restored.insertSessionBefore(SessionId('first'), SessionId('second'))
    expect(storedRecord(initial.pool, workspace.id).sessionIds).toEqual(['first', 'second'])
    await expect(restored.attachSession(SessionId('unowned'))).rejects.toThrow(/does not resolve/)
    expect(restored.sessionIds).toEqual(['first', 'second'])
    await restarted.ctx.fiber.dispose()

    const again = await harness({ pool: initial.pool, sessions })
    onTestFinished(() => again.ctx.fiber.dispose())
    expect(again.registry.get(workspace.id)!.sessionIds).toEqual(['first', 'second'])
  })

  it('preserves an owned session when its symlink target disappears without bootstrapping missing paths', async () => {
    const target = await makeDir('removed-symlink-target')
    const alias = join(base, 'removed-symlink-alias')
    await symlink(target, alias, 'junction')
    const sessions = [header('linked', alias)]
    const initial = await harness()
    onTestFinished(() => initial.ctx.fiber.dispose())
    initial.setSessions(sessions)
    const workspace = await initial.registry.create(target)
    await workspace.attachSession(SessionId('linked'))
    await initial.ctx.fiber.dispose()
    await rm(target, { recursive: true })

    const restarted = await harness({ pool: initial.pool, sessions })
    onTestFinished(() => restarted.ctx.fiber.dispose())
    expect(restarted.registry.get(workspace.id)!.sessionIds).toEqual(['linked'])
    const fresh = await harness({ sessions })
    onTestFinished(() => fresh.ctx.fiber.dispose())
    expect(fresh.registry.list()).toEqual([])
  })

  it('preserves an owned session when the directory disappears between realpath and stat', async () => {
    const dir = await makeDir('stat-missing')
    const id = WorkspaceId('stat-missing-workspace')
    const pool = storedPool([[id, record(dir, ['kept'])]], { initialized: true, workspaceIds: [id] })
    const normalize = workspacePaths.realpathNormalize
    const spy = vi.spyOn(workspacePaths, 'realpathNormalize').mockImplementation(async (path) => {
      const canonical = await normalize(path)
      if (path === dir) await rm(dir, { recursive: true })
      return canonical
    })
    onTestFinished(() => { spy.mockRestore() })
    const result = await harness({ pool, sessions: [header('kept', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    expect(result.registry.get(id)!.sessionIds).toEqual(['kept'])
  })

  it.each(['EACCES', 'ELOOP', 'ENOTDIR'])('does not preserve candidates after a %s path failure', async (code) => {
    const dir = await makeDir(`path-error-${code}`)
    const id = WorkspaceId(`path-error-${code}`)
    const pool = storedPool([[id, record(dir, ['invalid'])]], { initialized: true, workspaceIds: [id] })
    const spy = vi.spyOn(workspacePaths, 'realpathNormalize').mockRejectedValue(Object.assign(new Error(code), { code }))
    onTestFinished(() => { spy.mockRestore() })
    const result = await harness({ pool, sessions: [header('invalid', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    const workspace = result.registry.get(id)!
    expect(workspace.sessionIds).toEqual([])
    await workspace.setTitle('Pruned')
    expect(storedRecord(pool, id).sessionIds).toEqual([])
  })

  it('clears the missing-path exemption when a later header index resolves elsewhere or becomes invalid', async () => {
    const dir = await makeDir('reindexed-missing')
    const elsewhere = await makeDir('reindexed-elsewhere')
    const id = WorkspaceId('reindexed-workspace')
    const pool = storedPool([[id, record(dir, ['kept'])]], { initialized: true, workspaceIds: [id] })
    await rm(dir, { recursive: true })
    const result = await harness({ pool, sessions: [header('kept', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    const workspace = result.registry.get(id)!
    expect(workspace.sessionIds).toEqual(['kept'])
    result.setSessions([header('kept', elsewhere), header('trigger-one', elsewhere)])
    await result.registry.pinSession(SessionId('trigger-one'))
    expect(workspace.sessionIds).toEqual([])
    result.setSessions([header('kept', dir), header('trigger-two', elsewhere)])
    await result.registry.pinSession(SessionId('trigger-two'))
    expect(workspace.sessionIds).toEqual(['kept'])
    result.setSessions([header('kept'), header('trigger-three', elsewhere)])
    await result.registry.pinSession(SessionId('trigger-three'))
    expect(workspace.sessionIds).toEqual([])
    await workspace.setTitle('Pruned')
    expect(storedRecord(pool, id).sessionIds).toEqual([])
  })

  it('filters absent headers and invalid cwd facts while retaining only missing-directory candidates', async () => {
    const dir = await makeDir('candidate-validation')
    const elsewhere = await makeDir('candidate-elsewhere')
    const missing = join(base, 'candidate-missing')
    const file = join(base, 'candidate-file')
    await writeFile(file, 'not a directory')
    const id = WorkspaceId('candidate-validation')
    const pool = storedPool(
      [[id, record(dir, ['missing-dir', 'no-header', 'no-cwd', 'relative', 'file', 'elsewhere'])]],
      { initialized: true, workspaceIds: [id] },
    )
    const result = await harness({
      pool,
      sessions: [
        header('missing-dir', missing), header('no-cwd'), header('relative', 'relative-missing'),
        header('file', file), header('elsewhere', elsewhere), header('unowned', missing),
      ],
    })
    onTestFinished(() => result.ctx.fiber.dispose())
    const workspace = result.registry.get(id)!
    expect(workspace.sessionIds).toEqual(['missing-dir'])
    await workspace.setTitle('Validated')
    expect(storedRecord(pool, id).sessionIds).toEqual(['missing-dir'])
  })

  it('can detach and reattach a missing-directory candidate after the directory is restored', async () => {
    const dir = await makeDir('reattach-restored')
    const id = WorkspaceId('reattach-restored')
    const pool = storedPool([[id, record(dir, ['restored'])]], { initialized: true, workspaceIds: [id] })
    await rm(dir, { recursive: true })
    const result = await harness({ pool, sessions: [header('restored', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    const workspace = result.registry.get(id)!
    await workspace.detachSession(SessionId('restored'))
    expect(workspace.sessionIds).toEqual([])
    await mkdir(dir)
    await workspace.attachSession(SessionId('restored'))
    expect(workspace.sessionIds).toEqual(['restored'])
    expect(await workspace.status()).toBe('ok')
  })

  it('requires both candidate id and matching canonical cwd without re-reading on list()', async () => {
    const owned = await makeDir('owned')
    const elsewhere = await makeDir('projection-elsewhere')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000001')
    const pool = storedPool(
      [[id, record(owned, ['good', 'mismatch', 'missing'])]],
      { initialized: true, workspaceIds: [id] },
    )
    const result = await harness({
      pool,
      sessions: [
        header('good', owned),
        header('mismatch', elsewhere),
        header('cwd-only', owned),
      ],
    })
    const workspace = result.registry.list()[0]!
    expect(workspace.sessionIds).toEqual(['good'])
    expect(result.registry.list()[0]!.sessionIds).toEqual(['good'])
    expect(result.list).toHaveBeenCalledTimes(1)
    expect(storedRecord(pool, id).sessionIds).toEqual(['good', 'mismatch', 'missing'])

    await workspace.setTitle('pruned')
    expect(storedRecord(pool, id).sessionIds).toEqual(['good'])
    expect(workspace.sessionIds).not.toContain('cwd-only')
  })

  it('rejects duplicate candidate ownership, duplicate paths, and initialized order drift', async () => {
    const first = await makeDir('corrupt-first')
    const second = await makeDir('corrupt-second')
    const firstId = '00000000-0000-4000-8000-000000000002'
    const secondId = '00000000-0000-4000-8000-000000000003'
    const duplicateSession = storedPool(
      [[firstId, record(first, ['dup'])], [secondId, record(second, ['dup'])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId), WorkspaceId(secondId)] },
    )
    await expect(harness({ pool: duplicateSession })).rejects.toThrow(/accounted/)

    const duplicatePath = storedPool(
      [[firstId, record(first, [])], [secondId, record(first, [])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId), WorkspaceId(secondId)] },
    )
    await expect(harness({ pool: duplicatePath })).rejects.toThrow(/claimed/)

    const orphan = storedPool(
      [[firstId, record(first, [])], [secondId, record(second, [])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId)] },
    )
    await expect(harness({ pool: orphan })).rejects.toThrow(/absent from registry order/)

    const repeated = storedPool(
      [[firstId, record(first, [])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId), WorkspaceId(firstId)] },
    )
    await expect(harness({ pool: repeated })).rejects.toThrow(/repeats workspace/)

    const missing = storedPool(
      [],
      { initialized: true, workspaceIds: [WorkspaceId(firstId)] },
    )
    await expect(harness({ pool: missing })).rejects.toThrow(/references missing workspace/)
  })

  it('fails list if the durable order and entity cache are externally diverged', async () => {
    const dir = await makeDir('cache-diverged')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    const internals = result.registry as unknown as { entities: Map<WorkspaceId, unknown> }
    internals.entities.delete(workspace.id)
    expect(() => result.registry.list()).toThrow(/references missing workspace/)
  })

  it('recovers only an explicitly marked interrupted create or delete', async () => {
    const createDir = await makeDir('pending-create')
    const deleteDir = await makeDir('pending-delete')
    const createId = WorkspaceId('00000000-0000-4000-8000-000000000004')
    const deleteId = WorkspaceId('00000000-0000-4000-8000-000000000005')

    const interruptedCreate = storedPool(
      [[createId, record(createDir, [])]],
      {
        initialized: true,
        workspaceIds: [],
        pendingMutation: { operation: 'create', workspaceId: createId },
      },
    )
    const createRecovery = await harness({ pool: interruptedCreate })
    expect(createRecovery.registry.list()).toEqual([])
    expect(interruptedCreate.media.get('workspace')!.tables.get('workspaces')!.has(createId)).toBe(false)
    expect(storedState(interruptedCreate)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })

    const interruptedDelete = storedPool(
      [[deleteId, record(deleteDir, [])]],
      {
        initialized: true,
        workspaceIds: [],
        pendingMutation: { operation: 'delete', workspaceId: deleteId },
      },
    )
    const deleteRecovery = await harness({ pool: interruptedDelete })
    expect(deleteRecovery.registry.list()).toEqual([])
    expect(interruptedDelete.media.get('workspace')!.tables.get('workspaces')!.has(deleteId)).toBe(false)
    expect(storedState(interruptedDelete)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })

    const corruptPending = storedPool(
      [[deleteId, record(deleteDir, [])]],
      {
        initialized: true,
        workspaceIds: [deleteId],
        pendingMutation: { operation: 'delete', workspaceId: deleteId },
      },
    )
    await expect(harness({ pool: corruptPending })).rejects.toThrow(/still present in registry order/)
  })
})

describe('workspace mutation and status', () => {
  it('keeps createdAt stable, advances updatedAt, and preserves snapshot on write failure', async () => {
    const dir = await makeDir('timestamps')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    const createdAt = workspace.createdAt
    expect(workspace.updatedAt).toBe(createdAt)
    await workspace.setTitle('kept')
    expect(workspace.createdAt).toBe(createdAt)
    expect(Date.parse(workspace.updatedAt)).toBeGreaterThanOrEqual(Date.parse(createdAt))
    result.pool.failNextWrites = 1
    await expect(workspace.setTitle('lost')).rejects.toThrow(/injected/)
    expect(workspace.title).toBe('kept')
  })

  it('reports directory disappearance without mutating the workspace', async () => {
    const dir = await makeDir('vanishing')
    const { registry } = await harness()
    const workspace = await registry.create(dir)
    expect(await workspace.status()).toBe('ok')
    await rm(dir, { recursive: true })
    expect(await workspace.status()).toBe('missing-dir')
    await writeFile(dir, 'now a file')
    expect(await workspace.status()).toBe('missing-dir')
    expect(registry.get(workspace.id)).toBe(workspace)
  })
})

describe('registry-global session archive', () => {
  it('archives durably in order, idempotently skips repeats, and leaves accounting untouched', async () => {
    const dir = await makeDir('archive-home')
    const result = await harness({ sessions: [header('kept', dir, 100), header('gone', dir, 200)] })
    const workspace = result.registry.list()[0]!
    expect(result.registry.archivedSessionIds).toEqual([])

    await result.registry.archiveSession(SessionId('gone'))
    expect(result.registry.archivedSessionIds).toEqual(['gone'])
    // Archiving is a display-set write: the workspace account keeps the id.
    expect(workspace.sessionIds).toContain('gone')
    expect(storedState(result.pool).archivedSessionIds).toEqual(['gone'])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.archiveSession(SessionId('gone'))
    expect(result.registry.archivedSessionIds).toEqual(['gone'])
    // The idempotent repeat neither rewrites the medium nor emits a change.
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)

    await result.registry.archiveSession(SessionId('kept'))
    expect(result.registry.archivedSessionIds).toEqual(['gone', 'kept'])
  })

  it('accepts unaccounted and live sessions but rejects unknown ids without writing', async () => {
    const dir = await makeDir('archive-strays')
    const live = await makeDir('archive-live')
    const result = await harness({
      sessions: [header('stray', dir, 100)],
      liveSessions: [header('live-only', live, 200)],
    })
    await result.registry.archiveSession(SessionId('stray'))
    await result.registry.archiveSession(SessionId('live-only'))
    expect(result.registry.archivedSessionIds).toEqual(['stray', 'live-only'])

    await expect(result.registry.archiveSession(SessionId('ghost')))
      .rejects.toThrow(/cannot archive session 'ghost'/)
    expect(storedState(result.pool).archivedSessionIds).toEqual(['stray', 'live-only'])
  })

  it('propagates a persistence-listing failure instead of reporting an unknown session', async () => {
    const result = await harness({ sessions: [] })
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))
    // The storage fault is the error — never WorkspaceUnknownSessionError,
    // which the API layer would misreport as session-not-found.
    await expect(result.registry.archiveSession(SessionId('unlisted')))
      .rejects.toThrow(/persistence backend down/)
    expect(storedState(result.pool).archivedSessionIds).toEqual([])
  })

  it('refuses a session the activity waterfall reports active and writes nothing', async () => {
    const dir = await makeDir('archive-active')
    const result = await harness({ sessions: [header('busy', dir, 100), header('quiet', dir, 200)] })
    const asked: SessionId[] = []
    result.ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      asked.push(sessionId)
      const rest = await next()
      return sessionId === 'busy'
        ? [{ kind: 'probe' }, { kind: 'probe-items', items: [{ id: 'item-1', label: 'build' }] }, ...rest]
        : rest
    })

    await expect(result.registry.archiveSession(SessionId('busy'))).rejects.toMatchObject({
      name: 'WorkspaceActiveSessionError',
      sessionId: 'busy',
      activity: [{ kind: 'probe' }, { kind: 'probe-items', items: [{ id: 'item-1', label: 'build' }] }],
    })
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(storedState(result.pool).archivedSessionIds).toEqual([])
    expect(result.changes.filter(change => change.table === '')).toEqual([])

    await result.registry.archiveSession(SessionId('quiet'))
    expect(result.registry.archivedSessionIds).toEqual(['quiet'])
    expect(asked).toEqual(['busy', 'quiet'])

    // The idempotent repeat resolves before any activity question is asked.
    await result.registry.archiveSession(SessionId('quiet'))
    expect(asked).toEqual(['busy', 'quiet'])
  })

  it('with stopActivity, writes the archive and then asks providers to stop, even when one of them fails', async () => {
    const dir = await makeDir('archive-stop')
    const result = await harness({ sessions: [header('busy', dir, 100)] })
    const order: string[] = []
    result.ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      order.push(`activity:${sessionId}`)
      return [{ kind: 'probe' }, ...(await next())]
    })
    result.ctx.on('workspace/session-stop', ({ sessionId }) => { order.push(`stop:${sessionId}`) })
    result.ctx.on('workspace/session-stop', () => { throw new Error('job kill exploded') })
    result.ctx.on('domain/changed', (change) => { if (change.table === '') order.push('write') })
    const warn = vi.spyOn(result.ctx.logger, 'warn').mockImplementation(() => {})

    await result.registry.archiveSession(SessionId('busy'), { stopActivity: true })
    expect(result.registry.archivedSessionIds).toEqual(['busy'])
    expect(storedState(result.pool).archivedSessionIds).toEqual(['busy'])
    // The archive write lands first, so a provider's gate sees the archived
    // set before any stop-induced wake; the activity question is not asked
    // because the caller already chose to stop what runs.
    expect(order).toEqual(['write', 'stop:busy'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('job kill exploded'))

    // A repeat resolves before stopping anything again.
    order.length = 0
    await result.registry.archiveSession(SessionId('busy'), { stopActivity: true })
    expect(order).toEqual([])
    // An unknown session is still refused before any provider is asked to stop.
    await expect(result.registry.archiveSession(SessionId('ghost'), { stopActivity: true }))
      .rejects.toThrow(/cannot archive session 'ghost'/)
    expect(order).toEqual([])
  })

  it('asks about activity only after the session is known, and archives when every listener delegates', async () => {
    const dir = await makeDir('archive-quiet')
    const result = await harness({ sessions: [header('known', dir, 100)] })
    const asked: SessionId[] = []
    result.ctx.on('workspace/session-activity', ({ sessionId }, next) => {
      asked.push(sessionId)
      return next()
    })
    await expect(result.registry.archiveSession(SessionId('ghost')))
      .rejects.toThrow(/cannot archive session 'ghost'/)
    expect(asked).toEqual([])

    await result.registry.archiveSession(SessionId('known'))
    expect(asked).toEqual(['known'])
    expect(result.registry.archivedSessionIds).toEqual(['known'])
  })

  it('restores the archive set across restarts and defaults it for pre-field media', async () => {
    const dir = await makeDir('archive-restart')
    const pool = new MemoryMediaPool()
    const first = await harness({ pool, sessions: [header('s1', dir, 100)] })
    await first.registry.archiveSession(SessionId('s1'))
    await first.fiber.dispose()

    const second = await harness({ pool, sessions: [header('s1', dir, 100)] })
    expect(second.registry.archivedSessionIds).toEqual(['s1'])
    await second.fiber.dispose()

    // A medium written before the field existed parses through the schema default.
    const legacyId = WorkspaceId('00000000-0000-4000-8000-00000000000a')
    const legacy = storedPool(
      [[legacyId, record(dir, [])]],
      { initialized: true, workspaceIds: [legacyId] },
    )
    const upgraded = await harness({ pool: legacy })
    expect(upgraded.registry.archivedSessionIds).toEqual([])
  })
})

describe('registry-global session unarchive', () => {
  it('unarchives durably in order, idempotently skips absent ids, and leaves accounting untouched', async () => {
    const dir = await makeDir('unarchive-home')
    const result = await harness({
      sessions: [header('one', dir, 100), header('two', dir, 200), header('three', dir, 300)],
    })
    const workspace = result.registry.list()[0]!
    await result.registry.archiveSession(SessionId('one'))
    await result.registry.archiveSession(SessionId('two'))
    await result.registry.archiveSession(SessionId('three'))
    expect(result.registry.archivedSessionIds).toEqual(['one', 'two', 'three'])

    await result.registry.unarchiveSession(SessionId('two'))
    // Removal keeps the survivors in archive order.
    expect(result.registry.archivedSessionIds).toEqual(['one', 'three'])
    // Unarchiving is a display-set write: the workspace account keeps the id.
    expect(workspace.sessionIds).toContain('two')
    expect(storedState(result.pool).archivedSessionIds).toEqual(['one', 'three'])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.unarchiveSession(SessionId('two'))
    expect(result.registry.archivedSessionIds).toEqual(['one', 'three'])
    // The absent-id repeat neither rewrites the medium nor emits a change.
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)

    await result.registry.unarchiveSession(SessionId('never-archived'))
    expect(result.registry.archivedSessionIds).toEqual(['one', 'three'])
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)
  })

  it('unarchives an entry whose session is gone without consulting session persistence', async () => {
    const dir = await makeDir('unarchive-vanished')
    const result = await harness({ sessions: [header('vanished', dir, 100)] })
    await result.registry.archiveSession(SessionId('vanished'))
    result.setSessions([])
    const listingsBefore = result.list.mock.calls.length
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))

    // Removing an id cannot introduce an unknown one, so the archive entry
    // resolves even though no session backs it and no listing runs.
    await expect(result.registry.unarchiveSession(SessionId('vanished'))).resolves.toBeUndefined()
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(result.list.mock.calls.length).toBe(listingsBefore)
  })

  it('keeps the surviving archive set across restarts', async () => {
    const dir = await makeDir('unarchive-restart')
    const pool = new MemoryMediaPool()
    const sessions = [header('kept', dir, 100), header('restored', dir, 200)]
    const first = await harness({ pool, sessions })
    await first.registry.archiveSession(SessionId('kept'))
    await first.registry.archiveSession(SessionId('restored'))
    await first.registry.unarchiveSession(SessionId('restored'))
    await first.fiber.dispose()

    const second = await harness({ pool, sessions })
    expect(second.registry.archivedSessionIds).toEqual(['kept'])
  })
})

describe('registry-global session pin', () => {
  it('pins durably in prepend order, idempotently skips repeats, and leaves accounting untouched', async () => {
    const dir = await makeDir('pin-home')
    const result = await harness({ sessions: [header('first', dir, 100), header('second', dir, 200)] })
    const workspace = result.registry.list()[0]!
    expect(result.registry.pinnedSessionIds).toEqual([])

    await result.registry.pinSession(SessionId('first'))
    expect(result.registry.pinnedSessionIds).toEqual(['first'])
    const firstEntry = result.registry.pinnedSessionIds[0]!
    expect(firstEntry).toEqual(SessionId('first'))
    // Pinning is a display-set write: the workspace account keeps the id.
    expect(workspace.sessionIds).toContain('first')
    expect(storedState(result.pool).pinnedSessionIds).toEqual([firstEntry])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.pinSession(SessionId('first'))
    expect(result.registry.pinnedSessionIds).toEqual([firstEntry])
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)

    // The most recent pin lands first (display order).
    await result.registry.pinSession(SessionId('second'))
    expect(result.registry.pinnedSessionIds).toEqual(['second', 'first'])
    expect(storedState(result.pool).pinnedSessionIds).toEqual([
      SessionId('second'), SessionId('first'),
    ])
  })

  it('rejects pinning archived and unknown sessions without writing', async () => {
    const dir = await makeDir('pin-rejects')
    const result = await harness({ sessions: [header('stored', dir, 100)] })
    await result.registry.archiveSession(SessionId('stored'))

    await expect(result.registry.pinSession(SessionId('stored')))
      .rejects.toThrow(/cannot pin session 'stored': the session is archived/)
    await expect(result.registry.pinSession(SessionId('ghost')))
      .rejects.toThrow(/cannot pin session 'ghost'/)
    expect(storedState(result.pool).pinnedSessionIds).toEqual([])
  })

  it('propagates a persistence-listing failure instead of reporting an unknown session', async () => {
    const result = await harness({ sessions: [] })
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))
    // The storage fault is the error — never WorkspaceUnknownSessionError,
    // which the API layer would misreport as session-not-found.
    await expect(result.registry.pinSession(SessionId('unlisted')))
      .rejects.toThrow(/persistence backend down/)
    expect(storedState(result.pool).pinnedSessionIds).toEqual([])
  })

  it('archiving drops the pin in the same durable write', async () => {
    const dir = await makeDir('pin-then-archive')
    const result = await harness({ sessions: [header('s1', dir, 100), header('s2', dir, 200)] })
    await result.registry.pinSession(SessionId('s1'))
    await result.registry.pinSession(SessionId('s2'))

    await result.registry.archiveSession(SessionId('s1'))
    expect(result.registry.pinnedSessionIds).toEqual(['s2'])
    expect(result.registry.archivedSessionIds).toEqual(['s1'])
    const stored = storedState(result.pool)
    expect(stored.pinnedSessionIds).toEqual(['s2'])
    expect(stored.archivedSessionIds).toEqual(['s1'])
  })

  it('restores the pin set across restarts', async () => {
    const dir = await makeDir('pin-restart')
    const pool = new MemoryMediaPool()
    const sessions = [header('kept', dir, 100)]
    const first = await harness({ pool, sessions })
    await first.registry.pinSession(SessionId('kept'))
    const pinned = [...first.registry.pinnedSessionIds]
    await first.fiber.dispose()

    const second = await harness({ pool, sessions })
    expect(second.registry.pinnedSessionIds).toEqual(pinned)
  })

})

describe('registry-global session unpin', () => {
  it('unpins durably in place and idempotently skips absent ids', async () => {
    const dir = await makeDir('unpin-home')
    const result = await harness({
      sessions: [header('one', dir, 100), header('two', dir, 200), header('three', dir, 300)],
    })
    await result.registry.pinSession(SessionId('one'))
    await result.registry.pinSession(SessionId('two'))
    await result.registry.pinSession(SessionId('three'))
    expect(result.registry.pinnedSessionIds).toEqual(['three', 'two', 'one'])

    await result.registry.unpinSession(SessionId('two'))
    // Removal keeps the survivors in pin order.
    expect(result.registry.pinnedSessionIds).toEqual(['three', 'one'])
    expect(storedState(result.pool).pinnedSessionIds).toEqual(['three', 'one'])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.unpinSession(SessionId('two'))
    expect(result.registry.pinnedSessionIds).toEqual(['three', 'one'])
    // The absent-id repeat neither rewrites the medium nor emits a change.
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)
  })

  it('unpins an entry whose session is gone without consulting session persistence', async () => {
    const dir = await makeDir('unpin-vanished')
    const result = await harness({ sessions: [header('vanished', dir, 100)] })
    await result.registry.pinSession(SessionId('vanished'))
    result.setSessions([])
    const listingsBefore = result.list.mock.calls.length
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))

    // Removing an id cannot introduce an unknown one, so the pin entry
    // resolves even though no session backs it and no listing runs.
    await expect(result.registry.unpinSession(SessionId('vanished'))).resolves.toBeUndefined()
    expect(result.registry.pinnedSessionIds).toEqual([])
    expect(result.list.mock.calls.length).toBe(listingsBefore)
  })
})

describe('first-use Workspace preparation', () => {
  const contexts: Context[] = []

  afterEach(async () => {
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  })

  async function firstUse(options: HarnessOptions = {}) {
    const directoryRoot = await makeDir('first-use')
    const result = await harness({ liveSessions: [], ...options })
    contexts.push(result.ctx)
    const resolveDirectory = vi.fn(async () => join(directoryRoot, 'nested', 'Workspace'))
    return { ...result, directoryRoot, resolveDirectory }
  }

  it('creates parent directories and resolves only one directory for concurrent initialization', async () => {
    const h = await firstUse()
    const laterDirectory = vi.fn(async () => { throw new Error('directory lookup unavailable') })
    const [first, repeated] = await Promise.all([
      h.registry.initializeDefault(h.resolveDirectory), h.registry.initializeDefault(laterDirectory),
    ])
    expect(first).toBeDefined()
    expect(repeated).toBe(first)
    expect(h.resolveDirectory).toHaveBeenCalledOnce()
    expect(laterDirectory).not.toHaveBeenCalled()
    expect(first?.path).toBe(await realpath(join(h.directoryRoot, 'nested', 'Workspace')))
    // The caller supplies no title: the initial one is the directory's final segment.
    expect(first?.title).toBe('Workspace')
    expect(h.registry.list()).toEqual([first])
    expect(storedState(h.pool).defaultWorkspaceId).toBe(first?.id)
    expect(h.ctx.sessions.list()).toEqual([])
    expect(h.open).not.toHaveBeenCalled()
  })

  it('reuses an existing directory without changing its contents', async () => {
    const h = await firstUse()
    const directory = join(h.directoryRoot, 'nested', 'Workspace')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'keep.txt'), 'keep')
    expect((await h.registry.initializeDefault(h.resolveDirectory))?.path).toBe(directory)
    const { readFile } = await import('node:fs/promises')
    expect(await readFile(join(directory, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('leaves initialization retryable when directory resolution fails', async () => {
    const h = await firstUse()
    h.resolveDirectory.mockRejectedValueOnce(new Error('lookup unavailable'))
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow('lookup unavailable')
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
    expect(await h.registry.initializeDefault(h.resolveDirectory)).toBeDefined()
  })

  it('rejects a relative candidate before creating its directory', async () => {
    const h = await firstUse()
    const candidate = join(h.directoryRoot, 'relative')
    h.resolveDirectory.mockResolvedValueOnce(relative(h.directoryRoot, candidate))
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow('fully qualified')
    await expect(realpath(candidate)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(h.registry.list()).toEqual([])
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
  })

  it('keeps the initialization marker across deletion and restart', async () => {
    const h = await firstUse()
    const workspace = (await h.registry.initializeDefault(h.resolveDirectory))!
    await workspace.setTitle('Renamed')
    expect((await h.registry.initializeDefault(h.resolveDirectory))?.title).toBe('Renamed')
    await h.registry.delete(workspace.id)
    await h.ctx.fiber.dispose()
    const restarted = await firstUse({ pool: h.pool })
    await expect(restarted.registry.initializeDefault(restarted.resolveDirectory)).resolves.toBeUndefined()
    expect(storedState(h.pool).defaultWorkspaceId).toBe(workspace.id)
    expect(restarted.registry.list()).toEqual([])
    expect(restarted.resolveDirectory).not.toHaveBeenCalled()
  })

  it.each(['persisted', 'live', 'archived'] as const)('refuses automatic creation for a %s cwd-less Session', async (kind) => {
    const history = header('old')
    const h = await firstUse(kind === 'persisted' ? { sessions: [history] } : { liveSessions: [history] })
    if (kind === 'archived') await h.registry.archiveSession(history.id)
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
    expect(h.registry.list()).toEqual([])
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
    expect(h.resolveDirectory).not.toHaveBeenCalled()
  })

  it('refuses a non-empty Workspace list and newly persisted history', async () => {
    const h = await firstUse()
    const explicit = await h.registry.create(h.directoryRoot)
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
    await h.registry.delete(explicit.id)
    h.setSessions([header('arrived')])
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
  })

  it('fails on a same-path file and remains eligible after it is removed', async () => {
    const h = await firstUse()
    const parent = join(h.directoryRoot, 'nested')
    await mkdir(parent)
    const path = join(parent, 'Workspace')
    await writeFile(path, 'occupied')
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow()
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
    expect(h.registry.list()).toEqual([])
    await rm(path)
    expect((await h.registry.initializeDefault(h.resolveDirectory))?.path).toBe(path)
  })

  it('titles the Workspace after the requested directory when that path is a symlink', async () => {
    const h = await firstUse()
    const target = join(h.directoryRoot, 'elsewhere')
    await mkdir(target)
    await mkdir(join(h.directoryRoot, 'nested'))
    await symlink(target, join(h.directoryRoot, 'nested', 'Workspace'), 'junction')
    const workspace = await h.registry.initializeDefault(h.resolveDirectory)
    expect(workspace?.path).toBe(await realpath(target))
    // Not 'elsewhere': the title names the directory the caller asked for, so
    // the caller can still recognize a Workspace it has not renamed.
    expect(workspace?.title).toBe('Workspace')
  })

  it.each(['persisted', 'live'] as const)('refuses registration when a %s Session appears during directory preparation', async (kind) => {
    const h = await firstUse()
    const arrived = header('arrived-during-preparation')
    if (kind === 'persisted') {
      h.list.mockResolvedValueOnce([]).mockResolvedValueOnce([
        { header: arrived, revision: SessionPersistenceRevision('arrived-revision') },
      ])
    } else {
      vi.spyOn(h.ctx.sessions, 'list').mockReturnValueOnce([]).mockReturnValueOnce([{ header: arrived }] as never)
    }
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
    expect(h.registry.list()).toEqual([])
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
  })

  it('does not infer an empty live Session store when the peer is unavailable', async () => {
    const h = await harness()
    contexts.push(h.ctx)
    const resolveDirectory = vi.fn(async () => { throw new Error('unexpected directory lookup') })
    await expect(h.registry.initializeDefault(resolveDirectory)).rejects.toThrow('Session store')
    expect(resolveDirectory).not.toHaveBeenCalled()
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
  })

  it('rolls back a failed final marker write and allows a retry', async () => {
    const pool = new MemoryMediaPool()
    const h = await firstUse({ pool, backend: selectiveFailureBackend(pool, { globalAt: 3 }) })
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow('marker failure')
    expect(h.registry.list()).toEqual([])
    expect(storedState(pool).defaultWorkspaceId).toBeUndefined()
    await expect(realpath(join(h.directoryRoot, 'nested', 'Workspace'))).resolves.toBe(join(h.directoryRoot, 'nested', 'Workspace'))
    expect(await h.registry.initializeDefault(h.resolveDirectory)).toBeDefined()
  })
})

// The registry knows no family: the providers merge theirs, and this suite merges its own.
declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    probe: true
    'probe-items': true
  }
}
