/** Project timeline navigation and recorded milestones. */
import { useState, type ReactNode } from 'react'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { BeUiTimeline, Button, IconClockOutlineRegular, IconWorkspaceTreeOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import type { ProjectView } from './stores.ts'
import css from './ProjectTimeline.module.css'
import toolbar from './ProjectToolbar.module.css'

/** @param props - sidebar display, project access and timeline navigation.
 * @returns a timeline launcher while a project is available.
 */
export function ProjectTimelineLauncher({
  wide, className, useWorkspaces, usePanelInfo, useProjectView, openTimeline, t,
}: PropsRuntime<'sidebar.project.timeline'> & PropsLocale<'projectGraph'> & {
  useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
  useProjectView: SnapshotSelectorHook<ProjectView | undefined>
  openTimeline: () => void
}) {
  const items = useWorkspaces(s => s.items)
  const visible = usePanelInfo(info => info.activePanelId === null && info.projectHistory === undefined)
  const current = useProjectView(view => view?.kind === 'timeline' && items.some(item => item.workspaceId === view.workspaceId))
  if (items.length === 0) return null
  return <Tooltip label={t('timeline')} disabled={wide}>
    <button type="button" className={className} aria-label={t('timeline')}
      aria-current={visible && current ? 'page' : undefined} onClick={openTimeline}>
      <IconClockOutlineRegular size={wide ? 16 : 18} aria-hidden="true" />
      {wide && <span>{t('timeline')}</span>}
    </button>
  </Tooltip>
}

/** One recorded project timeline entry, ordered by its conversation sequence. */
export interface ProjectMilestone {
  readonly id: string
  readonly seq?: number
  readonly title: string
  readonly detail?: string
  readonly inspect?: () => void
}

/** @param props - selected project, recorded milestones, return action and locale.
 * @returns the project's beUI timeline and a link to the selected conversation record.
 */
export function ProjectTimeline({ project, milestones, onBack, backLabel, feedback, t }: {
  feedback?: ReactNode
  project: WorkspaceView
  milestones: readonly ProjectMilestone[]
  onBack: () => void
  backLabel?: string
} & PropsLocale<'projectGraph'>) {
  const [selected, setSelected] = useState('created')
  const created: ProjectMilestone = { id: 'created', title: t('projectCreated') }
  const current = milestones.find(entry => entry.id === selected) ?? created
  const events = [{
    ...created,
    date: new Date(project.createdAt),
    media: <div className={css.media}><IconWorkspaceTreeOutlineRegular size={44} aria-hidden="true" /></div>,
    meta: project.title,
  }, ...milestones.map(entry => ({
    id: entry.id,
    title: entry.title,
    dateLabel: entry.seq === undefined ? t('project') : t('event', { seq: entry.seq }),
    media: <div className={css.media}>{entry.detail ?? entry.title}</div>,
    meta: project.title,
  }))]

  return (
    <main data-project-overview="" className={css.page} aria-label={t('timeline')}>
      <ProjectToolbar leading={<>
        <Button variant="outline" className={toolbar.button} onClick={onBack}>{backLabel ?? t('back')}</Button>
        <h1 className={toolbar.title}>{t('timeline')}</h1>
        <span className={toolbar.context}>{project.title}</span>
      </>} trailing={<span className={css.position}>{events.findIndex(item => item.id === current.id) + 1} / {events.length}</span>} />
      {feedback}
      <div className={css.content}>
        <BeUiTimeline events={events} value={selected} onValueChange={setSelected}
          className={css.stage ?? ''} labels={{ label: t('timelineTrack'), hint: t('timelineHint') }}
          formatDate={date => new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(date)} />
        {current.inspect !== undefined && <div className={css.actions}>
          <Button type="button" variant="outline" size="sm" onClick={current.inspect}>{t('timelineInspect')}</Button>
        </div>}
      </div>
    </main>
  )
}
