/** Read-only collaboration data from the durable project record. */
import type { Context } from '@deepseek-ai/cordis'
import type { ProjectTaskId, ProjectTeamPermission } from '@deepseek-ai/dsh-workspace/types'
import type { SessionWorkbenchRecord, SessionWorkbenchRecords } from './types.ts'

type ProjectRecord = NonNullable<ReturnType<Context['workspaceRegistry']['projects']['readProject']>>

/**
 * Project existing audit, effects and member evidence without creating new records.
 * @param record - Project record selected by the owning connection.
 * @param permissions - Selected Team default and explicit member overrides.
 * @returns A bounded event list and recorded member checks.
 */
export function workbenchRecords(record: ProjectRecord, permissions: {
  defaultPermission: ProjectTeamPermission
  memberPermissions: Readonly<Record<string, ProjectTeamPermission>>
  limits: { readonly maxMembers: number; readonly maxTasks: number }
}): SessionWorkbenchRecords {
  const tasks = new Map<string, ProjectTaskId>(record.tasks.map(task => [task.id, task.id]))
  const runs = new Map<string, ProjectTaskId>(record.runs.map(run => [run.id, run.taskId]))
  const artifacts = new Map(record.artifacts.map(artifact => [String(artifact.id), artifact]))
  const operations = new Map(record.operations.map(operation => [operation.id, operation]))
  const reports = new Map<string, ProjectTaskId>(record.reviews.map(item => [item.id, item.taskId]))
  const childRuns = new Set<string>(record.runs.filter(item => item.review).map(item => item.id))
  const events: SessionWorkbenchRecord[] = record.audit.flatMap((row, index): SessionWorkbenchRecord[] => {
    if (childRuns.has(row.target)) return []
    const artifact = artifacts.get(row.target)
    const operation = operations.get(row.target)
    const taskId = reports.get(row.target) ?? tasks.get(row.target) ?? runs.get(row.target) ?? runs.get(artifact?.runId ?? operation?.runId ?? '')
    const kind = artifact !== undefined ? 'artifact' : ['project-limit', 'TEAM_MEMBER_LIMIT', 'TEAM_TASK_LIMIT'].includes(row.reason ?? '') ? 'limit'
      : row.reason === 'interrupted' ? 'recovery'
        : row.action === 'authority.denied' || row.action === 'approval.decided' || row.action.startsWith('team-permission.') || row.action === 'team-write.granted'
          || operation !== undefined ? 'approval' : 'task'
    const detail = row.reason ?? artifact?.path ?? row.to
    return [{
      id: `audit:${index}`, kind, at: row.at, action: row.action,
      ...(detail === undefined ? {} : { detail }), ...(taskId === undefined ? {} : { taskId }),
      ...((row.reason === 'TEAM_MEMBER_LIMIT' || row.reason === 'TEAM_TASK_LIMIT') ? { severity: 'failed' as const } : {}),
      ...(row.sessionId === undefined ? {} : { sessionId: row.sessionId }),
    }]
  })
  for (const operation of record.operations) {
    if (operation.teamActor === undefined || operation.startedAt === undefined) continue
    const taskId = runs.get(operation.runId ?? '')
    events.push({
      id: `effect:${operation.id}`, kind: operation.state === 'unknown' ? 'recovery' : 'approval',
      at: operation.startedAt, action: operation.tool, detail: operation.reason ?? operation.state,
      sessionId: operation.teamActor.sessionId,
      ...(operation.resultRef === undefined ? {} : { seq: operation.resultRef.seq }),
      ...(taskId === undefined ? {} : { taskId }),
    })
  }
  events.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return {
    lead: record.sessionId, ...permissions, events: events.slice(-200),
    evidence: record.tasks.flatMap(task => task.teamTask === undefined ? []
      : task.evidence.map(({ sessionId, seq, tool }) => ({ taskId: task.id, sessionId, seq, tool }))),
  }
}
