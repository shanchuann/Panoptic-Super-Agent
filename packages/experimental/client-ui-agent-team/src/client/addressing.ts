import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceTeamCommandRequest } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceRemote } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { TeamProjection } from '@deepseek-ai/dsh-experimental-agent-team/types'
import type { InputTriggerSource, ClientSessionContext, CommandClaim, PickOutcome } from '@deepseek-ai/dsh-client-ui-input-trigger/client'

const router = 'auto:team'

interface AddressTarget {
  readonly id: SessionId
  readonly name: string
  readonly role: 'lead' | 'member'
  readonly running: boolean
}

/**
 * Register project-only @ addressing on the shared conversation composer.
 * @param ctx - Client context with session projections and the input trigger registry.
 * @param remote - Workspace commands for delivering the owner's message.
 */
export function registerTeamAddressing(ctx: Context, remote: WorkspaceRemote): void {
  const sessions = ctx.sessions
  const rosters = new Map<WorkspaceId, readonly { id: string; name: string }[]>()
  ctx.on('workspace/peer-roster', (workspaceId, agents) => {
    if (!agents) rosters.delete(workspaceId)
    else rosters.set(workspaceId, agents.filter(agent => agent.status === 'idle'))
  })
  const project = (sessionId: SessionId): { workspaceId: WorkspaceId; team: TeamProjection } | undefined => {
    const catalog = sessions.list.getSnapshot()
    const row = catalog.byId[sessionId]
    const values = catalog.projectionsBySession[sessionId]?.values
    const timeline = values?.teamWorkbench ?? row?.projectionValues?.teamWorkbench
    const team = values?.agentTeam ?? row?.projectionValues?.agentTeam
    if (timeline?.enabled !== true || timeline.workspaceId === undefined || team === undefined) return undefined
    return { workspaceId: timeline.workspaceId, team }
  }
  const targets = (session: ClientSessionContext): readonly AddressTarget[] => {
    const found = project(session.sessionId)
    if (found === undefined) return []
    const catalog = sessions.list.getSnapshot()
    const workbench = ctx.get('projectWorkbench')
    const eligible = (id: SessionId) => !workbench?.isRemoved?.(found.workspaceId, id)
    return [
      { id: session.sessionId, name: 'Lead', role: 'lead', running: catalog.byId[session.sessionId]?.running === true },
      ...found.team.members.filter(member => member.role === 'teammate' && member.phase === 'active' && eligible(member.id)).map(member => ({
        id: member.id, name: member.name, role: 'member' as const,
        running: catalog.byId[member.id]?.running === true,
      })),
    ]
  }
  const source: InputTriggerSource = {
    trigger: '@',
    name: 'team-member',
    order: -20,
    candidates(session, request) {
      const found = project(session.sessionId)
      if (request.position !== 'leading' || !found) return Promise.resolve([])
      const query = request.query.trim().toLocaleLowerCase()
      const online = ctx.locale.resolveText({ zh: '运行中', en: 'Running', ja: '実行中', es: 'En ejecución', fr: 'En cours', de: 'Läuft', ru: 'Работает', pt: 'Em execução' })
      const idle = ctx.locale.resolveText({ zh: '空闲', en: 'Idle', ja: '待機中', es: 'Inactivo', fr: 'Inactif', de: 'Inaktiv', ru: 'Не запущен', pt: 'Inativo' })
      const lead = ctx.locale.resolveText({ zh: 'Lead', en: 'Lead', ja: 'Lead', es: 'Lead', fr: 'Lead', de: 'Lead', ru: 'Ведущий', pt: 'Lead' })
      const member = ctx.locale.resolveText({ zh: '成员', en: 'Member', ja: 'メンバー', es: 'Miembro', fr: 'Membre', de: 'Mitglied', ru: 'Участник', pt: 'Membro' })
      const auto = ctx.locale.resolveText({ zh: '自动分发', en: 'Auto-route', ja: '自動割り当て', es: 'Asignación automática', fr: 'Attribution automatique', de: 'Automatisch zuweisen', ru: 'Автовыбор', pt: 'Atribuição automática' })
      const options = targets(session).filter(item => !query || item.name.toLocaleLowerCase().includes(query))
        .map(item => ({ name: item.name, value: item.id, label: item.name,
          section: item.role === 'lead' ? lead : member, description: item.running ? online : idle }))
      const peers = rosters.get(found.workspaceId)
      if (peers) {
        const choices = peers.filter(peer => !query || (peer.id + ' ' + peer.name).toLocaleLowerCase().includes(query))
          .map((peer) => {
            const name = (peer.id.startsWith('mcp-') ? 'once:' : 'peer:') + peer.id
            return { name, value: name, label: peer.name, section: member, description: idle }
          })
        return Promise.resolve([...choices, ...options.filter(item => item.value !== session.sessionId)])
      }
      return Promise.resolve(!query || router.includes(query) || auto.toLocaleLowerCase().includes(query)
        ? [{ name: router, value: router, label: auto, section: member }, ...options] : options)
    },
    onPick(pick): PickOutcome {
      if (/^(peer|once):[a-z0-9-]+$/.test(pick.candidate.name)) {
        return { claim: claimFor(ctx, remote, pick.session, undefined, pick.candidate.name) }
      }
      if (pick.candidate.name === router) return { claim: claimFor(ctx, remote, pick.session, undefined, router) }
      const targetId = targets(pick.session).find(item => item.name === pick.candidate.name)?.id
      if (targetId === undefined) return { text: pick.candidate.name, continue: true }
      if (targetId === pick.session.sessionId) return { text: '', continue: true }
      return { claim: claimFor(ctx, remote, pick.session, targetId, pick.candidate.name) }
    },
    async matchClaim(session, token) {
      const match = /^@([^\s]+)$/.exec(token)
      if (match === null || project(session.sessionId) === undefined) return undefined
      if (/^@(?:(peer|once):[a-z0-9-]+|review:[a-z0-9-]+:[a-z0-9-]+)$/.test(token)) {
        return claimFor(ctx, remote, session, undefined, token.slice(1))
      }
      if (match[1] === router) return claimFor(ctx, remote, session, undefined, router)
      const target = targets(session).find(item => item.name.toLocaleLowerCase() === match[1]?.toLocaleLowerCase())
      if (target === undefined || target.role === 'lead') return undefined
      return claimFor(ctx, remote, session, target.id, target.name)
    },
  }
  ctx.effect(() => ctx.inputTriggers.registerSource(source), 'agent-team: @ member source')
}

function claimFor(ctx: Context, remote: WorkspaceRemote, session: ClientSessionContext,
  memberId: SessionId | undefined, name: string): CommandClaim {
  const token = `@${name} `
  return {
    name: 'team-message', token,
    submit: async (text, _actx, attachments) => {
      if (attachments.length > 0) return { kind: 'error', text: 'Team messages accept text only; remove attachments to send this message.' }
      const found = (() => {
        const catalog = ctx.sessions.list.getSnapshot()
        const row = catalog.byId[session.sessionId]
        const values = catalog.projectionsBySession[session.sessionId]?.values
        return values?.teamWorkbench ?? row?.projectionValues?.teamWorkbench
      })()
      if (found?.workspaceId === undefined || found.enabled !== true) {
        return { kind: 'error', text: 'The collaboration workbench is unavailable. Your draft is still here.' }
      }
      const review = memberId === undefined ? /^review:([a-z0-9-]+):([a-z0-9-]+)$/.exec(name) : null
      const request: WorkspaceTeamCommandRequest = {
        workspaceId: found.workspaceId,
        command: review?.[1] && review[2] ? { kind: 'review-peer', peer: review[1], reviewer: review[2], text }
          : memberId === undefined && /^(peer|once):/.test(name)
            ? { kind: 'message-peer', peer: name.slice(5), persistent: name.startsWith('peer:'), text }
            : memberId === undefined ? { kind: 'route-message', text } : { kind: 'send-message', memberId, text },
      }
      const result = await remote.teamCommand(request, AbortSignal.timeout(30_000))
      if (!result.ok) return { kind: 'error', text: result.error.message }
      if (result.value.kind === 'rejected' && result.value.reason === 'TEAM_ROUTE_UNAVAILABLE') {
        return { kind: 'error', text: ctx.locale.resolveText({
          zh: '无法确定一位空闲的工作区写入成员。请点名成员或创建匹配的角色。草稿已保留。',
          en: 'No unique idle Workspace Write specialist. Pick a member or create a matching role. Your draft is saved.',
          ja: '担当者を選択するか作成してください。下書きは保存されています。', es: 'Elige o crea un miembro. Se conserva el borrador.',
          fr: 'Choisissez ou créez un membre. Brouillon conservé.', de: 'Mitglied auswählen oder erstellen. Entwurf gespeichert.',
          ru: 'Выберите или создайте участника. Черновик сохранён.', pt: 'Selecione ou crie um membro. Rascunho salvo.',
        }) }
      }
      if (result.value.kind !== 'message-accepted') {
        return { kind: 'error', text: `Message was not sent (${result.value.kind}). Your draft is still here.` }
      }
      ctx.emit('workspace/team-message-sent', found.workspaceId)
      return { kind: 'success' }
    },
  }
}
