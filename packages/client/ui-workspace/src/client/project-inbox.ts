/** Read-only inbox rows derived from the same snapshot as the project board. */
import type { WorkspaceProjectGraph } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { BoardCard, buildProjectBoard } from './project-board.ts'

/** Inbox categories in reading order. */
export const inboxCategories = ['review', 'blocked', 'waiting', 'verifying', 'interrupted', 'judgment'] as const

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
  key: 'inboxReason.transfer'
} | {
  key: 'inboxReason.delivery'
  version: number
  status: BoardCard['artifacts'][number]['status']
} | {
  key: 'inboxReason.planDeclined' | 'inboxReason.review' | 'inboxReason.blocked' | 'inboxReason.waiting' | 'inboxReason.verifying' | 'inboxReason.interrupted' | 'inboxReason.judgment'
}
type Review = WorkspaceProjectGraph['pending'][number]

/** A refused plan, ledger operation or task requiring the reader's attention. */
export interface InboxItem {
  readonly id: string
  readonly category: Category
  readonly title: string | { key: 'planDeclined' | 'dataImportReceipt' | 'dataRemovalReceipt' }
  readonly reason: Reason
  readonly reasonDetail?: string
  readonly target?: string
  readonly updatedAt?: number
  readonly taskId?: TaskId
  readonly action: 'inboxOpenConversation' | 'inboxOpenTask' | 'dataTitle'
}

const recoveryLabels = {
  'inspect-and-review': 'inboxRecovery.inspect',
  'resume-task': 'inboxRecovery.resume',
  'retry-task-after-inspection': 'inboxRecovery.retry',
  'inspect-attempt-limit': 'inboxRecovery.attemptLimit',
  'continue-with-reviewed-evidence': 'inboxRecovery.continue',
} as const satisfies Record<Recovery['next'], string>

interface InboxData {
  readonly mentions: NonNullable<WorkspaceProjectGraph['room']>['mentions']
  readonly items: readonly InboxItem[]
  readonly counts: Readonly<Record<Category, number>>
  readonly total: number
  readonly updatedAt: number
  readonly recovery: (typeof recoveryLabels)[Recovery['next']] | undefined
}

const taskCategories: Partial<Record<BoardCard['task']['status'], 'blocked' | 'waiting' | 'verifying'>> = {
  blocked: 'blocked', waiting_input: 'waiting', verifying: 'verifying',
}

function findTaskItem(card: BoardCard): InboxItem | undefined {
  const { task, latestRun } = card
  const judgment = task.status === 'waiting_input' && task.routing?.kind === 'clarify' && !task.routing.decision
  if (judgment && task.routing.deferred) return
  const category = judgment ? 'judgment' : task.status === 'failed' ? 'interrupted' : taskCategories[task.status]
  if (category === undefined) return undefined
  const missing = task.missing?.join(' · ')
  const reason: Reason = category === 'blocked' && missing
    ? { key: 'inboxReason.note', params: { note: missing } }
    : category === 'interrupted' && latestRun !== undefined
      ? { key: 'inboxReason.run', status: latestRun.status }
      : { key: `inboxReason.${category}` }
  const detail = category === 'interrupted' ? latestRun?.reason : undefined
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
  const groups: Record<Category, InboxItem[]> = { review: [], blocked: [], waiting: [], verifying: [], interrupted: [], judgment: [] }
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
  for (const file of graph?.artifacts ?? []) {
    if (!file.deliveryPending || !file.taskId || !board.byTask.has(file.taskId)) continue
    groups.review.push({
      id: 'delivery-' + file.id, category: 'review', title: file.path, taskId: file.taskId,
      reason: { key: 'inboxReason.delivery', version: file.version, status: file.status }, action: 'inboxOpenTask',
    })
  }
  if (graph?.historyReview) {
    const { action, at } = graph.historyReview
    groups.review.push({
      id: 'history-review', category: 'review', updatedAt: at,
      title: { key: action === 'import' ? 'dataImportReceipt' : 'dataRemovalReceipt' },
      reason: { key: 'inboxReason.transfer' }, action: 'dataTitle',
    })
  }
  if (graph?.planDeclined) {
    groups.blocked.push({
      id: 'plan-declined', category: 'blocked', title: { key: 'planDeclined' },
      reason: { key: 'inboxReason.planDeclined' }, action: 'inboxOpenConversation',
    })
  }
  for (const card of board.byTask.values()) {
    const item = findTaskItem(card)
    if (item !== undefined) groups[item.category].push(item)
  }
  const counts: Record<Category, number> = { review: 0, blocked: 0, waiting: 0, verifying: 0, interrupted: 0, judgment: 0 }
  const items = inboxCategories.flatMap((category) => {
    const group = groups[category]
    counts[category] = group.length
    return group.sort((a, b) => (b.updatedAt ?? -1) - (a.updatedAt ?? -1))
  })
  const recovery = graph?.recovery
  const next = recovery?.next
  const taskState = recovery?.run === undefined ? undefined : board.byTask.get(recovery.run.taskId)?.task.status
  const staleRun = ((next === 'retry-task-after-inspection' || next === 'inspect-attempt-limit') && taskState !== 'failed')
    || (next === 'resume-task' && taskState !== 'waiting_input')
  const mentions = graph?.room?.mentions.toReversed() ?? []
  return { items, counts, mentions, total: items.length + mentions.length, updatedAt: now,
    recovery: next === undefined || staleRun ? undefined : recoveryLabels[next] }
}
