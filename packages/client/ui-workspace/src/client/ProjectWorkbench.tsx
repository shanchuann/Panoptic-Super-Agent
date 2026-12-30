/** Collaboration workbench and its project sidebar entry. */
import { ProjectSelect } from './ProjectSelect.tsx'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionWorkbenchPermissionRequest, SessionWorkbenchRecord, SessionWorkbenchRecords, SessionWorkbenchWriteGrantRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ProjectTeamCommandResult, WorkspaceProjectGraph, WorkspaceTeamCommandRequest } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import {
  Button, IconBranchOutlineRegular, IconClockOutlineRegular, IconWarningOutlineRegular,
  Input, RiskConfirmation, SegmentedTabs, StateDot, Tag, Tooltip, UserMessageBubble,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { ArtifactList, TaskDetailDialog } from './ProjectTaskDetails.tsx'
import type { BoardCard } from './project-board.ts'
import { ProjectRoomMessages } from './ProjectRoomMessages.tsx'
import { ProjectRoomFiles } from './ProjectRoomFiles.tsx'
import { ProjectTeamCommands } from './ProjectTeamCommands.tsx'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import type { ProjectView, WorkbenchTab } from './stores.ts'
import { emptyWorkbench, workbenchEventKinds, workbenchFeed, type WorkbenchEvent, type WorkbenchRead, type WorkbenchSnapshot, type WorkbenchTask } from './project-workbench.ts'
import css from './ProjectWorkbench.module.css'
import toolbar from './ProjectToolbar.module.css'

/** @param props - sidebar row, current view, and workbench navigation.
 * @returns a workbench launcher when a project exists.
 */
export function ProjectWorkbenchLauncher({
  wide, className, useWorkspaces, usePanelInfo, useProjectView, useWorkbenchSnapshot, openWorkbench, t,
}:
  PropsRuntime<'sidebar.project.workbench'> & PropsLocale<'projectGraph'> & {
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
    useProjectView: SnapshotSelectorHook<ProjectView | undefined>
    useWorkbenchSnapshot: SnapshotSelectorHook<WorkbenchSnapshot>
    openWorkbench: () => void
  }) {
  const items = useWorkspaces(state => state.items)
  const visible = usePanelInfo(info => info.activePanelId === null
    && (info.projectHistory === undefined || info.projectHistory.inWorkbench === true))
  const current = useProjectView(view => view?.kind === 'workbench' && items.some(item => item.workspaceId === view.workspaceId))
  const enabled = useWorkbenchSnapshot(snapshot => snapshot.enabled)
  if (!enabled || items.length === 0) return null
  return <Tooltip label={t('workbench')} disabled={wide}>
    <button type="button" className={className} aria-label={t('workbench')}
      aria-current={visible && current ? 'page' : undefined} onClick={openWorkbench}>
      <IconBranchOutlineRegular size={wide ? 16 : 18} aria-hidden="true" />
      {wide && <span>{t('workbench')}</span>}
    </button>
  </Tooltip>
}

type Translate = PropsLocale<'projectGraph'>['t']
type EventReference = NonNullable<WorkbenchEvent['reference']>
type PermissionSelection = Omit<SessionWorkbenchPermissionRequest, 'workspaceId'>

type WriteGrant = Omit<SessionWorkbenchWriteGrantRequest, 'workspaceId'>
type WorkbenchView = WorkbenchTab

function TaskDetails({ task, card, taskLabels, memberLabels, ledger, evidence, followEvidence, grantWrite, t, close }: {
  task: WorkbenchTask
  card?: BoardCard
  taskLabels: ReadonlyMap<string, string>
  memberLabels: ReadonlyMap<string, string>
  ledger: readonly SessionWorkbenchRecord[]
  evidence: SessionWorkbenchRecords['evidence']
  followEvidence: (entry: SessionWorkbenchRecords['evidence'][number]) => (() => void) | undefined
  grantWrite?: (request: WriteGrant, signal: AbortSignal) => Promise<void>
  t: Translate
  close: () => void
}) {
  const [path, setPath] = useState('')
  const [grantFailed, setGrantFailed] = useState(false)
  const [grantPending, setGrantPending] = useState(false)
  const grantCommand = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => grantCommand.current?.abort(), [])
  const activeRun = card?.latestRun?.status === 'running' ? card.latestRun : undefined
  const authorize = async (): Promise<void> => {
    if (grantWrite === undefined || activeRun === undefined || path.trim() === '' || grantCommand.current !== undefined) return
    const command = new AbortController()
    grantCommand.current = command
    setGrantFailed(false)
    setGrantPending(true)
    try {
      await grantWrite({ runId: activeRun.id, path: path.trim().replaceAll('\\', '/') }, command.signal)
      if (!command.signal.aborted) setPath('')
    } catch (error: unknown) {
      if (!command.signal.aborted) {
        console.warn('Could not authorize project file', error)
        setGrantFailed(true)
      }
    } finally {
      grantCommand.current = undefined
      if (!command.signal.aborted) setGrantPending(false)
    }
  }
  return <TaskDetailDialog title={task.title} onClose={close} closeLabel={t('boardClose')}>
    <p>{t(`workbench.task.${task.status}`)}</p>
    {task.description !== undefined && <p>{task.description}</p>}
    {task.blockedBy.length > 0 && <><h3>{t('boardDependencies')}</h3>
      <ul>{task.blockedBy.map(id => <li key={id}>{taskLabels.get(id) ?? id}</li>)}</ul></>}
    {task.writeScopes.length > 0 && <><h3>{t('workbenchScopes')}</h3>
      <ul>{task.writeScopes.map(path => <li key={path}><code>{path}</code></li>)}</ul></>}
    {task.conflict !== undefined && <p><IconWarningOutlineRegular size={16} aria-hidden="true" /> {task.conflict}</p>}
    {card !== undefined && <>
      {card.criteria.length > 0 && <>
        <h3>{t('boardChecks')}</h3>
        <ul>{card.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
      </>}
      <h3>{t('boardRuns')}</h3>
      {card.runs.length === 0 ? <p>{t('boardNone')}</p> : <ul>{card.runs.map(run => <li key={run.id}>
        {t(`runStatus.${run.status}`)} · <code>{run.id}</code>
        {run.executor !== undefined && <span> · {t('boardExecutor', { executor: memberLabels.get(run.executor) ?? run.executor })}</span>}
      </li>)}</ul>}
      {activeRun !== undefined && grantWrite !== undefined && <form className={css.filters} onSubmit={(event) => {
        event.preventDefault()
        void authorize()
      }}>
        <label>{t('workbenchWritePath')} <Input value={path} maxLength={600} disabled={grantPending}
          onChange={(event) => { setPath(event.target.value) }} required /></label>
        <Button type="submit" variant="outline" disabled={grantPending || path.trim() === ''}>{t('workbenchGrantWrite')}</Button>
        {grantFailed && <p role="alert">{t('workbenchGrantFailed')}</p>}
      </form>}
      <h3>{t('workbenchLedger')}</h3>
      {ledger.length === 0 ? <p>{t('boardNone')}</p> : <ul>{ledger.map(entry => <li key={entry.id}>
        {entry.action}{entry.detail === undefined ? '' : ` · ${entry.detail}`}
      </li>)}</ul>}
      <h3>{t('boardEvidence')}</h3>
      {evidence.length === 0 ? <p>{t('boardNone')}</p> : <ul>{evidence.map((entry) => {
        const open = followEvidence(entry)
        return <li key={`${entry.sessionId}:${String(entry.seq)}`}>{entry.tool} {open === undefined
          ? <small>{t('workbenchOriginalUnavailable')}</small>
          : <Button size="sm" variant="outline" onClick={open}>{t('event', { seq: entry.seq })}</Button>}</li>
      })}</ul>}
      <h3>{t('boardTaskFiles')}</h3>
      <ArtifactList values={card.artifacts} t={t} />
    </>}
  </TaskDetailDialog>
}

function RoomEntrance({ revealed, t }: { revealed: (done: boolean) => void } & PropsLocale<'projectGraph'>) {
  const brand = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = brand.current
    if (!node) return
    const document = node.ownerDocument
    const animations = node.getAnimations({ subtree: true })
    if (!animations.length || document.hidden) {
      revealed(true)
      return
    }
    let active = true
    const finish = () => { if (active) revealed(true) }
    const visibility = () => { if (document.hidden) finish() }
    document.addEventListener('visibilitychange', visibility)
    void Promise.allSettled(animations.map(item => item.finished)).then(finish)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [revealed])
  return <div className={css.entrance} role="status" data-room-entry="">
    <div className={css.brand} ref={brand}>
      <div className={css.wordmark} aria-hidden="true"><span>{t('roomProduct')}</span><span>{t('roomEdition')}</span></div>
      <div className={css.roomName}>{t('workbenchRoom')}</div>
    </div>
    <div className={css.joining}>{t('workbenchJoining')}</div>
  </div>
}

/** @param props - read state and actions that navigate to existing records.
 * @returns the collaboration workbench in the project conversation canvas.
 */
export function ProjectWorkbench({
  projectTitle, read, projectCards, projectRecords, room, setPermission, grantWrite, execute,
  transcript, memberApproval, view, setView, history, draftTarget, addressMember, useSessionStatus,
  onBack, openHistory, openSession, openRecord, retry, entering, t,
}: {
  entering?: (done: boolean) => void
  projectTitle?: string
  read: WorkbenchRead
  projectCards: ReadonlyMap<NonNullable<WorkbenchTask['projectTaskId']>, BoardCard>
  projectRecords?: SessionWorkbenchRecords
  room?: WorkspaceProjectGraph['room']
  setPermission?: (selection: PermissionSelection, signal: AbortSignal) => Promise<void>
  grantWrite?: (request: WriteGrant, signal: AbortSignal) => Promise<void>
  execute?: (request: WorkspaceTeamCommandRequest['command'], signal: AbortSignal) => Promise<ProjectTeamCommandResult>
  transcript: ReactNode
  memberApproval?: PropsRuntime<'conversation.projectGraph'>['memberApproval']
  view: WorkbenchTab
  setView: (tab: WorkbenchTab) => void
  history?: { sessionId: string; close: () => void }
  draftTarget?: string
  addressMember?: (name: string, signal: AbortSignal) => Promise<boolean>
  useSessionStatus: PropsRuntime<'conversation.projectGraph'>['useSessionStatus']
  onBack: () => void
  openHistory: () => void
  openSession: (session: SessionTarget, seq?: number) => void
  openRecord: (position: number, seq?: number) => void
  retry: () => void
} & PropsLocale<'projectGraph'>) {
  const peers = projectRecords?.peers
  const [detailId, setDetailId] = useState<string>()
  const [choosing, setChoosing] = useState<string>()
  const grant = /^@review:([a-z0-9-]+):([a-z0-9-]+)$/.exec(draftTarget ?? '')
  const reviewers = peers?.agents.filter(agent => agent.canReview) ?? []
  const [peerFailed, setPeerFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const registering = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => registering.current?.abort(), [])
  const sendControl = async (command: WorkspaceTeamCommandRequest['command']) => {
    if (!execute || registering.current) return
    const controller = new AbortController()
    registering.current = controller
    setPending(true)
    setPeerFailed(false)
    try {
      const result = await execute(command, controller.signal)
      setPeerFailed(result.kind !== 'message-accepted')
    } catch {
      if (!controller.signal.aborted) setPeerFailed(true)
    } finally {
      registering.current = undefined
      setPending(false)
    }
  }
  const [showMembers, setShowMembers] = useState(false)
  const showActivity = view === 'activity' && history === undefined
  const [addressFailed, setAddressFailed] = useState(false)
  const address = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => address.current?.abort(), [])
  const composeTo = async (name: string): Promise<void> => {
    if (addressMember === undefined || address.current !== undefined) return
    const controller = new AbortController()
    address.current = controller
    setAddressFailed(false)
    setView('team')
    setChoosing(undefined)
    setShowMembers(false)
    try {
      if (!await addressMember(name, controller.signal) && !controller.signal.aborted) setAddressFailed(true)
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        console.warn('Could not select the team message recipient', error)
        setAddressFailed(true)
      }
    } finally {
      if (address.current === controller) address.current = undefined
    }
  }
  const [member, setMember] = useState('')
  const [kind, setKind] = useState('')
  const [taskId, setTaskId] = useState<string>()
  const heading = useId()
  const viewId = useId()
  const [confirmation, setConfirmation] = useState<PermissionSelection>()
  const [acknowledged, setAcknowledged] = useState(false)
  const [permissionPending, setPermissionPending] = useState(false)
  const [permissionFailed, setPermissionFailed] = useState(false)
  const permissionCommand = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => permissionCommand.current?.abort(), [])
  const submitPermission = async (selection: PermissionSelection): Promise<void> => {
    if (setPermission === undefined || permissionCommand.current !== undefined) return
    const command = new AbortController()
    permissionCommand.current = command
    setPermissionPending(true)
    setPermissionFailed(false)
    try {
      await setPermission(selection, command.signal)
    } catch (error: unknown) {
      if (!command.signal.aborted) {
        console.warn('Could not change team permissions', error)
        setPermissionFailed(true)
      }
    } finally {
      permissionCommand.current = undefined
      if (!command.signal.aborted) setPermissionPending(false)
    }
  }
  const choosePermission = (selection: PermissionSelection): void => {
    if (selection.preset === 'danger-full-access') {
      setAcknowledged(false)
      setConfirmation(selection)
    } else void submitPermission(selection)
  }
  const permissionPicker = (value: PermissionSelection['preset'], memberId?: PermissionSelection['memberId'], label?: string) => <>
    <Tag tone={value === 'danger-full-access' ? 'danger' : 'neutral'}>
      {t(value === 'danger-full-access' ? 'workbenchFullAccess' : 'workbenchWorkspaceWrite')}
    </Tag>
    <Button variant="outline" disabled={permissionPending} aria-label={label} onClick={() => {
      choosePermission({ ...(memberId === undefined ? {} : { memberId }), acknowledged: false,
        preset: value === 'danger-full-access' ? 'workspace-write' : 'danger-full-access' })
    }}>{t(value === 'danger-full-access' ? 'workbenchUseWorkspaceWrite' : 'workbenchEnableFullAccess')}</Button>
  </>
  const projection = ('projection' in read ? read.projection : undefined) ?? emptyWorkbench
  const teamTasks = projection.tasks.map((task) => {
    const state = task.projectTaskId === undefined ? undefined : projectCards.get(task.projectTaskId)?.task.status
    if (state === 'cancelled' || state === 'done') {
      return { ...task, status: state === 'done' ? 'completed' as const : 'cancelled' as const }
    }
    return task
  })
  const eventTarget = (sessionId: SessionWorkbenchRecords['lead']): SessionTarget | undefined =>
    sessionId === projectRecords?.lead ? sessionId : projection.members.find(member => member.id === sessionId)?.session
  const handoffs = new Set(peers?.messages.filter(msg => msg.type === 'query').map(msg => msg.correlationId + '/' + msg.to))
  const peerResults = new Map(peers?.messages.filter(msg => msg.type === 'result' && msg.to === 'owner').map(msg => [msg.id, msg]))
  const localTasks = (peers?.messages ?? []).filter(item => item.type === 'task' || item.type === 'query').reverse()
  const replies = new Map(peers?.messages.filter(item => item.type === 'result' || item.type === 'error')
    .map(item => [item.correlationId + '/' + item.from + '/' + item.to, item]))
  const reviewErrors = new Set(peers?.messages.filter(item => item.reviewer && item.type === 'error').map(item => item.correlationId))
  const peerMessages: WorkbenchEvent[] = (peers?.messages ?? []).map(message => ({
    ...message, kind: 'message', recordedAt: message.at, title: message.from,
    summary: message.type === 'error' && message.text === 'interrupted' ? t('peerInterrupted')
      : message.type === 'error' && message.text === 'review-unavailable' ? t('peerUnavailable')
        : message.type === 'error' ? t('peerFailed') : message.text,
  }))
  const feed = workbenchFeed({ ...projection, projectEvents: [
    ...peerMessages,
    ...projection.projectEvents,
    ...(projectRecords?.events.map((entry): WorkbenchEvent => {
      const task = teamTasks.find(task => task.projectTaskId === entry.taskId && entry.taskId !== undefined)
      const target = entry.sessionId === undefined ? undefined : eventTarget(entry.sessionId)
      const reference: WorkbenchEvent['reference'] = task !== undefined ? { kind: 'task', id: task.id }
        : target === undefined ? undefined : { kind: 'session', session: target, ...(entry.seq === undefined ? {} : { seq: entry.seq }) }
      const review = entry.action === 'review.reported'
      const summary = review && (entry.detail === 'pass' || entry.detail === 'needs-fix' || entry.detail === 'uncertain')
        ? t(`codeReviewVerdict.${entry.detail}`) : entry.detail
      return {
        id: entry.id, at: entry.at, recordedAt: entry.at, kind: entry.kind, title: review ? t('boardCodeReview') : entry.action,
        ...(summary === undefined ? {} : { summary }),
        ...(entry.sessionId === undefined ? {} : { from: entry.sessionId }),
        ...(reference === undefined ? {} : { reference }),
        ...(entry.severity === undefined ? {} : { severity: entry.severity }),
      }
    }) ?? []),
  ] })
  const members = useMemo(() => {
    const identities = new Map(Object.entries(room?.formerNames ?? {}))
    for (const item of projection.members) identities.set(item.id, item.name)
    for (const item of peers?.agents ?? []) identities.set(item.id, item.name)
    return identities
  }, [projection.members, peers, room?.formerNames])
  const tasks = useMemo(() => new Map(projection.tasks.map(item => [item.id, item.title])), [projection.tasks])
  const roomArtifacts = useMemo(() => {
    const unique = new Map<string, NonNullable<WorkspaceProjectGraph['artifacts']>[number]>()
    for (const card of projectCards.values()) for (const artifact of card.artifacts) unique.set(artifact.id, artifact)
    return [...unique.values()]
  }, [projectCards])
  const activeMember = members.has(member) ? member : ''
  const completedTasks = teamTasks.filter(item => item.status === 'completed').length
  const selectedTask = teamTasks.find(task => task.id === taskId)
  const selectedCard = selectedTask?.projectTaskId === undefined ? undefined : projectCards.get(selectedTask.projectTaskId)
  const visible = feed.filter(item => (kind === '' || item.kind === kind)
    && (activeMember === '' || item.from === activeMember || item.to === activeMember))
  const lead = projection.members.find(item => item.id === projectRecords?.lead || typeof item.session === 'string'
    && item.name.toLowerCase() === 'lead')
  const roster = projection.members.filter(item => !room?.removed.some(member => member === item.id))
  const teammates = roster.filter(item => item !== lead)
  const localAgents = projectRecords?.localAgents
  const showTeamControls = !peers || teammates.length > 0
  const inspected = history === undefined ? undefined : members.get(history.sessionId)
  const selectedView = history === undefined ? view : 'lead'
  const tabs = [
    { value: 'team', label: t('workbenchChat'), id: `${viewId}-team`, panelId: `${viewId}-panel` },
    { value: 'lead', label: t('workbenchDetails'), id: `${viewId}-lead`, panelId: `${viewId}-panel` },
    { value: 'activity', label: t('workbenchActivity'), id: `${viewId}-activity`, panelId: `${viewId}-panel` },
  ] as const
  const delivered = new Set(projection.teamEvents.filter(item => item.kind === 'message' && item.title === '').map(item => item.messageId))
  const detail = selectedView === 'lead' && !history
    ? peers?.agents.find(item => item.id === detailId) ?? (detailId === undefined ? peers?.agents[0] : undefined) : undefined
  const detailMessages = detail ? peerMessages.filter(item => item.from === detail.id || item.to === detail.id) : []
  const roomMessages = projection.teamEvents.filter(item => item.kind === 'message' && item.summary !== undefined
    && (item.messageId === undefined ? item.from !== undefined && members.has(item.from) : delivered.has(item.messageId)))
  const chatEnd = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const lastMessage = (detail !== undefined ? detailMessages : roomMessages).at(-1)?.id
  useEffect(() => {
    const end = chatEnd.current
    if (selectedView === 'team' && follow.current && end && 'scrollIntoView' in end) end.scrollIntoView({ block: 'nearest' })
  }, [lastMessage, selectedView, entering])
  const sessionStatuses = useSessionStatus(snapshot => snapshot)
  const requests = teammates.flatMap((item) => {
    if (typeof item.session !== 'object') return []
    const request = sessionStatuses.get(item.session.childSessionId)?.pendingInteraction
    return request?.kind === 'approval' && 'projectMemberOperation' in request && request.projectMemberOperation === true
      ? [{ item, request }] : []
  })
  const recipient = teammates.find(item => `@${item.name.toLowerCase()}` === draftTarget?.toLowerCase()
    && typeof item.session === 'object' && (item.phase === 'idle' || item.phase === 'running'))
  const status = read.status === 'ready' ? undefined
    : read.status === 'offline' ? 'boardOffline'
      : read.status === 'unavailable' ? 'boardUnavailable'
        : read.status === 'loading' ? 'workbenchLoading' : 'workbenchFailed'
  const visit = (reference: EventReference): void => {
    switch (reference.kind) {
      case 'session': openSession(reference.session, reference.seq); return
      case 'project': openRecord(reference.position, reference.seq); return
      case 'task': setTaskId(reference.id); return
      case 'unavailable': return
    }
  }
  const renderPeerMessage = (item: WorkbenchEvent) => {
    const result = peerResults.get(item.id)
    const own = item.from === 'owner' || lead !== undefined && item.from === lead.id && item.title === 'project-owner'
    const name = own ? t('workbenchYou') : item.from === lead?.id ? t('workbenchLead')
      : item.from === undefined ? item.title : members.get(item.from) ?? item.title
    const to = item.to === undefined ? undefined : members.get(item.to)
    const time = new Date(item.at)
    return <li key={item.id} className={css.message} data-own={own || undefined}>
      <span className={css.avatar} aria-hidden="true">{Array.from(name)[0]?.toLocaleUpperCase()}</span>
      <div className={css.messageMain}>
        <div className={css.messageMeta}>
          <strong>{name}</strong>
          {to !== undefined && <span>{t('workbenchTo', { name: item.to === lead?.id ? t('workbenchLead') : to })}</span>}
          <time dateTime={time.toISOString()}>{time.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</time>
        </div>
        {own ? <UserMessageBubble className={css.messageText}>{item.summary}</UserMessageBubble>
          : <div className={css.messageText}>{item.summary}</div>}
        {result && peers?.agents.some(peer => peer.id === result.from && peer.status === 'idle')
          && peers.agents.filter(peer => peer.id !== result.from && peer.canReview && peer.status === 'idle'
            && !handoffs.has('once-' + result.id + '-' + peer.id + '/' + peer.id)).map(peer =>
            <Button key={peer.id} variant="ghost" size="sm" disabled={pending}
              onClick={() => { void sendControl({ kind: 'forward-peer', peer: peer.id, messageId: result.id }) }}>
              {t('peerForward', { name: peer.name })}
            </Button>)}
      </div>
    </li>
  }
  const toolbarContent = <ProjectToolbar leading={<>
    <Button variant="outline" className={toolbar.button} onClick={history?.close ?? onBack}>
      {t(history === undefined ? 'workbenchExit' : 'workbenchReturn')}
    </Button>
    <h1 className={toolbar.title} id={heading}>{t('workbench')}</h1>
    {projectTitle !== undefined && <span className={toolbar.context}>{projectTitle}</span>}
  </>} trailing={!entering && read.status !== 'unavailable' &&
      <Button variant="outline" className={toolbar.button} onClick={openHistory}>{t('workbenchHistory')}</Button>} />
  if (entering) return <main className={css.page} aria-labelledby={heading} aria-busy="true" data-project-workbench="">
    {toolbarContent}
    <RoomEntrance revealed={entering} t={t} />
  </main>
  return <main className={css.page} aria-labelledby={heading} data-project-workbench="">
    {toolbarContent}
    <div className={css.header}>
      <div className={css.switcher}>
        <SegmentedTabs<WorkbenchView> size="sm" value={selectedView} label={t('workbenchViews')}
          items={tabs} onChange={(next) => {
            setView(next)
            history?.close()
          }} />
        <Button size="sm" variant="outline" className={css.membersToggle} aria-expanded={showMembers}
          aria-controls={`${viewId}-members`} onClick={() => { setShowMembers(value => !value) }}>
          {t('workbenchMemberCount', { count: teammates.length + 2 + (peers?.agents.length ?? 0) + (localAgents?.filter(agent => !peers?.agents.some(peer => peer.id === agent.id)).length ?? 0) })}
        </Button>
      </div>
    </div>
    <div className={css.body} data-conversation-scroll="" onScroll={(event) => {
      const el = event.currentTarget
      if (selectedView === 'team') follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 56
    }}>
      {status !== undefined && <div className={css.notice} role="status">
        {read.status === 'error' || read.status === 'offline' || read.status === 'unavailable'
          ? <IconWarningOutlineRegular size={16} aria-hidden="true" /> : <IconClockOutlineRegular size={16} aria-hidden="true" />}
        <span>{t(status)}</span>
        {(read.status === 'error' || read.status === 'offline') && <Button variant="outline" onClick={retry}>{t('retry')}</Button>}
      </div>}
      {read.status !== 'unavailable' && <div className={css.columns} data-activity={showActivity || undefined}
        id={`${viewId}-panel`} role="tabpanel" aria-labelledby={`${viewId}-${selectedView}`}>
        <section aria-label={t('workbenchMembers')} className={css.roster} id={`${viewId}-members`}
          data-expanded={showMembers || undefined}>
          <h2>{t('workbenchMembers')}</h2>
          <ul>
            <li className={css.row}><strong>{t('workbenchYou')}</strong><small>{t('workbenchOwner')}</small></li>
            <li className={css.row}><button type="button" data-record-link="" onClick={() => {
              setDetailId('')
              setView('lead')
              history?.close()
            }}>{t(peers ? 'peerCoordinator' : 'workbenchLead')}</button>
            <small>{lead === undefined ? t('workbenchLeadRole') : t(`workbench.member.${lead.phase}`)}</small></li>
            {peers?.agents.map(item => <li className={css.row} key={item.id} data-peer={item.id}>
              <button type="button" data-record-link="" onClick={() => {
                setDetailId(item.id)
                setView('lead')
                history?.close()
              }}>{item.name}</button>
              <small>{t(('peer.' + item.status) as 'peer.available' | 'peer.idle' | 'peer.busy' | 'peer.offline')}</small>
              <div className={css.peerActions}>
                {item.status === 'idle' && addressMember !== undefined && <>
                  {!item.id.startsWith('mcp-') && <Button variant="outline" size="sm"
                    onClick={() => { void composeTo('peer:' + item.id) }}>{t('peerResume')}</Button>}
                  <Button variant="outline" size="sm" onClick={() => { void composeTo('once:' + item.id) }}>{t('peerOnce')}</Button>
                  {item.canReview && reviewers.some(peer => peer.id !== item.id) && <Button variant="outline" size="sm"
                    aria-expanded={choosing === item.id} onClick={() => { setChoosing(choosing === item.id ? undefined : item.id) }}>
                    {t('peerCollaboration')}
                  </Button>}
                </>}
                {item.status !== 'busy' && <Button variant="outline" size="sm" disabled={pending || !execute}
                  onClick={() => { void sendControl({
                    kind: item.status === 'idle' ? 'disconnect-peer' : 'register-peer', peer: item.id,
                  }) }}>
                  {t(item.status === 'idle' ? 'peerDisconnect' : item.status === 'offline' ? 'peerRetry' : 'peerRegister')}
                </Button>}
              </div>
              {item.canReview && choosing === item.id && <div className={css.peerActions}>
                <small>{t('peerSelect')}</small>
                {reviewers.filter(peer => peer.id !== item.id).map(peer => <Button key={peer.id} variant="outline" size="sm"
                  onClick={() => { void composeTo('review:' + item.id + ':' + peer.id) }}>
                  {t('peerWith', { name: peer.name })}
                </Button>)}
              </div>}
            </li>)}
            {teammates.map((item) => {
              const session = item.session
              const interaction = typeof session === 'object' ? sessionStatuses.get(session.childSessionId)?.pendingInteraction : undefined
              const needsApproval = interaction?.kind === 'approval' && 'projectMemberOperation' in interaction
                && interaction.projectMemberOperation === true
              const phase = item.phase === 'running' || item.phase === 'provisioning' ? 'ongoing' : item.phase === 'failed' ? 'error' : 'idle'
              return <li key={item.id} className={css.row} data-selected={history?.sessionId === item.id || undefined}>
                {session === undefined ? <strong>{item.name}</strong>
                  : <button type="button" data-record-link="" aria-current={history?.sessionId === item.id || undefined}
                    onClick={() => { openSession(session) }}>{item.name}</button>}
                <small className={css.memberState}><StateDot state={needsApproval ? 'warning' : phase} />
                  {t(needsApproval ? 'workbenchNeedsApproval' : `workbench.member.${item.phase}`)}</small>
                {needsApproval && typeof session === 'object' && <Button variant="outline" size="sm"
                  onClick={() => { openSession(session) }}>{t('workbenchReviewRequest')}</Button>}
                {item.description !== undefined && <small>{item.description}</small>}
                {addressMember !== undefined && typeof session === 'object'
                  && (item.phase === 'idle' || item.phase === 'running')
                  && <Button variant="outline" size="sm" aria-label={t('workbenchMessageMember', { name: item.name })}
                    onClick={() => { void composeTo(item.name) }}>{t('workbenchMessage')}</Button>}
                {(showActivity || selectedView === 'lead') && projectRecords !== undefined && setPermission !== undefined && item.phase === 'idle'
                  && typeof session === 'object' && <div className={css.filters}>
                  {permissionPicker(projectRecords.memberPermissions[item.id] ?? 'workspace-write', session.childSessionId,
                    t('workbenchMemberPermission', { name: item.name }))}
                </div>}
              </li>
            })}
          </ul>
          {peers && <small>{t('peerScope')}</small>}
          {peerFailed && <p role="alert">{t('peerFailed')}</p>}
          {localAgents === null && <div className={css.notice} role="status">
            <span>{t('roomAgentsFailed')}</span>
            <Button size="sm" variant="outline" onClick={retry}>{t('retry')}</Button>
          </div>}
          {localAgents && localAgents.length > 0 && <ul aria-label={t('roomLocalAgents')}>
            {localAgents.filter(agent => !peers?.agents.some(peer => peer.id === agent.id)).map(agent =>
              <li key={agent.id} className={css.row} data-peer={agent.id}>
                <strong>{agent.name}</strong>
                <small>{t(agent.status === 'offline' ? 'roomAgentOffline' : 'roomAgentRegistered')}</small>
              </li>)}
          </ul>}
          {projectRecords !== undefined && execute !== undefined && read.status === 'ready' && <ProjectTeamCommands
            execute={execute} t={t} members={roster} showAssignment={showActivity} room={room}
            defaultPermission={projectRecords.defaultPermission}
            parents={[...projectCards.values()].filter(({ task }) => task.status !== 'done' && task.status !== 'cancelled'
              && !teamTasks.some(item => item.projectTaskId === task.id)).map(({ task }) => task)} />}
        </section>
        {!showActivity && <section className={css.chat} aria-label={t('workbenchChat')} data-project-history={history === undefined ? undefined : ''}>
          <h2>{history !== undefined ? t('workbenchMemberConversation', { name: inspected ?? t('workbenchLead') })
            : detail ? t('workbenchMemberConversation', { name: detail.name })
              : view === 'lead' ? t(peers ? 'peerCoordinator' : 'workbenchLeadConversation') : t('workbenchChat')}</h2>
          {history === undefined && <p className={css.notice} aria-live="polite">
            {addressMember !== undefined && view === 'team' && teammates.length > 0 && <Button variant="outline" size="sm"
              onClick={() => { void composeTo('auto:team') }}>{t('workbenchRoute')}</Button>}
            {grant?.[1] && grant[2] ? t('peerGrant', {
              author: members.get(grant[1]) ?? grant[1], reviewer: members.get(grant[2]) ?? grant[2],
            }) : draftTarget?.match(/^@(peer|once):/) ? t('workbenchRecipient', { name: members.get(draftTarget.slice(6)) ?? draftTarget })
              : peers && !draftTarget ? t('peerHint') : draftTarget === '@auto:team' ? t('workbenchRouting') : recipient !== undefined
                ? t('workbenchRecipient', { name: recipient.name })
                : t(view === 'team' ? 'workbenchTeamRecipient' : 'workbenchDefaultRecipient')}</p>}
          {addressFailed && <p className={css.notice} role="alert">{t('workbenchAddressFailed')}</p>}
          {selectedView === 'lead' && <div className={css.details}>
            {peers?.agents.map(item => <Button key={item.id} variant={item.id === detail?.id ? 'primary' : 'outline'} size="sm"
              onClick={() => { setDetailId(item.id); history?.close() }}>{item.name}</Button>)}
            {teammates.map(item => <Button key={item.id} variant={item.id === history?.sessionId ? 'primary' : 'outline'} size="sm"
              aria-label={t('workbenchMemberConversation', { name: item.name })} disabled={item.session === undefined} onClick={() => { if (item.session !== undefined) openSession(item.session) }}>
              {item.name}
            </Button>)}
            {permissionFailed && <p role="alert">{t('workbenchPermissionFailed')}</p>}
          </div>}
          {history !== undefined || view === 'lead' && !detail ? transcript : <>
            {room !== undefined && <ProjectRoomFiles files={room.sharedFiles} artifacts={roomArtifacts}
              {...execute && { execute }} t={t} />}
            {detail !== undefined ? <>
              {detailMessages.length === 0 && read.status === 'ready' && <p className={css.empty}>{t('workbenchEmpty')}</p>}
              <ol className={css.messages}>{detailMessages.map(renderPeerMessage)}</ol>
            </> : <>
              {peers !== undefined && peerMessages.length > 0 && <ol className={css.messages}>{peerMessages.map(renderPeerMessage)}</ol>}
              <ProjectRoomMessages room={room} messages={roomMessages} roster={roster} t={t} ready={read.status === 'ready'}
                {...lead && { lead: lead.id }} {...execute && { execute }} />
              {projection.members.filter(item => item.phase === 'running').map(item =>
                <div className={css.notice} key={item.id} role="status"><StateDot state="ongoing" />{item.name} · {t('taskStatus.running')}</div>)}
            </>}
            <div ref={chatEnd} />
          </>}
        </section>}
        {showActivity && <section aria-label={t('workbenchFeed')}>
          <h2>{t('workbenchFeed')}</h2>
          <div className={css.filters}>
            <ProjectSelect label={t('workbenchMembers')} value={activeMember} onChange={setMember}
              options={[{ value: '', label: t('workbenchAll') }, ...Array.from(members, ([value, label]) => ({ value, label }))]} />
            <ProjectSelect label={t('workbenchType')} value={kind} onChange={setKind}
              options={[{ value: '', label: t('workbenchAll') }, ...workbenchEventKinds.map(item => ({ value: item, label: t(`workbench.event.${item}`) }))]} />
          </div>
          {visible.length === 0 && <p className={css.notice}>{t('workbenchNoEvents')}</p>}
          <ol className={css.records}>{visible.map((item) => {
            const reference = item.reference
            const title = item.kind !== 'message' ? item.title : item.title === '' ? t('workbenchDelivered')
              : (item.from === 'owner' || item.from === lead?.id && item.title === 'project-owner') ? t('workbenchYou') : members.get(item.from ?? '') ?? item.title
            const date = new Date(item.at)
            const from = item.from === undefined ? undefined : members.get(item.from) ?? item.from
            const to = item.to === undefined ? undefined : members.get(item.to) ?? item.to
            return <li className={css.row} key={item.id}>
              <small>{t(`workbench.event.${item.kind}`)} · <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></small>
              {reference === undefined || reference.kind === 'unavailable' || (reference.kind === 'task' && !tasks.has(reference.id))
                ? <span>{title}</span> : <button type="button" data-record-link="" onClick={() => { visit(reference) }}>{title}</button>}
              {(from !== undefined || to !== undefined) && <small>{[from, to].filter(value => value !== undefined).join(' → ')}</small>}
              {item.summary !== undefined && <p>{item.summary}</p>}
              {item.severity !== undefined && <small><IconWarningOutlineRegular size={14} aria-hidden="true" /> {t(`workbench.severity.${item.severity}`)}</small>}
              {reference?.kind === 'unavailable' && <small>{t('workbenchOriginalUnavailable')}</small>}
            </li>
          })}</ol>
        </section>}
        {showActivity && <section aria-label={t('workbenchTasks')}>
          <h2>{t('workbenchTasks')}</h2>
          {teamTasks.length > 0 && <label className={css.progress}>
            <small>{t('workbench.task.completed')} · {completedTasks}/{teamTasks.length}</small>
            <progress value={completedTasks} max={teamTasks.length} />
          </label>}
          {peers && <ul>{localTasks.map((task) => {
            const answer = replies.get(task.correlationId + '/' + task.to + '/' + task.from)
            const target = peers.agents.find(agent => agent.id === task.to)
            const reviewing = task.reviewer && task.type === 'task' && handoffs.has(task.correlationId + '/' + task.reviewer)
            const revised = replies.has(task.correlationId + '/' + task.reviewer + '/' + task.to)
            const state = reviewErrors.has(task.correlationId) ? 'taskStatus.failed'
              : answer ? answer.type === 'result' ? 'taskStatus.done' : 'taskStatus.failed'
                : reviewing ? revised ? 'peerRevising' : 'peerReviewing'
                  : target?.status === 'busy' ? 'taskStatus.running' : 'peerPending'
            return <li key={task.id} className={css.row}>
              <small>{target?.name ?? task.to} · {t(state)}</small>
              <button type="button" data-record-link="" disabled={!target} onClick={() => {
                setDetailId(task.to)
                setView('lead')
              }}>{Array.from(task.text).slice(0, 96).join('')}</button>
            </li>
          })}</ul>}
          {peers && !localTasks.length && !teamTasks.length && <p className={css.notice}>{t('workbenchNoEvents')}</p>}
          {showTeamControls && projectRecords !== undefined && <p className={css.notice}>
            {t('workbenchCapacity', { members: teammates.length, maxMembers: projectRecords.limits.maxMembers,
              tasks: projection.tasks.length, maxTasks: projectRecords.limits.maxTasks })}
          </p>}
          {showTeamControls && projectRecords !== undefined && setPermission !== undefined && <div className={css.notice}>
            <span>{t('workbenchTeamPermission')}</span>
            {permissionPicker(projectRecords.defaultPermission)}
          </div>}
          {permissionFailed && <p className={css.notice} role="alert">{t('workbenchPermissionFailed')}</p>}
          <ul>{teamTasks.map(task => <li className={css.row} key={task.id}>
            <button type="button" data-record-link="" onClick={() => { setTaskId(task.id) }}>{task.title}</button>
            <small>{t(`workbench.task.${task.status}`)}{task.ownerId === undefined ? '' : ` · ${members.get(task.ownerId) ?? task.ownerId}`}</small>
            {task.conflict !== undefined && <small><IconWarningOutlineRegular size={14} aria-hidden="true" /> {task.conflict}</small>}
          </li>)}</ul>
        </section>}
      </div>}
    </div>
    {selectedView === 'team' && requests.length > 0 && <section className={css.approvals} aria-label={t('workbenchNeedsApproval')}>
      {requests.map(({ item, request }) => <div key={request.key}>
        <strong>{item.name} · {t('workbenchNeedsApproval')}</strong>
        {memberApproval?.(request)}
      </div>)}
    </section>}
    {confirmation !== undefined && <RiskConfirmation open
      title={t('workbenchConfirmFullAccess')}
      description={t('workbenchFullAccessRisk')}
      acknowledgeLabel={t('workbenchRiskAcknowledged')}
      cancelLabel={t('accountCancel')}
      closeLabel={t('boardClose')}
      confirmLabel={t('workbenchEnableFullAccess')}
      acknowledged={acknowledged}
      onAcknowledgedChange={setAcknowledged}
      onCancel={() => { setConfirmation(undefined) }}
      onConfirm={() => {
        setConfirmation(undefined)
        if (acknowledged) void submitPermission({ ...confirmation, acknowledged })
      }} />}
    {selectedTask !== undefined && <TaskDetails key={selectedTask.id} task={selectedTask}
      {...projectRecords === undefined || grantWrite === undefined || selectedCard?.latestRun?.executor === projectRecords.lead
        ? {} : { grantWrite }}
      {...selectedCard === undefined ? {} : { card: selectedCard }}
      taskLabels={tasks} memberLabels={members} t={t} close={() => { setTaskId(undefined) }}
      ledger={projectRecords?.events.filter(entry => entry.taskId === selectedTask.projectTaskId && entry.taskId !== undefined) ?? []}
      evidence={projectRecords?.evidence.filter(entry => entry.taskId === selectedTask.projectTaskId) ?? []}
      followEvidence={(entry) => {
        const target = eventTarget(entry.sessionId)
        if (target === undefined) return undefined
        return () => { setTaskId(undefined); openSession(target, entry.seq) }
      }} /> }
  </main>
}
