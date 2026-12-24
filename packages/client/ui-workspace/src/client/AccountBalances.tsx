/** Browser-local labels and manually recorded balances for provider accounts. */
import { ProjectSelect } from './ProjectSelect.tsx'
import { useState, type FormEvent } from 'react'
import { Button, CardFolder, Input, ProjectFolder } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import css from './SettingsOverview.module.css'

const STORAGE_KEY = 'pcs.account.balances.v1'
const CURRENCIES = ['CNY', 'USD', 'EUR'] as const
const CARD_COLORS = ['#233d64', '#2a514b', '#614160', '#75543b', '#414a67', '#605638'] as const
type Currency = typeof CURRENCIES[number]
type Draft = { name: string; amount: string; currency: Currency }
type Account = Draft & { id: string }
const EMPTY: Draft = { name: '', amount: '', currency: CURRENCIES[0] }
const validAmount = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/u

function currencyOf(value: unknown): Currency | undefined {
  return CURRENCIES.find(currency => currency === value)
}

function storedAccounts(): Account[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(data)) return []
    const accounts = new Map<string, Account>()
    for (const record of data) {
      const item: unknown = record
      if (item === null || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string'
        || !('name' in item) || typeof item.name !== 'string' || item.name.trim() === ''
        || !('amount' in item) || typeof item.amount !== 'string' || !validAmount.test(item.amount)
        || !('currency' in item)) continue
      const currency = currencyOf(item.currency)
      if (currency !== undefined) accounts.set(item.id, { id: item.id, name: item.name, amount: item.amount, currency })
    }
    return [...accounts.values()]
  } catch (error) {
    if (error instanceof DOMException || error instanceof SyntaxError) return []
    throw error
  }
}

/**
 * @param props - localized balance and account labels.
 * @returns account balance folder and an editor for browser-local records.
 */
export function AccountBalances({ t }: PropsLocale<'projectGraph'>) {
  const [accounts, setAccounts] = useState(storedAccounts)
  const [editing, setEditing] = useState<string | null>()
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const title = t('accountBalances')
  const edit = (account?: Account): void => {
    setEditing(account?.id ?? null)
    setDraft(account ?? EMPTY)
    setFailed(false)
  }
  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (editing === undefined || draft.name.trim() === '' || !validAmount.test(draft.amount)) return
    const name = draft.name.trim()
    const next = new Map(storedAccounts().map(account => [account.id, account]))
    if ([...next.values()].some(account => account.id !== editing && account.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setFailed(true)
      return
    }
    const id = editing ?? randomUUID()
    next.set(id, { ...draft, name, id })
    const updated = [...next.values()]
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated))
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      setFailed(true)
      return
    }
    setAccounts(updated)
    setEditing(undefined)
    setFailed(false)
  }
  const previews = accounts.map((account, index) => ({
    id: account.id,
    content: <span className={css.bankCard} style={{ backgroundColor: CARD_COLORS[index % CARD_COLORS.length] }}>
      <span className={css.bankCardHeader}><span>{account.name}</span><span className={css.bankCardChip} aria-hidden="true" /></span>
      <strong>{new Intl.NumberFormat(undefined, { style: 'currency', currency: account.currency }).format(Number(account.amount))}</strong>
      <span className={css.bankCardLabel}>{t('accountManual')}</span>
    </span>,
  }))
  return <section className={css.balances} aria-label={title}>
    <div className={css.sectionHeading}>
      <h2>{title}</h2>
      <Button variant="outline" size="sm" onClick={() => edit()}>{t('accountAdd')}</Button>
    </div>
    <p className={css.secondary}>{t('accountDescription')}</p>
    {editing !== undefined && <form className={css.form} onSubmit={save}>
      <label>{t('accountName')}<Input value={draft.name} required maxLength={64}
        onChange={(event) => { setDraft({ ...draft, name: event.currentTarget.value }); setFailed(false) }} /></label>
      <label>{t('balanceAmount')}<Input value={draft.amount} required inputMode="decimal" maxLength={15}
        aria-invalid={draft.amount !== '' && !validAmount.test(draft.amount)}
        onChange={(event) => { setDraft({ ...draft, amount: event.currentTarget.value }); setFailed(false) }} /></label>
      <ProjectSelect label={t('balanceCurrency')} value={draft.currency}
        onChange={(value) => { setDraft({ ...draft, currency: currencyOf(value) ?? EMPTY.currency }) }}
        options={CURRENCIES.map(currency => ({ value: currency, label: currency }))} />
      <div className={css.formActions}>
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(undefined)}>{t('accountCancel')}</Button>
        <Button type="submit" variant="primary" size="sm" disabled={draft.name.trim() === '' || !validAmount.test(draft.amount)}>
          {t('balanceSave')}
        </Button>
      </div>
      {failed && <p role="alert">{t('accountSaveFailed')}</p>}
    </form>}
    {accounts.length === 0 ? <p className={css.secondary}>{t('accountEmpty')}</p> :
      <ProjectFolder title={title} previews={previews} expanded={expanded} onExpandedChange={setExpanded}
        previewClassName={css.expandedCard ?? ''} labels={{ countOne: t('accountCountOne'), countOther: t('accountCountOther'),
          close: t('accountClose'), closeOverlay: t('accountClose') }}
        renderTrigger={({ open, expanded: folderOpen, card, buttonRef }) => <CardFolder title={title} ariaLabel={t('accountOpen')}
          buttonRef={buttonRef} open={folderOpen} onClick={open} className={css.sleeve ?? ''} card={card} />}
        details={<div className={css.manageAccounts}>
          {accounts.map(account => <Button key={account.id} variant="outline" size="sm" onClick={() => {
            setExpanded(false)
            edit(account)
          }}>{t('accountEdit', { name: account.name })}</Button>)}
        </div>} />}
  </section>
}
