/** Group the graph projection without fetching or changing project records. */
import type { WorkspaceProjectGraph } from '@deepseek-ai/dsh-api-workspace-controller/types'

type Task = WorkspaceProjectGraph['tasks'][number]
type Run = NonNullable<WorkspaceProjectGraph['runs']>[number]
type Artifact = NonNullable<WorkspaceProjectGraph['artifacts']>[number]
type TaskId = NonNullable<Task['id']>
type TaskStatus = NonNullable<Task['status']>

/** Columns in their workspace reading order. */
export const boardColumns = ['backlog', 'ready', 'active', 'verifying', 'done', 'blocked', 'ended'] as const
type BoardColumn = typeof boardColumns[number]

const columnOf = {
  backlog: 'backlog', ready: 'ready', assigned: 'active', running: 'active',
  waiting_input: 'active', verifying: 'verifying', done: 'done', blocked: 'blocked',
  failed: 'ended', cancelled: 'ended',
} as const satisfies Record<TaskStatus, BoardColumn>

/** A durable task with the Run and artifact references needed by both views. */
export interface BoardCard {
  task: Task & { id: TaskId; status: TaskStatus }
  position: number
  criteria: readonly string[]
  evidenceCount: number
  artifacts: readonly Artifact[]
  reviews: NonNullable<WorkspaceProjectGraph['reviews']>
  runs: readonly Run[]
  latestRun: Run | undefined
  durationSeconds: number | undefined
}

interface ProjectBoardData {
  columns: Record<BoardColumn, BoardCard[]>
  byTask: ReadonlyMap<TaskId, BoardCard>
  done: number
  total: number
  artifactCount: number
  files: { path: string; versions: Artifact[] }[]
}

/**
 * Group durable tasks and file versions from a single project snapshot.
 * @param data - Last successful project graph response.
 * @param now - Time at which to compute the elapsed duration of active Runs.
 * @returns Cards in column order, task lookup, and project-level artifact groups.
 */
export function buildProjectBoard(data: WorkspaceProjectGraph | undefined, now: number = Date.now()): ProjectBoardData {
  const columns: Record<BoardColumn, BoardCard[]> = {
    backlog: [], ready: [], active: [], verifying: [], done: [], blocked: [], ended: [],
  }
  const byTask = new Map<TaskId, BoardCard>()
  const runsByTask = new Map<TaskId, Run[]>()
  const artifactsByRun = new Map<Artifact['runId'], Artifact[]>()
  const artifactsById = new Map<Artifact['id'], Artifact>()
  const files = new Map<string, Artifact[]>()
  for (const run of data?.runs ?? []) {
    const list = runsByTask.get(run.taskId) ?? []
    list.push(run)
    runsByTask.set(run.taskId, list)
  }
  const artifacts = data?.artifacts ?? []
  for (const artifact of artifacts) {
    artifactsById.set(artifact.id, artifact)
    const byRun = artifactsByRun.get(artifact.runId) ?? []
    byRun.push(artifact)
    artifactsByRun.set(artifact.runId, byRun)
    const versions = files.get(artifact.path) ?? []
    versions.push(artifact)
    files.set(artifact.path, versions)
  }
  data?.tasks.forEach((task, position) => {
    if (task.id === undefined || task.status === undefined) return
    const runs = (runsByTask.get(task.id) ?? []).toSorted((left, right) => (left.startedAt ?? 0) - (right.startedAt ?? 0))
    const artifactIds = new Set(runs.flatMap(run => [
      ...(artifactsByRun.get(run.id) ?? []).map(artifact => artifact.id), ...(run.artifactIds ?? []),
    ]))
    const taskArtifacts = [...artifactIds].flatMap((id) => {
      const artifact = artifactsById.get(id)
      return artifact === undefined ? [] : [artifact]
    })
    const latestRun = runs.find(run => run.id === task.runId) ?? runs.at(-1)
    const end = latestRun?.endedAt ?? (latestRun?.status === 'running' ? now : undefined)
    const durationSeconds = latestRun?.startedAt === undefined || end === undefined
      ? undefined : Math.max(0, Math.floor((end - latestRun.startedAt) / 1000))
    const history = data.reviews?.filter(item => item.taskId === task.id && item.id !== task.review?.id) ?? []
    const card: BoardCard = { task: { ...task, id: task.id, status: task.status }, position,
      criteria: task.criteria ?? (task.acceptance ? [task.acceptance] : []),
      evidenceCount: task.evidenceCount ?? (task.evidence === undefined ? 0 : 1),
      reviews: task.review ? [task.review, ...history] : history, artifacts: taskArtifacts, runs, latestRun, durationSeconds }
    byTask.set(task.id, card)
    columns[columnOf[task.status]].push(card)
  })
  for (const list of Object.values(columns)) list.sort((left, right) => (right.task.updatedAt ?? 0) - (left.task.updatedAt ?? 0))
  return {
    columns,
    byTask,
    done: columns.done.length,
    total: byTask.size,
    artifactCount: artifacts.length,
    files: [...files].map(([path, versions]) => ({ path, versions: versions.toSorted((a, b) => b.version - a.version) })),
  }
}
