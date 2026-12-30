// @vitest-environment jsdom
import { createHash, webcrypto } from 'node:crypto'
import type { ReadArtifact, ReviewArtifact } from '../src/client/ProjectTaskDetails.tsx'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceId, WorkspaceProjectGraph, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { ProjectBoard } from '../src/client/ProjectBoard.tsx'
import { buildProjectBoard } from '../src/client/project-board.ts'
import { graphEn } from '../src/client/project-graph-locales.ts'

type Task = WorkspaceProjectGraph['tasks'][number]
const empty = { tasks: [], constraints: [], decisions: [], pending: [] } satisfies WorkspaceProjectGraph
const project: WorkspaceView = {
  workspaceId: 'board-fixture' as WorkspaceId, title: 'Release notes', path: '/fixture',
  sessionIds: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}
const t = makeTranslate(graphEn)
const options = { project, t, onBack: vi.fn(), openRecord: vi.fn(), attentionCount: 0 }
afterEach(cleanup)

it('explains a missing Worker refusal receipt before a retry on the board', () => {
  const model = buildProjectBoard({ ...empty, tasks: [{
    id: 'audit' as NonNullable<Task['id']>, title: 'Review', status: 'blocked', acceptance: 'Check the source',
    missing: ['WORKER_AUDIT_UNAVAILABLE'],
  }] })
  render(<ProjectBoard {...options} model={model} loading={false} />)
  const card = screen.getByRole('button', { name: /could not save the refusal/u })
  expect(within(card).getByTitle(/project audit before retrying/u)).toBeDefined()
  expect(document.body.textContent).not.toContain('WORKER_AUDIT_UNAVAILABLE')
})

it('explains why a fixed test cannot start on a partially isolated host', () => {
  const model = buildProjectBoard({ ...empty, tasks: [{
    id: 'test' as NonNullable<Task['id']>, title: 'Verify', status: 'blocked', acceptance: 'Pass the test',
    missing: ['SANDBOX_UNSUPPORTED_POLICY'],
  }] })
  render(<ProjectBoard {...options} model={model} loading={false} />)
  const card = screen.getByRole('button', { name: /Full read-only isolation is unavailable/u })
  expect(within(card).getByTitle(/Use a host that enforces read-only access/u)).toBeDefined()
})

it.each([
  ['backlog', 'backlog'], ['ready', 'ready'], ['assigned', 'active'], ['running', 'active'],
  ['waiting_input', 'active'], ['verifying', 'verifying'], ['done', 'done'], ['blocked', 'blocked'],
  ['failed', 'ended'], ['cancelled', 'ended'],
] as const)('projects a %s task into %s and keeps its evidence count', (status, column) => {
  const id = 'sample' as NonNullable<Task['id']>
  const model = buildProjectBoard({ ...empty, tasks: [{ id, status, title: 'Publish the notes', acceptance: 'Read the notes',
    criteria: ['Read the notes', 'Confirm output'], evidenceCount: 2 }] })
  expect(model.total).toBe(1)
  expect(model.done).toBe(status === 'done' ? 1 : 0)
  expect(model.byTask.get(id)).toBe(model.columns[column][0])
  expect(model.columns[column][0]).toMatchObject({ criteria: ['Read the notes', 'Confirm output'], evidenceCount: 2 })
})

it('orders tasks by update time and associates reused versions with the new attempt', () => {
  const task = 'first' as NonNullable<Task['id']>
  const old = 'old-run' as NonNullable<Task['runId']>
  const current = 'new-run' as NonNullable<Task['runId']>
  type ArtifactId = NonNullable<WorkspaceProjectGraph['artifacts']>[number]['id']
  const artifact = 'v1' as ArtifactId
  const graph: WorkspaceProjectGraph = {
    ...empty, tasks: [
      { id: task, status: 'ready', title: 'Earlier', acceptance: 'Open the file', updatedAt: 10 },
      {
        id: 'second' as NonNullable<Task['id']>, runId: current, status: 'ready',
        title: 'Later', acceptance: 'Read the report', updatedAt: 20,
      },
    ],
    runs: [
      { id: old, taskId: task, status: 'succeeded' },
      { id: current, taskId: 'second' as NonNullable<Task['id']>, status: 'running', startedAt: 1_000, artifactIds: [artifact] },
    ],
    artifacts: [{ id: artifact, runId: old, path: 'report.md', version: 1, sha256: 'a'.repeat(64), status: 'verified' }],
  }
  const model = buildProjectBoard(graph, 4_200)
  expect(model.columns.ready.map(row => row.task.title)).toEqual(['Later', 'Earlier'])
  expect(model.columns.ready[0]).toMatchObject({ durationSeconds: 3, artifacts: [{ id: artifact }] })
  expect(model.files[0]?.versions).toBeDefined()
  expect(model.artifactCount).toBe(1)
})

it('shows status text in seven regions and restores focus after closing details', async () => {
  const model = buildProjectBoard({ ...empty, tasks: [{
    id: 'task-fixture' as NonNullable<Task['id']>, status: 'blocked', title: 'Check the report',
    acceptance: 'Read the report', missing: ['File path'],
  }] })
  render(<ProjectBoard {...options} model={model} loading={false} />)
  expect(screen.getAllByRole('region')).toHaveLength(7)
  const lane = screen.getByRole('region', { name: 'Blocked' })
  const card = within(lane).getByRole('button', { name: /Check the report.*Blocked/ })
  card.focus()
  fireEvent.click(card)
  const detail = screen.getByRole('dialog', { name: 'Check the report' })
  expect(within(detail).getByText('File path')).toBeDefined()
  fireEvent.keyDown(detail, { key: 'Escape', code: 'Escape' })
  await expect.poll(() => screen.queryByRole('dialog')).toBeNull()
  await expect.poll(() => document.activeElement).toBe(card)
})

function withVersion(readArtifact: ReadArtifact, reviewArtifact?: ReviewArtifact) {
  type Artifact = NonNullable<WorkspaceProjectGraph['artifacts']>[number]
  const entry: Artifact = { id: 'v1' as Artifact['id'], runId: 'run' as Artifact['runId'], path: 'report.md',
    version: 1, bytes: 4, sha256: createHash('sha256').update('read').digest('hex'), status: 'verified', deliveryReadSeq: 51 }
  const model = buildProjectBoard({ ...empty, artifacts: [entry] })
  const view = render(<ProjectBoard {...options} model={model} loading={false}
    readArtifact={readArtifact} reviewArtifact={reviewArtifact} />)
  fireEvent.click(screen.getByRole('button', { name: 'Artifacts 1' }))
  return { ...view, viewText: () => fireEvent.click(screen.getByRole('button', { name: 'View version 1' })) }
}

it('requires an explicit delivery confirmation and stops on an unknown receipt', async () => {
  vi.stubGlobal('crypto', webcrypto)
  try {
    const outcome = Promise.withResolvers<Awaited<ReturnType<ReviewArtifact>>>()
    const review = vi.fn<ReviewArtifact>(() => outcome.promise)
    const { viewText } = withVersion(async () => ({ kind: 'ready', text: 'read' }), review)
    expect(screen.queryByRole('button', { name: 'Deliver locally' })).toBeNull()
    viewText()
    const delivery = await screen.findByRole('button', { name: 'Deliver locally' })
    fireEvent.click(delivery)
    const confirm = screen.getByRole('button', { name: 'Confirm delivery' })
    expect(document.activeElement).toBe(confirm)
    expect(review).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deliver locally' }))
    expect(review).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Deliver locally' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delivery' }))
    expect(review).toHaveBeenCalledOnce()
    expect(review.mock.calls[0]![0]).toEqual({
      artifactId: 'v1', sha256: createHash('sha256').update('read').digest('hex'), to: 'delivered',
    })
    expect(screen.queryByRole('button', { name: 'Confirm delivery' })).toBeNull()
    outcome.reject(new Error('private transport detail'))
    expect((await screen.findByRole('alert')).textContent).toContain('inbox')
    expect(screen.queryByText(/private transport detail/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Deliver locally' })).toBeNull()
    expect(review).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('never offers an owner decision on a mismatched text digest', async () => {
  vi.stubGlobal('crypto', webcrypto)
  try {
    const review = vi.fn<ReviewArtifact>()
    const { viewText } = withVersion(async () => ({ kind: 'ready', text: 'fake' }), review)
    viewText()
    await screen.findByText(graphEn.fileUnavailable)
    expect(screen.queryByRole('button', { name: 'Deliver locally' })).toBeNull()
    expect(review).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('reads on demand, cancels on hide and close, and ignores late delivery text', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<ReadArtifact>>>()
  const signals: AbortSignal[] = []
  const { viewText } = withVersion((_id, signal) => {
    signals.push(signal)
    return pending.promise
  })
  expect(signals).toHaveLength(0)
  viewText()
  expect(screen.getByRole('status').textContent).toContain('Checking the original write')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel read' }))
  expect(signals[0]?.aborted).toBe(true)
  viewText()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' })
  await expect.poll(() => signals[1]?.aborted).toBe(true)
  pending.resolve({ kind: 'ready', text: 'read' })
  fireEvent.click(screen.getByRole('button', { name: 'Artifacts 1' }))
  expect(screen.queryByText('read')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Download text' })).toBeNull()
})

it('retries transport failures and only displays verified text', async () => {
  vi.stubGlobal('crypto', webcrypto)
  try {
    const query = vi.fn<ReadArtifact>().mockRejectedValueOnce(new Error('transport details'))
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'ready', text: 'fake' })
      .mockResolvedValueOnce({ kind: 'ready', text: 'read' })
    const { viewText } = withVersion(query)
    viewText()
    expect((await screen.findByRole('alert')).textContent).not.toContain('transport details')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    for (const attempt of [2, 3]) {
      await screen.findByText(/cannot be retrieved safely/)
      expect(query).toHaveBeenCalledTimes(attempt)
      expect(screen.queryByText('fake')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Download text' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Hide text' }))
      viewText()
    }
    await screen.findByText('read')
    expect(screen.getByRole('button', { name: 'Download text' })).toBeDefined()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('distinguishes loading, empty, and retryable failure', () => {
  const model = buildProjectBoard(undefined)
  const retry = vi.fn()
  const { rerender } = render(<ProjectBoard {...options} model={model} loading />)
  expect(screen.getByRole('status').textContent).toBe('Loading tasks')
  rerender(<ProjectBoard {...options} model={model} loading={false} />)
  expect(screen.getByText('Create a plan in the main conversation to see its tasks here.')).toBeDefined()
  rerender(<ProjectBoard {...options} model={model} loading={false} feedback={<button onClick={retry}>Retry</button>} />)
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(retry).toHaveBeenCalledOnce()
})

it('opens the latest review and switches rounds without mixing reviewers with author attempts', () => {
  const id = 'code' as NonNullable<Task['id']>
  const review: NonNullable<Task['review']> = {
    id: 'review-2', taskId: id, round: 2, reviewLevel: 'standard', state: 'passed', verdict: 'pass',
    baseCommit: 'e'.repeat(40), diffHash: 'b'.repeat(64), files: ['sum.ts'], reviewerCount: 5, verifierCount: 0,
    findings: [], elapsedMs: 1240, usage: { calls: 5, inputTokens: 80, outputTokens: 10, cachedTokens: 16 },
    createdAt: 123, rulesVersion: 'c'.repeat(64),
  }
  const model = buildProjectBoard({ ...empty, tasks: [{ id, status: 'done', title: 'Add integers', acceptance: 'Check addition', review }],
    reviews: [review, { ...review, id: 'review-1', round: 1, state: 'needs-fix', verdict: 'needs-fix',
      findings: [{ id: 'wrong-op', file: 'sum.ts', line: 3, origin: 'introduced', severity: 'major', confidence: 'high',
        verification: 'confirmed', status: 'open', title: 'Subtraction', lens: 'correctness', evidence: '3 minus 2 gives 1',
        impact: 'Incorrect sum', suggestion: 'Use addition' }] }] })
  render(<ProjectBoard {...options} model={model} loading={false} />)
  fireEvent.click(screen.getByRole('button', { name: /Add integers/ }))
  const dialog = within(screen.getByRole('dialog'))
  const latest = dialog.getByRole('button', { name: /Round 2.*Review passed/ })
  expect(latest.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(dialog.getByRole('button', { name: /Round 1.*Fixes required/ }))
  expect(latest.getAttribute('aria-expanded')).toBe('false')
  expect(dialog.getByText('Incorrect sum')).toBeDefined()
  expect(dialog.getByText('Use addition')).toBeDefined()
  expect(dialog.getByText(/High confidence/)).toBeDefined()
  expect(dialog.getByText('sum.ts:3')).toBeDefined()
})

it.each([
  ['quick', 'Quick review'], ['standard', 'Standard review'], ['deep', 'Deep review'],
] as const)('shows the recorded %s review depth in task details', (reviewLevel, label) => {
  const id = 'code' as NonNullable<Task['id']>
  const review: NonNullable<Task['review']> = {
    id: 'review-level', taskId: id, round: 1, reviewLevel, state: 'passed', verdict: 'pass',
    baseCommit: 'e'.repeat(40), diffHash: 'b'.repeat(64), files: ['sum.ts'], reviewerCount: 2, verifierCount: 0,
    findings: [], elapsedMs: 120, usage: { calls: 2, inputTokens: 20, outputTokens: 8 },
    createdAt: 123, rulesVersion: 'c'.repeat(64),
  }
  const model = buildProjectBoard({ ...empty, tasks: [{ id, status: 'done', title: 'Add integers', acceptance: 'Check addition', review }], reviews: [review] })
  render(<ProjectBoard {...options} model={model} loading={false} />)
  fireEvent.click(screen.getByRole('button', { name: /Add integers/ }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText(label, { exact: false })).toBeDefined()
})
