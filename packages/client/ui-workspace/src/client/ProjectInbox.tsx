/** The current project's attention items and sidebar launcher. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, Input, IconQueueOutlineRegular, Tooltip, relativeTime } from '@deepseek-ai/dsh-client-ui-primitives'
import { ProjectTaskDetails, type ReadArtifact, type ReviewArtifact } from './ProjectTaskDetails.tsx'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import type { BoardCard, buildProjectBoard } from './project-board.ts'
import { formatRunReason, formatTaskBlocker } from './project-graph-locales.ts'
import { inboxCategories, type InboxItem, type buildProjectInbox } from './project-inbox.ts'
import type { ProjectView } from './stores.ts'
import css from './ProjectInbox.module.css'
import toolbar from './ProjectToolbar.module.css'

type Request = import('@deepseek-ai/dsh-api-session-controller/types').RouterActionRequest
type Act = (request: Request) => Promise<boolean>
type Translate = PropsLocale<'projectGraph'>['t']

/** Count published with the result of a successful graph read. */
export interface ProjectInboxCount {
  readonly workspaceId: WorkspaceId
  readonly total: number
}

/**
 * Navigate to the current project's inbox and announce its attention count.
 * @param props - Sidebar row props, snapshot selectors, and the open action.
 * @returns The launcher, or nothing until a project exists.
 */
export function ProjectInboxLauncher({ wide, className, useWorkspaces, usePanelInfo, useProjectGraphSelection,
  useProjectView, useInboxCount, openInbox, t }:
  PropsRuntime<'sidebar.project.inbox'> & PropsLocale<'projectGraph'> & {
    useProjectGraphSelection: SnapshotSelectorHook<WorkspaceId | undefined>
    useProjectView: SnapshotSelectorHook<ProjectView | undefined>
    useInboxCount: SnapshotSelectorHook<ProjectInboxCount | undefined>
    openInbox: () => void
  }) {
  const items = useWorkspaces(state => state.items)
  const selection = useProjectGraphSelection(value => value)
  const workspaceId = (items.find(item => item.workspaceId === selection) ?? items[0])?.workspaceId
  const visible = usePanelInfo(info => info.activePanelId === null && info.projectHistory === undefined)
  const current = useProjectView(view => view?.kind === 'inbox' && view.workspaceId === workspaceId)
  const count = useInboxCount(snapshot => snapshot !== undefined && snapshot.workspaceId === workspaceId ? snapshot.total : 0)
  if (workspaceId === undefined) return null
  const label = t('inboxEntry', { count })
  return <Tooltip label={label} disabled={wide}>
    <button type="button" className={`${className} ${css.launcher}`} aria-label={label}
      aria-current={visible && current ? 'page' : undefined} onClick={openInbox}>
      <IconQueueOutlineRegular size={wide ? 16 : 18} aria-hidden="true" />
      {wide && <span>{t('inbox')}</span>}
      {count > 0 && <span aria-hidden="true" className={css.badge} data-compact={!wide || undefined}>{count}</span>}
    </button>
  </Tooltip>
}

function reasonLabel(reason: InboxItem['reason'], t: Translate): string {
  switch (reason.key) {
    case 'inboxReason.delivery': return t(reason.key, { status: t(`artifactStatus.${reason.status}`), version: reason.version })
    case 'inboxReason.note': return t(reason.key, { note: formatTaskBlocker(reason.params.note, t) })
    case 'inboxReason.run': return t(reason.key, { status: t(`runStatus.${reason.status}`) })
    default: return t(reason.key)
  }
}

function InboxRow({ item, asOf, onOpen, t }: { item: InboxItem; asOf: number; onOpen: (() => void) | undefined; t: Translate }) {
  const at = item.updatedAt === undefined ? undefined : new Date(item.updatedAt)
  const relative = item.updatedAt === undefined ? undefined : relativeTime(item.updatedAt, asOf)
  return <button type="button" className={css.row} disabled={onOpen === undefined} onClick={onOpen} data-inbox-category={item.category}>
    <span className={css.category}>{t(`inboxCategory.${item.category}`)}</span>
    <strong className={css.itemTitle}>{typeof item.title === 'string' ? item.title : t(item.title.key)}</strong>
    <span className={css.reason}>{reasonLabel(item.reason, t)}
      {item.reasonDetail === undefined ? '' : ` · ${formatRunReason(item.reasonDetail, t)}`}
    </span>
    {item.target !== undefined && <span className={css.target}>{t('inboxTarget', { target: item.target })}</span>}
    {at !== undefined && relative !== undefined && <time className={css.time} dateTime={at.toISOString()} title={at.toLocaleString()}>
      {relative.unit === 'now' ? t('inboxTime.now') : t(`inboxTime.${relative.unit}`, { n: relative.n })}
    </time>}
    <span className={css.action}>{t(item.action)}</span>
  </button>
}

function RoutingActions({ card, workspaceId, act, t }: {
  card: BoardCard
  workspaceId: WorkspaceId
  act: Act
  t: Translate
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const [input, setInput] = useState('')
  const route = card.task.routing
  if (!route) return null
  const send = async (action: Request['action'], value?: string) => {
    setPending(true)
    setError(false)
    try {
      if (await act({ workspaceId, taskId: card.task.id, action, ...(value && { value }) })) setInput('')
      else setError(true)
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  const waiting = card.task.status === 'waiting_input' && !route.decision
  const paused = card.latestRun?.status === 'paused'
  const working = route.worker && (paused || card.latestRun?.status === 'running')
  const decision = route.decision
  return <div className={css.routing}>
    {waiting && <>
      <strong>{route.question}</strong>
      <ul>{route.checks.map((check, index) => <li key={index}>{check}</li>)}</ul>
      {route.options.map(option => <div key={option.label}>
        <Button variant="outline" disabled={pending} onClick={() => { void send('answer', option.label) }}>{option.label}</Button>
        <span>{option.reason}</span>
      </div>)}
    </>}
    {decision && <div>
      <strong>{decision.source === 'owner' ? t('routerOwner') : t('routerAuto')}</strong>
      <span>{decision.value}</span>
      <time>{new Date(decision.at).toLocaleString()}</time>
      {decision.reversible && (decision.revokedAt === undefined
        ? <Button variant="outline" disabled={pending} onClick={() => { void send('revoke') }}>{t('routerRevoke')}</Button>
        : <span>{t('routerRevoked')}</span>)}
    </div>}
    {(waiting || working) && <>
      <label>{waiting ? t('routerAnswer') : t('routerAppend')}
        <Input value={input} maxLength={600} disabled={pending} onChange={(event) => { setInput(event.target.value) }} />
      </label>
      <div>
        <Button variant="outline" disabled={pending || !input.trim()} onClick={() => { void send(waiting ? 'answer' : 'append', input.trim()) }}>
          {waiting ? t('routerSubmit') : t('routerAppend')}
        </Button>
        {working && <Button variant="outline" disabled={pending} onClick={() => { void send(paused ? 'resume' : 'pause') }}>
          {paused ? t('routerPaused') : t('routerPause')}
        </Button>}
        {waiting && !route.deferred && <Button variant="outline" disabled={pending} onClick={() => { void send('defer') }}>
          {t('routerDefer')}
        </Button>}
        <Button variant="outline" disabled={pending} onClick={() => { void send('cancel') }}>{t('routerCancel')}</Button>
      </div>
    </>}
    {error && <p role="alert">{t('routerFailed')}</p>}
  </div>
}

type ResolveMention = (position: number, signal: AbortSignal) => Promise<boolean>

function Mention({ item, resolve, t }: {
  item: ReturnType<typeof buildProjectInbox>['mentions'][number]
  resolve?: ResolveMention
  t: Translate
}) {
  const pending = useRef<AbortController | undefined>(undefined)
  const [status, setStatus] = useState<'idle' | 'busy' | 'failed' | 'done'>('idle')
  useEffect(() => () => pending.current?.abort(), [])
  const handle = async () => {
    if (!resolve || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setStatus('busy')
    try {
      const ok = await resolve(item.position, controller.signal)
      if (!controller.signal.aborted) setStatus(ok ? 'done' : 'failed')
    } catch (error) {
      if (!controller.signal.aborted) {
        console.warn('Mention status could not be saved', error)
        setStatus('failed')
      }
    } finally {
      pending.current = undefined
    }
  }
  return <div className={css.mention} data-inbox-category="mention">
    <div><strong>@{item.member}</strong><p>{item.text}</p></div>
    <Button size="sm" variant="outline" disabled={!resolve || status === 'busy' || status === 'done'}
      onClick={() => { void handle() }}>{t(status === 'done' ? 'roomResolved' : status === 'busy' ? 'workbenchCommandPending' : 'roomResolve')}</Button>
    {status === 'failed' && <span role="alert">{t('workbenchCommandFailed')}</span>}
  </div>
}

/**
 * Show items derived from the current project snapshot and their read-only destinations.
 * @param props - Project, derived inbox and board data, and navigation callbacks.
 * @returns The inbox and its shared task dialog.
 */
export function ProjectInbox({
  routerAction, resolveMention, project, model, board, loading, feedback, onBack, openConversation, openRecord, openData, t,
  readArtifact, reviewArtifact,
}: {
  routerAction?: Act
  resolveMention?: ResolveMention
  readArtifact?: ReadArtifact | undefined
  reviewArtifact?: ReviewArtifact | undefined
  openData?: () => void
  project: WorkspaceView
  model: ReturnType<typeof buildProjectInbox>
  board: ReturnType<typeof buildProjectBoard>
  loading: boolean
  feedback?: ReactNode
  onBack: () => void
  openConversation: () => void
  openRecord: (position: number, seq?: number) => void
} & PropsLocale<'projectGraph'>) {
  const id = useId()
  const [selected, setSelected] = useState<BoardCard['task']['id']>()
  const card = selected === undefined ? undefined : board.byTask.get(selected)
  const history = [...board.byTask.values()].filter(({ task }) => task.routing && (task.routing.worker
    || task.routing.deferred || task.routing.decision)).reverse()
  return <main data-project-overview="" className={css.inbox} aria-label={t('inbox')}>
    <ProjectToolbar leading={<>
      <Button variant="outline" className={toolbar.button} onClick={onBack}>{t('back')}</Button>
      <h1 className={toolbar.title}>{t('inbox')}</h1>
      <span className={toolbar.context}>{project.title}</span>
    </>} trailing={<span className={toolbar.count}>{t('inboxCount', { count: model.total })}</span>} />
    <div className={css.body} data-inbox-scroll="">
      {feedback}
      {model.recovery !== undefined && <p className={css.recovery}>{t(model.recovery)}</p>}
      {loading && <p role="status" className={css.empty}>{t('inboxLoading')}</p>}
      {!loading && !feedback && model.total === 0 && history.length === 0 && <div className={css.empty}>
        <IconQueueOutlineRegular size={28} aria-hidden="true" />
        <h2>{t('inboxEmpty')}</h2><p>{t('inboxEmptyHint')}</p>
      </div>}
      {model.mentions.length > 0 && <section className={css.group} aria-labelledby={`${id}-mentions`}>
        <header className={css.sectionHeading}>
          <h2 id={`${id}-mentions`}>{t('roomMentions')}</h2><span>{model.mentions.length}</span>
        </header>
        {model.mentions.map(item => <Mention key={item.position} item={item} t={t} {...resolveMention && { resolve: resolveMention }} />)}
      </section>}
      {model.items.length > 0 && <div className={css.groups}>
        {inboxCategories.map(category => <section key={category} className={css.group}
          role="region" aria-labelledby={`${id}-${category}`}>
          <header className={css.sectionHeading}>
            <h2 id={`${id}-${category}`}>{t(`inboxCategory.${category}`)}</h2><span>{model.counts[category]}</span>
          </header>
          {model.items.filter(item => item.category === category).map((item) => {
            const target = item.taskId && board.byTask.get(item.taskId)
            return <div key={item.id}>
              <InboxRow item={item} asOf={model.updatedAt} t={t} onOpen={item.action === 'dataTitle'
                ? feedback ? undefined : openData
                : item.taskId === undefined ? feedback ? undefined : openConversation : () => { setSelected(item.taskId) }} />
              {routerAction && category === 'judgment' && target && <RoutingActions
                card={target} workspaceId={project.workspaceId} act={routerAction} t={t} />}
            </div>
          })}
        </section>)}
      </div>}
      {history.length > 0 && <section className={css.history}>
        <h2>{t('routerHistory')}</h2>
        {history.map(item => <div key={item.task.id} className={css.group}>
          <Button variant="outline" onClick={() => { setSelected(item.task.id) }}>{item.task.title}</Button>
          {routerAction && <RoutingActions card={item} workspaceId={project.workspaceId} act={routerAction} t={t} />}
        </div>)}
      </section>}
    </div>
    <ProjectTaskDetails card={card} byTask={board.byTask} readArtifact={readArtifact} reviewArtifact={reviewArtifact}
      feedback={feedback} t={t} recordLabel={t('inboxViewRecord')}
      openRecord={openRecord} openConversation={openConversation} onClose={() => { setSelected(undefined) }} />
  </main>
}
