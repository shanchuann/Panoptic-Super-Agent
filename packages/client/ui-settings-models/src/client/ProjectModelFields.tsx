/** Opt-in role tiers for one provider. The existing catalog remains the source of selectable ids. */
import { useState, type ReactNode } from 'react'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch, usesBeUi,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { en } from './locales.ts'
import type { ModelDraft } from './ModelListEditor.tsx'
import styles from './ModelsSection.module.css'

type Translate = (key: keyof typeof en) => string
const tiers = ['strong', 'medium', 'cheap'] as const
type Tier = typeof tiers[number]

/** Keep provider-owned role and capability overrides on a tier edit. */
export type ProjectModelsDraft = Record<Tier, string> & { fallback?: string[] }

/**
 * Read the tier ids and optional ordered fallback list without changing the stored profile.
 * @param value - Project model subtree of a settings draft.
 * @returns Editable draft, or undefined for manual model selection.
 */
export function readProjectModels(value: unknown): ProjectModelsDraft | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const record = value as Record<string, unknown>
  if (!tiers.every(tier => typeof record[tier] === 'string')) return
  const fallback = record['fallback']
  if (fallback !== undefined && (!Array.isArray(fallback) || !fallback.every(id => typeof id === 'string'))) return
  return value as ProjectModelsDraft
}

/**
 * Extract unique ids for the selectors and the connection check.
 * @param models - Rows currently shown in the provider editor.
 * @returns Non-empty model identifiers in display order.
 */
export function modelIds(models: readonly ModelDraft[]): string[] {
  return [...new Set(models.flatMap(row => typeof row['id'] === 'string' && row['id'] ? [row['id']] : []))]
}

/**
 * Prevent committing a dangling route after a model rename or removal.
 * @param value - Selected tier mapping or manual mode.
 * @param ids - Available model ids.
 * @returns Whether all referenced models remain available.
 */
export function availableProjectModels(value: ProjectModelsDraft | undefined, ids: readonly string[]): boolean {
  return !value || [...tiers.map(tier => value[tier]), ...value.fallback ?? []].every(id => ids.includes(id))
}

interface FieldsProps {
  t: Translate
  ids: readonly string[]
  value: ProjectModelsDraft | undefined
  disabled: boolean
  onChange: (next: ProjectModelsDraft | undefined) => void
}

/**
 * Render role and recovery choices for one custom endpoint.
 * @param props - Current mapping, selectable ids, write state and localized labels.
 * @returns A manual mode switch with optional role selectors.
 */
export function ProjectModelFields({ t, ids, value, disabled, onChange }: FieldsProps): ReactNode {
  const [open, setOpen] = useState<string>()
  if (!value && ids.length === 0) return null
  const first = ids[0] ?? ''
  const choices = (name: string, label: string, selected: string, options: readonly string[],
    update: (id: string) => void, optional = false) => {
    const items = options.map(id => ({ id, title: id }))
    if (optional || !options.includes(selected)) items.unshift({ id: '', title: t(optional ? 'projectNoFallback' : 'projectSelect') })
    const current = items.find(item => item.id === selected) ?? { id: '', title: t('projectSelect') }
    return (
      <div className={styles['field']} key={name}>
        <span className={styles['fieldLabel']}>{label}</span>
        {usesBeUi()
          ? <Select value={current.id} onValueChange={update} disabled={disabled}
            open={open === name} onOpenChange={(active) => { setOpen(active ? name : undefined) }}>
            <SelectTrigger label={label} className={styles['projectTrigger'] ?? ''}>
              <SelectValue placeholder={current.title} />
            </SelectTrigger>
            <SelectContent label={label}>
              {items.map(item => <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}
            </SelectContent>
          </Select>
          : <select className={`${styles['input']} ${styles['selectInput']}`} aria-label={label}
            value={current.id} disabled={disabled} onChange={(event) => { update(event.target.value) }}>
            {items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>}
      </div>
    )
  }
  const fallback = value?.fallback ?? []
  const slots = fallback.length < ids.length ? [...fallback, ''] : fallback
  return (
    <div className={styles['projectModels']}>
      <div className={styles['projectHeading']}>
        <span className={styles['editorTitle']}>{t('projectTiers')}</span>
        <Switch label={t('projectTiers')} checked={value !== undefined} disabled={disabled}
          onChange={(enabled) => { onChange(enabled ? { strong: first, medium: first, cheap: first } : undefined) }} />
      </div>
      {value && <>
        <div className={styles['projectGrid']}>
          {tiers.map(tier => choices(tier, t(tier), value[tier], ids, (id) => { onChange({ ...value, [tier]: id }) }))}
          {slots.map((model, index) => choices('fallback-' + String(index),
            t('projectFallback').replace('{n}', String(index + 1)), model,
            ids.filter(id => id === model || !fallback.includes(id)), (id) => {
              const next = [...fallback]
              if (id) next[index] = id
              else next.splice(index, 1)
              onChange({ ...value, fallback: next })
            }, true))}
        </div>
        {!availableProjectModels(value, ids)
          ? <p className={styles['error']} role="alert">{t('projectMissing')}</p>
          : <p className={styles['advancedHint']}>{t('projectTiersHint')}</p>}
      </>}
    </div>
  )
}
