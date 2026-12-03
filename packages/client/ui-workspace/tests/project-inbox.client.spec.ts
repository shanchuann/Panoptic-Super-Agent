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
  expect(model.counts).toEqual({ review: 2, blocked: 2, waiting: 1, verifying: 1, interrupted: 1 })
  expect(model.total).toBe(7)
})

it('uses recovery for older responses and lets a new attempt or finished task supersede a failure', () => {
  const old = { id: runId('old'), taskId: taskId('Continue'), status: 'limit_stopped', reason: 'Step limit' } as const
  const graph = { ...empty, tasks: [task('Continue', 'ready', 70)],
    recovery: { next: 'retry-task-after-inspection', run: old, outstanding: [] } } satisfies WorkspaceProjectGraph
  expect(build(graph).items).toMatchObject([{ taskId: old.taskId, category: 'interrupted', reasonDetail: 'Step limit' }])
  const active = { id: runId('active'), taskId: old.taskId, status: 'running' } as const
  expect(build({ ...graph, runs: [{ ...old, startedAt: 10 }, { ...active, startedAt: 20 }] }).items).toEqual([])
  expect(build({ ...graph, tasks: [task('Continue', 'done', 80)] }).items).toEqual([])
  expect(build({ ...graph, tasks: [] }).items).toMatchObject([{ action: 'inboxOpenConversation', reasonDetail: 'Step limit' }])
})

it.each([
  ['inspect-and-review', 'inboxRecovery.inspect'],
  ['resume-task', 'inboxRecovery.resume'],
  ['retry-task-after-inspection', 'inboxRecovery.retry'],
  ['continue-with-reviewed-evidence', 'inboxRecovery.continue'],
] as const)('selects a recovery message for %s', (next, key) => {
  expect(build({ ...empty, recovery: { next, outstanding: [] } }).recovery).toBe(key)
})

it('accepts an absent graph or a plan saved before durable tasks', () => {
  expect(build(undefined)).toMatchObject({ total: 0, items: [], recovery: undefined })
  expect(build({ ...empty, tasks: [{ title: 'Old step', acceptance: 'Inspect' }] }).total).toBe(0)
})
