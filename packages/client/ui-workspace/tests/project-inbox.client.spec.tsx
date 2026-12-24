// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceId, WorkspaceProjectGraph, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { ProjectInbox, ProjectInboxLauncher } from '../src/client/ProjectInbox.tsx'
import { ProjectGraph, defaultGraphCamera } from '../src/client/ProjectGraph.tsx'
import { disabledWorkbench, emptyWorkbench } from '../src/client/project-workbench.ts'
import { buildProjectBoard } from '../src/client/project-board.ts'
import { buildProjectInbox } from '../src/client/project-inbox.ts'
import { graphEn } from '../src/client/project-graph-locales.ts'

const workspaceId = 'one' as WorkspaceId
const project: WorkspaceView = {
  workspaceId, title: 'Release', path: '/release', sessionIds: [],
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}
const t = makeTranslate(graphEn)
type Task = WorkspaceProjectGraph['tasks'][number]
const empty: WorkspaceProjectGraph = { tasks: [], constraints: [], decisions: [], pending: [] }
const graph: WorkspaceProjectGraph = {
  ...empty,
  tasks: [['Release date', 'blocked'], ['Respond', 'waiting_input'], ['Sign off', 'verifying'], ['Recover', 'failed']]
    .map(([title, status], index) => ({
      title: title!, status: status as NonNullable<Task['status']>, id: title as NonNullable<Task['id']>,
      acceptance: 'Check the notes', updatedAt: 200 - index,
      ...(status === 'blocked' ? { missing: ['Date confirmation'], evidenceItems: [{ seq: 17, tool: 'read' }] } : {}),
    })),
  pending: [{ id: 'write-1', tool: 'write', target: 'release.md', startedAt: 120 }],
  recovery: { next: 'inspect-and-review', outstanding: [] },
}
const workspaceSnapshot: WorkspaceSnapshot = {
  items: [project], state: 'idle', phase: 'ready', error: null, pinnedSessionIds: [], archivedSessionIds: [],
}
const usePanelInfo: PropsRuntime<'sidebar.project.inbox'>['usePanelInfo'] = selector =>
  selector({ activePanelId: null } as never)
const view = { workspaceId, kind: 'inbox' } as const

afterEach(cleanup)

it('opens the primary conversation or task details, locates evidence and restores keyboard focus', async () => {
  const board = buildProjectBoard(graph, 200)
  const model = buildProjectInbox(graph, board, 200)
  const openConversation = vi.fn()
  const openRecord = vi.fn()
  render(<ProjectInbox {...{ project, t, board, model, openConversation, openRecord }} loading={false} onBack={vi.fn()} />)
  expect(screen.getAllByRole('region').map(region => within(region).getByRole('heading').textContent))
    .toEqual(['Needs review', 'Blocked', 'Waiting for input', 'Awaiting verification', 'Interrupted or failed', 'Needs judgment'])
  expect(screen.getByText('Review unsettled operations before continuing work.')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: /Needs review.*write.*needs review.*release.md.*Open main conversation/ }))
  expect(openConversation).toHaveBeenCalledOnce()
  const row = screen.getByRole('button', { name: /Blocked.*Release date.*Date confirmation.*View task details/ })
  row.focus()
  fireEvent.click(row)
  const dialog = screen.getByRole('dialog', { name: 'Release date' })
  expect(within(dialog).getByText('Check the notes')).toBeDefined()
  fireEvent.click(within(dialog).getByRole('button', { name: /View record.*17/ }))
  expect(openRecord).toHaveBeenCalledExactlyOnceWith(0, 17)
  fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
  await expect.poll(() => screen.queryByRole('dialog')).toBeNull()
  await expect.poll(() => document.activeElement).toBe(row)
})

it('keeps an interrupted handoff blocked once with its verified file and checks in collapsed details', () => {
  const saved: WorkspaceProjectGraph = { ...empty, tasks: [{ ...graph.tasks[0], routing: {
    kind: 'worker', reason: 'One reviewer', elapsedMs: 45, options: [], checks: ['Read confirmed'],
    worker: { role: 'reviewer', tools: ['read'], source: { path: 'src/app.ts', sha256: 'a'.repeat(64) },
      approval: 'no-effects', writeScope: [], context: [] },
  } }] }
  const board = buildProjectBoard(saved, 200)
  const model = buildProjectInbox(saved, board, 200)
  expect(model.total).toBe(1)
  expect(model.counts).toMatchObject({ blocked: 1, judgment: 0, interrupted: 0 })
  render(<ProjectInbox project={project} t={t} board={board} model={model} loading={false}
    onBack={vi.fn()} openConversation={vi.fn()} openRecord={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Blocked.*Release date.*View task details/ }))
  const dialog = within(screen.getByRole('dialog'))
  const details = dialog.getByText('Read confirmed').closest('details')
  expect(details?.open).toBe(false)
  fireEvent.click(dialog.getByText(graphEn.routerDetails))
  expect(details?.open).toBe(true)
  expect(dialog.getByText(/One read of src\/app.ts · No writes/)).toBeDefined()
})

it('cancels a pending room read on exit and retries without applying stale records on re-entry', async () => {
  const prototype = Element.prototype
  const animations = Object.getOwnPropertyDescriptor(prototype, 'getAnimations')
  Object.defineProperty(prototype, 'getAnimations', { configurable: true, value: () => [] })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  let finishRead!: (value: null) => void
  const pending = new Promise<null>((resolve) => { finishRead = resolve })
  const readRecords = vi.fn((_id: WorkspaceId, _signal: AbortSignal) => Promise.resolve(null))
    .mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error('Room connection lost'))
  const retry = vi.fn()
  const workbench = { openHistory: vi.fn(), openSession: vi.fn(), selectTab: vi.fn(), retry, readRecords }
  const readGraph = vi.fn(async () => empty)
  const publishInboxCount = vi.fn()
  const projects = new Map([[workspaceId, { status: 'ready', projection: emptyWorkbench } as const]])
  const show = (open: boolean) => <ProjectGraph t={t} usePanelInfo={usePanelInfo}
    useWorkspaces={selector => selector(workspaceSnapshot)}
    useProjectGraphSelection={selector => selector(workspaceId)}
    useProjectView={selector => selector(open ? { workspaceId, kind: 'workbench' } : view)}
    useProjectCamera={selector => selector(defaultGraphCamera)} sessionId={undefined} inputActions={undefined}
    useInput={selector => selector(undefined)} transcript={null}
    useSessionStatus={selector => selector(new Map())}
    useWorkbenchSnapshot={selector => selector({ enabled: true, projects })}
    workbench={workbench} publishInboxCount={publishInboxCount} readGraph={readGraph}
    closeHistory={vi.fn()} closeProjectView={vi.fn()} updateCamera={vi.fn()} openConversation={vi.fn()} />
  try {
    const { rerender } = render(show(false))
    expect(readRecords).not.toHaveBeenCalled()
    rerender(show(true))
    expect(screen.getByText(graphEn.workbenchJoining)).toBeDefined()
    const signal = readRecords.mock.calls[0]?.[1]
    if (!signal) throw new Error('Expected an active room read')
    expect(signal.aborted).toBe(false)
    rerender(show(false))
    expect(signal.aborted).toBe(true)
    rerender(show(true))
    await screen.findByRole('button', { name: 'Retry' })
    await act(async () => { finishRead(null); await pending })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledWith(workspaceId)
    expect(readRecords).toHaveBeenCalledTimes(3)
    await screen.findByText(/No team messages yet/)
    expect(screen.queryByText(graphEn.workbenchFailed)).toBeNull()
  } finally {
    warn.mockRestore()
    if (animations) Object.defineProperty(prototype, 'getAnimations', animations)
    else Reflect.deleteProperty(prototype, 'getAnimations')
  }
})

it('tracks loading, cached failure, offline, retry, unavailable and empty without extra requests for the count', async () => {
  const publishInboxCount = vi.fn()
  let resolveInitial: (value: WorkspaceProjectGraph) => void = () => {}
  const initial = new Promise<WorkspaceProjectGraph>((resolve) => { resolveInitial = resolve })
  const readGraph = vi.fn(async (): Promise<WorkspaceProjectGraph | 'unavailable'> => empty)
    .mockReturnValueOnce(initial)
    .mockRejectedValueOnce(new Error('offline fixture'))
    .mockResolvedValueOnce('unavailable')
    .mockRejectedValueOnce(new Error('failure fixture'))
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  try {
    render(<ProjectGraph t={t} usePanelInfo={usePanelInfo} useWorkspaces={selector => selector(workspaceSnapshot)}
      useProjectGraphSelection={selector => selector(workspaceId)} useProjectView={selector => selector(view)}
      useProjectCamera={selector => selector(defaultGraphCamera)} sessionId={undefined} inputActions={undefined}
      useInput={selector => selector(undefined)} transcript={null}
      useSessionStatus={selector => selector(new Map())}
      useWorkbenchSnapshot={selector => selector(disabledWorkbench)}
      workbench={{ openHistory: vi.fn(), openSession: vi.fn(), selectTab: vi.fn(), retry: vi.fn() }}
      publishInboxCount={publishInboxCount} readGraph={readGraph} closeHistory={vi.fn()} closeProjectView={vi.fn()}
      updateCamera={vi.fn()} openConversation={vi.fn()} />)
    expect(screen.getByText('Loading items that need attention')).toBeDefined()
    resolveInitial(graph)
    await screen.findByText('Needs attention: 5')
    expect(publishInboxCount).toHaveBeenCalledExactlyOnceWith({ workspaceId, total: 5 })
    expect(readGraph).toHaveBeenCalledTimes(1)
    const retry = () => fireEvent.click(screen.getByRole('button', { name: 'Retry', exact: true }))
    await screen.findByText(graphEn.boardOffline, {}, { timeout: 2500 })
    expect(screen.getAllByRole('region')).toHaveLength(6)
    expect(publishInboxCount).toHaveBeenCalledTimes(1)
    retry()
    await screen.findByText(graphEn.boardUnavailable)
    expect(screen.queryAllByRole('region')).toHaveLength(0)
    expect(publishInboxCount).toHaveBeenLastCalledWith({ workspaceId, total: 0 })
    online.mockReturnValue(true)
    retry()
    await screen.findByText(graphEn.failure)
    expect(screen.getByText(graphEn.failureEmpty)).toBeDefined()
    retry()
    await screen.findByText('Nothing needs your attention right now')
    expect(readGraph).toHaveBeenCalledTimes(5)
  } finally {
    online.mockRestore()
  }
})

it('announces the current project count and hides a zero badge', () => {
  const openInbox = vi.fn()
  const launcher = (total: number, selected: boolean, countId = workspaceId) =>
    <ProjectInboxLauncher wide className="fixture" t={t} usePanelInfo={usePanelInfo} openInbox={openInbox}
      useWorkspaces={selector => selector(workspaceSnapshot)}
      useProjectGraphSelection={selector => selector(workspaceId)}
      useProjectView={selector => selector(selected ? view : undefined)}
      useInboxCount={selector => selector({ workspaceId: countId, total })} />
  const { rerender } = render(launcher(5, true))
  const entry = screen.getByRole('button', { name: 'Inbox, 5 need attention' })
  expect(entry.getAttribute('aria-current')).toBe('page')
  expect(within(entry).getByText('5').getAttribute('aria-hidden')).toBe('true')
  fireEvent.click(entry)
  expect(openInbox).toHaveBeenCalledOnce()
  rerender(launcher(5, false, 'other' as WorkspaceId))
  const inactive = screen.getByRole('button', { name: 'Inbox, 0 need attention' })
  expect(inactive.hasAttribute('aria-current')).toBe(false)
  expect(within(inactive).queryByText('0')).toBeNull()
})
