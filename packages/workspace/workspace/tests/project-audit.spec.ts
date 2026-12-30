import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry, { type ProjectAuditEvent } from '../src/index.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'

it('emits committed project audit entries and contains observer failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pcs-project-audit-'))
  const dir = join(root, 'alpha')
  await mkdir(dir)
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('sessionPersistence', {
    list: async () => [],
    open: () => { throw new Error('event bodies must not be opened') },
    stat: () => { throw new Error('stat must not be needed') },
  } as never)
  const events: ProjectAuditEvent[] = []
  ctx.on('workspace/project-audit', (event) => { events.push(event) })
  await ctx.plugin(WorkspaceRegistry)
  const registry = ctx.workspaceRegistry
  const workspace = await registry.create(dir)
  const session = await registry.projects.reserve(workspace.id)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const failure = ctx.on('workspace/project-audit', () => { throw new Error('observer boom') })
  await registry.projects.recordDenial(workspace.id, {
    commandId: 'cmd-1', correlationId: 'corr-1', actor: 'host', sessionId: SessionId(session),
  }, 'tool/pwsh', 'denied')
  failure()
  const first = registry.projects.memoryMode(workspace.id)
  await registry.projects.setMemoryPaused(workspace.id, session, first?.revision ?? session, true)
  const second = registry.projects.memoryMode(workspace.id)
  await registry.projects.setMemoryPaused(workspace.id, session, second?.revision ?? session, false)
  expect(events.length).toBeGreaterThanOrEqual(2)
  const denial = events.find(event => event.entry.action === 'authority.denied')
  expect(denial?.workspaceId).toBe(workspace.id)
  expect(denial?.entry).toMatchObject({ commandId: 'cmd-1', correlationId: 'corr-1', target: 'tool/pwsh', reason: 'denied' })
  expect(warn).toHaveBeenCalled()
})
