/** Read-only task details and artifact versions shared by project views. */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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
 * @returns The task dialog, with a keyboard scroll stop when the body overflows and focus restored on close.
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
  return <TaskDetailDialog title={card?.task.title} closeLabel={t('boardClose')} onClose={onClose}>
    {card !== undefined && <>
      <p className={css.state} data-task-state={card.task.status}>{t(`taskStatus.${card.task.status}`)}</p>
      {card.task.routing && <details>
        <summary>{t('routerDetails')}</summary>
        <p>{card.task.routing.reason}</p>
        <p>{t('routerMetrics', { steps: card.latestRun?.steps ?? card.task.routing.checks.length,
          seconds: card.durationSeconds ?? card.task.routing.elapsedMs / 1000 })}</p>
        <ul className={css.detailList}>{card.task.routing.checks.map((item, i) => <li key={i}>{item}</li>)}</ul>
        {card.task.routing.worker && <>
          <p>{card.task.routing.worker.role} · {card.task.routing.worker.source
            ? t('routerReadSource', { path: card.task.routing.worker.source.path }) : t('routerReadOnly')}</p>
          <p>{card.task.routing.worker.output}</p>
        </>}
      </details>}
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
      {card.task.review && <section>
        <h3>{t('boardCodeReview')}</h3>
        <p className={css.state} data-review-verdict={card.task.review.verdict}>{t(`codeReviewVerdict.${card.task.review.verdict}`)}</p>
        <ul className={css.detailList}>
          <li>{t('codeReviewRound', { round: card.task.review.round })} · {t('codeReviewLevel', { level: card.task.review.reviewLevel })}</li>
          <li>{t('codeReviewFiles', { count: card.task.review.files.length })} · {t('codeReviewReviewers', { reviewers: card.task.review.reviewerCount, verifiers: card.task.review.verifierCount })}</li>
          <li>{t('codeReviewUsage', { calls: card.task.review.usage.calls, input: card.task.review.usage.inputTokens, output: card.task.review.usage.outputTokens })}</li>
          <li><code title={card.task.review.diffHash}>{card.task.review.diffHash.slice(0, 16)}</code></li>
        </ul>
        {card.task.review.findings.length === 0 ? <p>{noRecords}</p> : <ul className={css.detailList}>
          {card.task.review.findings.map(finding => <li key={finding.id}>
            <strong>{finding.title}</strong>
            <span>{t('codeReviewFindingMeta', { severity: finding.severity, verification: finding.verification, origin: finding.origin })}</span>
            <span>{finding.file}{finding.line === null ? '' : `:${finding.line}`}</span>
            <span>{finding.evidence}</span>
            <span>{finding.suggestion}</span>
          </li>)}
        </ul>}
      </section>}
      {recordLabel === undefined && <Button variant="outline" onClick={() => { openRecord(card.position) }}>{t('boardSource')}</Button>}
    </>}
  </TaskDetailDialog>
}

/**
 * Keep the title and close control visible while task details scroll.
 * @param props - Optional task title, dismissal, and details content.
 * @returns The bounded task dialog; a missing title closes it.
 */
export function TaskDetailDialog({ title, closeLabel, onClose, children }: {
  title: string | undefined
  closeLabel: string
  onClose: () => void
  children: ReactNode
}) {
  const titleId = useId()
  const scroll = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [overflows, setOverflows] = useState(false)
  const open = title !== undefined
  useLayoutEffect(() => {
    const region = scroll.current
    const content = body.current
    if (!open || region === null || content === null) return
    const measure = (): void => { setOverflows(region.scrollHeight > region.clientHeight) }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(region)
    observer?.observe(content)
    return () => { observer?.disconnect() }
  }, [open])
  return <Modal open={open} title={title ?? ''} titleId={titleId} closeLabel={closeLabel} onClose={onClose}
    className={css.taskDialog ?? ''} contentClassName={css.taskDialogContent ?? ''}>
    <div ref={scroll} className={css.detailsScroll} role="region" aria-labelledby={titleId}
      tabIndex={overflows ? 0 : -1}>
      <div ref={body} className={css.details}>
        {children}
      </div>
    </div>
  </Modal>
}
