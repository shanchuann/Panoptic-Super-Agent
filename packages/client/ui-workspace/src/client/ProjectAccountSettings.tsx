/** Browser-local project balance displayed in Settings. */
import { ProjectSelect } from './ProjectSelect.tsx'
import { useState, type FormEvent } from 'react'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, CardFolder, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './ProjectAccountSettings.module.css'

/** @param props - current project and localized settings labels.
 * @returns the balance editor for the selected project, or the empty state.
 */
export function ProjectAccountSettings({ useWorkspaces, useProjectSelection, t }:
  PropsRuntime<'settings.section'> & PropsLocale<'projectGraph'> & {
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
    useProjectSelection: SnapshotSelectorHook<WorkspaceId | undefined>
  }) {
  const items = useWorkspaces(state => state.items)
  const selected = useProjectSelection(id => id)
  const project = items.find(item => item.workspaceId === selected) ?? items[0]
  return (
    <section className={css.settings} aria-label={t('balance')}>
      <h2>{t('balance')}</h2>
      {project === undefined ? <p>{t('balanceEmpty')}</p> : <AccountCard key={project.workspaceId} project={project} t={t} />}
    </section>
  )
}

const CURRENCIES = ['CNY', 'USD', 'EUR'] as const
type Currency = typeof CURRENCIES[number]
type Balance = { readonly amount: string; readonly currency: Currency }
const EMPTY: Balance = { amount: '', currency: CURRENCIES[0] }
const validAmount = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/u

function currencyOf(value: unknown): Currency {
  return CURRENCIES.find(currency => currency === value) ?? EMPTY.currency
}

function readBalance(key: string): Balance {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (data === null || typeof data !== 'object') return EMPTY
    return {
      amount: 'amount' in data && typeof data.amount === 'string' && validAmount.test(data.amount) ? data.amount : '',
      currency: 'currency' in data ? currencyOf(data.currency) : EMPTY.currency,
    }
  } catch (error) {
    if (error instanceof DOMException || error instanceof SyntaxError) return EMPTY
    throw error
  }
}

function AccountCard({ project, t }: { project: WorkspaceView } & PropsLocale<'projectGraph'>) {
  const key = `pcs.project.balance:${project.workspaceId}`
  const [saved, setSaved] = useState(() => readBalance(key))
  const [draft, setDraft] = useState(saved)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const readableBalance = saved.amount === '' ? '—'
    : new Intl.NumberFormat(undefined, { style: 'currency', currency: saved.currency }).format(Number(saved.amount))
  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!validAmount.test(draft.amount)) return
    try {
      localStorage.setItem(key, JSON.stringify(draft))
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      setFailed(true)
      return
    }
    setSaved(draft)
    setFailed(false)
    setOpen(false)
  }
  return (
    <div>
      <CardFolder title={project.title} ariaLabel={`${t('balance')} ${readableBalance} ${project.title}`}
        open={open} onOpenChange={(next) => { setOpen(next); setDraft(saved); setFailed(false) }}
        className={css.folder ?? ''} card={<span className={css.balanceCard}>
          <span>{t('balance')}</span>
          <strong>{readableBalance}</strong>
          <span>{project.title}</span>
        </span>} />
      {open && <form className={css.balanceForm} onSubmit={save}>
        <label>{t('balanceAmount')}<Input value={draft.amount} inputMode="decimal" maxLength={15}
          aria-invalid={draft.amount !== '' && !validAmount.test(draft.amount)}
          onChange={(event) => { setDraft({ ...draft, amount: event.currentTarget.value }) }} /></label>
        <ProjectSelect label={t('balanceCurrency')} value={draft.currency}
          onChange={(value) => { setDraft({ ...draft, currency: currencyOf(value) }) }}
          options={CURRENCIES.map(currency => ({ value: currency, label: currency }))} />
        <Button type="submit" size="sm" variant="primary" disabled={!validAmount.test(draft.amount)}>{t('balanceSave')}</Button>
        {failed && <span role="alert">{t('balanceFailed')}</span>}
      </form>}
    </div>
  )
}
