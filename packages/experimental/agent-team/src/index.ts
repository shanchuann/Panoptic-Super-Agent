/** Agent Teams service façade over roster, messaging, task, and runtime lifecycle owners. */
import { randomUUID } from 'node:crypto'

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { ProjectCommandError } from '@deepseek-ai/dsh-workspace'
import type { ProjectTeamCommand, ProjectTeamCommandResult, ProjectTeamIdentity, ProjectTeamPermission } from '@deepseek-ai/dsh-workspace/types'
import type {} from '@deepseek-ai/dsh-permission-presets'
import { appendDelegatedPolicyOverrides, captureDelegatedPolicyOverrides } from '@deepseek-ai/dsh-subagent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { steerHostSubagentPrompt } from '@deepseek-ai/dsh-subagent/internal'
import { TeamActivity } from './activity.ts'
import { errorMessage, TeamError } from './error.ts'
import { TeamJournal } from './journal.ts'
import { TeamRuntimeLifecycle } from './lifecycle.ts'
import { teamProjectionDefinition } from './projection.ts'
import { routeMember } from './routers.ts'
import { resolveActiveMember, TeamRoster } from './roster.ts'
import { admissionDefinition } from './session-message.ts'
import type { TeamMembership } from './roster.ts'
import { TeamTaskBoard } from './task-board.ts'
import { TeamId, TeamMessageId, TeamTaskId, type TeamWorkbenchEvent } from './types.ts'
import { teamTimelineContent } from './workbench-message.ts'
import { teamWorkbenchDefinition } from './workbench-projection.ts'
import { ProjectTeamTasks } from './workbench-tasks.ts'
import { requiredText } from './validation.ts'
import type {
  Config,
  CreateTeamTaskRequest,
  SendTeamMessageRequest,
  SendTeamMessageResult,
  SpawnTeammateRequest,
  SpawnTeammateResult,
  TeamMemberView,
  TeamMessageSource,
  TeamTaskView,
  TeamWaitResult,
  UpdateTeamTaskRequest,
} from './types.ts'

export type * from './types.ts'
export type { TeamMembership } from './roster.ts'
export { TeamId, TeamMessageId, TeamTaskId } from './types.ts'
export { TeamError } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentTeams: TeamService
  }
}

const DEFAULT_MAX_MEMBERS = 16
const DEFAULT_MAX_TASKS = 256
const DEFAULT_MAX_MESSAGE_BYTES = 65_536
const DEFAULT_DISPOSAL_TIMEOUT_MS = 5_000

/** Validate one positive safe-integer deployment limit. */
function positiveLimit(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TeamError(`${name} must be a positive safe integer`, 'TEAM_INVALID_CONFIG')
  }
  return value
}

/** Agent Teams service backed by the exact live Lead Session log. */
export class TeamService extends Service {
  static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'subagents']

  static Config: z<Config> = z.object({
    enabled: z.boolean().default(false),
    workbenchMemberProvider: z.string().default('spawn'),
    maxMembers: z.number().step(1).min(1).default(DEFAULT_MAX_MEMBERS),
    maxTasks: z.number().step(1).min(1).default(DEFAULT_MAX_TASKS),
    maxMessageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_MESSAGE_BYTES),
    disposalTimeoutMs: z.number().step(1).min(1).default(DEFAULT_DISPOSAL_TIMEOUT_MS),
  })

  /** Validated deployment limits used by every Team operation. */
  private readonly config: Required<Config>

  private readonly activity: TeamActivity
  private readonly lifecycle: TeamRuntimeLifecycle
  private journal!: TeamJournal
  private roster!: TeamRoster
  private tasks!: TeamTaskBoard
  private projectTasks: ProjectTeamTasks | undefined
  private roomEvents?: (lead: Agent) => readonly TeamWorkbenchEvent[]

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'agentTeams')
    this.config = {
      enabled: config.enabled ?? false,
      workbenchMemberProvider: requiredText(config.workbenchMemberProvider ?? 'spawn', 'workbenchMemberProvider', 200),
      maxMembers: positiveLimit('maxMembers', config.maxMembers ?? DEFAULT_MAX_MEMBERS),
      maxTasks: positiveLimit('maxTasks', config.maxTasks ?? DEFAULT_MAX_TASKS),
      maxMessageBytes: positiveLimit('maxMessageBytes', config.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES),
      disposalTimeoutMs: positiveLimit(
        'disposalTimeoutMs',
        config.disposalTimeoutMs ?? DEFAULT_DISPOSAL_TIMEOUT_MS,
      ),
    }

    this.activity = new TeamActivity()
    this.lifecycle = new TeamRuntimeLifecycle(this.config.disposalTimeoutMs)
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const teamProjectionHandle = await ctx.sessionProjections.register(teamProjectionDefinition)
    if (this.config.enabled) {
      const workspace = ctx.get('workspaceRegistry')
      if (workspace === undefined) throw new TeamError('Project workbench requires the Workspace registry', 'TEAM_INVALID_CONFIG')
      const timeline = await ctx.sessionProjections.register(teamWorkbenchDefinition(id => workspace.projects.ownerOf(id),
        id => Object.fromEntries(workspace.projects.listTasks(id).flatMap(task =>
          task.teamTask === undefined ? [] : [[task.teamTask.id, task.id]]))))
      this.roomEvents = lead => timeline.stateOf(lead.session).events
    }
    this.journal = new TeamJournal(ctx, teamProjectionHandle, (root) => { this.activity.notify(TeamId(root.id)) },
      this.config.enabled ? (lead) => {
        const projects = ctx.workspaceRegistry.projects
        const id = projects.ownerOf(lead)
        return id === undefined ? [] : projects.roomView(id).removed
      } : undefined)
    const admission = await ctx.sessionProjections.register(admissionDefinition)
    this.roster = new TeamRoster(ctx, this.journal, this.lifecycle, this.config.maxMembers, admission,
      this.config.enabled ? async (root, member, permission) => {
        const projects = ctx.workspaceRegistry.projects
        const id = projects.ownerOf(root.id)
        if (id === undefined) return
        if (permission === undefined) await projects.inheritTeamPermission(id, root.id, member)
        else await projects.setTeamPermission(id, root.id, member, permission.preset, permission.acknowledged)
      } : undefined)
    const projectTasks = this.config.enabled ? new ProjectTeamTasks(ctx, this.roster, this.lifecycle.signal) : undefined
    this.projectTasks = projectTasks
    if (projectTasks !== undefined) {
      ctx.on('subagent/route-message', ({ sender, targetId, content, signal }, next) => {
        if (this.roster.tryMembership(sender)?.role !== 'lead') return next()
        const member = this.journal.state(sender).members.find(item => item.id === targetId)
        if (member === undefined) {
          if (this.journal.history(sender).members.some(item => item.id === targetId)) {
            throw new TeamError('The member has left this room', 'TEAM_INVALID_TARGET')
          }
          return next()
        }
        return this.sendMessage(sender, { target: member.name, content, signal }).then(result => result.messageId)
      })
    }
    this.tasks = new TeamTaskBoard(this.journal, this.config.maxTasks, projectTasks)
    if (projectTasks !== undefined) ctx.provide('projectTeamIdentity', {
      limits: { maxMembers: this.config.maxMembers, maxTasks: this.config.maxTasks },
      executeOwnerCommand: (lead, command, signal) => this.executeOwnerCommand(lead, command, signal),
      actorOf: (sessionId, leadId) => {
        if (sessionId === leadId) return { sessionId, teamId: leadId, role: 'lead' }
        const lead = ctx.agents.get(leadId)
        if (lead === undefined) return undefined
        const member = this.journal.state(lead).members.find(item => item.id === sessionId)
        if (member?.phase === 'active' || member?.phase === 'provisioning') {
          return { sessionId, teamId: leadId, role: 'member' }
        }
      },
      permissionOf: (sessionId, leadId) => {
        const projects = ctx.workspaceRegistry.projects
        const id = projects.ownerOf(leadId)
        const agent = ctx.agents.get(sessionId)
        return id !== undefined && agent !== undefined && !projects.roomView(id).removed.includes(sessionId)
          && projects.teamPermission(id, sessionId) === 'danger-full-access'
          && ctx.get('permissionPresets')?.current(agent.session) === 'danger-full-access'
          ? 'danger-full-access' : 'workspace-write'
      },
      setPermission: (leadId, memberId, preset, acknowledged) => this.journal.transact(leadId, async () => {
        const projects = ctx.workspaceRegistry.projects
        const id = projects.ownerOf(leadId)
        if (id === undefined) throw new TeamError('The project is unavailable', 'TEAM_INVALID_ARGUMENT')
        const lead = ctx.agents.get(leadId)
        const member = memberId === undefined ? undefined : ctx.agents.get(memberId)
        if (memberId !== undefined && (lead === undefined || member?.status === 'running'
          || this.journal.state(lead).members.find(item => item.id === memberId)?.phase !== 'active')) {
          await projects.recordDenial(id, { commandId: randomUUID(), correlationId: leadId, actor: 'local-owner', sessionId: leadId },
            'team-permission.select', 'team-permission-target-invalid-or-running')
          throw new TeamError('Select an idle member of this team', 'TEAM_INVALID_TARGET')
        }
        if (preset === 'danger-full-access') this.requireFullAccessPreset()
        const previous = projects.teamPermission(id, memberId)
        const value = await projects.setTeamPermission(id, leadId, memberId, preset, acknowledged)
        const live = memberId === undefined ? undefined : ctx.agents.get(memberId)
        if (live !== undefined && ctx.sessions.get(live.id) === live.session && value !== previous) {
          this.applyProjectPermission(live, value)
          if (!await ctx.sessions.flush(live.session)) {
            throw new TeamError('The member preset changed, but its session could not be saved', 'TEAM_INVALID_CONFIG')
          }
        }
        return value
      }),
      closeChildren: (leadId, parentId, reason) => {
        const lead = ctx.agents.get(leadId)
        if (lead === undefined) throw new TeamError('The project Lead is unavailable', 'TEAM_NOT_MEMBER')
        return this.journal.transact(leadId, () => projectTasks.closeChildren(lead, parentId, reason))
      },
    } satisfies ProjectTeamIdentity)
    ctx.effect(() => () => this.disposeRuntime(), 'agentTeams.runtimeLifecycle()')

    ctx.on('agent/created', ({ agent }) => {
      const parent = agent.session.header.parentSession
      const identity = ctx.get('projectTeamIdentity')
      if (parent !== undefined && identity?.actorOf(agent.id, parent)?.role === 'member') {
        const projects = ctx.workspaceRegistry.projects
        const id = projects.ownerOf(parent)
        if (id !== undefined) {
          this.applyProjectPermission(agent, projects.teamPermission(id, agent.id))
          const root = ctx.agents.get(parent)
          const role = root === undefined ? undefined : this.journal.state(root).members.find(item => item.id === agent.id)?.description
          if (role !== undefined) agent.ctx.effect(() => agent.ctx.systemPrompt.section({
            name: 'team:project-role',
            order: agent.ctx.systemPrompt.getSectionOrder('TEAM_POLICY'),
            text: `Your assigned project role: ${role}\nFor a writing request from project-owner, send your finished text to lead with send_message so the owner can read it in team chat.`,
            interpolate: false,
          }), 'agentTeams.projectRole()')
        }
      }
      this.scheduleRecovery(agent)
    })
    ctx.on('agent/status', ({ agent }) => {
      const membership = this.roster.tryMembership(agent)
      if (membership !== undefined) this.activity.notify(membership.id)
    })
    for (const agent of ctx.agents.list()) this.scheduleRecovery(agent)
  }

  private async executeOwnerCommand(leadId: SessionId, request: ProjectTeamCommand,
    signal: AbortSignal): Promise<ProjectTeamCommandResult> {
    const projects = this.ctx.workspaceRegistry.projects
    const workspaceId = projects.ownerOf(leadId)
    const lead = this.ctx.agents.get(leadId)
    if (workspaceId === undefined || lead === undefined) return { kind: 'rejected', reason: 'project-unavailable' }
    const audit = { commandId: randomUUID(), correlationId: leadId, actor: 'local-owner', sessionId: leadId }
    const lifetime = AbortSignal.any([signal, this.lifecycle.signal])
    lifetime.throwIfAborted()
    try {
      if ('leadId' in request && request.leadId !== leadId) {
        throw new TeamError('Choose a message or invitation in this room', 'TEAM_INVALID_TARGET')
      }
      if (request.kind === 'invite-member' || request.kind === 'revoke-invite' || request.kind === 'resolve-mention') {
        await this.journal.transact(leadId, async () => {
          if (request.kind === 'invite-member' && this.journal.history(lead).members.some(item => item.name === request.name)) {
            throw new TeamError('Choose an unused member name', 'TEAM_MEMBER_NAME_TAKEN')
          }
          lifetime.throwIfAborted()
          await projects.recordRoomAction(workspaceId, audit, request, leadId)
        })
        return { kind: 'room-updated' }
      }
      if (request.kind === 'remove-member') {
        await this.journal.transact(leadId, async () => {
          const state = this.journal.state(lead)
          const member = state.members.find(item => item.id === request.memberId && item.phase === 'active')
          if (!member) throw new TeamError('Choose an active member', 'TEAM_INVALID_TARGET')
          if (this.ctx.agents.get(member.id)?.status === 'running'
            || state.tasks.some(task => task.ownerId === member.id && (task.status === 'pending' || task.status === 'in_progress'))
            || state.messages.some(item => (item.senderId === member.id || item.targetId === member.id)
              && !state.delivered.includes(item.id))) {
            throw new TeamError('Wait for the member to finish current work', 'TEAM_MEMBER_BUSY')
          }
          lifetime.throwIfAborted()
          await projects.recordRoomAction(workspaceId, audit, { ...request, name: member.name }, member.id)
        })
        await this.roster.stopTeammates(lead, [request.memberId])
        this.activity.notify(TeamId(leadId))
        return { kind: 'room-updated' }
      }
      if (request.kind === 'read-room' || request.kind === 'reply-message') {
        await this.journal.transact(leadId, async () => {
          const events = this.roomEvents?.(lead) ?? []
          const row = events.find(item => item.seq === request.seq && item.kind === 'message')
          if (!row?.summary?.trim() || (row.messageId && !events.some(item => item.messageId === row.messageId && item.title === ''))) {
            throw new TeamError('The message is no longer visible in this room', 'TEAM_INVALID_TARGET')
          }
          lifetime.throwIfAborted()
          if (request.kind === 'read-room') {
            await projects.recordRoomAction(workspaceId, audit, request, leadId)
            return
          }
          const member = this.journal.state(lead).members.find(item => item.id === request.memberId && item.phase === 'active')
          if (request.memberId !== undefined && !member) throw new TeamError('Choose an active member', 'TEAM_INVALID_TARGET')
          await projects.recordRoomAction(workspaceId, audit, {
            kind: request.kind, seq: row.seq, text: request.text, excerpt: row.summary.trim().slice(0, 600),
            ...(member && { mention: member.name }),
          }, leadId)
        })
        return { kind: 'room-updated' }
      }
      if (request.kind === 'share-file' || request.kind === 'unshare-file') {
        await this.journal.transact(leadId, async () => {
          lifetime.throwIfAborted()
          await projects.recordRoomAction(workspaceId, audit, request, request.artifactId)
        })
        return { kind: 'room-updated' }
      }
      if (request.kind === 'create-member' || request.kind === 'accept-invite') {
        if (this.ctx.subagents.getProvider(this.config.workbenchMemberProvider)?.prepareContinuable === undefined) {
          throw new TeamError('The workbench member provider must support native continuation', 'TEAM_INVALID_CONFIG')
        }
        if (request.kind === 'create-member' && request.preset === 'danger-full-access') {
          if (!request.acknowledged) throw new TeamError('Full access requires confirmation', 'TEAM_PERMISSION_CONFIRMATION_REQUIRED')
          this.requireFullAccessPreset()
        }
        const selection = request.kind === 'create-member' ? request
          : projects.roomView(workspaceId).invites.find(item => item.position === request.position)
        if (!selection) throw new TeamError('The invitation is unavailable', 'TEAM_INVALID_TARGET')
        const { member } = await this.roster.spawn(lead, {
          name: selection.name, description: selection.role, context: 'fresh', provider: this.config.workbenchMemberProvider,
          prompt: [{ type: 'text', text: 'Join this project team. Acknowledge your role and wait for a task assignment.' }],
          projectPermission: request.kind === 'create-member'
            ? { preset: request.preset, acknowledged: request.acknowledged }
            : { preset: 'workspace-write', acknowledged: false },
          signal: lifetime,
        }, request.kind === 'accept-invite' ? async () => {
          await projects.recordRoomAction(workspaceId, audit, request, leadId)
        } : undefined)
        await projects.recordTeamCommand(workspaceId, audit, request.kind, member.id)
        return { kind: 'member-created', memberId: member.id }
      }
      if (request.kind === 'route-message' || request.kind === 'send-message') {
        const text = requiredText(request.text, 'message', this.config.maxMessageBytes)
        const route = routeMember(this.listMembers(lead), text, request.kind === 'send-message' ? request.memberId : undefined,
          id => projects.teamPermission(workspaceId, id))
        const { messageId } = await this.sendOwnerMessage(lead, route.member.name, text, lifetime)
        const action = route.decidedBy === 'owner' ? request.kind : [request.kind, 'M1', route.decidedBy, route.skill].join('.')
        if (request.kind === 'send-message') {
          await projects.recordRoomAction(workspaceId, audit, { kind: 'mention', member: route.member.name, text: text.slice(0, 600) }, messageId)
        } else await projects.recordTeamCommand(workspaceId, audit, action, messageId)
        return { kind: 'message-accepted' }
      }
      const member = this.journal.state(lead).members.find(item => item.id === request.memberId && item.phase === 'active')
      if (member === undefined) throw new TeamError('Select an active member of this project', 'TEAM_INVALID_TARGET')
      const created = await this.tasks.create(this.roster.membership(lead), {
        parentTaskId: request.parentId, subject: request.title, description: request.description,
      }, request.acceptance)
      try {
        await this.updateTask(lead, { taskId: created.id, expectedRevision: created.revision, action: 'reassign', owner: member.name })
      } catch (error: unknown) {
        const reason = this.ownerCommandDenial(error)
        await projects.recordDenial(workspaceId, audit, request.kind, reason)
        return { kind: 'task-pending', reason }
      }
      await projects.recordTeamCommand(workspaceId, audit, request.kind, created.id)
      const acceptance = created.acceptanceCriteria === undefined || created.acceptanceCriteria.length === 0
        ? ''
        : `\n\nAcceptance criteria:\n${created.acceptanceCriteria.map(item => `- ${item}`).join('\n')}`
      const assignment = `You are assigned Team task ${created.id}: ${created.subject}\n\n${created.description}${acceptance}`
      try {
        await this.sendOwnerMessage(lead, member.name, assignment, this.lifecycle.signal)
      } catch (error: unknown) {
        const reason = this.ownerCommandDenial(error)
        await projects.recordDenial(workspaceId, audit, 'assignment-notification', reason)
        return { kind: 'task-assigned-message-pending', reason }
      }
      return { kind: 'task-assigned' }
    } catch (error: unknown) {
      const reason = this.ownerCommandDenial(error)
      await projects.recordDenial(workspaceId, audit, request.kind, reason)
      return { kind: 'rejected', reason }
    }
  }

  private ownerCommandDenial(error: unknown): string {
    if (error instanceof TeamError) return error.code
    if (error instanceof ProjectCommandError) return error.reason
    throw error
  }

  private sendOwnerMessage(lead: Agent, target: string, text: string, signal: AbortSignal): Promise<SendTeamMessageResult> {
    return this.lifecycle.track(this.sendAdmitted(lead, {
      target, content: [{ type: 'text', text }], signal,
    }, 'project-owner'))
  }

  private requireFullAccessPreset() {
    const service = this.ctx.get('permissionPresets')
    if (service === undefined || !service.names.includes('danger-full-access')) {
      throw new TeamError('Full access requires the existing Full access preset', 'TEAM_INVALID_CONFIG')
    }
    const spec = service.resolve('danger-full-access')
    if (spec.sandbox !== 'danger-full-access' || spec.approval !== 'never') {
      throw new TeamError('The Full access preset must use unconstrained execution with approvals off', 'TEAM_INVALID_CONFIG')
    }
    return service
  }

  private applyProjectPermission(agent: Agent, preset: ProjectTeamPermission): void {
    if (preset === 'danger-full-access') {
      this.requireFullAccessPreset().set(agent.session, preset)
      return
    }
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const ownEvents = agent.session.snapshotEvents()
    const { sandboxMode } = captureDelegatedPolicyOverrides(agent)
    const policy = ownEvents.findLast(event => event.type === 'approval/policy' && agent.session.isOwnSeq(event.seq))
    appendDelegatedPolicyOverrides(agent.session, {
      sandboxMode: sandboxMode !== undefined && sandboxMode !== 'workspace-write' ? 'workspace-write' : undefined,
      approvalPolicy: policy?.type === 'approval/policy' && (policy.data.policy !== 'never' || policy.data.source !== 'delegation')
        ? 'never' : undefined,
      permissionPreset: undefined,
    })
  }

  /**
   * Resolve one exact live Agent's Team role.
   * @param agent - exact live Agent used as the authority credential.
   * @returns its root, Team identity, role, and model-facing name.
   */
  membership(agent: Agent): TeamMembership {
    return this.roster.membership(agent)
  }

  /**
   * List the runtime-enriched roster visible to one Team member.
   * @param agent - exact live Team member.
   * @returns Lead and teammate rows in creation order.
   */
  listMembers(agent: Agent): TeamMemberView[] {
    return this.roster.list(this.roster.membership(agent))
  }

  /**
   * Create one named, continuable direct child of the Team Lead.
   * @param caller - exact live Lead Agent.
   * @param request - immutable name, description, prompt, context mode, provider, and cancellation.
   * @returns the active roster row.
   */
  async spawnTeammate(caller: Agent, request: SpawnTeammateRequest): Promise<SpawnTeammateResult> {
    return await this.roster.spawn(caller, request)
  }

  /**
   * Steer one peer message into the target inbox or reject the attempt.
   * @param caller - exact live sending Team member.
   * @param request - target name, content, and cancellation before acceptance.
   * @returns accepted inbox identity; acceptance follows normal Agent persistence and does not await model processing.
   */
  async sendMessage(caller: Agent, request: SendTeamMessageRequest): Promise<SendTeamMessageResult> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    return await this.lifecycle.track(this.sendAdmitted(caller, {
      ...request,
      signal: AbortSignal.any([request.signal, this.lifecycle.signal]),
    }))
  }

  /**
   * Create one unowned pending task in the Team Lead log.
   * @param caller - exact live Team member creating the task.
   * @param request - task text, blockers, and workspace-relative write scopes checked against active tasks.
   * @returns the revision-one task view.
   * @throws TeamError with `TEAM_TASK_LIMIT` when the Team task limit has been reached; the owning project records the denial.
   */
  async createTask(caller: Agent, request: CreateTeamTaskRequest): Promise<TeamTaskView> {
    const membership = this.roster.membership(caller)
    try {
      return await this.tasks.create(membership, request)
    } catch (error: unknown) {
      if (error instanceof TeamError && error.code === 'TEAM_TASK_LIMIT') {
        await this.projectTasks?.recordDenial(membership, caller, 'team-task.create', error.code)
      }
      throw error
    }
  }

  /**
   * Return one task, including a deleted tombstone.
   * @param caller - exact live Team member reading the task.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  getTask(caller: Agent, id: TeamTaskId): TeamTaskView {
    return this.tasks.get(this.roster.membership(caller), id)
  }

  /**
   * List current non-deleted tasks in numeric creation order.
   * @param caller - exact live Team member reading the board.
   * @returns detached current task views.
   */
  listTasks(caller: Agent): TeamTaskView[] {
    return this.tasks.list(this.roster.membership(caller))
  }

  /**
   * Compare-and-set one authorized task transition.
   * @param caller - exact live Team member authorizing the mutation.
   * @param request - task identity, expected revision, action, and action fields.
   * @returns the committed next task revision.
   */
  async updateTask(caller: Agent, request: UpdateTeamTaskRequest): Promise<TeamTaskView> {
    return await this.tasks.update(caller, this.roster.membership(caller), request)
  }

  /**
   * Wait for the next Team-domain or member-status change.
   * @param caller - exact live Team member waiting for activity.
   * @param timeoutMs - bounded wait duration from ten seconds through one hour.
   * @param signal - caller cancellation for the wait only.
   * @returns one observed change or a timeout result.
   */
  async waitForChange(caller: Agent, timeoutMs: number, signal: AbortSignal): Promise<TeamWaitResult> {
    const membership = this.roster.membership(caller)
    return await this.activity.wait(membership.id, timeoutMs, signal)
  }

  /**
   * Interrupt one live teammate turn without clearing its pending inbox.
   * @param caller - exact live Lead Agent.
   * @param targetName - durable teammate name.
   * @returns the target status sampled before cancellation.
   */
  interrupt(caller: Agent, targetName: string): { previousStatus: 'running' | 'inactive' } {
    return this.roster.interrupt(caller, targetName)
  }

  /**
   * Resolve a caller without throwing, used by scoped-tool installation and observers.
   * @param agent - candidate exact live Agent.
   * @returns Team membership, or undefined for non-Team subagents and stale identities.
   */
  tryMembership(agent: Agent): TeamMembership | undefined {
    return this.roster.tryMembership(agent)
  }

  /** Deliver an admitted send using the Lead's authority and the actual sender's identity. */
  private async sendAdmitted(caller: Agent, request: SendTeamMessageRequest,
    sender?: 'project-owner'): Promise<SendTeamMessageResult> {
    const membership = this.roster.membership(caller)
    request.signal.throwIfAborted()
    const { root } = membership
    const target = resolveActiveMember(root, this.journal.state(root), request.target)
    if (target.id === caller.id) throw new TeamError('a Team member cannot message itself', 'TEAM_SELF_MESSAGE')
    const projects = this.config.enabled ? this.ctx.workspaceRegistry.projects : undefined
    const workspaceId = projects?.ownerOf(root.id)
    if (projects !== undefined && workspaceId !== undefined && caller.id !== root.id && target.id !== root.id) {
      await projects.recordDenial(workspaceId, {
        commandId: randomUUID(), correlationId: root.id, actor: 'team-member', sessionId: caller.id,
        teamActor: { sessionId: caller.id, teamId: root.id, role: 'member' },
      }, 'team-message', 'member-to-member-messaging-disabled')
      throw new TeamError('Please coordinate through the Lead to message another member.', 'TEAM_PROJECT_PEER_MESSAGE_DENIED')
    }
    const content = [
      { type: 'text' as const, text: `Team message from ${sender ?? membership.name}:` },
      ...structuredClone(request.content),
    ]
    if (Buffer.byteLength(JSON.stringify(content), 'utf8') > this.config.maxMessageBytes) {
      throw new TeamError(`team message exceeds ${this.config.maxMessageBytes} bytes`, 'TEAM_MESSAGE_TOO_LARGE')
    }
    const audit: TeamMessageSource | undefined = this.config.enabled ? {
      kind: 'team-message', teamId: membership.id, messageId: TeamMessageId(randomUUID()), senderId: caller.id, senderName: sender ?? membership.name,
    } : undefined
    if (audit !== undefined) {
      await this.journal.transact(root.id, async () => {
        const current = resolveActiveMember(root, this.journal.state(root), request.target)
        if (current.id !== target.id || !this.roster.tryMembership(caller)) {
          throw new TeamError('The room membership changed', 'TEAM_INVALID_TARGET')
        }
        await this.journal.appendAndFlush(root, 'team/message/queued', {
          version: 2,
          teamId: audit.teamId,
          message: {
            id: audit.messageId, senderId: audit.senderId, senderName: audit.senderName,
            targetId: target.id, content: teamTimelineContent(request.content),
          },
        })
      })
      request.signal.throwIfAborted()
    }
    const source = audit ?? { kind: 'agent-message' as const, form: 'relay' as const, senderSessionId: caller.id }
    let messageId
    if (target.id === root.id) {
      const input = createUserMessage({ content, source })
      root.steer(input)
      messageId = input.id
    } else {
      messageId = await steerHostSubagentPrompt(this.ctx.subagents, root, target.id, content, source, request.signal)
    }
    if (audit !== undefined) {
      await this.journal.transact(root.id, () => this.journal.appendAndFlush(root, 'team/message/delivered', {
        version: 2, teamId: audit.teamId, messageId: audit.messageId, targetId: target.id,
      }))
    }
    this.activity.notify(membership.id)
    return { messageId }
  }

  /** Queue one contained provisioning reconciliation after publication has unwound. */
  private scheduleRecovery(agent: Agent): void {
    queueMicrotask(() => {
      if (this.lifecycle.disposed) return
      void this.roster.recoverFor(agent, this.lifecycle.signal).catch((error: unknown) => {
        if (this.lifecycle.disposed) return
        this.ctx.logger.warn(`Agent Teams recovery for "${agent.id}" failed: ${errorMessage(error)}`)
      })
    })
  }

  /** Stop Team-owned live branches and release every waiter before service disposal completes. */
  private async disposeRuntime(): Promise<void> {
    this.lifecycle.close()
    this.activity.close()

    const failures: unknown[] = []
    await this.lifecycle.settle(this.lifecycle.pending(), failures)
    for (const [root, childIds] of this.roster.liveChildrenByRoot()) {
      try {
        await this.roster.stopTeammates(root, childIds)
      } catch (error: unknown) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'Agent Teams runtime disposal failed')
  }
}

export default TeamService
