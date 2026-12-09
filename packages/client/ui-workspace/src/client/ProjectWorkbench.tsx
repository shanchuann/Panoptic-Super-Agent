/** Collaboration workbench and its project sidebar entry. */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionWorkbenchPermissionRequest, SessionWorkbenchRecord, SessionWorkbenchRecords, SessionWorkbenchWriteGrantRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ProjectTeamCommand, ProjectTeamCommandResult } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, IconBranchOutlineRegular, IconClockOutlineRegular, IconWarningOutlineRegular, RiskConfirmation, Tag, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ArtifactList, TaskDetailDialog } from './ProjectTaskDetails.tsx'
import type { BoardCard } from './project-board.ts'
import { ProjectTeamCommands } from './ProjectTeamCommands.tsx'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import { type ProjectView } from './stores.ts'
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
  const visible = usePanelInfo(info => info.activePanelId === null && info.projectHistory === undefined)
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
        <label>{t('workbenchWritePath')} <input value={path} maxLength={600} disabled={grantPending}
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

/** @param props - read state and actions that navigate to existing records.
 * @returns the collaboration workbench in the project conversation canvas.
 */
export function ProjectWorkbench({
  projectTitle, read, projectCards, projectRecords, setPermission, grantWrite, execute,
  onBack, openHistory, openSession, openRecord, retry, t,
}: {
  projectTitle?: string
  read: WorkbenchRead
  projectCards: ReadonlyMap<NonNullable<WorkbenchTask['projectTaskId']>, BoardCard>
  projectRecords?: SessionWorkbenchRecords
  setPermission?: (selection: PermissionSelection, signal: AbortSignal) => Promise<void>
  grantWrite?: (request: WriteGrant, signal: AbortSignal) => Promise<void>
  execute?: (request: ProjectTeamCommand, signal: AbortSignal) => Promise<ProjectTeamCommandResult>
  onBack: () => void
  openHistory: () => void
  openSession: (session: SessionTarget, seq?: number) => void
  openRecord: (position: number, seq?: number) => void
  retry: () => void
} & PropsLocale<'projectGraph'>) {
  const [member, setMember] = useState('')
  const [kind, setKind] = useState('')
  const [taskId, setTaskId] = useState<string>()
  const heading = useId()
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
  const feed = workbenchFeed({ ...projection, projectEvents: [
    ...projection.projectEvents,
    ...(projectRecords?.events.map((entry): WorkbenchEvent => {
      const task = teamTasks.find(task => task.projectTaskId === entry.taskId && entry.taskId !== undefined)
      const target = entry.sessionId === undefined ? undefined : eventTarget(entry.sessionId)
      const reference: WorkbenchEvent['reference'] = task !== undefined ? { kind: 'task', id: task.id }
        : target === undefined ? undefined : { kind: 'session', session: target, ...(entry.seq === undefined ? {} : { seq: entry.seq }) }
      return {
        id: entry.id, at: entry.at, recordedAt: entry.at, kind: entry.kind, title: entry.action,
        ...(entry.detail === undefined ? {} : { summary: entry.detail }),
        ...(entry.sessionId === undefined ? {} : { from: entry.sessionId }),
        ...(reference === undefined ? {} : { reference }),
        ...(entry.severity === undefined ? {} : { severity: entry.severity }),
      }
    }) ?? []),
  ] })
  const members = useMemo(() => new Map(projection.members.map(item => [item.id, item.name])), [projection.members])
  const tasks = useMemo(() => new Map(projection.tasks.map(item => [item.id, item.title])), [projection.tasks])
  const activeMember = members.has(member) ? member : ''
  const selectedTask = teamTasks.find(task => task.id === taskId)
  const selectedCard = selectedTask?.projectTaskId === undefined ? undefined : projectCards.get(selectedTask.projectTaskId)
  const visible = feed.filter(item => (kind === '' || item.kind === kind)
    && (activeMember === '' || item.from === activeMember || item.to === activeMember))
  const showProjection = projection.members.length > 0 || projection.tasks.length > 0 || feed.length > 0
  const status = read.status === 'ready' ? showProjection ? undefined : 'workbenchEmpty'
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
  return <main className={css.page} aria-labelledby={heading}>
    <ProjectToolbar leading={<>
      <Button variant="outline" className={toolbar.button} onClick={onBack}>{t('back')}</Button>
      {projectTitle !== undefined && <strong className={toolbar.title}>{projectTitle}</strong>}
    </>} trailing={read.status !== 'unavailable' && <Button variant="outline" className={toolbar.button} onClick={openHistory}>{t('workbenchHistory')}</Button>} />
    <div className={css.body}>
      <h1 id={heading}>{t('workbench')}</h1>
      {projectRecords !== undefined && read.status === 'ready' && <p className={css.notice} role="status">
        {t('workbenchCapacity', { members: projection.members.filter(member => member.id !== projectRecords.lead).length, maxMembers: projectRecords.limits.maxMembers,
          tasks: projection.tasks.length, maxTasks: projectRecords.limits.maxTasks })}
      </p>}
      {projectRecords !== undefined && setPermission !== undefined && <div className={css.notice}>
        <span>{t('workbenchTeamPermission')}</span>
        {permissionPicker(projectRecords.defaultPermission)}
      </div>}
      {projectRecords !== undefined && execute !== undefined && read.status === 'ready' && <ProjectTeamCommands
        execute={execute} t={t} members={projection.members} defaultPermission={projectRecords.defaultPermission}
        parents={[...projectCards.values()].filter(({ task }) => task.status !== 'done' && task.status !== 'cancelled'
          && !teamTasks.some(item => item.projectTaskId === task.id)).map(({ task }) => task)} />}
      {permissionFailed && <p className={css.notice} role="alert">{t('workbenchPermissionFailed')}</p>}
      {status !== undefined && <div className={css.notice} role="status">
        {read.status === 'error' || read.status === 'offline' || read.status === 'unavailable'
          ? <IconWarningOutlineRegular size={16} aria-hidden="true" /> : <IconClockOutlineRegular size={16} aria-hidden="true" />}
        <span>{t(status)}</span>
        {(read.status === 'error' || read.status === 'offline') && <Button variant="outline" onClick={retry}>{t('retry')}</Button>}
      </div>}
      {showProjection && <div className={css.columns}>
        <section aria-label={t('workbenchMembers')}>
          <h2>{t('workbenchMembers')}</h2>
          <ul>{projection.members.map(item => <li key={item.id}>
            <div className={css.row}>
              {item.session === undefined ? <span>{item.name}</span>
                : <button type="button" onClick={() => { if (item.session !== undefined) openSession(item.session) }}>{item.name}</button>}
              <small>{t(`workbench.member.${item.phase}`)}</small>
              {item.description !== undefined && <small>{item.description}</small>}
              {projectRecords !== undefined && setPermission !== undefined && item.phase === 'idle'
                && typeof item.session === 'object' && <div className={css.filters}>
                {permissionPicker(projectRecords.memberPermissions[item.id] ?? 'workspace-write', item.session.childSessionId,
                  t('workbenchMemberPermission', { name: item.name }))}
              </div>}
            </div>
          </li>)}</ul>
        </section>
        <section aria-label={t('workbenchFeed')}>
          <h2>{t('workbenchFeed')}</h2>
          <div className={css.filters}>
            <label>{t('workbenchMembers')} <select value={activeMember} onChange={(event) => { setMember(event.target.value) }}>
              <option value="">{t('workbenchAll')}</option>
              {projection.members.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <label>{t('workbenchType')} <select value={kind} onChange={(event) => { setKind(event.target.value) }}>
              <option value="">{t('workbenchAll')}</option>
              {workbenchEventKinds.map(item => <option key={item} value={item}>{t(`workbench.event.${item}`)}</option>)}
            </select></label>
          </div>
          {visible.length === 0 && <p className={css.notice}>{t('workbenchNoEvents')}</p>}
          <ol>{visible.map((item) => {
            const reference = item.reference
            const title = item.kind === 'message' && item.title === '' ? t('workbenchDelivered') : item.title
            const date = new Date(item.at)
            const from = item.from === undefined ? undefined : members.get(item.from) ?? item.from
            const to = item.to === undefined ? undefined : members.get(item.to) ?? item.to
            return <li className={css.row} key={item.id}>
              <small>{t(`workbench.event.${item.kind}`)} · <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></small>
              {reference === undefined || reference.kind === 'unavailable' || (reference.kind === 'task' && !tasks.has(reference.id))
                ? <span>{title}</span> : <button type="button" onClick={() => { visit(reference) }}>{title}</button>}
              {(from !== undefined || to !== undefined) && <small>{[from, to].filter(value => value !== undefined).join(' → ')}</small>}
              {item.summary !== undefined && <p>{item.summary}</p>}
              {item.severity !== undefined && <small><IconWarningOutlineRegular size={14} aria-hidden="true" /> {t(`workbench.severity.${item.severity}`)}</small>}
              {reference?.kind === 'unavailable' && <small>{t('workbenchOriginalUnavailable')}</small>}
            </li>
          })}</ol>
        </section>
        <section aria-label={t('workbenchTasks')}>
          <h2>{t('workbenchTasks')}</h2>
          <ul>{teamTasks.map(task => <li className={css.row} key={task.id}>
            <button type="button" onClick={() => { setTaskId(task.id) }}>{task.title}</button>
            <small>{t(`workbench.task.${task.status}`)}{task.ownerId === undefined ? '' : ` · ${members.get(task.ownerId) ?? task.ownerId}`}</small>
            {task.conflict !== undefined && <small><IconWarningOutlineRegular size={14} aria-hidden="true" /> {task.conflict}</small>}
          </li>)}</ul>
        </section>
      </div>}
    </div>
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
