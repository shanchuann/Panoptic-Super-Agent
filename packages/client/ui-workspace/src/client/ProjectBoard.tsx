/** Read-only project task board and artifact library. */
import { useId, useState, type ReactNode } from 'react'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, IconListPenOutlineRegular, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { boardColumns, type BoardCard, type buildProjectBoard } from './project-board.ts'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import type { ProjectView } from './stores.ts'
import css from './ProjectBoard.module.css'
import toolbar from './ProjectToolbar.module.css'

type Translate = PropsLocale<'projectGraph'>['t']
type Board = ReturnType<typeof buildProjectBoard>
type Artifacts = BoardCard['artifacts']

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

function ArtifactList({ values, showPath = true, t }: { values: Artifacts; showPath?: boolean; t: Translate }) {
  if (values.length === 0) return <p>{t('boardLibraryEmpty')}</p>
  return <ul className={css.detailList}>
    {values.map(artifact => <li key={artifact.id}>
      {showPath && <strong>{artifact.path}</strong>}
      <span>{t('boardVersion', { version: artifact.version })} · {t(`artifactStatus.${artifact.status}`)}</span>
      <code title={artifact.sha256}>{artifact.sha256.slice(0, 12)}</code>
      {artifact.bytes !== undefined && <span>{t('boardBytes', { bytes: artifact.bytes })}</span>}
    </li>)}
  </ul>
}

function Card({ row, onOpen, t }: { row: BoardCard; onOpen: () => void; t: Translate }) {
  const { task, criteria, artifacts, evidenceCount, latestRun, durationSeconds } = row
  return <button type="button" className={css.card} data-project-task={task.id} data-task-state={task.status} onClick={onOpen}>
    <strong className={css.cardTitle}>{task.title}</strong>
    <span className={css.state}>{t(`taskStatus.${task.status}`)}</span>
    {task.role !== undefined && <span>{t('boardRole', { role: task.role })}</span>}
    {latestRun?.executor !== undefined && <span className={css.shortText} title={latestRun.executor}>
      {t('boardExecutor', { executor: latestRun.executor })}
    </span>}
    <span>{t('boardCounts', { criteria: criteria.length, evidence: evidenceCount, artifacts: artifacts.length })}</span>
    {latestRun !== undefined && <span>
      {t(`runStatus.${latestRun.status}`)}{durationSeconds === undefined ? '' : ` · ${t('boardDuration', { seconds: durationSeconds })}`}
    </span>}
    {task.missing !== undefined && task.missing.length > 0 && <span className={css.shortText} title={task.missing.join(' · ')}>
      {task.missing.join(' · ')}
    </span>}
    {task.updatedAt !== undefined && <time dateTime={new Date(task.updatedAt).toISOString()}>
      {t('boardUpdated', { time: new Date(task.updatedAt).toLocaleString() })}
    </time>}
  </button>
}

function Entries({ heading, rows, empty }: { heading: string; rows: readonly string[]; empty: string }) {
  return <section><h3>{heading}</h3>
    {rows.length ? <ul>{rows.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p>{empty}</p>}
  </section>
}

/**
 * Show the board from the canvas's current graph response.
 * @param props - Project, derived cards and read-only navigation.
 * @returns The board and its two read-only dialogs.
 */
export function ProjectBoard({ project, model, attentionCount, goal, loading, feedback, onBack, openRecord, t }: {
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
  const noRecords = t('boardNone')
  const dependencies = card?.task.blockedBy?.map(key => model.byTask.get(key)?.task.title ?? key) ?? []
  const evidence = card?.task.evidenceItems ?? (card?.task.evidence === undefined ? [] : [card.task.evidence])
  return <main className={css.board} aria-label={t('board')}>
    <ProjectToolbar leading={<Button variant="outline" className={toolbar.button} onClick={onBack}>{t('back')}</Button>}
      trailing={<Button variant="outline" className={toolbar.button} onClick={() => { setLibrary(true) }}>
        {t('boardFiles', { count: model.artifactCount })}
      </Button>} />
    <div className={css.body}>
      <header className={css.heading}>
        <div><h1>{project.title}</h1>{goal !== undefined && <p>{goal}</p>}</div>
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
    <Modal open={card !== undefined} title={card?.task.title ?? ''} closeLabel={t('boardClose')} onClose={() => { setSelected(undefined) }}>
      {card !== undefined && <div className={css.details}>
        <p className={css.state} data-task-state={card.task.status}>{t(`taskStatus.${card.task.status}`)}</p>
        <Entries heading={t('boardChecks')} rows={card.criteria} empty={noRecords} />
        <Entries heading={t('boardDependencies')} rows={dependencies} empty={noRecords} />
        {card.task.missing !== undefined && <Entries heading={t('boardMissing')} rows={card.task.missing} empty={noRecords} />}
        <section><h3>{t('boardRuns')}</h3>{card.runs.length === 0 ? <p>{noRecords}</p> :
          <ul className={css.detailList}>{card.runs.map(run => <li key={run.id}>
            <span>{t(`runStatus.${run.status}`)}</span>
            {run.executor !== undefined && <span>{t('boardExecutor', { executor: run.executor })}</span>}
            {run.startedAt !== undefined && <span>{t('boardRunStart', { time: new Date(run.startedAt).toLocaleString() })}</span>}
            {run.endedAt !== undefined && <span>{t('boardRunEnd', { time: new Date(run.endedAt).toLocaleString() })}</span>}
          </li>)}</ul>}
        </section>
        <section><h3>{t('boardEvidence')}</h3>{evidence.length === 0 ? <p>{noRecords}</p> :
          <ul className={css.detailList}>{evidence.map(entry => <li key={entry.seq}>
            <span>{entry.tool}</span><Button size="sm" variant="outline" onClick={() => { openRecord(card.position, entry.seq) }}>
              {t('event', { seq: entry.seq })}
            </Button>
          </li>)}</ul>}
        </section>
        <section><h3>{t('boardTaskFiles')}</h3><ArtifactList values={card.artifacts} t={t} /></section>
        <Button variant="outline" onClick={() => { openRecord(card.position) }}>{t('boardSource')}</Button>
      </div>}
    </Modal>
    <Modal open={library} title={t('boardLibrary')} closeLabel={t('boardClose')} onClose={() => { setLibrary(false) }}>
      <div className={css.details}>
        {model.files.length === 0 && feedback ? feedback : model.files.length === 0 && <p>{t('boardLibraryEmpty')}</p>}
        {model.files.map(file => <section key={file.path}>
          <h3>{file.path}</h3>
          <ArtifactList values={file.versions} showPath={false} t={t} />
        </section>)}
      </div>
    </Modal>
  </main>
}
