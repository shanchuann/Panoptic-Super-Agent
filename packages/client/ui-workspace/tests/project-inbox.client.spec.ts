import { expect, it } from 'vitest'
import type { WorkspaceProjectGraph } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { buildProjectBoard } from '../src/client/project-board.ts'
import { buildProjectInbox } from '../src/client/project-inbox.ts'

type Task = WorkspaceProjectGraph['tasks'][number]
type Run = NonNullable<WorkspaceProjectGraph['runs']>[number]
const empty: WorkspaceProjectGraph = { constraints: [], tasks: [], pending: [], decisions: [] }
const taskId = (id: string) => id as Run['taskId']
const runId = (id: string) => id as Run['id']
const build = (graph: WorkspaceProjectGraph | undefined) => buildProjectInbox(graph, buildProjectBoard(graph, 100), 100)

function task(title: string, status: NonNullable<Task['status']>, updatedAt: number): Task {
  return { id: taskId(title), title, status, acceptance: 'Check the result', updatedAt }
}

it('links an unacknowledged local delivery to the task without reopening the completed work', () => {
  type Artifact = NonNullable<WorkspaceProjectGraph['artifacts']>[number]
  const id = taskId('Owner report')
  const file: Artifact = {
    id: 'v5' as Artifact['id'], taskId: id, runId: runId('writing'), status: 'delivered',
    path: 'report.md', version: 5, sha256: 'a'.repeat(64),
  }
  const snapshot = { ...empty, tasks: [task('Owner report', 'done', 10)] }
  const inbox = build({ ...snapshot, artifacts: [{ ...file, deliveryPending: true }] })
  expect(inbox.items).toMatchObject([{
    category: 'review', title: 'report.md', reason: { key: 'inboxReason.delivery', version: 5, status: 'delivered' },
    action: 'inboxOpenTask', taskId: id,
  }])
  expect(build({ ...snapshot, artifacts: [file] }).items).toEqual([])
})

it.each([
  ['backlog', undefined], ['ready', undefined], ['assigned', undefined], ['running', undefined],
  ['waiting_input', 'waiting'], ['verifying', 'verifying'], ['done', undefined],
  ['blocked', 'blocked'], ['cancelled', undefined], ['failed', 'interrupted'],
] as const)('reconciles the inbox against a project snapshot with a %s task', (status, category) => {
  const graph = { ...empty, tasks: [task('Inspect', status, 10)] }
  const before = structuredClone(graph)
  const model = build(graph)
  expect(model.items.map(item => item.category)).toEqual(category === undefined ? [] : [category])
  expect(model.total).toBe(category === undefined ? 0 : 1)
  expect(Object.values(model.counts).reduce((sum, count) => sum + count, 0)).toBe(model.total)
  expect(graph).toEqual(before)
})

it('counts a pending judgment once and removes a deferred question without affecting unrelated tasks', () => {
  const routing = { kind: 'clarify', question: 'Choose', reason: 'Ambiguous', options: [], elapsedMs: 0, checks: [] } as const
  const model = (deferred: boolean) => build({ ...empty, tasks: [
    { ...task('Choose', 'waiting_input', 10), routing: { ...routing, checks: [], options: [], deferred } },
    task('Reply', 'waiting_input', 20),
  ] })
  expect(model(false)).toMatchObject({ counts: { waiting: 1, judgment: 1 }, total: 2 })
  expect(model(true)).toMatchObject({ counts: { waiting: 1, judgment: 0 }, total: 1 })
})

it('orders all five categories and reconciles ledger operations and runs by id', () => {
  const graph = {
    ...empty,
    tasks: [
      task('Failed', 'failed', 90), task('Verify', 'verifying', 30), task('Reply', 'waiting_input', 40),
      task('Older block', 'blocked', 50), { ...task('Newer block', 'blocked', 60), missing: ['Release date'] },
    ],
    runs: [{ id: runId('attempt'), taskId: taskId('Failed'), status: 'timed_out', endedAt: 95, reason: 'Deadline reached' }],
    pending: [{ id: 'write', tool: 'write', target: 'plan.txt', startedAt: 10, reason: 'Check the file' }],
    recovery: {
      next: 'inspect-and-review',
      outstanding: [{ id: 'write', tool: 'write', state: 'unknown' }, { id: 'move', tool: 'move', state: 'pending' }],
      run: { id: runId('attempt'), taskId: taskId('Failed'), status: 'timed_out', reason: 'Deadline reached' },
    },
  } satisfies WorkspaceProjectGraph
  const model = build(graph)
  expect(model.items.map(item => item.title)).toEqual(['write', 'move', 'Newer block', 'Older block', 'Reply', 'Verify', 'Failed'])
  expect(model.items[0]).toMatchObject({ target: 'plan.txt', updatedAt: 10, reasonDetail: 'Check the file', action: 'inboxOpenConversation' })
  expect(model.items[2]?.reason).toEqual({ key: 'inboxReason.note', params: { note: 'Release date' } })
  expect(model.items[3]?.reason).toEqual({ key: 'inboxReason.blocked' })
  expect(model.items.at(-1)).toMatchObject({
    reason: { key: 'inboxReason.run', status: 'timed_out' }, reasonDetail: 'Deadline reached', updatedAt: 95,
  })
  expect(model.counts).toEqual({ review: 2, blocked: 2, waiting: 1, verifying: 1, interrupted: 1, judgment: 0 })
  expect(model.total).toBe(7)
})

it('clears attention when a retried task is ready and still references its failed run', () => {
  const old = { id: runId('old'), taskId: taskId('Continue'), status: 'limit_stopped', reason: 'Step limit' } as const
  const graph = { ...empty, tasks: [{ ...task('Continue', 'ready', 70), runId: old.id }], runs: [old],
    recovery: { next: 'retry-task-after-inspection', run: old, outstanding: [] } } satisfies WorkspaceProjectGraph
  expect(build(graph)).toMatchObject({ items: [], total: 0, recovery: undefined })
})

it('explains current failed tasks using their own attempt and falls back to general copy without one', () => {
  const failed = { id: runId('attempt'), taskId: taskId('Inspect'), status: 'failed', reason: 'Read failed' } as const
  const tasks = [task('Inspect', 'failed', 20), task('Recover', 'failed', 10)]
  const { items, total } = build({ ...empty, tasks, runs: [failed] })
  expect(total).toBe(2)
  expect(items).toMatchObject([
    { title: 'Inspect', category: 'interrupted', reason: { key: 'inboxReason.run', status: 'failed' }, reasonDetail: 'Read failed' },
    { title: 'Recover', category: 'interrupted', reason: { key: 'inboxReason.interrupted' } },
  ])
})

it.each([
  { scenario: 'an empty task projection', tasks: [] },
  { scenario: 'only the replacement plan', tasks: [task('New plan step', 'ready', 20)] },
])('ignores recovery for an omitted task with $scenario', ({ tasks }) => {
  const old = { id: runId('old'), taskId: taskId('Old step'), status: 'failed', reason: 'interrupted' } as const
  const graph = { ...empty, revision: 2, tasks, runs: [old],
    recovery: { next: 'retry-task-after-inspection', run: old, outstanding: [] } } satisfies WorkspaceProjectGraph
  expect(build(graph)).toMatchObject({ items: [], total: 0, recovery: undefined })
})

it('continues to show a review banner independently of historical runs', () => {
  const run = { id: runId('old'), taskId: taskId('Old step'), status: 'failed', reason: 'interrupted' } as const
  expect(build({ ...empty, recovery: {
    next: 'inspect-and-review', run, outstanding: [{ id: 'effect', tool: 'write', state: 'unknown' }],
  } })).toMatchObject({ counts: { interrupted: 0, review: 1 }, recovery: 'inboxRecovery.inspect' })
  expect(build({ ...empty, recovery: { next: 'continue-with-reviewed-evidence', outstanding: [] } }).recovery)
    .toBe('inboxRecovery.continue')
})

it.each([
  ['resume-task', 'waiting_input', 'paused', 'inboxRecovery.resume'],
  ['retry-task-after-inspection', 'failed', 'failed', 'inboxRecovery.retry'],
] as const)('selects a recovery message for %s when the current task still needs it', (next, state, status, key) => {
  const run = { id: runId('attempt'), taskId: taskId('Inspect'), status, reason: 'Test reason' }
  expect(build({ ...empty, tasks: [task('Inspect', state, 10)], recovery: { next, run, outstanding: [] } }).recovery).toBe(key)
})

it('accepts an absent graph or a plan saved before durable tasks', () => {
  expect(build(undefined)).toMatchObject({ total: 0, items: [], recovery: undefined })
  expect(build({ ...empty, tasks: [{ title: 'Old step', acceptance: 'Inspect' }] }).total).toBe(0)
})
