/** Read-only task details and artifact versions shared by project views. */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { BouncyAccordion, Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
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

function ReviewRounds({ reviews, t }: { reviews: BoardCard['reviews']; t: Translate }) {
  const latest = reviews[0]
  if (!latest) return null
  return <section className={css.reviewRounds}>
    <h3>{t('boardCodeReview')}</h3>
    <BouncyAccordion layoutMotion={false} key={latest.id} defaultValue={latest.id} classNames={{
      item: css.round ?? '', title: css.roundTitle ?? '', trigger: css.roundTrigger ?? '',
      content: css.roundContent ?? '', description: css.roundBody ?? '',
    }} items={reviews.map(review => ({
      id: review.id,
      title: <span className={css.roundHeading}>
        <span>{t('codeReviewRound', { round: review.round })}</span>
        <span className={css.state} data-review-verdict={review.stale ? 'uncertain' : review.verdict}>
          {review.stale ? t('codeReviewStale') : t(`codeReviewVerdict.${review.verdict}`)}
        </span>
      </span>,
      description: <>
        <p>{t('codeReviewLevel')} · {t('codeReviewFiles', { count: review.files.length })} · {t('codeReviewReviewers', {
          reviewers: review.reviewerCount, verifiers: review.verifierCount,
        })}</p>
        <p>{t('codeReviewDuration', { time: (review.elapsedMs / 1000).toFixed(1), count: review.rejectedCount ?? 0 })}</p>
        <p>{t('codeReviewUsage', { calls: review.usage.calls, input: review.usage.inputTokens,
          output: review.usage.outputTokens, cached: review.usage.cachedTokens ?? 0 })}</p>
        {review.findings.length === 0 && <p>{t('codeReviewNoFindings')}</p>}
        {review.findings.map(finding => <article key={finding.id} className={css.finding}>
          <strong>{finding.title}</strong>
          <code>{finding.file}{finding.line === null ? '' : `:${finding.line}`}</code>
          <p>{t('codeReviewFindingMeta', { severity: t(`reviewSeverity.${finding.severity}`),
            verification: t(`reviewVerification.${finding.verification}`), origin: t(`reviewOrigin.${finding.origin}`) })}</p>
          <p>{t(`reviewConfidence.${finding.confidence}`)} · {t(`reviewStatus.${finding.status}`)}</p>
          <dl>
            <dt>{t('codeReviewEvidence')}</dt><dd>{finding.evidence}</dd>
            <dt>{t('codeReviewImpact')}</dt><dd>{finding.impact}</dd>
            <dt>{t('codeReviewSuggestion')}</dt><dd>{finding.suggestion}</dd>
          </dl>
        </article>)}
        {review.resolution && <p>{t('codeReviewDecision')} · {review.resolution}</p>}
        <details>
          <summary>{t('codeReviewDetails')}</summary>
          <dl>
            <dt>{t('codeReviewScope')}</dt><dd>{(review.inspected ?? review.files).join(', ') || t('boardNone')}</dd>
            <dt>{t('codeReviewCommit')}</dt><dd><code>{review.baseCommit}</code></dd>
            <dt>{t('codeReviewHash')}</dt><dd><code>{review.diffHash}</code></dd>
            {review.rulesVersion && <><dt>{t('codeReviewRules')}</dt><dd><code>{review.rulesVersion}</code></dd></>}
          </dl>
        </details>
      </>,
    }))} />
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
      <ReviewRounds reviews={card.reviews} t={t} />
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
