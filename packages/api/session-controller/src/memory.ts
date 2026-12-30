/** Bind memory reads and owner decisions to the current, saved project message. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { EvidenceId, MemoryId, MemoryInput } from '@deepseek-ai/dsh-memory'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

const textOutput = {
  schema: { type: 'string' as const },
  render: (_args: object, value: string) => [{ type: 'text' as const, text: value }],
}

function requireOwnerMessage(message: UserMessage): boolean {
  const { source } = message
  if (source.kind !== 'user' || !('rpcId' in source)) return false
  return source.principal === undefined
}

const decisions = {
  save: { en: 'Save project memory', zh: '保存记忆' },
  pin: { en: 'Pin project memory', zh: '置顶记忆' },
  unpin: { en: 'Unpin project memory', zh: '取消置顶' },
  forget: { en: 'Forget project memory', zh: '遗忘记忆' },
}

function denied(): never {
  throw new HarnessError('Open the original project conversation as its owner and repeat the request.', 'MEMORY_OWNER_REQUIRED')
}

function plainText(message: UserMessage): string {
  return message.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

/**
 * Match every approved excerpt against its durable owner message, without exporting the message.
 * @param ctx - Local Session services.
 * @param owner - Original project conversation.
 * @param excerpts - Exact sequence numbers and owner-approved excerpts in the project.
 * @param signal - Cancel the observation with the download.
 * @returns Whether every source is visible, owner-authored and still matches.
 */
export async function verifyMemoryExcerpts(ctx: Context, owner: Agent['id'],
  excerpts: readonly { evidence: { session: string; seq: number; quote: string } }[], signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  if (excerpts.length === 0) return true
  using observation = await ctx.sessionQuery.observeSession(owner, { signal, projectionMode: 'none' })
  signal.throwIfAborted()
  const { matchesMemoryEvidence } = await import('@deepseek-ai/dsh-memory')
  signal.throwIfAborted()
  return excerpts.every(({ evidence }) => matchesMemoryEvidence(owner, observation.events[evidence.seq], evidence))
}

/**
 * Provide memory tools on the primary conversation and read-only recall on attached top-level Sessions.
 * @param scope - Agent setup context with the current preset.
 * @param agent - Session receiving the tools.
 */
export async function installMemory(scope: Context, agent: Agent): Promise<void> {
  const memory = scope.get('memory')
  if (!memory?.enabled || agent.session.header.parentSession !== undefined || agent.session.header.isSeeded) return
  const registry = scope.get('workspaceRegistry')
  if (!registry) return
  const projects = registry.projects
  const primary = () => projects.ownerOf(agent.id)
  const attached = () => {
    if (!memory.enabled || registry.archivedSessionIds.includes(agent.id)) return
    const direct = primary()
    if (direct !== undefined) return memory.activeRevision(direct) === undefined ? undefined : direct
    const workspace = registry.list().find(item => item.sessionIds.includes(agent.id))
    if (workspace && memory.activeRevision(workspace.id) !== undefined) return workspace.id
  }

  const canRead = { when: ({ agent: current }: { agent: Agent }) => current === agent && attached() !== undefined }
  const canWrite = {
    when: ({ agent: current }: { agent: Agent }) => current === agent && attached() !== undefined && primary() !== undefined,
  }
  await scope.inject(['tools', 'systemPrompt', 'sessionQuery', 'sessions', 'llm'], (ctx) => {
    let prompt: { turn: number; message: UserMessage; project: WorkspaceId; revision: string; window: number } | undefined
    let shadowObserved: string | undefined
    ctx.on('agent/pre-step', async ({ agent: current, turn, signal, modelSelection }, next) => {
      if (current !== agent) return next()
      if (prompt?.turn !== turn) prompt = undefined
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      const users = decision.messages.filter(message => message.source.kind === 'user')
      const message = users.at(-1)
      if (!message) return decision
      prompt = undefined
      const project = attached()
      if (project === undefined || !users.every(requireOwnerMessage)) return decision
      const { source } = message
      if (source.kind !== 'user' || !('rpcId' in source)
        || projects.readProject(project)?.tasks.some(task => task.routing && task.commandId === source.rpcId)) return decision
      const revision = memory.activeRevision(project)
      if (revision === undefined) return decision
      const info = memory.injectionEnabled || memory.shadowEnabled
        ? await ctx.llm.resolveModelInfo(modelSelection.provider, modelSelection.model, signal) : undefined
      signal.throwIfAborted()
      if (memory.activeRevision(project) !== revision) return decision
      prompt = { turn, message, project, revision, window: info?.context?.contextWindow ?? 0 }
      if (memory.shadowEnabled) {
        const key = `${turn}:${message.id}`
        if (shadowObserved !== key) {
          shadowObserved = key
          try {
            await memory.observeShadow(project, agent.id, plainText(message), prompt.window)
          } catch (error) {
            ctx.logger.warn('Project memory shadow observation was not recorded:', error)
          }
        }
      }
      return decision
    })
    ctx.on('session/event', (session, event) => {
      if (session.id === agent.id && event.type === 'turn/end') {
        prompt = undefined
        shadowObserved = undefined
      }
    })
    if (memory.injectionEnabled) ctx.effect(() => ctx.systemPrompt.context({
      name: 'panoptic-memory',
      order: ctx.systemPrompt.getContextOrder('WEB_SURFACE'),
      interpolate: false,
      text: () => prompt && attached() === prompt.project && memory.activeRevision(prompt.project) === prompt.revision
        ? memory.context(prompt.project, plainText(prompt.message), prompt.window) : '',
    }))

    const authorize = async (exec: ToolRunContext, write: boolean) => {
      exec.signal.throwIfAborted()
      const input = prompt
      if (!input || exec.parent !== undefined || exec.agent !== agent || attached() !== input.project) return denied()
      const requireAccess = () => {
        if (prompt !== input || attached() !== input.project || memory.activeRevision(input.project) !== input.revision) return denied()
        if (!write) return
        const mode = ctx.get('planMode')?.get(agent)
        if (primary() !== input.project || mode?.active || mode?.pending || projects.planBlock(input.project, agent.id)) return denied()
      }
      requireAccess()
      using observation = await ctx.sessionQuery.observeSession(agent.id)
      const call = observation.events.findLast(event => event.type === 'tool/call' && event.data.callId === exec.rootCallId)
      const source = observation.events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
      if (call?.type !== 'tool/call' || call.data.turn !== input.turn || source?.type !== 'user/message'
        || source.data.id !== input.message.id || !agent.session.isOwnSeq(source.seq) || !requireOwnerMessage(source.data)
        || source.seq >= call.seq || !await ctx.sessions.flush(agent.session)) return denied()
      exec.signal.throwIfAborted()
      requireAccess()
      return { project: input.project, revision: input.revision, seq: source.seq, text: plainText(source.data), call: call.seq }
    }

    const confirm = async (exec: ToolRunContext, source: Awaited<ReturnType<typeof authorize>>,
      action: keyof typeof decisions, summary: string, quote?: string) => {
      const questions = ctx.get('userQuestions')
      if (!questions) return denied()
      const id = 'memory-' + String(source.call)
      const approve = decisions[action]
      const label = approve.en
      const question = {
        en: label + '?',
        zh: { save: '将这条记忆保存到当前项目？', pin: '在当前项目中置顶这条记忆？',
          unpin: '取消置顶这条记忆？', forget: '从当前项目中永久删除这条记忆和来源摘录？' }[action],
      }
      const detail = quote === undefined ? { en: summary, zh: summary } : {
        en: 'Summary · ' + summary + '\nSource · ' + quote,
        zh: '摘要 · ' + summary + '\n原文 · ' + quote,
      }
      const answer = await questions.ask({
        agent, signal: exec.signal,
        questions: [{
          id, header: 'Project memory', question: question.en, detail: detail.en,
          intent: { kind: 'approval', approve: label, reject: 'Cancel', display: { question, detail, approve } },
          options: [{ label: 'Cancel' }, { label }],
        }],
      })
      exec.signal.throwIfAborted()
      const item = answer.answers[0]
      if (answer.answers.length !== 1 || item?.id !== id || item.selected.length !== 1 || item.selected[0] !== label
        || item.custom !== undefined) return false
      const current = await authorize(exec, true)
      if (current.seq !== source.seq || current.call !== source.call || current.project !== source.project
        || current.revision !== source.revision) return denied()
      return true
    }

    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'memory_search',
      description: 'Find confirmed facts in this project. Use evidence_id from a hit to inspect its approved excerpt and source.',
      parameters: { query: { type: 'string' }, evidence_id: { type: 'string' } },
      output: textOutput,
      async execute(args, exec) {
        const { project } = await authorize(exec, false)
        if (args.evidence_id !== undefined) {
          return JSON.stringify(memory.evidence(project, brandString<EvidenceId>(args.evidence_id)) ?? null)
        }
        return JSON.stringify(memory.recall(project, args.query ?? ''))
      },
    }), canRead))
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'memory_write',
      description: 'When the owner requests a lasting project fact, propose a concise summary and an exact quote from the current message for confirmation. Never store secrets.',
      parameters: {
        kind: { type: 'string', enum: ['fact', 'preference', 'constraint', 'decision', 'procedure'], required: true },
        summary: { type: 'string', required: true },
        quote: { type: 'string', required: true },
      },
      output: textOutput,
      async execute(args, exec) {
        const source = await authorize(exec, true)
        const quote = args.quote.trim()
        const summary = args.summary.trim()
        if (!memory.accepts(summary, quote) || !source.text.includes(quote)) {
          throw new HarnessError('Choose a short, non-sensitive quote from this owner message.', 'MEMORY_SOURCE_REQUIRED')
        }
        const candidate: MemoryInput = { session: agent.id, seq: source.seq, kind: args.kind, summary, quote }
        if (!await confirm(exec, source, 'save', summary, quote)) return 'Cancelled'
        if (memory.activeRevision(source.project) !== source.revision) return denied()
        return JSON.stringify(await memory.remember(source.project, candidate))
      },
    }), canWrite))
    for (const name of ['memory_pin', 'memory_forget'] as const) {
      const remove = name === 'memory_forget'
      ctx.effect(() => ctx.tools.register(defineTool({
        name,
        description: remove ? 'Ask the owner to permanently forget a project fact and its evidence.'
          : 'Ask the owner to pin or unpin a project fact.',
        parameters: {
          id: { type: 'string', required: true },
          ...remove ? {} : { pinned: { type: 'boolean' as const, required: true } },
        },
        output: textOutput,
        async execute(args, exec) {
          const source = await authorize(exec, true)
          const id = brandString<MemoryId>(args.id)
          const current = memory.get(source.project, id)
          if (!current) throw new HarnessError('Search current project memories first.', 'MEMORY_NOT_FOUND')
          const pinned = 'pinned' in args && args.pinned
          const action = remove ? 'forget' : pinned ? 'pin' : 'unpin'
          if (!await confirm(exec, source, action, current.summary)) return 'Cancelled'
          if (memory.activeRevision(source.project) !== source.revision) return denied()
          if (remove) await memory.forget(source.project, agent.id, id)
          else await memory.pin(source.project, agent.id, id, pinned)
          return JSON.stringify({ id, ...remove ? { forgotten: true } : { pinned } })
        },
      }), canWrite))
    }
  })
}
