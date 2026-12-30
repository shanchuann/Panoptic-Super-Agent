/** Project transport history from committed Host counters, opened explicitly by the owner. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProjectUsageRead } from '@deepseek-ai/dsh-api-session-controller/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProjectDataActions } from './project-data.ts'
import css from './ProjectDataDialog.module.css'

type Props = PropsLocale<'projectGraph'> & {
  name: string
  workspaceId: WorkspaceId
  actions: ProjectDataActions
  back: () => void
}

/**
 * Display only committed requests. Selecting a route and receiving a response are separate records.
 * @param props - Current local project, language and modal navigation.
 * @returns Token counters and a page of request outcomes, including missing usage.
 */
export function ProjectUsagePanel({ t, name, workspaceId, actions, back }: Props) {
  const [view, setView] = useState<ProjectUsageRead>()
  const active = useRef<AbortController | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  const load = useCallback(async (before?: number) => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setView(undefined)
    heading.current?.focus()
    try {
      const result = await actions.usage(workspaceId, before, controller.signal)
      if (!controller.signal.aborted) setView(result)
    } catch (_error) {
      // No transport errors or event data should enter failure messages.
      if (!controller.signal.aborted) setView({ kind: 'unavailable' })
    }
  }, [workspaceId, actions])
  useEffect(() => {
    void load()
    return () => { active.current?.abort() }
  }, [load])

  return <section className={css.group}>
    <div className={css.actions}>
      <Button variant="outline" onClick={back}>{t('memoryBack')}</Button>
      <Button variant="outline" disabled={!view} onClick={() => { void load() }}>{t('usageLatest')}</Button>
    </div>
    <h3 ref={heading} tabIndex={-1}>{t('usageProject', { name })}</h3>
    {!view ? <p role="status">{t('dataBusy')}</p> : view.kind !== 'usage'
      ? <p role="alert">{t(view.kind === 'denied' ? 'dataDenied' : 'usageUnavailable')}</p>
      : <>
        <p>{t('usageCount', { requests: view.requests, missing: view.unmetered })}</p>
        {view.requests > view.unmetered && <p>
          {t('usageTotals', { input: view.inputTokens, output: view.outputTokens, cache: view.cacheTokens })}
        </p>}
        <p>{t('usageNote')}</p>
        {view.events.length === 0 && <p>{t('projectUsageEmpty')}</p>}
        {view.events.map((event, index) => <article key={index} className={css.review}>
          <strong>{t(`usageRole.${event.role}`)} · {event.provider ?? t('usageHidden')} · {event.model ?? t('usageHidden')}</strong>
          <p>{new Date(event.at).toLocaleString()}</p>
          <p>{t('usagePosition', { turn: event.turn, step: event.step, attempt: event.attempt })}</p>
          {event.kind === 'fallback'
            ? <p>{t('usageRoute', { model: event.nextModel ?? t('usageHidden'), cause: t(`usageCause.${event.cause}`) })}</p>
            : <>
              <p>{t(`usageResult.${event.outcome}`)} · {t('usageElapsed', { ms: event.elapsedMs })}</p>
              {event.usage ? <p>{t('usageTotals', {
                input: event.usage.inputTokens, output: event.usage.outputTokens,
                cache: (event.usage.cacheReadTokens ?? 0) + (event.usage.cacheWriteTokens ?? 0),
              })}</p> : <p>{t('usageMissing')}</p>}
            </>}
        </article>)}
        {view.next !== undefined && <div className={css.actions}>
          <Button variant="outline" onClick={() => { void load(view.next) }}>{t('usageOlder')}</Button>
        </div>}
      </>}
  </section>
}
