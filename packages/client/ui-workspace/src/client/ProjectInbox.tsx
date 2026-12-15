/** The current project's attention items and sidebar launcher. */
import { useId, useState, type ReactNode } from 'react'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, IconQueueOutlineRegular, Tooltip, relativeTime } from '@deepseek-ai/dsh-client-ui-primitives'
import { ProjectTaskDetails } from './ProjectTaskDetails.tsx'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import type { BoardCard, buildProjectBoard } from './project-board.ts'
import { formatRunReason } from './project-graph-locales.ts'
import { inboxCategories, type InboxItem, type buildProjectInbox } from './project-inbox.ts'
import type { ProjectView } from './stores.ts'
import css from './ProjectInbox.module.css'
import toolbar from './ProjectToolbar.module.css'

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
    case 'inboxReason.note': return t(reason.key, reason.params)
    case 'inboxReason.run': return t(reason.key, { status: t(`runStatus.${reason.status}`) })
    default: return t(reason.key)
  }
}

function InboxRow({ item, asOf, onOpen, t }: { item: InboxItem; asOf: number; onOpen: () => void; t: Translate }) {
  const at = item.updatedAt === undefined ? undefined : new Date(item.updatedAt)
  const relative = item.updatedAt === undefined ? undefined : relativeTime(item.updatedAt, asOf)
  return <button type="button" className={css.row} onClick={onOpen} data-inbox-category={item.category}>
    <span className={css.category}>{t(`inboxCategory.${item.category}`)}</span>
    <strong className={css.itemTitle}>{item.title}</strong>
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

/**
 * Show items derived from the current project snapshot and their read-only destinations.
 * @param props - Project, derived inbox and board data, and navigation callbacks.
 * @returns The inbox and its shared task dialog.
 */
export function ProjectInbox({ project, model, board, loading, feedback, onBack, openConversation, openRecord, t }: {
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
      {!loading && !feedback && model.total === 0 && <div className={css.empty}>
        <IconQueueOutlineRegular size={28} aria-hidden="true" />
        <h2>{t('inboxEmpty')}</h2><p>{t('inboxEmptyHint')}</p>
      </div>}
      {model.total > 0 && <div className={css.groups}>
        {inboxCategories.map(category => <section key={category} className={css.group}
          role="region" aria-labelledby={`${id}-${category}`}>
          <header className={css.sectionHeading}>
            <h2 id={`${id}-${category}`}>{t(`inboxCategory.${category}`)}</h2><span>{model.counts[category]}</span>
          </header>
          {model.items.filter(item => item.category === category).map(item => <InboxRow
            key={item.id} item={item} asOf={model.updatedAt} t={t} onOpen={() => {
              if (item.taskId === undefined) openConversation()
              else setSelected(item.taskId)
            }} />)}
        </section>)}
      </div>}
    </div>
    <ProjectTaskDetails card={card} byTask={board.byTask} t={t} recordLabel={t('inboxViewRecord')}
      openRecord={openRecord} onClose={() => { setSelected(undefined) }} />
  </main>
}
