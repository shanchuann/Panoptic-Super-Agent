/** Read-only historical references. Never turn imported text into live links or project commands. */

import { useState, type ReactNode } from 'react'
import type { ProjectHistoryView } from '@deepseek-ai/dsh-api-session-controller/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

type Localized = PropsLocale<'projectGraph'>
const pageSize = 20

function Records<T>({ t, title, items, render }: Localized & {
  title: string
  items: readonly T[]
  render: (item: T) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(pageSize)
  if (!items.length) return null
  return <details onToggle={(event) => { setOpen(event.currentTarget.open) }}>
    <summary>{title} · {items.length}</summary>
    {open && <ol>
      {items.slice(0, limit).map((item, index) => <li key={index}>{render(item)}</li>)}
    </ol>}
    {open && limit < items.length && <Button variant="outline" onClick={() => { setLimit(limit + pageSize) }}>
      {t('historyMore')}
    </Button>}
  </details>
}

/**
 * Present an imported project's evidence and original identifiers without resolving local resources.
 * @param props - Validated, isolated history and the project dictionary.
 * @returns Expandable lists of original records.
 */
export function ProjectHistoryRecords({ t, file }: Localized & { file: ProjectHistoryView }) {
  const source = (seq: number) => <p>{t('dataReference', { session: file.sourceSession, seq })}</p>
  return <>
    <Records t={t} title={t('historyPlans')} items={file.plans} render={plan => <>
      <strong>{t('historyRevision', { revision: plan.revision })} · {plan.goal}</strong>
      {plan.constraints.map((item, index) => <p key={index}>{item}</p>)}
      <ol>{plan.steps.map((step, index) => <li key={index}>{step.title}<p>{step.acceptance}</p></li>)}</ol>
      {source(plan.fromSeq)}
    </>} />
    <Records t={t} title={t('historyDecisions')} items={file.decisions} render={item => <>
      <strong>{item.key}</strong>
      <p>{item.value ?? t('historyRevoked')}</p>
      {source(item.seq)}
    </>} />
    <Records t={t} title={t('historyTasks')} items={file.tasks} render={task => <>
      <strong>{task.title} · {t(`taskStatus.${task.status}`)}</strong>
      <p>{t('historyTask', { id: task.id })}</p>
      {task.acceptance.map((item, index) => <p key={index}>{item}</p>)}
      {task.runId && <p>{t('historyRun', { id: task.runId })}</p>}
      {task.evidence.map((ref, index) => <div key={index}>
        <p>{ref.tool} · {t('dataReference', { session: ref.sessionId, seq: ref.seq })}</p>
        <code>{ref.sha256}</code>
      </div>)}
    </>} />
    <Records t={t} title={t('historyRuns')} items={file.runs} render={run => <>
      <strong>{t(`runStatus.${run.status}`)} · {new Date(run.startedAt).toLocaleString()}</strong>
      <p>{t('historyRun', { id: run.id })}</p>
      <p>{t('historyTask', { id: run.taskId })}</p>
      <p>{t('boardExecutor', { executor: run.executor })}</p>
    </>} />
    <Records t={t} title={t('historyReviews')} items={file.reviews} render={review => <>
      <strong>{t('historyRound', { round: review.round })} · {t(`historyVerdict.${review.verdict}`)}</strong>
      <p>{t('historyTask', { id: review.taskId })}</p>
      <code>{review.diffHash}</code>
      {review.findings.map((finding, index) => <div key={index}>
        <strong>{finding.file} · {finding.title}</strong>
        <p>{finding.evidence}</p>
        <p>{finding.suggestion}</p>
      </div>)}
    </>} />
    <Records t={t} title={t('historyAudit')} items={file.audit} render={entry => <>
      <strong>{entry.action} · {entry.actor}</strong>
      <p>{new Date(entry.at).toLocaleString()}</p>
      <code>{entry.target}</code>
    </>} />
    <Records t={t} title={t('dataMemory')} items={file.memories} render={item => <>
      <strong>{item.pinned && t('memoryPinned')}{item.summary}</strong>
      <blockquote>{item.quote}</blockquote>
      <p>{t('dataReference', { session: item.sessionId, seq: item.seq })}</p>
    </>} />
  </>
}
