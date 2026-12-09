/** Bind team task execution to its owning project and Run. */
import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { projectChildClosure, type ProjectTaskId, type ProjectTeamActor } from '@deepseek-ai/dsh-workspace/types'
import type { TeamMembership, TeamRoster } from './roster.ts'
import type { TeamTaskAction, TeamTaskSnapshot, TeamTaskView } from './types.ts'
import { TeamError } from './error.ts'
import { readPersistedSession } from './persisted.ts'

const verificationTools = new Set(['read', 'glob', 'grep', 'ls'])

/** Project domain integration for enabled Teams with a primary Workspace Session. */
export class ProjectTeamTasks {
  /**
   * @param ctx - Host context with Workspace and Agent services.
   * @param roster - Teammate lifecycle owner.
   * @param signal - Team service lifetime for cold Session reads.
   */
  constructor(private readonly ctx: Context, private readonly roster: TeamRoster, private readonly signal: AbortSignal) {}

  /**
   * Save a project child mapping before publishing a new Team task.
   * @param membership - Caller and owning Lead.
   * @param task - Validated Team snapshot.
   * @param parentId - Project task to which the new task contributes.
   * @param acceptance - Owner-supplied criterion. Omit to inherit from the parent.
   */
  async bind(membership: TeamMembership, task: TeamTaskSnapshot, parentId: string | undefined, acceptance?: string): Promise<void> {
    const projects = this.ctx.workspaceRegistry.projects
    const id = projects.ownerOf(membership.root.id)
    if (id === undefined) return
    if (parentId === undefined) throw new TeamError('Choose a project task before creating a team task', 'TEAM_INVALID_ARGUMENT')
    await projects.bindTeamTask(id, {
      teamTaskId: task.id, parentTaskId: brandString<ProjectTaskId>(parentId), title: task.subject,
      ...(acceptance === undefined ? {} : { acceptance }),
    }, this.command(membership, membership.root))
  }

  /**
   * Record a rejected Team task command on its owning project.
   * @param membership - Caller role and owning Lead.
   * @param caller - Agent issuing the rejected command.
   * @param action - Rejected action and task identity.
   * @param reason - Stable Team denial code.
   */
  async recordDenial(membership: TeamMembership, caller: Agent, action: string, reason: string): Promise<void> {
    const projects = this.ctx.workspaceRegistry.projects
    const id = projects.ownerOf(membership.root.id)
    if (id === undefined) return
    await projects.recordDenial(id, this.command(membership, caller), action, reason)
  }

  /**
   * Include current project acceptance criteria in the member-facing task view.
   * @param leadId - Project primary Session.
   * @param tasks - Team task views from the Lead journal.
   * @returns Views with project criteria in a separate field on mapped tasks.
   */
  withAcceptance(leadId: Agent['id'], tasks: readonly TeamTaskView[]): TeamTaskView[] {
    const projects = this.ctx.workspaceRegistry.projects
    const id = projects.ownerOf(leadId)
    if (id === undefined) return [...tasks]
    const criteriaByTask = new Map(projects.listTasks(id).flatMap(task => task.teamTask === undefined
      ? [] : [[task.teamTask.id, task.acceptance] as const]))
    return tasks.map((task) => {
      const criteria = criteriaByTask.get(task.id)
      if (criteria === undefined || criteria.length === 0) return task
      return { ...task, acceptanceCriteria: [...criteria] }
    })
  }

  /**
   * Validate and persist project execution effects of an authorized Team task transition.
   * @param caller - Agent issuing the transition.
   * @param membership - Caller role and owning Lead.
   * @param before - Current durable Team snapshot.
   * @param after - Next accepted Team snapshot.
   * @param action - Requested compare-and-set transition.
   */
  async transition(caller: Agent, membership: TeamMembership, before: TeamTaskSnapshot,
    after: TeamTaskSnapshot, action: TeamTaskAction): Promise<void> {
    const projects = this.ctx.workspaceRegistry.projects
    const id = projects.ownerOf(membership.root.id)
    if (id === undefined) return
    const record = projects.readProject(id)
    const child = record?.tasks.find(item => item.teamTask?.id === after.id)
    if (child === undefined) throw new TeamError('This team task has no project parent mapping', 'TEAM_INVALID_ARGUMENT')
    const command = this.command(membership, caller)
    if (action === 'reopen') throw new TeamError('Create a new team task for further work', 'TEAM_TASK_INVALID_TRANSITION')
    const previousOwner = before.ownerId
    const stopOwner = async () => {
      if (previousOwner === undefined || previousOwner === caller.id || previousOwner === membership.root.id) return
      const active = projects.readProject(id)?.runs.some(run => run.taskId === child.id && run.sessionId === previousOwner
        && run.endedAt === undefined)
      if (active) await this.stopOwners(membership.root, [previousOwner])
    }
    if (action === 'delete') {
      await stopOwner()
      await projects.closeTeamTask(id, child.id, 'deleted', command)
      return
    }
    if ((action === 'release' || action === 'reassign') && previousOwner !== undefined && after.ownerId === undefined) {
      await projects.releaseTeamTask(id, child.id, command, stopOwner)
      return
    }
    if (action === 'complete') {
      const attempt = record?.runs.find(item => item.id === child.runId)
      const owner = attempt?.sessionId
      if (owner === undefined) throw new TeamError('The task has no assigned Run', 'TEAM_TASK_INVALID_TRANSITION')
      const session = this.ctx.sessions.get(owner)
      if (session !== undefined && !await this.ctx.sessions.flush(session)) {
        throw new TeamError('The member conversation could not be saved', 'TEAM_TASK_INVALID_TRANSITION')
      }
      const events = session?.snapshotEvents() ?? (await readPersistedSession(this.ctx.sessionPersistence, owner, this.signal)).events
      const calls = new Map<string, string>()
      let receipt: { seq: number; tool: string; sha256: string } | undefined
      for (const event of events) {
        if (event.seq <= (attempt?.startSeq ?? -1)) continue
        if (event.type === 'tool/call' && verificationTools.has(event.data.name)) {
          calls.set(event.data.callId, event.data.name)
        } else if (event.type === 'tool/result' && event.data.message.isError !== true && event.data.error === undefined) {
          const tool = calls.get(event.data.message.toolCallId)
          if (tool !== undefined) receipt = {
            seq: event.seq, tool, sha256: createHash('sha256').update(JSON.stringify(event.data.message)).digest('hex'),
          }
        }
      }
      if (receipt === undefined) {
        throw new TeamError('Record a successful file inspection before completing the task', 'TEAM_TASK_INVALID_TRANSITION')
      }
      await projects.closeTeamTask(id, child.id, 'completed', command, { ...receipt, sessionId: owner })
    }
    if ((action === 'claim' || action === 'reassign') && after.ownerId !== undefined && before.ownerId !== after.ownerId) {
      const owner = after.ownerId
      const session = this.ctx.sessions.get(owner)
      const events = session?.snapshotEvents() ?? (await readPersistedSession(this.ctx.sessionPersistence, owner, this.signal)).events
      const start = session === undefined ? undefined : events.findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
      const lastEvent = events.at(-1)
      await projects.startRun(id, child.id, {
        executor: owner,
        ...(lastEvent === undefined ? {} : { startSeq: lastEvent.seq }),
      }, {
        ...command, sessionId: owner,
        ...(start?.type === 'turn/start' ? { turn: start.data.turn } : {}),
      }, previousOwner === undefined ? undefined : { stopOwner, command })
    }
  }

  /**
   * Stop child execution and reconcile pending effects before closing each work item.
   * @param lead - Live project Lead.
   * @param parentId - Parent work item approved for closure.
   * @param reason - Owner-approved disposition of child work.
   */
  async closeChildren(lead: Agent, parentId: ProjectTaskId, reason: 'cancelled' | 'superseded'): Promise<void> {
    const { projects } = this.ctx.workspaceRegistry
    const id = projects.ownerOf(lead.id)
    if (id === undefined) throw new TeamError('The project is unavailable', 'TEAM_INVALID_ARGUMENT')
    const record = projects.readProject(id)
    if (record === undefined) throw new TeamError('The project is unavailable', 'TEAM_INVALID_ARGUMENT')
    const children = record.tasks.filter(task => task.teamTask?.parentTaskId === parentId && task.teamTask.closeReason === undefined)
    const childIds = new Set(children.map(task => task.id))
    const attempts = record.runs.filter(run => childIds.has(run.taskId))
    const active = attempts.filter(run => run.endedAt === undefined)
    if (active.some(run => run.sessionId === lead.id)) {
      throw new TeamError('Finish the Lead’s child Run before closing its parent', 'TEAM_TASK_INVALID_TRANSITION')
    }
    const owners = new Set(active.flatMap(run => run.sessionId === undefined ? [] : [run.sessionId]))
    await this.stopOwners(lead, [...owners])
    const command = this.command(this.roster.membership(lead), lead)
    for (const child of children) await projects.closeTeamTask(id, child.id, reason, command)
  }

  private async stopOwners(lead: Agent, owners: readonly Agent['id'][]): Promise<void> {
    for (const owner of owners) this.ctx.agents.get(owner)?.cancel({ kind: 'hook', reason: projectChildClosure })
    await this.roster.stopTeammates(lead, owners)
  }

  private command(membership: TeamMembership, caller: Agent): {
    commandId: string
    correlationId: string
    actor: string
    sessionId: Agent['id']
    teamActor: ProjectTeamActor
  } {
    const { root } = membership
    return {
      commandId: randomUUID(), correlationId: root.id, actor: caller.id, sessionId: caller.id,
      teamActor: { sessionId: caller.id, teamId: root.id, role: membership.role === 'lead' ? 'lead' : 'member' },
    }
  }
}
