/** Settings overview of token usage recorded by the connected PCS host. */
import { useEffect, useEffectEvent } from 'react'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import { WalletCard } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import { AccountBalances } from './AccountBalances.tsx'
import css from './SettingsOverview.module.css'

type Props = PropsRuntime<'settings.section'> & PropsLocale<'projectGraph'> & {
  refreshProjections: ISessions['refreshProjections']
}

/**
 * @param props - authorized host session catalog and its projection reader.
 * @returns overview with recorded usage and account balances.
 */
export function SettingsOverview({ t, useSessions, refreshProjections }: Props) {
  const { ids, phase, projectionsBySession } = useSessions(value => value)
  const readProjections = useEffectEvent(async (signal: AbortSignal) => {
    const pending = ids.filter((id) => {
      const state = projectionsBySession[id]?.state
      return state !== 'ready' && state !== 'migration-required'
    })
    while (!signal.aborted && pending.length > 0) {
      await Promise.allSettled(pending.splice(0, 6).map(refreshProjections))
    }
  })
  const catalog = phase === 'ready' ? ids.join('\n') : undefined
  useEffect(() => {
    if (catalog === undefined) return
    const request = new AbortController()
    void readProjections(request.signal)
    return () => request.abort()
  }, [catalog])

  let input = 0
  let output = 0
  let cached = 0
  let available = 0
  let pending = phase !== 'ready'
  for (const id of ids) {
    const projection = projectionsBySession[id]
    const usage = projection?.values.tokenUsage
    if (projection === undefined || projection.state === 'idle' || projection.state === 'loading') pending = true
    if (usage === undefined) continue
    available++
    input += usage.uncachedInputTokens
    output += usage.outputTokens
    cached += usage.cacheReadTokens + usage.cacheWriteTokens
  }
  const total = input + output + cached
  const number = new Intl.NumberFormat()
  return <div className={css.overview}>
    <h2>{t('settingsHome')}</h2>
    <WalletCard className={css.usageCard ?? ''} label={t('usageTokens')} value={total > 0 ? number.format(total) : '—'}
      showValue={t('usageShow')} hideValue={t('usageHide')}>
      {total > 0 && <dl className={css.usageDetails}>
        <div><dt>{t('usageInput')}</dt><dd>{number.format(input)}</dd></div>
        <div><dt>{t('usageCache')}</dt><dd>{number.format(cached)}</dd></div>
        <div><dt>{t('usageOutput')}</dt><dd>{number.format(output)}</dd></div>
      </dl>}
      <p className={css.secondary} role="status">{t(pending ? 'usageLoading'
        : total === 0 ? 'usageEmpty' : available !== ids.length ? 'usagePartial' : 'usageRecorded')}</p>
    </WalletCard>
    <AccountBalances t={t} />
  </div>
}
