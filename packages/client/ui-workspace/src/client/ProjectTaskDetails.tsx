/** Read-only task details and artifact versions shared by project views. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { BoardCard, buildProjectBoard } from './project-board.ts'
import { formatRunReason } from './project-graph-locales.ts'
import css from './ProjectBoard.module.css'

type Translate = PropsLocale<'projectGraph'>['t']

/**
 * Display versions with their identifying metadata.
 * @param props - Artifact versions, whether to repeat the path, and labels.
 * @returns The artifact metadata or the localized empty message.
 */
export function ArtifactList({ values, showPath = true, t }: { values: BoardCard['artifacts']; showPath?: boolean; t: Translate }) {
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

function Entries({ heading, rows, empty }: { heading: string; rows: readonly string[]; empty: string }) {
  return <section><h3>{heading}</h3>
    {rows.length ? <ul>{rows.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p>{empty}</p>}
  </section>
}

/**
 * Inspect the current task and follow its available conversation evidence.
 * @param props - Selected card, task labels, and navigation and dismissal callbacks.
 * @returns The task dialog, with focus restored to its opener on close.
 */
export function ProjectTaskDetails({ card, byTask, openRecord, recordLabel, onClose, t }: {
  card: BoardCard | undefined
  byTask: ReturnType<typeof buildProjectBoard>['byTask']
  openRecord: (position: number, seq?: number) => void
  recordLabel?: string
  onClose: () => void
} & PropsLocale<'projectGraph'>) {
  const noRecords = t('boardNone')
  const dependencies = card?.task.blockedBy?.map(key => byTask.get(key)?.task.title ?? key) ?? []
  const evidence = card?.task.evidenceItems ?? (card?.task.evidence === undefined ? [] : [card.task.evidence])
  return <Modal open={card !== undefined} title={card?.task.title ?? ''} closeLabel={t('boardClose')} onClose={onClose}
    className={css.taskDialog ?? ''} contentClassName={css.taskDialogContent ?? ''}>
    {card !== undefined && <div className={css.details}>
      <p className={css.state} data-task-state={card.task.status}>{t(`taskStatus.${card.task.status}`)}</p>
      <Entries heading={t('boardChecks')} rows={card.criteria} empty={noRecords} />
      <Entries heading={t('boardDependencies')} rows={dependencies} empty={noRecords} />
      {card.task.missing !== undefined && <Entries heading={t('boardMissing')} rows={card.task.missing} empty={noRecords} />}
      <section><h3>{t('boardRuns')}</h3>{card.runs.length === 0 ? <p>{noRecords}</p> :
        <ul className={css.detailList}>{card.runs.map(run => <li key={run.id}>
          <span>{t(`runStatus.${run.status}`)}</span>
          {run.reason !== undefined && <span>{formatRunReason(run.reason, t)}</span>}
          {run.executor !== undefined && <span>{t('boardExecutor', { executor: run.executor })}</span>}
          {run.startedAt !== undefined && <span>{t('boardRunStart', { time: new Date(run.startedAt).toLocaleString() })}</span>}
          {run.endedAt !== undefined && <span>{t('boardRunEnd', { time: new Date(run.endedAt).toLocaleString() })}</span>}
        </li>)}</ul>}
      </section>
      <section><h3>{t('boardEvidence')}</h3>{evidence.length === 0 ? <p>{noRecords}</p> :
        <ul className={css.detailList}>{evidence.map(entry => <li key={entry.seq}>
          <span>{entry.tool}</span><Button size="sm" variant="outline" onClick={() => { openRecord(card.position, entry.seq) }}>
            {recordLabel === undefined ? t('event', { seq: entry.seq }) : `${recordLabel} · ${t('event', { seq: entry.seq })}`}
          </Button>
        </li>)}</ul>}
      </section>
      <section><h3>{t('boardTaskFiles')}</h3><ArtifactList values={card.artifacts} t={t} /></section>
      {recordLabel === undefined && <Button variant="outline" onClick={() => { openRecord(card.position) }}>{t('boardSource')}</Button>}
    </div>}
  </Modal>
}
