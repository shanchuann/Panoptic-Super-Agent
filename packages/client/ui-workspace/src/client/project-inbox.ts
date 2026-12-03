/** Read-only inbox rows derived from the same snapshot as the project board. */
import type { WorkspaceProjectGraph } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { BoardCard, buildProjectBoard } from './project-board.ts'

/** Inbox categories in reading order. */
export const inboxCategories = ['review', 'blocked', 'waiting', 'verifying', 'interrupted'] as const

type Category = typeof inboxCategories[number]
type Recovery = NonNullable<WorkspaceProjectGraph['recovery']>
type TaskId = BoardCard['task']['id']
type RunStatus = NonNullable<BoardCard['latestRun']>['status']
type Reason = {
  key: 'inboxReason.note'
  params: { note: string }
} | {
  key: 'inboxReason.run'
  status: RunStatus
} | {
  key: 'inboxReason.review' | 'inboxReason.blocked' | 'inboxReason.waiting' | 'inboxReason.verifying' | 'inboxReason.interrupted'
}
type Review = WorkspaceProjectGraph['pending'][number]

/** A ledger operation or task requiring the reader's attention. */
export interface InboxItem {
  readonly id: string
  readonly category: Category
  readonly title: string
  readonly reason: Reason
  readonly reasonDetail?: string
  readonly target?: string
  readonly updatedAt?: number
  readonly taskId?: TaskId
  readonly action: 'inboxOpenConversation' | 'inboxOpenTask'
}

const recoveryLabels = {
  'inspect-and-review': 'inboxRecovery.inspect',
  'resume-task': 'inboxRecovery.resume',
  'retry-task-after-inspection': 'inboxRecovery.retry',
  'continue-with-reviewed-evidence': 'inboxRecovery.continue',
} as const satisfies Record<Recovery['next'], string>

interface InboxData {
  readonly items: readonly InboxItem[]
  readonly counts: Readonly<Record<Category, number>>
  readonly total: number
  readonly updatedAt: number
  readonly recovery: (typeof recoveryLabels)[Recovery['next']] | undefined
}

const taskCategories: Partial<Record<BoardCard['task']['status'], 'blocked' | 'waiting' | 'verifying'>> = {
  blocked: 'blocked', waiting_input: 'waiting', verifying: 'verifying',
}

function interrupted(status: RunStatus | undefined): boolean {
  return status === 'failed' || status === 'limit_stopped' || status === 'timed_out'
}

function findTaskItem(card: BoardCard, run: Recovery['run']): InboxItem | undefined {
  const { task, latestRun } = card
  if (task.status === 'done' || task.status === 'cancelled') return undefined
  const recoveryRun = run?.taskId === task.id && (latestRun === undefined || latestRun.id === run.id) ? run : undefined
  const attemptStatus = latestRun?.status ?? recoveryRun?.status
  const category = taskCategories[task.status]
    ?? (task.status === 'failed' || interrupted(attemptStatus) ? 'interrupted' : undefined)
  if (category === undefined) return undefined
  const missing = task.missing?.join(' · ')
  const reason: Reason = category === 'blocked' && missing
    ? { key: 'inboxReason.note', params: { note: missing } }
    : category === 'interrupted' && attemptStatus !== undefined && interrupted(attemptStatus)
      ? { key: 'inboxReason.run', status: attemptStatus }
      : { key: `inboxReason.${category}` }
  const detail = category === 'interrupted' ? latestRun?.reason ?? recoveryRun?.reason : undefined
  const updatedAt = Math.max(task.updatedAt ?? -1, latestRun?.endedAt ?? latestRun?.startedAt ?? -1)
  return {
    id: task.id, category, title: task.title, taskId: task.id, reason, action: 'inboxOpenTask',
    ...(detail === undefined ? {} : { reasonDetail: detail }),
    ...(updatedAt < 0 ? {} : { updatedAt }),
  }
}

/**
 * Collect and order the attention items from one received project snapshot.
 * @param graph - Last successful graph response, if available.
 * @param board - Board derived from the same response.
 * @param now - Local time at which the snapshot was received.
 * @returns Ordered items, category totals, and an optional recovery message key.
 */
export function buildProjectInbox(
  graph: WorkspaceProjectGraph | undefined, board: ReturnType<typeof buildProjectBoard>, now: number,
): InboxData {
  const groups: Record<Category, InboxItem[]> = { review: [], blocked: [], waiting: [], verifying: [], interrupted: [] }
  const operations = new Map<string, Review>()
  for (const { id, tool } of graph?.recovery?.outstanding ?? []) operations.set(id, { id, tool })
  for (const operation of graph?.pending ?? []) operations.set(operation.id, operation)
  for (const { id, tool, target, startedAt, reason } of operations.values()) {
    groups.review.push({
      id, category: 'review', title: tool, reason: { key: 'inboxReason.review' }, action: 'inboxOpenConversation',
      ...(target === undefined ? {} : { target }),
      ...(startedAt === undefined ? {} : { updatedAt: startedAt }),
      ...(reason === undefined ? {} : { reasonDetail: reason }),
    })
  }
  const run = graph?.recovery?.run
  for (const card of board.byTask.values()) {
    const item = findTaskItem(card, run)
    if (item !== undefined) groups[item.category].push(item)
  }
  if (run !== undefined && interrupted(run.status) && !board.byTask.has(run.taskId)) {
    groups.interrupted.push({
      id: run.taskId, category: 'interrupted', title: run.taskId,
      reason: { key: 'inboxReason.run', status: run.status }, reasonDetail: run.reason, action: 'inboxOpenConversation',
    })
  }
  const counts: Record<Category, number> = { review: 0, blocked: 0, waiting: 0, verifying: 0, interrupted: 0 }
  const items = inboxCategories.flatMap((category) => {
    const group = groups[category]
    counts[category] = group.length
    return group.sort((a, b) => (b.updatedAt ?? -1) - (a.updatedAt ?? -1))
  })
  const next = graph?.recovery?.next
  return { items, counts, total: items.length, updatedAt: now, recovery: next === undefined ? undefined : recoveryLabels[next] }
}
