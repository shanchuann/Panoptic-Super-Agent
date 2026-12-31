/** Explicit, owner-only controls over current facts, separate from imported historical excerpts. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProjectMemoryEdit, ProjectMemoryRead } from '@deepseek-ai/dsh-api-session-controller/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ProjectDataActions } from './project-data.ts'
import css from './ProjectMemoryPanel.module.css'

type Props = PropsLocale<'projectGraph'> & {
  workspaceId: WorkspaceId
  name: string
  actions: ProjectDataActions
  editable: boolean
  back: () => void
}

type Page = Extract<ProjectMemoryRead, { kind: 'memory' }>
type Edit = { action: 'pin' | 'unpin' | 'forget'; id: Page['items'][number]['id'] } | { action: 'pause' | 'resume' }

const issues = {
  busy: 'dataPending', changed: 'dataChanged', denied: 'dataDenied', disabled: 'memoryDisabled',
  unavailable: 'dataUnavailable', unknown: 'memoryUnknown', file: 'memoryShadowFile',
} as const

function ShadowDetails({ report, t, download }: PropsLocale<'projectGraph'> & {
  report: NonNullable<Page['shadow']>
  download: () => void
}) {
  return <details className={css.shadow}>
    <summary>{t('memoryShadowDays', { days: report.observedDays, count: report.observations })}</summary>
    <div className={css.shadowBody}>
      <div className={css.reportActions}>
        <p>{t('memoryShadowZone', { zone: report.timeZone })}</p>
        <Button variant="outline" onClick={download}>{t('memoryShadowDownload')}</Button>
      </div>
      <table>
        <caption>{t('memoryShadowHistory')}</caption>
        <thead><tr>
          <th scope="col">{t('memoryShadowDate')}</th><th scope="col">{t('memoryShadowRequests')}</th>
          <th scope="col">{t('memoryShadowMatches')}</th><th scope="col">{t('memoryShadowBytes')}</th>
        </tr></thead>
        <tbody>{report.days.map(day => <tr key={day.date}>
          <th scope="row"><time dateTime={day.date}>{day.date.slice(5)}</time></th>
          <td>{day.observations}</td><td>{day.withCandidates}</td><td>{day.bytes}</td>
        </tr>)}</tbody>
      </table>
      {report.compared > 0 ? <>
        <p>{t('memoryShadowCompared', { count: report.compared })}</p>
        <table>
          <caption>{t('memoryShadowCompare')}</caption>
          <thead><tr>
            <th scope="col">{t('memoryShadowThreshold')}</th><th scope="col">{t('memoryShadowMatches')}</th>
            <th scope="col">{t('memoryShadowFacts')}</th><th scope="col">{t('memoryShadowBytes')}</th>
          </tr></thead>
          <tbody>{report.variants.map(row => <tr key={row.threshold}>
            <th scope="row">{row.threshold}{row.threshold === report.current && <small>{t('memoryShadowCurrent')}</small>}</th>
            <td>{row.withCandidates}</td><td>{row.facts}</td><td>{row.bytes}</td>
          </tr>)}</tbody>
        </table>
        <p>{t('memoryShadowInfo')}</p>
      </> : <p>{t('memoryShadowMissing')}</p>}
    </div>
  </details>
}

/**
 * Read only while the owner is viewing this project. All edits require a fresh displayed revision.
 * @param props - Selected project, host actions and modal navigation.
 * @returns A bounded memory page with explicit removal confirmation and read-only recovery.
 */
export function ProjectMemoryPanel({ t, workspaceId, name, actions, editable, back }: Props) {
  const active = useRef<AbortController | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  const confirmation = useRef<HTMLParagraphElement>(null)
  const [page, setPage] = useState<Page>()
  const [pending, setPending] = useState<Page['items'][number]>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [issue, setIssue] = useState<keyof typeof issues>()

  const load = useCallback(async (start: number, edit?: ProjectMemoryEdit, download = false) => {
    if (active.current || (edit && !editable)) return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setBusy(true)
    setIssue(undefined)
    setPending(undefined)
    setSaved(false)
    setPage(undefined)
    heading.current?.focus()
    let unconfirmed = edit !== undefined
    try {
      if (edit) {
        const result = await actions.changeMemory(edit, signal)
        signal.throwIfAborted()
        if (result.kind !== 'updated') {
          setIssue(result.kind)
          return
        }
        unconfirmed = false
        setSaved(true)
      }
      const result = await actions.memory(workspaceId, start, signal)
      signal.throwIfAborted()
      if (result.kind !== 'memory') {
        setIssue(result.kind)
        return
      }
      setPage(result)
      if (download) {
        if (!result.shadow || result.paused || result.inject) {
          setIssue('changed')
          return
        }
        try {
          const latest = result.shadow.days.at(-1)
          if (!latest) {
            setIssue('file')
            return
          }
          const link = document.createElement('a')
          link.download = 'pcs-memory-shadow-' + latest.date + '.json'
          link.href = URL.createObjectURL(new Blob([JSON.stringify(result.shadow, null, 2) + '\n'], { type: 'application/json' }))
          try {
            link.click()
          } finally {
            URL.revokeObjectURL(link.href)
          }
        } catch (_error) {
          setIssue('file')
        }
      }
    } catch (_error) {
      // Do not repeat a mutation after a transport failure or print excerpts in an error.
      if (!signal.aborted) setIssue(unconfirmed ? 'unknown' : 'unavailable')
    } finally {
      if (active.current === controller) {
        active.current = undefined
        setBusy(false)
      }
    }
  }, [workspaceId, actions, editable])

  useEffect(() => {
    void load(0)
    return () => {
      active.current?.abort()
      active.current = undefined
    }
  }, [load])

  useEffect(() => {
    if (pending) confirmation.current?.focus()
  }, [pending])

  const change = (edit: Edit) => {
    if (!page || busy || !editable) return
    const start = edit.action === 'forget' && page.items.length === 1 ? page.previous ?? 0 : page.start
    const next = edit.action === 'resume' || edit.action === 'pause' ? 0 : start
    void load(next, { ...edit, revision: page.revision, workspaceId, start: page.start })
  }

  return <section className={css.panel}>
    <div className={css.actions}>
      <Button variant="outline" disabled={busy} onClick={back}>{t('memoryBack')}</Button>
      <Button variant="outline" disabled={busy} onClick={() => { void load(0) }}>{t('memoryRefresh')}</Button>
    </div>
    <h3 ref={heading} tabIndex={-1}>{t('memoryTitle', { name })}</h3>
    {busy && <p role="status">{t('dataBusy')}</p>}
    {saved && <p role="status">{t('memoryUpdated')}</p>}
    {issue && <p role="alert">{t(issues[issue])}</p>}
    {page && <>
      <p>{t(page.paused ? 'memoryPaused' : page.inject ? 'memoryInjected' : page.shadow ? 'memoryShadow' : 'memoryManual')}</p>
      {page.shadow && !page.paused && !page.inject &&
        <ShadowDetails report={page.shadow} t={t} download={() => { void load(page.start, undefined, true) }} />}
      {!editable && <p role="status">{t('memoryReadOnly')}</p>}
      {editable && !pending && <div className={css.actions}>
        <Button variant="outline" onClick={() => { change({ action: page.paused ? 'resume' : 'pause' }) }}>
          {t(page.paused ? 'memoryResume' : 'memoryPause')}
        </Button>
      </div>}
      {!page.paused && page.total === 0 && <p>{t('memoryEmpty')}</p>}
      {page.total > 0 && <p>{t('memoryCount', { start: page.start + 1, end: page.start + page.items.length, count: page.total })}</p>}
      {page.items.map(item => <article className={css.entry} key={item.id}>
        {item.hidden ? <p>{t('memoryHidden', { time: new Date(item.at).toLocaleString() })}</p> : <>
          <strong>{item.pinned && t('memoryPinned')}{item.summary}</strong>
          <details>
            <summary>{t('memorySource')}</summary>
            <blockquote>{item.quote}</blockquote>
            <p>{t('dataReference', { session: item.sessionId, seq: item.seq })}</p>
          </details>
        </>}
        {editable && pending?.id === item.id && <>
          <p role="alert" ref={confirmation} tabIndex={-1}>{t('memoryForgetNote')}</p>
          <div className={css.actions}>
            <Button variant="outline" onClick={() => { setPending(undefined); heading.current?.focus() }}>{t('accountCancel')}</Button>
            <Button variant="primary" onClick={() => { change({ action: 'forget', id: item.id }) }}>{t('memoryConfirm')}</Button>
          </div>
        </>}
        {editable && !pending && <div className={css.actions}>
          {!item.hidden && <Button variant="outline" onClick={() => { change({ action: item.pinned ? 'unpin' : 'pin', id: item.id }) }}>
            {t(item.pinned ? 'memoryUnpin' : 'memoryPin')}
          </Button>}
          <Button variant="outline" onClick={() => { setPending(item) }}>{t('memoryForget')}</Button>
        </div>}
      </article>)}
      {!pending && (page.previous !== undefined || page.next !== undefined) && <div className={css.actions}>
        {page.previous !== undefined && <Button variant="outline" onClick={() => { void load(page.previous ?? 0) }}>
          {t('memoryPrevious')}
        </Button>}
        {page.next !== undefined && <Button variant="outline" onClick={() => { void load(page.next ?? 0) }}>
          {t('memoryNext')}
        </Button>}
      </div>}
    </>}
  </section>
}
