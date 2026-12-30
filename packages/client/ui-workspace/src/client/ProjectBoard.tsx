/** Project task board, report decisions and artifact library. */
import { useId, useState, type ReactNode } from 'react'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, IconListPenOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { boardColumns, type BoardCard, type buildProjectBoard } from './project-board.ts'
import { formatTaskBlocker } from './project-graph-locales.ts'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import { ArtifactList, ProjectTaskDetails, TaskDetailDialog, type ReadArtifact, type ReviewArtifact } from './ProjectTaskDetails.tsx'
import type { ProjectView } from './stores.ts'
import css from './ProjectBoard.module.css'
import toolbar from './ProjectToolbar.module.css'

type Translate = PropsLocale<'projectGraph'>['t']
type Board = ReturnType<typeof buildProjectBoard>

/**
 * Show a sidebar action while a project can be opened.
 * @param props - Sidebar row, workspace selection, and activation state.
 * @returns The named board entry for the current project.
 */
export function ProjectBoardLauncher({ wide, className, useWorkspaces, usePanelInfo, useProjectView, openBoard, t }:
  PropsRuntime<'sidebar.project.board'> & PropsLocale<'projectGraph'> & {
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
    useProjectView: SnapshotSelectorHook<ProjectView | undefined>
    openBoard: () => void
  }) {
  const items = useWorkspaces(state => state.items)
  const visible = usePanelInfo(info => info.activePanelId === null && info.projectHistory === undefined)
  const current = useProjectView(view => view?.kind === 'board' && items.some(item => item.workspaceId === view.workspaceId))
  if (items.length === 0) return null
  return <Tooltip label={t('board')} disabled={wide}>
    <button type="button" className={className} aria-label={t('board')}
      aria-current={visible && current ? 'page' : undefined} onClick={openBoard}>
      <IconListPenOutlineRegular size={wide ? 16 : 18} aria-hidden="true" />
      {wide && <span>{t('board')}</span>}
    </button>
  </Tooltip>
}

function Card({ row, onOpen, t }: { row: BoardCard; onOpen: () => void; t: Translate }) {
  const { task, criteria, artifacts, evidenceCount, latestRun, durationSeconds } = row
  const missing = task.missing?.map(value => formatTaskBlocker(value, t)).join(' · ')
  return <button type="button" className={css.card} data-project-task={task.id} data-task-state={task.status} onClick={onOpen}>
    <strong className={css.cardTitle}>{task.title}</strong>
    <span className={css.state}>{t(`taskStatus.${task.status}`)}</span>
    {task.review && <span data-review-verdict={task.review.verdict}>{task.review.stale ? t('codeReviewStale') : t(`codeReviewVerdict.${task.review.verdict}`)}</span>}
    {task.role !== undefined && <span>{t('boardRole', { role: task.role })}</span>}
    {latestRun?.executor !== undefined && <span className={css.shortText} title={latestRun.executor}>
      {t('boardExecutor', { executor: latestRun.executor })}
    </span>}
    <span>{t('boardCounts', { criteria: criteria.length, evidence: evidenceCount, artifacts: artifacts.length })}</span>
    {latestRun !== undefined && <span>
      {t(`runStatus.${latestRun.status}`)}{durationSeconds === undefined ? '' : ` · ${t('boardDuration', { seconds: durationSeconds })}`}
    </span>}
    {missing && <span className={css.shortText} title={missing}>{missing}</span>}
    {task.updatedAt !== undefined && <time dateTime={new Date(task.updatedAt).toISOString()}>
      {t('boardUpdated', { time: new Date(task.updatedAt).toLocaleString() })}
    </time>}
  </button>
}

/**
 * Show the board from the canvas's current graph response.
 * @param props - Project, derived cards, navigation and local report actions.
 * @returns The board with task and artifact dialogs.
 */
export function ProjectBoard({ project, model, attentionCount, goal, loading, feedback, onBack, openRecord,
  readArtifact, reviewArtifact, t }: {
    readArtifact?: ReadArtifact | undefined
    reviewArtifact?: ReviewArtifact | undefined
    project: WorkspaceView
    model: Board
    attentionCount: number
    goal?: string
    loading: boolean
    feedback?: ReactNode
    onBack: () => void
    openRecord: (position: number, seq?: number) => void
  } & PropsLocale<'projectGraph'>) {
  const id = useId()
  const [selected, setSelected] = useState<BoardCard['task']['id']>()
  const [library, setLibrary] = useState(false)
  const card = selected === undefined ? undefined : model.byTask.get(selected)
  const next = model.columns.ready[0]
  return <main data-project-overview="" className={css.board} aria-label={t('board')}>
    <ProjectToolbar leading={<>
      <Button variant="outline" className={toolbar.button} onClick={onBack}>{t('back')}</Button>
      <h1 className={toolbar.title}>{t('board')}</h1>
      <span className={toolbar.context}>{project.title}</span>
    </>}
    trailing={<Button variant="outline" className={toolbar.button} onClick={() => { setLibrary(true) }}>
      {t('boardFiles', { count: model.artifactCount })}
    </Button>} />
    <div className={css.body}>
      <header className={css.heading}>
        {goal !== undefined && <p>{goal}</p>}
        <div className={css.progress}>
          <span>{t('boardProgress', { done: model.done, total: model.total })}</span>
          <progress value={model.done} max={Math.max(1, model.total)} aria-label={t('boardProgress', { done: model.done, total: model.total })} />
          <span>{t('boardPending', { count: attentionCount })}</span>
        </div>
      </header>
      {feedback}
      {loading && <p role="status">{t('boardLoading')}</p>}
      {!loading && !feedback && model.total === 0 && <p className={css.empty}>{t('boardEmpty')}</p>}
      {model.total > 0 && <>
        <div className={css.columns}>
          {boardColumns.map(column => <section role="region" key={column} aria-labelledby={`${id}-${column}`} className={css.lane}>
            <header><h2 id={`${id}-${column}`}>{t(`boardColumn.${column}`)}</h2><span>{model.columns[column].length}</span></header>
            <div className={css.cards}>
              {model.columns[column].map(row => <Card key={row.task.id} row={row} onOpen={() => { setSelected(row.task.id) }} t={t} />)}
            </div>
          </section>)}
        </div>
        {next !== undefined && <p className={css.next}>{t('boardNext')} · {next.task.title}</p>}
      </>}
      <p className={css.readOnly}>{t('boardReadOnly')}</p>
    </div>
    <ProjectTaskDetails card={card} byTask={model.byTask} feedback={feedback} openRecord={openRecord}
      readArtifact={readArtifact} reviewArtifact={reviewArtifact} t={t}
      onClose={() => { setSelected(undefined) }} />
    <TaskDetailDialog title={library ? t('boardLibrary') : undefined} closeLabel={t('boardClose')} onClose={() => { setLibrary(false) }}>
      {library && <>
        {feedback}
        {!feedback && model.files.length === 0 && <p>{t('boardLibraryEmpty')}</p>}
        {model.files.map(file => <section key={file.path}>
          <h3>{file.path}</h3>
          <ArtifactList values={file.versions} showPath={false} readArtifact={readArtifact} reviewArtifact={reviewArtifact} t={t} />
        </section>)}
      </>}
    </TaskDetailDialog>
  </main>
}
