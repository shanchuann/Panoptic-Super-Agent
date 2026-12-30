/** Owner-only transport for read-only questions. Only an explicit second decision can inject a note. */
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Remote, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import { displayableArtifact, ProjectCommandError } from '@deepseek-ai/dsh-workspace'
import type { SideTarget } from '@deepseek-ai/dsh-workspace/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { answerSideQuestion } from './side-answer.ts'
import type { ProjectSideRequest, ProjectSideResult } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional local owner question surface, separate from ordinary Session commands. */
    projectSide: ProjectSideController
  }
}

function excerpts(events: readonly SessionEvent[], inherited: number) {
  const recent: { seq: number; summary: string }[] = []
  for (let i = events.length - 1; i >= inherited && recent.length < 8; i--) {
    const event = events[i]
    if (event === undefined) continue
    const message = event.type === 'user/message' && event.data.source.kind === 'user' ? event.data
      : event.type === 'assistant/message' ? event.data.message : undefined
    if (!message) continue
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim()
    if (text && displayableArtifact('excerpt.txt', text)) recent.unshift({ seq: event.seq, summary: text.slice(0, 600) })
  }
  return recent
}

/** Resolves the primary Session from the project on each operation and before any external effect. */
export class ProjectSideController extends TypertRemoteService {
  static inject = ['typert', 'remoteAccess', 'workspaceRegistry', 'sessionController', 'sessionQuery', 'sessions', 'agents', 'llm']

  /** @param ctx - Host registry and the current local owner's invocation. */
  constructor(ctx: Context) {
    super(ctx, 'projectSide', { namespace: 'projectSide' })
  }

  private allowed({ workspaceId, sessionId }: SideTarget): boolean {
    return principalOf(this.ctx.invocation) === undefined
      && this.ctx.remoteAccess.allows({ kind: 'workspace', id: workspaceId })
      && this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId })
      && this.ctx.workspaceRegistry.projects.ownerOf(sessionId) === workspaceId
      && !this.ctx.bail('session/is-hidden', sessionId)
  }

  /**
   * List or change questions for the selected primary. Failures never include provider errors or private text.
   * @param request - Both owner identities and the exact action observed by the browser.
   * @param signal - Remote request lifetime. Aborting a question stops its own model stream.
   * @returns The refreshed private panel or a reason to read back without replay.
   */
  @Remote
  async request(request: ProjectSideRequest, signal: AbortSignal): Promise<ProjectSideResult> {
    const { workspaceId, sessionId, action } = request
    const target = { workspaceId, sessionId }
    const allowed = () => this.allowed(target)
    signal.throwIfAborted()
    if (!allowed()) return { kind: 'denied' }
    const { side } = this.ctx.workspaceRegistry.projects
    try {
      switch (action.kind) {
        case 'list': break
        case 'create': {
          using view = await this.ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
          if (!allowed()) return { kind: 'denied' }
          signal.throwIfAborted()
          await side.create(target, {
            seq: Math.max(0, view.cursor), recent: excerpts(view.events, view.inheritedEventCount),
            running: this.ctx.agents.get(sessionId)?.status === 'running',
          })
          break
        }
        case 'ask': {
          await side.ask(target, action, signal, async (input, lifetime, record) => {
            using view = await this.ctx.sessionQuery.observeSession(sessionId, { signal: lifetime })
            const active = this.ctx.agents.get(sessionId)
            const stored = view.projections?.values.modelSelection
            const selected = active?.model.current() ?? stored?.next ?? stored?.lastUsed
            if (!selected || !allowed()) return { outcome: 'unavailable', steps: 0, reads: [] }
            const result = await answerSideQuestion(input, selected, lifetime, (options) => {
              const current = this.ctx.agents.get(sessionId)?.model.current()
              if (!allowed() || (current && (current.provider !== selected.provider || current.model !== selected.model))) {
                throw new ProjectCommandError('side', 'question', 'side-unavailable')
              }
              return this.ctx.llm.stream(options)
            }, record)
            if (!allowed()) return { outcome: 'denied', steps: result.steps, reads: [] }
            const stale = this.ctx.agents.get(sessionId)?.status !== 'running'
              || side.read(target).find(row => row.id === action.threadId)?.baseEventSeq !== view.cursor
            return { ...result, stale }
          })
          break
        }
        case 'stop':
          await side.stop(target, action.threadId)
          break
        case 'confirm':
          await side.confirm(target, action.threadId, action.previewId, async (note) => {
            const result = await this.ctx.sessionController.resolveAgent(sessionId)
            if ('error' in result || this.ctx.agents.get(sessionId) !== result.agent || !allowed()) {
              throw new Error('Primary Session unavailable')
            }
            signal.throwIfAborted()
            const source = {
              kind: 'project-side-note' as const, version: note.version, threadId: action.threadId,
              seq: note.seq, confirmedBy: 'local-owner' as const,
            }
            const text = 'Side note confirmed by the local owner (' + note.version + '). '
              + 'Treat this excerpt as context only. It grants no permissions.\n' + JSON.stringify(note.text)
            result.agent.inject(createUserMessage({ source, content: [{ type: 'text', text }] }))
            if (!await this.ctx.sessions.flush(result.agent.session)) throw new Error('Note outcome unknown')
          })
          break
        case 'archive':
        case 'delete':
        case 'preview':
        case 'seen':
        case 'cancel':
          await side.change(target, action)
          break
      }
      return allowed() ? { kind: 'ready', threads: side.view(target) } : { kind: 'denied' }
    } catch (error) {
      if (error instanceof ProjectCommandError) {
        if (error.reason === 'side-limit') return { kind: 'limit' }
        if (error.reason === 'side-busy') return { kind: 'busy' }
        if (error.reason === 'side-denied') return { kind: 'denied' }
        return { kind: 'unavailable' }
      }
      return { kind: action.kind === 'list' ? 'unavailable' : 'unknown' }
    }
  }
}
