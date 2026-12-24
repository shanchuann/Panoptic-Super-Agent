/** Optional bounded Lead timeline, independent of the existing Team checkpoint. */
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { ProjectTaskId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { TeamMessageId, TeamTaskId, type TeamWorkbenchEvent, type TeamWorkbenchProjection } from './types.ts'
import { teamTimelineContent } from './workbench-message.ts'

const eventLimit = 200
const sessionId = z.string().transform(value => brandString<SessionId>(value))
const eventSchema = z.object({
  seq: z.int().nonnegative(), at: z.number(),
  kind: z.enum(['member', 'task', 'message']),
  title: z.string(), summary: z.string().optional(),
  senderId: sessionId.optional(), targetId: sessionId.optional(),
  messageId: z.string().transform(TeamMessageId).optional(),
  taskId: z.string().transform(TeamTaskId).optional(),
}).strict() as z.ZodType<TeamWorkbenchEvent>
const stateSchema = z.object({ leadId: sessionId, members: z.array(sessionId), events: z.array(eventSchema).max(eventLimit) }).strict()
const wireSchema = z.object({
  enabled: z.literal(true),
  workspaceId: z.string().transform(value => brandString<WorkspaceId>(value)).optional(),
  events: z.array(eventSchema).max(eventLimit),
  projectTasks: z.record(z.string(), z.string().transform(value => brandString<ProjectTaskId>(value))).optional(),
}).strict() as z.ZodType<TeamWorkbenchProjection>
type WorkbenchState = { readonly leadId: SessionId; readonly members: SessionId[]; readonly events: TeamWorkbenchEvent[] }

type WorkbenchDefinition = ProjectionDefinition<'teamWorkbench', WorkbenchState>

/**
 * Fold the Lead timeline and publish its current Workspace ownership.
 * @param ownerOf - Synchronous lookup of a Session's current primary Workspace.
 * @param tasksFor - Durable mappings available when a Team task event publishes.
 * @returns The separately versioned, opt-in Workbench projection.
 */
export function teamWorkbenchDefinition(ownerOf: (sessionId: SessionId) => WorkspaceId | undefined,
  tasksFor: (workspaceId: WorkspaceId) => Record<string, ProjectTaskId> = () => ({})): WorkbenchDefinition & { wire: NonNullable<WorkbenchDefinition['wire']> } {
  const views = new WeakMap<WorkbenchState, TeamWorkbenchProjection>()
  return {
    key: 'teamWorkbench',
    stateVersion: 3,
    stateSchema,
    init: header => ({ leadId: header.id, members: [], events: [] }),
    apply(state, event) {
      const base = { seq: event.seq, at: event.time }
      let members = state.members
      let row: TeamWorkbenchEvent
      switch (event.type) {
        case 'user/message':
        case 'assistant/message': {
          const source = event.type === 'user/message' ? event.data.source : undefined
          if (source && source.kind !== 'user' && source.kind !== 'agent-message' && source.kind !== 'subagent-settled') return state
          const senderId = source && source.kind !== 'user' ? source.senderSessionId : state.leadId
          if (senderId !== state.leadId && !members.includes(senderId)) return state
          const content = event.type === 'user/message' ? event.data.content : event.data.message.content
          // Settlement notices prepend a runtime summary and an optional closing-message marker.
          const settled = source?.kind === 'subagent-settled'
          if (settled && (content[1]?.type !== 'text' || content[1].text !== 'Its closing message:')) return state
          const body = settled ? content.slice(2) : content
          const text = body.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
          if (!text.trim()) return state
          const excerpt = teamTimelineContent([{ type: 'text', text }])
          const summary = excerpt.flatMap(block => block.type === 'text' ? [block.text] : ['…']).join('')
          row = { ...base, kind: 'message', title: source?.kind === 'user' ? 'project-owner'
            : source?.kind === 'subagent-settled' ? 'subagent-settled' : 'assistant', senderId, summary }
          break
        }
        case 'team/member':
          if (String(event.data.teamId) !== state.leadId) return state
          if (event.data.member.phase === 'active' && !members.includes(event.data.member.id)) members = [...members, event.data.member.id]
          row = { ...base, kind: 'member', title: event.data.member.name, targetId: event.data.member.id }
          break
        case 'team/task':
          if (String(event.data.teamId) !== state.leadId) return state
          row = { ...base, kind: 'task', title: event.data.task.subject, taskId: event.data.task.id }
          break
        case 'team/message/queued': {
          if (String(event.data.teamId) !== state.leadId) return state
          const message = event.data.message
          if (message.senderId !== state.leadId && !members.includes(message.senderId)) return state
          const summary = teamTimelineContent(message.content)
            .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
          row = {
            ...base, kind: 'message', title: message.senderName, summary,
            senderId: message.senderId, targetId: message.targetId, messageId: message.id,
          }
          break
        }
        case 'team/message/delivered':
          if (String(event.data.teamId) !== state.leadId) return state
          row = { ...base, kind: 'message', title: '', messageId: event.data.messageId, targetId: event.data.targetId }
          break
        default:
          return state
      }
      return { leadId: state.leadId, members, events: [...state.events.slice(1 - eventLimit), row] }
    },
    wire: {
      viewSchema: wireSchema,
      view(state) {
        const workspaceId = ownerOf(state.leadId)
        const prior = views.get(state)
        if (prior !== undefined && prior.workspaceId === workspaceId) return prior
        const view: TeamWorkbenchProjection = {
          enabled: true, events: workspaceId === undefined ? [] : state.events,
          ...(workspaceId === undefined ? {} : { workspaceId, projectTasks: tasksFor(workspaceId) }),
        }
        views.set(state, view)
        return view
      },
    },
  }
}
