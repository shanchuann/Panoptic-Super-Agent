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
import { graphEn, graphZh } from '../src/client/project-graph-locales.ts'

vi.mock('../src/client/project-ripple.ts', () => ({ attachProjectRipple: () => undefined }))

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
  tasks: ([['Release date', 'blocked'], ['Respond', 'waiting_input'], ['Sign off', 'verifying'], ['Recover', 'failed']] as const)
    .map(([title, status], index) => ({
      title, status, id: title as NonNullable<Task['id']>,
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
  selector({ activePanelId: null })
const view = { workspaceId, kind: 'inbox' } as const

afterEach(cleanup)

it('shows a missing Worker refusal receipt in the local inbox and task details', () => {
  const saved = { ...empty, tasks: [{ ...graph.tasks[0], missing: ['WORKER_AUDIT_UNAVAILABLE'] }] }
  const board = buildProjectBoard(saved, 200)
  const model = buildProjectInbox(saved, board, 200)
  render(<ProjectInbox project={project} t={makeTranslate(graphZh)} board={board} model={model} loading={false}
    onBack={vi.fn()} openConversation={vi.fn()} openRecord={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /拒绝记录未能保存/u }))
  expect(within(screen.getByRole('dialog')).getByText(/核对会话与项目审计/u)).toBeDefined()
  expect(document.body.textContent).not.toContain('WORKER_AUDIT_UNAVAILABLE')
})

it.each(['SANDBOX_UNSUPPORTED_POLICY', 'SANDBOX_UNAVAILABLE'])('shows the isolation requirement for %s in the inbox and task', (code) => {
  const saved = { ...empty, tasks: [{ ...graph.tasks[0], missing: [code] }] }
  const board = buildProjectBoard(saved, 200)
  const model = buildProjectInbox(saved, board, 200)
  render(<ProjectInbox project={project} t={makeTranslate(graphZh)} board={board} model={model} loading={false}
    onBack={vi.fn()} openConversation={vi.fn()} openRecord={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /无法强制只读隔离/u }))
  expect(within(screen.getByRole('dialog')).getByText(/支持完整只读隔离/u)).toBeDefined()
  expect(document.body.textContent).not.toContain(code)
})

it('offers a revision after a plan refusal without adding a task or deciding a request', () => {
  const snapshot = { ...empty, planDeclined: true as const }
  const board = buildProjectBoard(snapshot)
  const model = buildProjectInbox(snapshot, board, 300)
  const openConversation = vi.fn()
  render(<ProjectInbox project={project} t={makeTranslate(graphZh)} board={board} model={model} loading={false}
    onBack={vi.fn()} openConversation={openConversation} openRecord={vi.fn()} />)
  expect(board.total).toBe(0)
  expect(model.total).toBe(1)
  expect(openConversation).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /已拒绝计划.*修改后的计划/u }))
  expect(openConversation).toHaveBeenCalledOnce()
})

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
  const show = (open: boolean) => <ProjectGraph t={t} retryList={vi.fn()} usePanelInfo={usePanelInfo} useRemoteAccess={() => false}
    useWorkspaces={selector => selector(workspaceSnapshot)}
    useProjectGraphSelection={selector => selector(workspaceId)}
    useProjectView={selector => selector(open ? { workspaceId, kind: 'workbench' } : view)}
    useProjectCamera={selector => selector(defaultGraphCamera)} sessionId={undefined} inputActions={undefined}
    useInput={() => undefined} transcript={null}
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

function renderScaleGraph(readGraph: () => Promise<WorkspaceProjectGraph | 'unavailable'>, openConversation: () => void) {
  return render(<ProjectGraph t={t} retryList={vi.fn()} usePanelInfo={usePanelInfo} useRemoteAccess={() => false}
    useWorkspaces={selector => selector(workspaceSnapshot)}
    useProjectGraphSelection={selector => selector(workspaceId)} useProjectView={selector => selector(undefined)}
    useProjectCamera={selector => selector(defaultGraphCamera)} sessionId={undefined} inputActions={undefined}
    useInput={() => undefined} transcript={null} useSessionStatus={selector => selector(new Map())}
    useWorkbenchSnapshot={selector => selector(disabledWorkbench)}
    workbench={{ openHistory: vi.fn(), openSession: vi.fn(), selectTab: vi.fn(), retry: vi.fn() }}
    publishInboxCount={vi.fn()} readGraph={readGraph} closeHistory={vi.fn()} closeProjectView={vi.fn()}
    updateCamera={vi.fn()} openConversation={openConversation} />)
}

it('retains legacy step references, blocks cached actions and removes expanded records after a refusal', async () => {
  const tasks = Array.from({ length: 40 }, (_, index) => ({
    title: 'Earlier step ' + String(index), acceptance: 'Locate the saved version',
    ...(index === 16 ? { evidence: { seq: 99, tool: 'read' } } : {}),
  }))
  const readGraph = vi.fn(async (): Promise<WorkspaceProjectGraph | 'unavailable'> => 'unavailable')
    .mockResolvedValueOnce({ ...graph, sourceSeq: 7, tasks, constraints: ['Keep both files'] })
    .mockRejectedValueOnce(new Error('interrupted read'))
  const openConversation = vi.fn()
  const { container } = renderScaleGraph(readGraph, openConversation)
  const task = await screen.findByRole('button', { name: 'Task · Earlier step 16' })
  expect(screen.getByRole('progressbar', { name: '0/40 done' }).getAttribute('value')).toBe('0')
  expect(screen.getByRole('button', { name: 'Needs review · write' }).closest('details')).toBeNull()
  fireEvent.click(task)
  expect(openConversation).toHaveBeenLastCalledWith(workspaceId, 99, expect.objectContaining({ seq: 99, kind: 'task' }))
  fireEvent.click(screen.getByText(graphEn.graphRecords))
  const record = screen.getByRole('button', { name: 'Evidence · Conversation record #99' })
  fireEvent.click(record)
  expect(openConversation).toHaveBeenLastCalledWith(workspaceId, 99, expect.objectContaining({ seq: 99, tool: 'read' }))
  await screen.findByText(graphEn.failureCached, {}, { timeout: 2500 })
  expect(task.hasAttribute('disabled')).toBe(true)
  expect(record.hasAttribute('disabled')).toBe(true)
  openConversation.mockClear()
  fireEvent.click(record)
  fireEvent.click(task)
  expect(openConversation).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByText(graphEn.boardUnavailable)
  expect(container.querySelector('[data-graph-id]')).toBeNull()
  expect(screen.queryByText('Earlier step 16')).toBeNull()
  expect(openConversation).not.toHaveBeenCalled()
})

it.each([39, 40] as const)('groups a project only above 40 nodes and preserves all %i task records', async (count) => {
  const tasks: Task[] = Array.from({ length: count }, (_, index) => ({
    id: String(index) as NonNullable<Task['id']>, title: 'Section ' + String(index), acceptance: 'Read both versions',
    status: index === 0 ? 'done' : index === 1 ? 'blocked' : index === 2 ? 'running' : 'backlog',
  }))
  const readGraph = vi.fn(async () => ({ ...empty, goal: 'Release review', tasks }))
  const openConversation = vi.fn()
  const { container } = renderScaleGraph(readGraph, openConversation)
  await screen.findByRole('button', { name: 'Task · Section 1 · Blocked' })
  expect(container.querySelectorAll('[data-graph-node="task"]')).toHaveLength(count)
  if (count === 39) {
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(container.querySelector('svg [data-graph-node="project"]')).not.toBeNull()
    return
  }
  const progress = screen.getByRole('progressbar', { name: '1/40 done' })
  expect(progress.getAttribute('value')).toBe('1')
  expect(screen.getByRole('button', { name: 'Task · Section 2 · Running' }).closest('details')).toBeNull()
  for (const index of [0, 39]) {
    const item = container.querySelector<HTMLButtonElement>('[data-graph-id="task:' + String(index) + '"]')!
    const group = item.closest('details')!
    expect(group.open).toBe(false)
    fireEvent.click(group.querySelector('summary')!)
    expect(group.open).toBe(true)
    fireEvent.click(item)
    expect(openConversation).toHaveBeenLastCalledWith(workspaceId, null, {
      kind: 'task', label: 'Section ' + String(index), detail: 'Read both versions',
    })
  }
})

it('opens only a readable project and follows recorded evidence without marking an unverified task as done', async () => {
  const openConversation = vi.fn()
  const readGraph = vi.fn(async (): Promise<WorkspaceProjectGraph | 'unavailable'> => ({
    ...empty, sourceSeq: 4,
    tasks: [
      { ...graph.tasks[2], evidenceItems: [{ seq: 9, tool: 'read' }, { seq: 18, tool: 'read' }] },
      { ...graph.tasks[0], evidence: { seq: 11, tool: 'write' } },
    ],
  })).mockResolvedValueOnce('unavailable')
  const show = (list: WorkspaceSnapshot) => <ProjectGraph t={t} retryList={vi.fn()} usePanelInfo={usePanelInfo}
    useRemoteAccess={() => false}
    useWorkspaces={selector => selector(list)}
    useProjectGraphSelection={selector => selector(workspaceId)} useProjectView={selector => selector(undefined)}
    useProjectCamera={selector => selector(defaultGraphCamera)} sessionId={undefined} inputActions={undefined}
    useInput={() => undefined} transcript={null} useSessionStatus={selector => selector(new Map())}
    useWorkbenchSnapshot={selector => selector(disabledWorkbench)}
    workbench={{ openHistory: vi.fn(), openSession: vi.fn(), selectTab: vi.fn(), retry: vi.fn() }}
    publishInboxCount={vi.fn()} readGraph={readGraph} closeHistory={vi.fn()} closeProjectView={vi.fn()}
    updateCamera={vi.fn()} openConversation={openConversation} />
  const { rerender } = render(show(workspaceSnapshot))
  await screen.findByText(graphEn.boardUnavailable)
  expect(screen.queryByText('Release')).toBeNull()
  expect(openConversation).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const task = await screen.findByRole('button', { name: /Sign off.*To verify/u })
  expect(openConversation).toHaveBeenCalledExactlyOnceWith(workspaceId)
  expect(task.getAttribute('data-checked')).toBe('true')
  fireEvent.focus(task)
  expect(screen.getByRole('tooltip').textContent).toContain(graphEn.recorded)
  fireEvent.keyDown(task, { key: 'Enter' })
  expect(openConversation).toHaveBeenLastCalledWith(workspaceId, 18, expect.objectContaining({ kind: 'task', seq: 18 }))
  fireEvent.click(screen.getByRole('button', { name: /Release date.*Blocked/u }))
  expect(openConversation).toHaveBeenLastCalledWith(workspaceId, 11, expect.objectContaining({ seq: 11 }))
  expect(screen.getAllByRole('button', { name: /Evidence ·/u })).toHaveLength(2)

  let releaseFresh: (value: WorkspaceProjectGraph) => void = () => {}
  const fresh = new Promise<WorkspaceProjectGraph>((resolve) => { releaseFresh = resolve })
  readGraph.mockReturnValueOnce(fresh)
  openConversation.mockClear()
  rerender(show({ ...workspaceSnapshot, items: [], state: 'error' }))
  expect(screen.queryByRole('button', { name: /Sign off/u })).toBeNull()
  rerender(show(workspaceSnapshot))
  expect(screen.queryByRole('button', { name: /Sign off/u })).toBeNull()
  expect(openConversation).not.toHaveBeenCalled()
  await act(async () => { releaseFresh(empty); await fresh })
  expect(openConversation).toHaveBeenCalledExactlyOnceWith(workspaceId)
  expect(screen.queryByRole('button', { name: /Sign off/u })).toBeNull()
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
  const routerAction = vi.fn(async () => true)
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  try {
    render(<ProjectGraph t={t} retryList={vi.fn()} usePanelInfo={usePanelInfo} useRemoteAccess={() => false}
      useWorkspaces={selector => selector(workspaceSnapshot)}
      useProjectGraphSelection={selector => selector(workspaceId)} useProjectView={selector => selector(view)}
      useProjectCamera={selector => selector(defaultGraphCamera)} sessionId={undefined} inputActions={undefined}
      useInput={() => undefined} transcript={null}
      useSessionStatus={selector => selector(new Map())}
      useWorkbenchSnapshot={selector => selector(disabledWorkbench)}
      workbench={{ openHistory: vi.fn(), openSession: vi.fn(), selectTab: vi.fn(), retry: vi.fn() }}
      publishInboxCount={publishInboxCount} readGraph={readGraph} closeHistory={vi.fn()} closeProjectView={vi.fn()}
      updateCamera={vi.fn()} openConversation={vi.fn()} routerAction={routerAction} />)
    expect(screen.getByText('Loading items that need attention')).toBeDefined()
    resolveInitial({ ...graph, tasks: graph.tasks.map(item => item.status === 'waiting_input'
      ? { ...item, routing: { kind: 'clarify', question: 'Choose', reason: 'Ambiguous', options: [], elapsedMs: 0, checks: [] } }
      : item) })
    await screen.findByText('Needs attention: 5')
    expect(publishInboxCount).toHaveBeenCalledExactlyOnceWith({ workspaceId, total: 5 })
    expect(readGraph).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: graphEn.routerSubmit })).toBeDefined()
    const retry = () => fireEvent.click(screen.getByRole('button', { name: 'Retry', exact: true }))
    await screen.findByText(graphEn.boardOffline, {}, { timeout: 2500 })
    expect(screen.getAllByRole('region')).toHaveLength(6)
    expect(screen.queryByRole('button', { name: graphEn.routerSubmit })).toBeNull()
    const review = screen.getByRole('button', { name: /Needs review.*write/u })
    expect(review.hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Blocked.*Release date/u }))
    const dialog = screen.getByRole('dialog', { name: 'Release date' })
    expect(within(dialog).getByRole('button', { name: /View record.*17/u }).hasAttribute('disabled')).toBe(true)
    expect(within(dialog).getByText(graphEn.boardOffline)).toBeDefined()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    await expect.poll(() => screen.queryByRole('dialog')).toBeNull()
    expect(routerAction).not.toHaveBeenCalled()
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
